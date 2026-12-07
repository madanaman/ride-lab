import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { Trainer, UUID, rememberTrainer, restoreTrainer } from '../public/js/ftms.js';

function fakeTrainer() {
  const device = Object.assign(new EventTarget(), { id: 'bike-id', name: 'Test trainer' });
  const bike = new EventTarget();
  const control = new EventTarget();
  bike.startNotifications = control.startNotifications = async () => {};
  control.writeValueWithResponse = async bytes => {
    control.value = new DataView(Uint8Array.of(128, bytes[0], 1).buffer);
    control.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  device.gatt = {
    connected: false,
    attempts: 0,
    async connect() { this.attempts++; this.connected = true; return this; },
    disconnect() {
      if (!this.connected) return;
      this.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
    async getPrimaryService() {
      return { getCharacteristic: async id => id === UUID.CONTROL ? control : bike };
    },
  };
  return { device, bike, control };
}

test('a dropped setup retries the same trainer, then reconnects without duplicate data', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { device, bike } = fakeTrainer();
  const trainer = new Trainer();
  const messages = [];
  const samples = [];
  trainer.on('state', (state, detail) => messages.push(detail));
  trainer.on('data', sample => samples.push(sample));
  const service = device.gatt.getPrimaryService;
  device.gatt.getPrimaryService = async () => {
    device.gatt.getPrimaryService = service;
    device.gatt.disconnect();
    throw new Error('GATT disconnected');
  };
  await trainer.connect({ device });
  assert.match(messages.at(-1), /attempt 2 of 3/);
  context.mock.timers.tick(1000);
  await settle();
  assert.equal(trainer.state, 'connected');
  assert.equal(messages.at(-1), '');
  device.gatt.disconnect();
  assert.equal(trainer.state, 'reconnecting');
  context.mock.timers.tick(1000);
  await settle();
  assert.equal(trainer.state, 'connected');
  bike.value = new DataView(Uint8Array.of(65, 0, 100, 0).buffer);
  bike.dispatchEvent(new Event('characteristicvaluechanged'));
  assert.deepEqual(samples, [{ power: 100 }]);
  trainer.disconnect();
  assert.equal(messages.at(-1), '');
});

test('temporary startup errors stop after three attempts', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { device } = fakeTrainer();
  device.gatt.getPrimaryService = async () => { throw new Error('GATT disconnected'); };
  const trainer = new Trainer();
  await trainer.connect({ device });
  for (const delay of [1000, 2000, 30000]) {
    context.mock.timers.tick(delay);
    await settle();
  }
  assert.equal(device.gatt.attempts, 3);
  assert.equal(trainer.state, 'error');
  assert.equal(device.gatt.connected, false);
});

test('a hung setup times out and Disconnect cancels the pending retry', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const { device } = fakeTrainer();
  device.gatt.getPrimaryService = () => new Promise(() => {});
  const trainer = new Trainer();
  const opening = trainer.connect({ device });
  await settle();
  context.mock.timers.tick(15000);
  await opening;
  assert.equal(device.gatt.connected, false);
  trainer.disconnect();
  context.mock.timers.tick(30000);
  await settle();
  assert.equal(device.gatt.attempts, 1);
  assert.equal(trainer.state, 'disconnected');
});

test('Disconnect during setup prevents a late response from changing status', async () => {
  const { device } = fakeTrainer();
  let finish;
  device.gatt.getPrimaryService = () => new Promise(resolve => { finish = resolve; });
  const trainer = new Trainer();
  const opening = trainer.connect({ device });
  await settle();
  trainer.disconnect();
  finish(null);
  await opening;
  assert.equal(trainer.state, 'disconnected');
});

test('restore uses only the selected ID and falls back when browser access is missing', async context => {
  const { device } = fakeTrainer();
  const storage = new Map();
  const browser = { getDevices: async () => [{ id: 'other' }, device] };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: storage.set.bind(storage), getItem: storage.get.bind(storage),
  } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: browser } });
  context.after(() => {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  assert.equal(await restoreTrainer(), null);
  rememberTrainer(device);
  assert.equal(await restoreTrainer(), device);
  browser.getDevices = async () => [{ id: 'other', name: device.name }];
  assert.equal(await restoreTrainer(), null);
  delete browser.getDevices;
  assert.equal(await restoreTrainer(), null);
});
