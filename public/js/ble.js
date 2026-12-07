// Small event emitter + a Bluetooth link base class that auto-reconnects.
export class Emitter {
  constructor() { this._h = {}; }
  on(evt, fn) { (this._h[evt] ||= []).push(fn); return this; }
  emit(evt, ...args) {
    for (const fn of this._h[evt] || []) {
      try { fn(...args); } catch (err) { console.error(err); }
    }
  }
}

// States: disconnected | connecting | connected | reconnecting | error
export class BleLink extends Emitter {
  constructor() {
    super();
    this.device = null;
    this.state = 'disconnected';
    this.name = '';
    this._active = null;
    this._timer = null;
    this._attempt = 0;
  }

  _set(state, detail = '') {
    this.state = state;
    this.emit('state', state, detail);
  }

  async connectWith(requestOptions, savedDevice = null) {
    const selection = new AbortController();
    this._active = selection;
    const device = savedDevice || await navigator.bluetooth.requestDevice(requestOptions);
    if (selection.signal.aborted) return;
    this.device = device;
    this.name = this.device.name || 'Bluetooth device';
    this.emit('selected', this.device);
    this._attempt = 0;
    await this._open();
  }

  _progress(stage) {
    this.stage = stage;
    this._set(this.state, stage + '…');
  }

  async _open(recovering = false) {
    const active = new AbortController();
    const { signal } = active;
    this._active = active;
    this._attempt++;
    this.stage = 'Connecting to ' + this.name;
    this._set(recovering ? 'reconnecting' : 'connecting', this.stage + '…');
    const timeout = setTimeout(() => active.abort(new Error('Bluetooth timed out')), 15000);
    const cancelled = new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
    this.device.addEventListener('gattserverdisconnected', () => {
      if (this.device.gatt.connected) return;
      const lost = new Error('Bluetooth disconnected');
      active.abort(lost);
      if (this.connected) this._retry(true, lost);
    }, { signal });
    try {
      const server = await Promise.race([this.device.gatt.connect(), cancelled]);
      signal.throwIfAborted();
      await Promise.race([this._setup(server, signal), cancelled]);
      signal.throwIfAborted();
      if (!server.connected) throw new Error('Bluetooth disconnected during setup');
      this._attempt = 0;
      this._set('connected', this.notice || '');
    } catch (err) {
      if (this._active !== active) return;
      active.abort();
      try { this.device.gatt.disconnect(); } catch { /* ignore */ }
      this._retry(recovering, err);
    } finally {
      clearTimeout(timeout);
    }
  }

  _retry(recovering, err) {
    this._active = null;
    clearTimeout(this._timer);
    const reason = this._attempt ? this.stage + ' failed. ' + err.message : err.message;
    if (['SecurityError', 'NotAllowedError', 'NotSupportedError', 'NotFoundError'].includes(err.name) ||
        (!recovering && this._attempt >= 3)) {
      this._set('error', reason);
      return;
    }
    const seconds = Math.min(5, Math.max(1, this._attempt));
    const next = recovering ? '' : ' (attempt ' + (this._attempt + 1) + ' of 3)';
    this._timer = setTimeout(() => this._open(recovering), seconds * 1000);
    this._set(recovering ? 'reconnecting' : 'connecting', reason + ' Retrying in ' + seconds + 's' + next + '.');
  }

  disconnect() {
    this._active?.abort();
    this._active = null;
    clearTimeout(this._timer);
    try { this.device?.gatt?.disconnect(); } catch { /* ignore */ }
    this._set('disconnected');
  }

  get connected() { return this.state === 'connected'; }
}
