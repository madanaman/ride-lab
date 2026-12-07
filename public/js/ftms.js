// Bluetooth FTMS (Fitness Machine Service) smart-trainer support, plus a simulated Demo trainer.
import { BleLink, Emitter } from './ble.js';
import { CYCLING_POWER, FEC, subscribePower, enableResistance } from './thinkrider.js';

export const UUID = { FTMS: 0x1826, BIKE_DATA: 0x2ad2, CONTROL: 0x2ad9 };
export const OP = { REQUEST_CONTROL: 0x00, SET_POWER: 0x05, START: 0x07, SET_SIM: 0x11, RESPONSE: 0x80 };

// Indoor Bike Data characteristic (0x2AD2). Flags bit0 = "more data": speed is present when bit0 is 0.
export function parseIndoorBikeData(dv) {
  const out = {};
  if (dv.byteLength < 2) return out;
  let o = 0;
  const flags = dv.getUint16(o, true); o += 2;
  try {
    if (!(flags & 0x0001)) { out.speed = dv.getUint16(o, true) / 100; o += 2; }   // km/h
    if (flags & 0x0002) o += 2;                                                    // average speed
    if (flags & 0x0004) { out.cadence = dv.getUint16(o, true) / 2; o += 2; }       // rpm
    if (flags & 0x0008) o += 2;                                                    // average cadence
    if (flags & 0x0010) { out.distance = dv.getUint8(o) | (dv.getUint8(o + 1) << 8) | (dv.getUint8(o + 2) << 16); o += 3; }
    if (flags & 0x0020) o += 2;                                                    // resistance level
    if (flags & 0x0040) { out.power = dv.getInt16(o, true); o += 2; }              // watts
    if (flags & 0x0080) o += 2;                                                    // average power
    if (flags & 0x0100) o += 5;                                                    // energy
    if (flags & 0x0200) { const hr = dv.getUint8(o); if (hr > 0) out.hr = hr; o += 1; }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e; // truncated packet: keep what we parsed
  }
  return out;
}

const i16 = (v) => [v & 0xff, (v >> 8) & 0xff];

export const cmd = {
  requestControl: () => [OP.REQUEST_CONTROL],
  start: () => [OP.START],
  setPower: (watts) => [OP.SET_POWER, ...i16(Math.round(watts))],
  // wind speed 0, grade in 0.01 %, rolling resistance 0.004, wind resistance coefficient 0.51 kg/m
  setSim: (gradePct) => [OP.SET_SIM, ...i16(0), ...i16(Math.round(gradePct * 100)), 40, 51],
};

const savedKey = 'ridelab.trainerId';

export function rememberTrainer(device) {
  try { localStorage.setItem(savedKey, device.id); } catch {}
}

export async function restoreTrainer() {
  try {
    const id = localStorage.getItem(savedKey);
    if (!id || !navigator.bluetooth?.getDevices) return null;
    const devices = await navigator.bluetooth.getDevices();
    return devices.find(device => device.id === id) || null;
  } catch {
    return null;
  }
}

export class Trainer extends BleLink {
  constructor() {
    super();
    this.cp = null;
    this.protocol = null;
    this.sendPower = null;
    this.mode = null;     // 'erg' | 'sim'
    this.target = null;   // watts
    this.grade = 0;       // percent
    this._q = Promise.resolve();
    this._wait = null;
  }

  connect({ acceptAll = false, device = null } = {}) {
    const optionalServices = [UUID.FTMS, CYCLING_POWER, FEC];
    const opts = acceptAll
      ? { acceptAllDevices: true, optionalServices }
      : { filters: [{ services: [UUID.FTMS] }, { services: [CYCLING_POWER] }, { namePrefix: 'Think X2' }], optionalServices };
    return this.connectWith(opts, device);
  }

  async _setup(server, signal) {
    this.notice = '';
    this.protocol = null;
    this.sendPower = null;
    this._q = Promise.resolve();
    this._progress('Finding the trainer service');
    let svc;
    try {
      svc = await server.getPrimaryService(UUID.FTMS);
    } catch (error) {
      signal.throwIfAborted();
      if (error.name !== 'NotFoundError') throw error;
      return this._setupCyclingPower(server, signal);
    }
    signal.throwIfAborted();
    this.protocol = 'ftms';
    this._progress('Finding live data and resistance controls');
    const bike = await svc.getCharacteristic(UUID.BIKE_DATA);
    const control = await svc.getCharacteristic(UUID.CONTROL);
    signal.throwIfAborted();
    this.cp = control;
    signal.addEventListener('abort', () => {
      this.cp = null;
      this._wait?.res(null);
      this._wait = null;
    }, { once: true });
    this._progress('Enabling trainer updates');
    control.addEventListener('characteristicvaluechanged', (event) => this._onCp(event.target.value), { signal });
    await control.startNotifications();
    signal.throwIfAborted();
    bike.addEventListener('characteristicvaluechanged', (event) => this.emit('data', parseIndoorBikeData(event.target.value)), { signal });
    await bike.startNotifications();
    signal.throwIfAborted();
    this._progress('Requesting resistance control');
    const permission = await this._send(cmd.requestControl());
    signal.throwIfAborted();
    if (permission === 5) throw new Error('Trainer denied control. Close other cycling apps.');
    const started = await this._send(cmd.start());
    signal.throwIfAborted();
    if (permission !== 1 || started !== 1) this.notice = 'Bluetooth connected. The trainer did not confirm every control command. Check live data and resistance.';
    // After a reconnect, put the trainer back where it was.
    if (this.mode === 'erg' && this.target != null) await this._cmd(cmd.setPower(this.target));
    else if (this.mode === 'sim') await this._cmd(cmd.setSim(this.grade));
  }

