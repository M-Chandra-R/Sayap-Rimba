// Thin WebSocket client: JSON messages in, handlers keyed by message type out.
export class Net {
  constructor() {
    this.ws = null;
    this.handlers = new Map();
    this.connected = false;
    this.clockOffset = null; // server ms - local ms
  }

  on(type, fn) {
    this.handlers.set(type, fn);
    return this;
  }

  connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${proto}://${location.host}/ws`);
      this.ws = ws;
      ws.onopen = () => {
        this.connected = true;
        resolve();
      };
      ws.onerror = () => reject(new Error('Tidak bisa terhubung ke server game.'));
      ws.onclose = () => {
        const was = this.connected;
        this.connected = false;
        if (was) this.handlers.get('close')?.();
      };
      ws.onmessage = (ev) => {
        let m;
        try {
          m = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (m.t === 'snap') {
          // the least-delayed packet gives the largest offset; decay slowly so clock drift is followed
          const off = m.ts - performance.now();
          if (this.clockOffset === null || off > this.clockOffset) this.clockOffset = off;
          else this.clockOffset -= 0.05;
        }
        this.handlers.get(m.t)?.(m);
      };
    });
  }

  send(obj) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  close() {
    this.connected = false;
    this.ws?.close();
  }

  // local time expressed on the server clock
  serverNow() {
    return performance.now() + (this.clockOffset ?? 0);
  }
}
