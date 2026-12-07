import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { Trainer, UUID } from '../public/js/ftms.js';
import { CYCLING_POWER, FEC, cyclingPowerReader, readEquipment, targetFrame } from '../public/js/thinkrider.js';

const view = bytes => new DataView(Uint8Array.from(bytes).buffer);
const missing = () => new DOMException('No matching service', 'NotFoundError');

function packet(page) {
  const bytes = [0xa4, 9, 0x4e, 5, ...page];
  return view([...bytes, bytes.reduce((sum, byte) => sum ^ byte)]);
}

function characteristic(properties) {
  return Object.assign(new EventTarget(), {
    properties,
    async startNotifications() { this.listening = true; },
    notify(value) {
      assert.ok(this.listening);
      this.value = value;
      this.dispatchEvent(new Event('characteristicvaluechanged'));
    },
  });
}

function fakeBike() {
  const power = characteristic({ notify: true });
  const updates = characteristic({ notify: true });
  const commands = characteristic({ write: true });
  const writes = [];
  commands.writeValueWithResponse = async bytes => {
    assert.ok(updates.listening);
    writes.push(Buffer.from(bytes).toString('hex'));
  };
  const device = new EventTarget();
  device.name = 'Think X211-test';
  device.gatt = {
    async connect() { this.connected = true; return this; },
    disconnect() {
      this.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
    async getPrimaryService(id) {
      if (id === UUID.FTMS) throw missing();
      if (id === CYCLING_POWER) return { async getCharacteristic(key) {
        assert.equal(key, 0x2a63);
        return power;
      } };
      if (id === FEC) return { async getCharacteristic(key) {
        if (key === FEC.replace('fec1', 'fec2')) return updates;
        if (key === FEC.replace('fec1', 'fec3')) return commands;
        throw missing();
      } };
      throw missing();
    },
  };
  return { device, power, updates, commands, writes };
}

test('trainer picker requests all services, including when showing all devices', async () => {
  const trainer = new Trainer();
  trainer.connectWith = options => options;
  const options = trainer.connect();
  assert.ok(options.filters.some(filter => filter.namePrefix === 'Think X2'));
  assert.ok(options.filters.some(filter => filter.services?.includes(0x1826)));
  assert.deepEqual(options.optionalServices, [0x1826, 0x1818, FEC]);
  const all = trainer.connect({ acceptAll: true });
  assert.equal(all.acceptAllDevices, true);
  assert.deepEqual(all.optionalServices, options.optionalServices);
});

test('power handles optional fields, crank and clock rollover, repeated and short samples', () => {
  const read = cyclingPowerReader();
  const sample = [53, 0, 150, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.deepEqual(read(view([...sample, 255, 255, 0, 254])), { power: 150 });
  assert.deepEqual(read(view([...sample, 0, 0, 0, 2])), { power: 150, cadence: 60 });
  assert.deepEqual(read(view([...sample, 0, 0, 0, 2])), { power: 150 });
  assert.deepEqual(read(view(sample)), { power: 150 });
  assert.deepEqual(read(view([0, 0, 255, 255])), { power: -1 });
  assert.deepEqual(read(view([1])), {});
});

test('FE-C encodes quarter watts, clamps limits and checks received frames', () => {
  const hex = watts => Buffer.from(targetFrame(watts)).toString('hex');
  assert.equal(hex(100), 'a4094f0531ffffffffff9001b8');
  assert.equal(hex(40), 'a4094f0531ffffffffffc800e1');
  assert.equal(hex(2200), hex(2000));
  assert.throws(() => targetFrame(NaN));
  const speed = packet([16, 25, 0, 0, 0x88, 0x13, 255, 0]);
  assert.deepEqual(readEquipment(speed), { speed: 18 });
  speed.setUint8(12, 0);
  assert.deepEqual(readEquipment(speed), {});
  assert.deepEqual(readEquipment(packet([25, 0, 255, 0, 0, 0, 0, 0])), {});
});

test('ThinkRider streams power and cadence, sends ERG only on request and detaches on disconnect', async () => {
  const bike = fakeBike();
  const trainer = new Trainer();
  const samples = [];
  trainer.on('data', sample => samples.push(sample));
  await trainer.connect({ device: bike.device });
  assert.equal(trainer.protocol, 'fec');
  assert.equal(trainer.connected, true);
  bike.power.notify(view([0, 0, 200, 0]));
  bike.updates.notify(packet([25, 0, 87, 0, 0, 0, 0, 0]));
  await trainer.setGrade(3);
  assert.deepEqual(bike.writes, []);
  await trainer.setTargetPower(150);
  assert.deepEqual(bike.writes, ['a4094f0531ffffffffff580273']);
  trainer.disconnect();
  bike.power.notify(view([0, 0, 10, 0]));
  assert.deepEqual(samples, [{ power: 200 }, { cadence: 87 }]);
});

test('missing write capability leaves power available without pretending to control resistance', async () => {
  const bike = fakeBike();
  bike.commands.properties = {};
  const trainer = new Trainer();
  await trainer.connect({ device: bike.device });
  assert.equal(trainer.connected, true);
  assert.equal(trainer.protocol, 'power');
  assert.match(trainer.notice, /readings only/);
  await trainer.setTargetPower(100);
  assert.deepEqual(bike.writes, []);
  trainer.disconnect();
});

test('a rejected command disables further writes and reports the failure', async () => {
  const bike = fakeBike();
  const trainer = new Trainer();
  const errors = [];
  trainer.on('controlError', message => errors.push(message));
  await trainer.connect({ device: bike.device });
  await trainer.setTargetPower(100);
  bike.updates.notify(packet([71, 49, 1, 3, 0, 0, 0, 0]));
  await trainer.setTargetPower(120);
  assert.equal(bike.writes.length, 1);
  assert.match(errors[0], /rejected/);
  trainer.disconnect();
});

test('an interrupted workout reconnects at minimum power without replaying the previous target', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const bike = fakeBike();
  const trainer = new Trainer();
  await trainer.connect({ device: bike.device });
  await trainer.setTargetPower(200);
  bike.device.gatt.disconnect();
  context.mock.timers.tick(1000);
  await settle();
  assert.equal(trainer.connected, true);
  assert.deepEqual(bike.writes, ['a4094f0531ffffffffff20030a', 'a4094f0531ffffffffffc800e1']);
  trainer.disconnect();
});
