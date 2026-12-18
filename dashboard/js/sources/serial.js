// USB serial to the ESP32 with the Web Serial API (Chrome / Edge, localhost or https only).
import { Emitter } from '../store.js';
import { CMD, USB_NAMES } from '../firmware.js';

export class SerialSource extends Emitter {
  constructor(channel) {
    super();
    this.ch = channel;
    this.port = null; this.reader = null; this.writer = null;
    this.connected = false; this.portLabel = '';
    this.lastDataAt = 0; this.clockSentForHeader = -1;
    this.supported = 'serial' in navigator;
    if (this.supported) {
      navigator.serial.addEventListener('disconnect', (e) => {
        if (this.port && e.target === this.port) this.lost('USB cable unplugged or board reset into a new port');
      });
    }
    this.watch = setInterval(() => {
      if (this.connected && Date.now() - this.lastDataAt > 5000) this.emit('stale', Date.now() - this.lastDataAt);
    }, 1000);
  }

  describe(port) {
    const i = port.getInfo ? port.getInfo() : {};
    if (i.usbVendorId == null) return 'Serial port';
    const id = `${i.usbVendorId.toString(16).padStart(4, '0')}:${i.usbProductId.toString(16).padStart(4, '0')}`;
    return `${USB_NAMES[id] || 'USB serial'} (USB ${id.toUpperCase()})`;
  }

  async connect() {
    if (!this.supported) throw new Error('Web Serial is not available. Use Chrome or Edge, opened from start_dashboard.bat (http://localhost).');
    const port = await navigator.serial.requestPort();      // browser shows the port chooser
    await port.open({ baudRate: 115200, bufferSize: 8192 });
    // Release DTR/RTS so the CP2102 auto-reset circuit does not hold the ESP32 in reset
    try { await port.setSignals({ dataTerminalReady: false, requestToSend: false }); } catch { /* not all adapters */ }
    this.port = port;
    this.portLabel = this.describe(port);
    this.connected = true;
    this.lastDataAt = Date.now();
    this.clockSentForHeader = -1;
    this.writer = port.writable.getWriter();
    this.emit('connected', this.portLabel);
    this.readLoop();
    // Send the laptop time as soon as the board talks (see onLine), or after 2.5 s if it is already running
    this.clockTimer = setTimeout(() => this.sendClock('connect'), 2500);
  }

  async readLoop() {
    const decoder = new TextDecoder();
    let buf = '';
    try {
      while (this.port && this.port.readable) {
        this.reader = this.port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await this.reader.read();
            if (done) break;
            this.lastDataAt = Date.now();
            buf += decoder.decode(value, { stream: true });
            let i;
            while ((i = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, i); buf = buf.slice(i + 1);
              this.onLine(line);
            }
          }
        } finally { this.reader.releaseLock(); this.reader = null; }
        if (!this.connected) break;
      }
    } catch (e) {
      if (this.connected) this.lost(e.message || String(e));
    }
  }

  onLine(line) {
    this.ch.ingest(line);
    // board (re)started -> clock was lost: send it again
    if (line.trim().startsWith('time_s,') && this.ch.headerCount !== this.clockSentForHeader) {
      this.clockSentForHeader = this.ch.headerCount;
      clearTimeout(this.clockTimer);
      setTimeout(() => this.sendClock('board start'), 400);
    }
  }

  async sendClock(why) {
    if (!this.connected) return;
    if (why === 'connect' && this.clockSentForHeader >= 0) return;
    this.clockSentForHeader = Math.max(this.clockSentForHeader, this.ch.headerCount);
    await this.send(CMD.clock());
  }

  async send(cmd) {
    if (!this.connected || !this.writer) throw new Error('Not connected');
    this.ch.ingest(`# >> ${cmd}`);              // recorded in the log like the test scripts did
    await this.writer.write(new TextEncoder().encode(cmd + '\n'));
  }

  lost(why) {
    if (!this.connected) return;
    this.cleanup();
    this.emit('lost', why);
  }

  async disconnect() {
    if (!this.connected) return;
    this.connected = false;
    clearTimeout(this.clockTimer);
    try { if (this.reader) await this.reader.cancel(); } catch { /* ignore */ }
    try { if (this.writer) { this.writer.releaseLock(); } } catch { /* ignore */ }
    try { if (this.port) await this.port.close(); } catch { /* ignore */ }
    this.port = null; this.writer = null;
    this.emit('disconnected');
  }

  cleanup() {
    this.connected = false;
    clearTimeout(this.clockTimer);
    try { if (this.writer) this.writer.releaseLock(); } catch { /* ignore */ }
    try { if (this.port) this.port.close(); } catch { /* ignore */ }
    this.port = null; this.writer = null;
  }
}
