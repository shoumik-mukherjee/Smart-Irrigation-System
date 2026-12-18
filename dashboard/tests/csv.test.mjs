// node tests/csv.test.mjs - parses the real test_log.csv and checks the summary against
// the numbers that come straight from the firmware lines in that file.
import { readFileSync } from 'node:fs';
import { parseLog, summarize, pumpPeriods } from '../js/csv.js';
const text = readFileSync(new URL('../assets/logs/test_log.csv', import.meta.url), 'utf8');
const log = parseLog(text), s = summarize(log.rows, log.hashes);
const offMs = log.hashes.map((h) => /^# PUMP OFF .* after (\d+) ms/.exec(h.line)).filter(Boolean).map((m) => +m[1]);
let fail = 0;
const ok = (name, cond, d) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${name} - ${d}`); if (!cond) fail++; };
ok('rows parsed, # lines skipped', log.rows.length > 200 && log.rows.every((r) => Number.isFinite(r.moisture_pct)), `${log.rows.length} rows, ${log.hashes.length} # lines`);
ok('waterings = OFF->ON transitions in the pump column', s.waterings === pumpPeriods(log.rows).length, `${s.waterings}`);
ok('pump ON time = sum of firmware "PUMP OFF ... after N ms"', Math.abs(s.onTimeS - offMs.reduce((a, b) => a + b, 0) / 1000) < 1e-9, `${s.onTimeS} s from [${offMs.join(', ')}] ms`);
ok('moisture min/max match the column', s.moistMin === Math.min(...log.rows.map((r) => r.moisture_pct)) && s.moistMax === Math.max(...log.rows.map((r) => r.moisture_pct)), `${s.moistMin} / ${s.moistMax} %`);
console.log(`water estimate ${s.water} mL (${s.waterMethod})`);
process.exit(fail ? 1 : 0);
