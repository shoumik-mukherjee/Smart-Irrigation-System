// Checks that the simulator follows the firmware rules.   node tests/sim.test.mjs
import assert from 'node:assert/strict';
import { Simulator } from '../js/sources/simulator.js';
import { parseRow } from '../js/csv.js';
import { HEADER, FW, clockToSec } from '../js/firmware.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`PASS  ${name}`); }
  catch (e) { console.log(`FAIL  ${name}\n      ${e.message}`); process.exitCode = 1; }
}

// Run a simulator and record every line with the sim time and clock when it was printed
function harness(cfg = {}, reset = {}) {
  let log = [];
  let sim = null;
  sim = new Simulator(cfg, (line) => log.push({ line, ms: sim ? sim.ms : 0, clock: sim ? sim.clockSec() : 0 }));
  log = [];
  sim.reset({ ...reset });
  return { sim, get log() { return log; }, ons: () => log.filter((l) => l.line.startsWith('# PUMP ON')), offs: () => log.filter((l) => l.line.startsWith('# PUMP OFF')) };
}
const onPct = (l) => +/moisture ([\d.]+)%/.exec(l.line)[1];
const offMs = (l) => +/after (\d+) ms/.exec(l.line)[1];
const offReason = (l) => /^# PUMP OFF \((.*)\) after/.exec(l.line)[1];
const inBlock = (sec) => sec >= FW.blockStart && sec < FW.blockEnd;

test('CSV header and every data line match the firmware format', () => {
  const h = harness({}, { clockSec: 8 * 3600, moisture: 35 });
  h.sim.advance(6 * 3600 * 1000);
  const lines = h.log.map((l) => l.line);
  assert.ok(lines.includes(HEADER));
  const data = lines.filter((l) => !l.startsWith('#') && l !== HEADER);
  assert.ok(data.length > 20000);
  for (const l of data) assert.ok(parseRow(l), `unparsable: ${l}`);
  assert.ok(lines.filter((l) => !l.startsWith('#')).every((l) => l === HEADER || l.split(',').length === 11));
});

test('48 h run: auto watering starts only below 30 % and never between 12:00 and 14:00', () => {
  const h = harness({}, { clockSec: 6 * 3600, moisture: 45 });
  h.sim.advance(48 * 3600 * 1000);
  const autos = h.ons().filter((l) => l.line.includes('(auto)'));
  assert.ok(autos.length > 20, `only ${autos.length} auto waterings`);
  for (const l of autos) {
    assert.ok(onPct(l) < 30.05, `started at ${onPct(l)} %`);   // firmware prints %.1f: 29.97 shows as 30.0
    assert.ok(!inBlock(l.clock), `started at clock ${l.clock}`);
  }
  console.log(`      ${autos.length} automatic waterings in 48 h`);
});

test('each watering stops at 3000 ms (per-watering limit) or above 50 %, and is never longer', () => {
  const h = harness({}, { clockSec: 6 * 3600, moisture: 25 });
  h.sim.advance(24 * 3600 * 1000);
  const offs = h.offs();
  assert.ok(offs.length > 5);
  for (const l of offs) {
    assert.ok(offMs(l) <= 3000, l.line);
    const r = offReason(l);
    if (r === 'per-watering limit') assert.equal(offMs(l), 3000);
    else assert.ok(['moisture > 50%', '12:00-14:00 no-watering window', 'tank reserve reached'].includes(r), r);
  }
});

test('with a long max pump time the pump stops as soon as moisture > 50 %', () => {
  const h = harness({ maxPumpMs: 120000, capFrac: 1 }, { clockSec: 8 * 3600, moisture: 20 });
  h.sim.advance(10 * 60 * 1000);
  const off = h.offs()[0];
  assert.equal(offReason(off), 'moisture > 50%');
  const row = h.log.find((l) => l.ms > off.ms && !l.line.startsWith('#'));
  assert.ok(parseRow(row.line).moisture_pct > 50);
});

test('60 s soak after every watering before the next check', () => {
  const h = harness({ pctPerMl: 0.01 }, { clockSec: 6 * 3600, moisture: 5 });   // stays dry: waters again after every soak
  h.sim.advance(2 * 3600 * 1000);
  const ons = h.ons(), offs = h.offs();
  assert.ok(ons.length > 10);
  for (let i = 1; i < ons.length; i++) {
    const prevOff = offs.filter((o) => o.ms <= ons[i].ms).pop();
    const gap = ons[i].ms - prevOff.ms;
    assert.ok(gap >= 60000 && gap <= 60050, `gap ${gap} ms`);
  }
  const rows = h.log.filter((l) => !l.line.startsWith('#') && l.line !== HEADER).map((l) => parseRow(l.line));
  assert.ok(rows.some((r) => r.state === 'SOAKING'));
});

