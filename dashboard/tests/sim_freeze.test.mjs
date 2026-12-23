// Regression test for the Simulate freeze: when a watering began at a fractional time and ran across a
// power-of-two millisecond, rounding left it a hair short of its limit. The next time step was then too
// small to move the clock, so Simulator.advance() never returned.
//   node tests/sim_freeze.test.mjs [seed]
// Runs 12,000 waterings at random speeds (1x-600x), start times and frame times through the real advance().
import { Simulator } from '../js/sources/simulator.js';

const WATERINGS = 12000;
let seed = Number(process.argv[2]) || 20261223;
const r32 = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (t ^ (t >>> 14)) >>> 0; };
const rnd = () => ((r32() >>> 5) * 67108864 + (r32() >>> 6)) / 9007199254740992;   // all 53 bits: coarser values never round, so they miss the bug

// advance() calls controlStep() once per internal step, so counting those calls detects an endless loop
class Guarded extends Simulator {
  advance(ms) { this.steps = 0; this.maxSteps = Math.ceil(ms / 50) * 4 + 100; super.advance(ms); }
  controlStep() { if (++this.steps > this.maxSteps) throw new Error('endless loop'); super.controlStep(); }
}

let hung = 0, wrongLength = 0, off = null, firstHang = '';
for (let i = 0; i < WATERINGS; i++) {
  off = null;
  const s = new Guarded({}, (l) => { const m = /^# PUMP OFF .* after ([\d.]+) ms/.exec(l); if (m) off = Number(m[1]); });
  const speed = Math.pow(600, rnd());                       // same 1x-600x log scale as the slider
  s.reset({ moisture: 45, clockSec: 9 * 3600 });
  // half start anywhere in the first two hours, half shortly before a power of two (4 s to 70 min)
  const t = i % 2 ? rnd() * 7.2e6 : Math.pow(2, 12 + Math.floor(rnd() * 11)) - rnd() * 3000;
  s.ms = t; s.lastSensorMs = t; s.nextLogMs = t + 1000; s.clockBaseMs = t;
  try {
    s.command('M,ON');
    for (let f = 0; f < 5000 && s.pumpOn(); f++) s.advance((4 + rnd() * 30) * speed);
    if (off === null || Math.abs(off - 3000) > 0.01) wrongLength++;
  } catch (e) { if (e.message !== 'endless loop') throw e; hung++; firstHang ||= `watering ${i}, ${speed.toFixed(1)}x, t = ${s.ms} ms`; }
}
const ok = hung === 0 && wrongLength === 0;
console.log(`${ok ? 'PASS' : 'FAIL'}  ${WATERINGS} waterings at 1x-600x: ${hung} endless loops, ${wrongLength} not 3000 ms${firstHang ? ` (first: ${firstHang})` : ''}`);
process.exit(ok ? 0 : 1);