  async _setupCyclingPower(server, signal) {
    const onData = sample => this.emit('data', sample);
    this._progress('Enabling cycling power');
    await subscribePower(server, signal, onData);
    signal.throwIfAborted();
    this.protocol = 'power';
    this._progress('Checking FE-C resistance control');
    const controlFailed = error => {
      if (signal.aborted) return;
      this.sendPower = null;
      this.protocol = 'power';
      this.notice = 'Power readings only. Automatic resistance is unavailable. ' + error.message;
      if (this.connected) this.emit('controlError', this.notice);
    };
    try {
      const send = await enableResistance(server, signal, onData, controlFailed);
      signal.throwIfAborted();
      if (this.notice) return;
      this.sendPower = send;
      this.protocol = 'fec';
      this.notice = 'Cycling Power + FE-C. Test a low ERG target before riding. Minimum 50 W, including pauses. Grade is unavailable.';
      if (this.mode === 'erg') await send(50);
    } catch (error) {
      signal.throwIfAborted();
      if (!server.connected) throw error;
      controlFailed(error);
    }
  }

  _onCp(dv) {
    if (dv.byteLength >= 3 && dv.getUint8(0) === OP.RESPONSE && this._wait && this._wait.op === dv.getUint8(1)) {
      const { res } = this._wait; this._wait = null; res(dv.getUint8(2));
    }
  }

  // Control-point writes must go one at a time. Resolves to the result code (1 = success) or null on timeout.
  _send(bytes) {
    const control = this.cp;
    const run = async () => {
      if (!control || this.cp !== control) return null;
      const op = bytes[0];
      const waiter = new Promise((res) => {
        const pending = { op, res };
        this._wait = pending;
        setTimeout(() => { if (this._wait === pending) { this._wait = null; res(null); } }, 1500);
      });
      const data = Uint8Array.from(bytes);
      try {
        if (this.cp.writeValueWithResponse) await this.cp.writeValueWithResponse(data);
        else await this.cp.writeValue(data);
      } catch (err) { if (this.cp === control) this._wait = null; throw err; }
      return waiter;
    };
    this._q = this._q.then(run, run);
    return this._q;
  }

  async _cmd(bytes) {
    let code = await this._send(bytes);
    if (code === 5) { // control not permitted: take control again, then retry once
      await this._send(cmd.requestControl()); await this._send(cmd.start());
      code = await this._send(bytes);
    }
    return code;
  }

  async setTargetPower(watts) {
    this.mode = 'erg';
    this.target = Math.max(0, Math.min(2000, Math.round(watts)));
    if (this.state !== 'connected') return null;
    if (this.protocol !== 'ftms') return this.sendPower?.(this.target) ?? null;
    return this._cmd(cmd.setPower(this.target));
  }

  async setGrade(percent) {
    if (this.protocol !== 'ftms') return null;
    this.mode = 'sim';
    this.grade = Math.max(-20, Math.min(20, percent));
    if (this.state !== 'connected') return null;
    return this._cmd(cmd.setSim(this.grade));
  }

  disconnect() { super.disconnect(); this.cp = null; }
}

// A fake trainer so the whole app can be tried without hardware.
export class DemoTrainer extends Emitter {
  constructor() {
    super();
    this.state = 'disconnected'; this.name = 'Demo trainer';
    this.mode = null; this.target = null; this.grade = 0;
    this._p = 0; this._timer = null;
  }
  get connected() { return this.state === 'connected'; }
  async connect() {
    this.state = 'connected'; this.emit('state', 'connected');
    this._timer = setInterval(() => {
      const goal = this.mode === 'erg' && this.target != null ? this.target : 120 + this.grade * 8;
      this._p += (goal - this._p) * 0.5 + (Math.random() - 0.5) * 6;
      const power = Math.max(0, Math.round(this._p));
      this.emit('data', { power, cadence: power > 5 ? Math.round(86 + (Math.random() - 0.5) * 6) : 0, speed: power > 5 ? 18 + power / 14 : 0 });
    }, 1000);
  }
  async setTargetPower(w) { this.mode = 'erg'; this.target = Math.round(w); return 1; }
  async setGrade(g) { this.mode = 'sim'; this.grade = g; return 1; }
  disconnect() { clearInterval(this._timer); this.state = 'disconnected'; this.emit('state', 'disconnected'); }
}
