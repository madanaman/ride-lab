// Bluetooth heart-rate strap (standard Heart Rate service) plus a simulated one.
import { BleLink, Emitter } from './ble.js';

export const HR_SERVICE = 0x180d;
export const HR_MEASUREMENT = 0x2a37;

export function parseHeartRate(dv) {
  if (dv.byteLength < 2) return null;
  const flags = dv.getUint8(0);
  if (flags & 0x01) return dv.byteLength >= 3 ? dv.getUint16(1, true) : null;
  return dv.getUint8(1);
}

export class HeartRateMonitor extends BleLink {
  connect() { return this.connectWith({ filters: [{ services: [HR_SERVICE] }] }); }
  async _setup(server, signal) {
    const svc = await server.getPrimaryService(HR_SERVICE);
    const ch = await svc.getCharacteristic(HR_MEASUREMENT);
    ch.addEventListener('characteristicvaluechanged', (e) => {
      const hr = parseHeartRate(e.target.value);
      if (hr) this.emit('data', { hr });
    }, { signal });
    await ch.startNotifications();
  }
}

export class DemoHrm extends Emitter {
  constructor() { super(); this.state = 'disconnected'; this.name = 'Demo HR strap'; this.powerHint = 0; this._hr = 85; this._timer = null; }
  get connected() { return this.state === 'connected'; }
  async connect() {
    this.state = 'connected'; this.emit('state', 'connected');
    this._timer = setInterval(() => {
      const goal = 80 + this.powerHint * 0.3;
      this._hr += (goal - this._hr) * 0.08 + (Math.random() - 0.5) * 1.5;
      this.emit('data', { hr: Math.round(this._hr) });
    }, 1000);
  }
  disconnect() { clearInterval(this._timer); this.state = 'disconnected'; this.emit('state', 'disconnected'); }
}
