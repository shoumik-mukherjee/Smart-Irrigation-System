// Shared state: a tiny event bus and the DataChannel every source feeds
// (USB serial, replayed log, simulator) with raw firmware text lines.
import { HEADER, parseStatus } from './firmware.js';
import { parseRow, TimeLine } from './csv.js';

export class Emitter {
  constructor() { this.ls = new Map(); }
  on(ev, fn) { if (!this.ls.has(ev)) this.ls.set(ev, new Set()); this.ls.get(ev).add(fn); return () => this.ls.get(ev).delete(fn); }
  emit(ev, ...a) { const s = this.ls.get(ev); if (s) for (const fn of [...s]) { try { fn(...a); } catch (e) { console.error(e); } } }
}

export const bus = new Emitter();

export class DataChannel extends Emitter {
  constructor(name, { maxRows = Infinity } = {}) {
    super();
    this.name = name;          // 'sim' | 'live'
    this.kind = name;          // 'sim' | 'live' | 'replay' (what is feeding it now)
    this.maxRows = maxRows;
    this.clear();
  }

  clear() {
    this.rows = [];            // parsed rows with .t (continuous seconds)
    this.raw = [];             // exact received lines from the header on (for "Download log")
    this.hashes = [];          // '#' lines with the row index they follow
    this.latest = null;
    this.status = null;        // last parsed '# STATUS'
    this.headerCount = 0;
    this.tl = new TimeLine();
    this.sessionWater = 0;     // mL pumped since this session started (estimate)
    this._lastTotal = null;
    this.emit('clear');
  }

  ingest(line) {
    line = line.replace(/\r$/, '').trim();
    if (!line) return;
    if (line === HEADER) {
      this.headerCount++;
      this.raw.push(line);
      this.emit('header', this.headerCount);
      return;
    }
    if (line.startsWith('#')) {
      if (this.headerCount || this.kind === 'sim' || this.rows.length) this.raw.push(line);
      const h = { line, afterRow: this.rows.length - 1, t: this.latest ? this.latest.t : 0 };
      this.hashes.push(h);
      if (this.hashes.length > 20000) this.hashes.splice(0, 5000);
      const st = parseStatus(line);
      if (st) { this.status = st; this.emit('status', st); }
      this.emit('hash', h);
      return;
    }
    const r = parseRow(line);
    if (!r) return;                       // boot noise etc.
    if (!this.headerCount && !this.rows.length) this.raw.push(HEADER);
    this.raw.push(line);
    r.t = this.tl.next(r.time_s);
    if (r.water_total_ml != null) {
      if (this._lastTotal != null && r.water_total_ml > this._lastTotal) this.sessionWater += r.water_total_ml - this._lastTotal;
      this._lastTotal = r.water_total_ml;
    }
    const prev = this.latest;
    this.rows.push(r);
    if (this.rows.length > this.maxRows) this.rows.splice(0, this.rows.length - this.maxRows);
    if (this.raw.length > this.maxRows * 1.2) this.raw.splice(1, this.raw.length - this.maxRows);
    this.latest = r;
    this.emit('row', r, prev);
  }

  logText() { return this.raw.join('\n') + '\n'; }
}