test('a watering running at 12:00:00 is stopped by the no-watering window', () => {
  const h = harness({}, { clockSec: clockToSec('11:59:58'), moisture: 10 });
  h.sim.advance(5000);
  const off = h.offs()[0];
  assert.equal(offReason(off), '12:00-14:00 no-watering window');
  assert.equal(off.clock, clockToSec('12:00:00'));
  h.sim.advance(2 * 3600 * 1000);                                 // to 14:00
  const autos = h.ons().filter((l) => l.line.includes('(auto)'));
  assert.ok(autos.slice(1).every((l) => !inBlock(l.clock)));
  const rows = h.log.filter((l) => !l.line.startsWith('#') && l.line !== HEADER).map((l) => parseRow(l.line));
  assert.ok(rows.some((r) => r.state === 'BLOCKED_TIME'));
  assert.ok(autos.length >= 2 && autos[1].clock >= clockToSec('14:00:00'), 'watering resumes after 14:00');
});

test('manual M,ON works inside 12:00-14:00 and is limited to 3000 ms, then AUTO + soak', () => {
  const h = harness({}, { clockSec: clockToSec('12:30:00'), moisture: 60 });
  h.sim.advance(2000);
  h.sim.command('M,ON');
  h.sim.advance(5000);
  assert.ok(h.log.some((l) => l.line.startsWith('# OK manual ON')));
  const off = h.offs()[0];
  assert.equal(offMs(off), 3000);
  assert.equal(h.sim.mode, 'AUTO');
  assert.equal(h.sim.state, 'SOAKING');
});

test('M,OFF holds the pump off (even when dry) until A', () => {
  const h = harness({}, { clockSec: 8 * 3600, moisture: 10 });
  h.sim.command('M,OFF');
  h.sim.advance(10 * 60 * 1000);
  assert.equal(h.ons().length, 0);
  h.sim.command('A');
  h.sim.advance(2000);
  assert.equal(h.ons().length, 1);
});

test('tank reserve: run stops at 10 % of tank, then TANK_LOW and no watering until R', () => {
  const h = harness({ tankMl: 1000 }, { clockSec: 6 * 3600, moisture: 2 });
  h.sim.tankLeft = 110;                                           // 10 mL above the 100 mL reserve
  h.sim.advance(10000);
  const off = h.offs()[0];
  assert.equal(offReason(off), 'tank reserve reached');
  assert.ok(h.sim.tankLeft <= 100 && h.sim.tankLeft > 99);
  h.sim.advance(5 * 60 * 1000);
  assert.equal(h.ons().length, 1);
  assert.equal(h.sim.state, 'TANK_LOW');
  h.sim.command('M,ON');
  assert.ok(h.log.some((l) => l.line === '# ERR tank at reserve - refill and send R first'));
  h.sim.command('R');
  h.sim.advance(3000);
  assert.equal(h.ons().length, 2);
});

test('per-watering cap: run time = min(MAX_PUMP_MS, 10 % of tank / flow)', () => {
  const h = harness({ tankMl: 200, flowMlS: 9 }, { clockSec: 8 * 3600, moisture: 10 });
  h.sim.advance(5000);
  assert.ok(h.ons()[0].line.endsWith('limit 2222 ms'), h.ons()[0].line);
  assert.equal(offMs(h.offs()[0]), 2222);
});

test('commands give the firmware replies (T, K, F/Q, S with limits, unknown)', () => {
  const h = harness({}, { clockSec: 8 * 3600, moisture: 70 });
  h.sim.command('T,11:59:30'); h.sim.command('K,500'); h.sim.command('F,3');
  h.sim.advance(4000); h.sim.command('Q,27'); h.sim.command('S'); h.sim.command('X');
  const L = h.log.map((l) => l.line);
  assert.ok(L.includes('# OK clock set to 11:59:30'));
  assert.ok(L.some((l) => l.startsWith('# OK tank size = 500 mL')));
  assert.ok(L.includes('# PUMP OFF (F test done) after 3000 ms'));
  assert.ok(L.some((l) => l.startsWith('# OK flow = 9.00 mL/s (27.0 mL in 3000 ms)')));
  assert.ok(L.some((l) => /^# STATUS .* on=30 off=50 max_pump_ms=3000 soak_s=60$/.test(l)));
  assert.ok(L.some((l) => l.startsWith("# ERR unknown command 'X'")));
});

console.log(`\n${passed} tests passed${process.exitCode ? ', SOME FAILED' : ''}`);
