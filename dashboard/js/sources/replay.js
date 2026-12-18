// REPLAY: plays a saved log through the Live view, line by line, timed by time_s.
import { Emitter } from '../store.js';
import { HEADER } from '../firmware.js';

export class ReplaySource extends Emitter {
  constructor(channel) {
    super();
    this.ch = channel;
    this.lines = []; this.i = 0; this.speed = 10; this.playing = false; this.name = '';
    this.simT = 0; this.lastWall = 0; this.timer = null;
  }

  load(text, name) {
    this.stop();
    // keep header, '#' lines and data rows in their original order
    this.lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    this.times = []; let last = null, off = 0, tt = 0;
    for (const l of this.lines) {
      const m = /^(\d+),/.exec(l);
      if (m && l !== HEADER) { const t = +m[1]; if (last != null && t < last) off = tt + 1 - t; last = t; tt = t + off; }
      this.times.push(tt);
    }
    this.name = name;
    this.i = 0;
    this.emit('loaded', { name, lines: this.lines.length, duration: tt });
  }

  get duration() { return this.times.length ? this.times[this.times.length - 1] : 0; }
  get progress() { return this.times.length ? this.times[Math.min(this.i, this.times.length - 1)] : 0; }

  play() {
    if (!this.lines.length) return;
    if (this.i >= this.lines.length) { this.ch.clear(); this.i = 0; }
    if (this.i === 0) { this.ch.clear(); this.ch.kind = 'replay'; }
    this.playing = true;
    this.simT = this.times[this.i] || 0;
    this.lastWall = performance.now();
    this.emit('state', 'playing');
    this.tick();
  }

  tick() {
    if (!this.playing) return;
    const now = performance.now();
    this.simT += (now - this.lastWall) / 1000 * this.speed;
    this.lastWall = now;
    let n = 0;
    while (this.playing && this.i < this.lines.length && this.times[this.i] <= this.simT && n < 5000) { this.ch.ingest(this.lines[this.i++]); n++; }
    this.emit('progress', this.progress, this.duration);
    if (this.i >= this.lines.length) { this.playing = false; this.emit('state', 'ended'); return; }
    this.timer = setTimeout(() => this.tick(), 50);
  }

  pause() { this.playing = false; clearTimeout(this.timer); this.emit('state', 'paused'); }
  stop() { this.playing = false; clearTimeout(this.timer); this.i = 0; this.emit('state', 'stopped'); }
  setSpeed(s) { this.speed = s; }
  finishNow() { while (this.i < this.lines.length) this.ch.ingest(this.lines[this.i++]); this.playing = false; this.emit('progress', this.progress, this.duration); this.emit('state', 'ended'); }
}
