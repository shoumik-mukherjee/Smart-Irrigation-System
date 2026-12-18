// HOW IT WORKS tab: block diagram, wiring, state diagram, hysteresis, 12-2 pm block.
import { FW, PINS } from '../firmware.js';

// arrow heads sized in user units; refX = 10 puts the tip exactly on the end of the path (a box edge)
const marker = (id, color, size = 10) => `<marker id="${id}" viewBox="0 0 10 10" refX="10" refY="5" markerUnits="userSpaceOnUse" markerWidth="${size}" markerHeight="${size}" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>`;
const SH = 4;   // offset of the sage sheet behind each box (arrows start/end outside it)

const box = (x, y, w, h, title, sub, fill) => `
  <g>
    <rect x="${x + SH}" y="${y + SH}" width="${w}" height="${h}" rx="14" fill="var(--sage-300)"/>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${fill}" stroke="rgba(52,76,58,.18)"/>
    <text x="${x + w / 2}" y="${y + h / 2 - 3}" text-anchor="middle" font-family="Fraunces, serif" font-weight="600" font-size="17" fill="var(--sage-900)">${title}</text>
    <text x="${x + w / 2}" y="${y + h / 2 + 17}" text-anchor="middle" font-size="12.5" fill="var(--ink-2)">${sub}</text>
  </g>`;


// ------------------------------------------------------------------ animated flowchart (real firmware order)
// controlStep(): manual override -> (soak wait) -> tank reserve -> 12:00-14:00 window -> moisture < ON -> pump
const FC_COL = { data: 'var(--teal)', ctrl: 'var(--sage-700)', water: 'var(--water)', loop: '#8f9a8b', yes: 'var(--leaf)', no: 'var(--terracotta)' };
const C5 = [120, 350, 580, 810, 1040], NW = 180;
const ROW = { w: 100, a: 230, b: 390, c: 520 };
const FC_NODES = {
  read: ['proc', 0, 'a', 68, 'Read sensors', 'soil GPIO4 + LDR GPIO15', '#fbf8f0', 'Every second: 20-sample average of the soil probe (AO -> GPIO4). The LDR (GPIO15) is only logged.'],
  esp: ['proc', 1, 'a', 68, 'ESP32 decides', 'one CSV line per second', '#f3e6c8', 'controlStep() runs the checks below in this order.'],
  manual: ['dec', 2, 'a', 68, 'Manual command?', 'M,ON or M,OFF sent', '#eef2e6', 'A serial command overrides the automatic rules.'],
  tank: ['dec', 3, 'a', 68, 'Tank above 10 %?', 'reserve check', '#eef2e6', 'Estimated tank level (flow x time) must stay above the 10 % reserve.'],
  block: ['dec', 4, 'a', 68, '12:00-14:00?', 'no-watering window', '#eef2e6', 'No automatic watering in the midday window (laptop clock).'],
  hold: ['wait', 2, 'w', 58, 'Hold pump OFF', 'M,OFF until A is sent', '#f3eddf', 'M,OFF keeps the pump off until AUTO (A).'],
  tanklow: ['wait', 3, 'w', 58, 'TANK_LOW', 'refill, then send R', '#f1dccd', 'Watering stops until the tank is refilled and R is sent.'],
  blocked: ['wait', 4, 'w', 58, 'BLOCKED_TIME', 'wait until 14:00', '#f3e6c8', 'The board waits; a running automatic watering is stopped too.'],
  moist: ['dec', 4, 'b', 68, `Soil below ${FW.on} %?`, 'moisture reading', '#eef2e6', `Pump starts only below ${FW.on} % (hysteresis: stops above ${FW.off} %).`],
  mos: ['proc', 3, 'b', 68, 'MOSFET ON', 'GPIO23 HIGH', '#fbf8f0', 'GPIO23 HIGH switches the dual-MOSFET module, which connects the 12 V adapter to the pump.'],
  pump: ['proc', 2, 'b', 68, 'Pump waters', '12 V pump, into the pot', '#d6eaf5', 'Water goes from the tank through the pipe into the pot.'],
  stop: ['proc', 1, 'b', 68, 'Stop the pump', `&gt; ${FW.off} % or ${FW.maxPumpMs / 1000} s limit`, '#fbf8f0', `Stops above ${FW.off} %, at the ${FW.maxPumpMs / 1000} s test limit, at the reserve or at 12:00.`],
  soak: ['proc', 0, 'b', 68, `Soak ${FW.soakS} s`, 'water spreads in the soil', '#e6ebe0', `SOAKING: wait ${FW.soakS} s so the probe sees the water before the next decision.`],
  idle: ['wait', 4, 'c', 58, 'IDLE', 'soil moist enough', '#fbf8f0', 'Nothing to do this second.'],
};
// id: [type, path, label, label x, label y, anchor]
const FC_EDGES = {
  e_read: ['data', 'M210,230 H260'],
  e_esp: ['ctrl', 'M440,230 H490'],
  e_m_no: ['no', 'M670,230 H720', 'NO', 695, 219],
  e_t_yes: ['yes', 'M900,230 H950', 'YES', 925, 219],
  e_m_off: ['yes', 'M580,196 V129', 'YES - M,OFF', 592, 167, 'start'],
  e_t_no: ['no', 'M810,196 V129', 'NO', 822, 167, 'start'],
  e_b_yes: ['yes', 'M1040,196 V129', 'YES', 1052, 167, 'start'],
  e_b_no: ['no', 'M1040,264 V356', 'NO', 1052, 314, 'start'],
  e_m_on: ['yes', 'M580,264 V300 H790 Q810,300 810,320 V356', 'YES - M,ON: one watering, still limited', 594, 292, 'start'],
  e_s_yes: ['yes', 'M950,390 H900', 'YES', 925, 379],
  e_s_no: ['no', 'M1040,424 V491', 'NO', 1052, 461, 'start'],
  e_mos: ['ctrl', 'M720,390 H670'],
  e_pump: ['water', 'M490,390 H440'],
  e_stop: ['ctrl', 'M260,390 H210'],
  e_soak: ['loop', 'M120,356 V264', 'read again', 108, 314, 'end'],
  e_bus: ['loop', 'M1040,71 V22 H120 V196', 'wait, then read again next second', 350, 15],
  e_bus_t: ['loop', 'M810,71 V22'],
  e_bus_h: ['loop', 'M580,71 V22'],
  e_idle: ['loop', 'M1040,549 V572 H14 V230 H30', 'nothing to do - read again next second', 580, 565],
};
// which nodes / edges the current reading activates
function fcPath(r) {
  const P = { nodes: ['read', 'esp'], edges: ['e_read', 'e_esp'], active: null, text: '' };
  if (!r) return { nodes: [], edges: [], active: null, text: 'No data yet. Run the simulator, connect the board or replay a log.' };
  const add = (n, e) => { P.nodes.push(...n); P.edges.push(...e); };
  const m = `${r.moisture_pct.toFixed(1)} %`;
  if (r.mode === 'MANUAL_OFF') { add(['manual', 'hold'], ['e_m_off', 'e_bus_h', 'e_bus']); P.active = 'hold'; P.text = `M,OFF: the pump is held OFF until A is sent (soil ${m}).`; }
  else if (r.pump === 1 && r.mode === 'MANUAL_ON') { add(['manual', 'mos', 'pump'], ['e_m_on', 'e_mos', 'e_pump']); P.active = 'pump'; P.text = `M,ON: one manual watering - GPIO23 HIGH, pump ON (soil ${m}).`; }
  else if (r.pump === 1) { add(['manual', 'tank', 'block', 'moist', 'mos', 'pump'], ['e_m_no', 'e_t_yes', 'e_b_no', 'e_s_yes', 'e_mos', 'e_pump']); P.active = 'pump'; P.text = `Soil was below ${FW.on} % - GPIO23 HIGH, the MOSFET switches the pump ON (now ${m}).`; }
  else if (r.state === 'SOAKING') { add(['stop', 'soak'], ['e_stop', 'e_soak']); P.active = 'soak'; P.text = `Pump stopped - soaking ${FW.soakS} s before the next check (soil ${m}).`; }
  else if (r.state === 'TANK_LOW') { add(['manual', 'tank', 'tanklow'], ['e_m_no', 'e_t_no', 'e_bus_t', 'e_bus']); P.active = 'tanklow'; P.text = 'Tank at the 10 % reserve - no watering until refilled and R is sent.'; }
  else if (r.state === 'BLOCKED_TIME') { add(['manual', 'tank', 'block', 'blocked'], ['e_m_no', 'e_t_yes', 'e_b_yes', 'e_bus']); P.active = 'blocked'; P.text = `12:00-14:00 window - automatic watering paused (clock ${r.clock}).`; }
  else { add(['manual', 'tank', 'block', 'moist', 'idle'], ['e_m_no', 'e_t_yes', 'e_b_no', 'e_s_no', 'e_idle']); P.active = 'idle'; P.text = `Soil ${m} is not below ${FW.on} % - nothing to do, read again next second.`; }
  return P;
}

function flowchart() {
  const shape = (t, x0, y0, w, h, extra) => {
    if (t === 'dec') { const x1 = x0 + w, y1 = y0 + h, cy = y0 + h / 2, k = 18; return `<polygon points="${x0 + k},${y0} ${x1 - k},${y0} ${x1},${cy} ${x1 - k},${y1} ${x0 + k},${y1} ${x0},${cy}" ${extra}/>`; }
    return `<rect x="${x0}" y="${y0}" width="${w}" height="${h}" rx="${t === 'wait' ? h / 2 : 16}" ${extra}/>`;
  };
  const nodes = Object.entries(FC_NODES).map(([id, [t, c, row, h, title, sub, fill, tip]]) => {
    const cx = C5[c], cy = ROW[row], x0 = cx - NW / 2, y0 = cy - h / 2;
    return `<g class="fc-node ${t}" data-node="${id}" tabindex="0"><title>${tip}</title>
      ${shape(t, x0 - 3, y0 - 3, NW + 6, h + 6, 'class="halo" fill="none" stroke="var(--leaf-light)" stroke-width="4"')}
      ${shape(t, x0 + 3, y0 + 4, NW, h, 'fill="var(--sage-200)"')}
      ${shape(t, x0, y0, NW, h, `class="face" fill="${fill}" stroke="rgba(52,76,58,.22)" stroke-width="1.2"`)}
      <text x="${cx}" y="${cy - 2}" text-anchor="middle" font-family="Fraunces, serif" font-weight="600" font-size="${t === 'dec' ? 14.5 : 15}" fill="var(--sage-900)">${title}</text>
      <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="11" fill="var(--ink-2)">${sub}</text></g>`;
  }).join('');
  const marks = Object.entries(FC_COL).map(([k, c]) => marker(`fc-${k}`, c, 9)).join('');
  const edges = Object.entries(FC_EDGES).map(([id, [type, d, lab, lx, ly, anchor]]) => {
    const col = FC_COL[type], kind = type === 'yes' || type === 'no' ? 'ctrl' : type;
    const end = /^e_bus_/.test(id) ? '' : `marker-end="url(#fc-${type})"`;
    const w = type === 'water' ? 4.5 : 3;
    const pill = lab ? (lab === 'YES' || lab === 'NO'
      ? `<rect class="fc-tag" x="${lx - 15}" y="${ly - 10}" width="30" height="14" rx="7" fill="${col}"/><text x="${lx}" y="${ly + 1}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#fff">${lab}</text>`
      : `<text x="${lx}" y="${ly}" text-anchor="${anchor || 'middle'}" font-size="11" font-weight="600" fill="${type === 'loop' ? 'var(--muted)' : type === 'yes' ? '#476c2a' : 'var(--ink-2)'}">${lab}</text>`) : '';
    return `<g class="fc-edge ${kind} ${type === 'no' ? 'no' : ''}" data-edge="${id}">
      <path id="fcp-${id}" class="base" d="${d}" stroke="${col}" stroke-width="${w}" ${end}/>
      <path class="flow" d="${d}" stroke="rgba(255,255,255,.9)" stroke-width="${w - 1.4}"/>
      <circle class="pt" r="${type === 'water' ? 3.6 : 3}" fill="${type === 'water' ? '#bfe6ff' : '#fff'}" stroke="${col}" stroke-width="1.2"><animateMotion dur="${type === 'loop' ? 2.6 : 1.3}s" repeatCount="indefinite"><mpath href="#fcp-${id}"/></animateMotion></circle>
      ${pill}</g>`;
  }).join('');
  return `<svg class="diagram fc" viewBox="0 0 1160 590" role="img" aria-label="Animated flowchart of the firmware control loop">
    <defs>${marks}</defs>${edges}${nodes}</svg>`;
}
const legendLine = (col, dash, w = 3) => `<svg width="34" height="10" aria-hidden="true"><path d="M2,5 H32" stroke="${col}" stroke-width="${w}" ${dash ? `stroke-dasharray="${dash}"` : ''}/></svg>`;

function blockDiagram() {
  const W = 1100, H = 400, bw = 180, bh = 80, r1 = 70, r2 = 270, cx = [40, 330, 620, 880];
  const R = (i) => cx[i] + bw + SH;            // right edge incl. sheet
  const ym = r1 + bh / 2;                      // row-1 arrow height
  return `<svg class="diagram" viewBox="0 44 ${W} ${H - 46}" role="img" aria-label="Feedback loop block diagram">
    <defs>${marker('ah', 'var(--sage-700)')}${marker('ahw', 'var(--water)', 12)}${marker('ahg', '#8f9a8b')}${marker('aht', 'var(--terracotta)')}${marker('ahs', 'var(--slate)')}</defs>
    ${box(cx[0], r1, bw, bh, 'Soil sensor', 'HW-080 resistive probe', '#fbf8f0')}
    ${box(cx[1], r1, bw, bh, 'ESP32', 'DevKit V1 - control logic', '#f3e6c8')}
    ${box(cx[2], r1, bw, bh, 'MOSFET module', 'dual-MOSFET trigger', '#fbf8f0')}
    ${box(cx[3], r1, bw, bh, '12 V pump', 'in the water tank', '#e3eef5')}
    ${box(cx[3], r2, bw, bh, 'Plant pot', 'soil gets wetter', '#f1dccd')}
    ${box(cx[1], r2, bw, bh, 'Laptop (USB)', 'clock, log, dashboard', '#e6ebe0')}
    ${box(cx[0], r2, bw, bh, 'LDR module', 'light - logged only', '#fbf8f0')}
    <path class="flow-line" d="M${R(0)},${ym} L${cx[1]},${ym}" stroke="var(--sage-700)" stroke-width="3" fill="none" marker-end="url(#ah)"/>
    <text x="${(R(0) + cx[1]) / 2}" y="${ym - 12}" text-anchor="middle" font-size="12" fill="var(--ink-2)">AO -> GPIO4</text>
    <path class="flow-line" d="M${R(1)},${ym} L${cx[2]},${ym}" stroke="var(--sage-700)" stroke-width="3" fill="none" marker-end="url(#ah)"/>
    <text x="${(R(1) + cx[2]) / 2}" y="${ym - 12}" text-anchor="middle" font-size="12" fill="var(--ink-2)">GPIO23 -> TRIG</text>
    <path class="flow-line" d="M${R(2)},${ym} L${cx[3]},${ym}" stroke="var(--sage-700)" stroke-width="3" fill="none" marker-end="url(#ah)"/>
    <text x="${(R(2) + cx[3]) / 2}" y="${ym - 12}" text-anchor="middle" font-size="12" fill="var(--ink-2)">12 V</text>
    <path class="flow-line" d="M${cx[3] + bw / 2},${r1 + bh + SH} L${cx[3] + bw / 2},${r2}" stroke="var(--water)" stroke-width="4" fill="none" marker-end="url(#ahw)"/>
    <text x="${cx[3] + bw / 2 - 14}" y="${(r1 + bh + r2) / 2 + 8}" text-anchor="end" font-size="12" fill="var(--water-d)">water through the tube</text>
    <path class="flow-line" d="M${cx[3]},${r2 + bh / 2} L640,${r2 + bh / 2} L640,384 L16,384 L16,${ym} L${cx[0]},${ym}" stroke="var(--terracotta)" stroke-width="3" fill="none" marker-end="url(#aht)" opacity=".9"/>
    <text x="330" y="374" text-anchor="middle" font-size="12.5" font-weight="600" fill="var(--terracotta-d)">feedback: the probe measures the wetter soil</text>
    <path class="flow-line" d="M${cx[0] + bw / 2},${r2} L${cx[0] + bw / 2},214 L380,214 L380,${r1 + bh + SH}" stroke="#8f9a8b" stroke-width="2.5" fill="none" stroke-dasharray="5 6" marker-end="url(#ahg)"/>
    <text x="${(cx[0] + bw / 2 + 380) / 2}" y="204" text-anchor="middle" font-size="12" fill="var(--muted)">AO -> GPIO15</text>
    <path d="M470,${r2} L470,${r1 + bh + SH}" stroke="var(--slate)" stroke-width="2.5" fill="none" marker-end="url(#ahs)" marker-start="url(#ahs)"/>
    <text x="482" y="${(r1 + bh + r2) / 2 + 8}" font-size="12" fill="var(--ink-2)">USB serial 115200</text>
  </svg>`;
}

function stateDiagram() {
  const PH = 44;
  const n = (x, y, label, fill, w = 150) => `<g><rect x="${x - w / 2 + 3}" y="${y - PH / 2 + 4}" width="${w}" height="${PH}" rx="22" fill="var(--sage-300)"/><rect x="${x - w / 2}" y="${y - PH / 2}" width="${w}" height="${PH}" rx="22" fill="${fill}" stroke="rgba(52,76,58,.2)"/><text x="${x}" y="${y + 5}" text-anchor="middle" font-weight="700" font-size="13" letter-spacing=".04em" fill="var(--sage-900)">${label}</text></g>`;
  const a = (d, color = 'var(--sage-700)') => `<path d="${d}" stroke="${color}" stroke-width="2" fill="none" marker-end="url(#sa)"/>`;
  const t = (x, y, label, anchor = 'middle', fill = 'var(--ink-2)') => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="11.5" fill="${fill}">${label}</text>`;
  // IDLE (130,90)  WATERING (500,90)  SOAKING (500,260)  BLOCKED_TIME (130,260, w170)  TANK_LOW (320,370)
  return `<svg class="diagram" viewBox="0 0 640 432" role="img" aria-label="State diagram">
    <defs>${marker('sa', 'var(--sage-700)', 9)}</defs>
    ${n(130, 90, 'IDLE', '#fbf8f0')}
    ${n(500, 90, 'WATERING', '#d6eaf5')}
    ${n(500, 260, 'SOAKING', '#e6ebe0')}
    ${n(130, 260, 'BLOCKED_TIME', '#f3e6c8', 170)}
    ${n(320, 370, 'TANK_LOW', '#f1dccd')}
    ${a('M209,90 L425,90')}${t(317, 80, `moisture &lt; ${FW.on} %`)}
    ${a('M500,116 L500,238')}${t(512, 166, `&gt; ${FW.off} %, ${FW.maxPumpMs / 1000} s limit,`, 'start')}${t(512, 182, '12:00, or reserve', 'start')}
    ${a('M425,252 L196,112')}${t(330, 154, `after ${FW.soakS} s`, 'start')}
    ${a('M105,116 L105,238')}${t(95, 181, '12:00', 'end')}
    ${a('M155,238 L155,116')}${t(165, 181, '14:00', 'start')}
    ${a('M470,286 L384,350')}${t(440, 336, 'tank &lt;= 10 %', 'start')}
    ${a('M245,370 L28,370 L28,90 L55,90')}${t(140, 362, 'R (refill)')}
    ${t(320, 420, 'M,ON = one manual watering (any time, still limited) - M,OFF = hold off until A', 'middle', 'var(--muted)')}
  </svg>`;
}

function hysteresis() {
  const X = (m) => 70 + m * 5.2, Y = (on) => (on ? 70 : 230);
  return `<svg class="diagram" viewBox="0 0 620 320" role="img" aria-label="Hysteresis graph">
    <defs>${marker('ha', 'var(--terracotta)')}${marker('hb', 'var(--sage-700)')}</defs>
    <rect x="${X(FW.on)}" y="44" width="${X(FW.off) - X(FW.on)}" height="216" fill="rgba(217,178,95,.18)"/>
    <text x="${(X(FW.on) + X(FW.off)) / 2}" y="32" text-anchor="middle" font-size="12" font-weight="600" fill="#7a5d1e">no change zone (${FW.on}-${FW.off} %)</text>
    <line x1="70" y1="260" x2="600" y2="260" stroke="var(--ink-2)"/><line x1="70" y1="260" x2="70" y2="44" stroke="var(--ink-2)"/>
    ${[0, 20, 40, 60, 80, 100].map((m) => `<text x="${X(m)}" y="280" text-anchor="middle" font-size="12" fill="var(--muted)">${m}</text>`).join('')}
    <text x="335" y="306" text-anchor="middle" font-size="12.5" fill="var(--ink-2)">soil moisture (%)</text>
    <text x="58" y="${Y(1) + 4}" text-anchor="end" font-size="12" font-weight="700" fill="var(--water-d)">ON</text>
    <text x="58" y="${Y(0) + 4}" text-anchor="end" font-size="12" font-weight="700" fill="var(--muted)">OFF</text>
    <path d="M${X(0)},${Y(1)} L${X(FW.off)},${Y(1)} L${X(FW.off)},${Y(0)}" stroke="var(--sage-700)" stroke-width="3" fill="none" marker-end="url(#hb)"/>
    <text x="${X(FW.off) + 10}" y="154" font-size="12" fill="var(--sage-800)">stops above ${FW.off} %</text>
    <path d="M${X(100)},${Y(0)} L${X(FW.on)},${Y(0)} L${X(FW.on)},${Y(1)}" stroke="var(--terracotta)" stroke-width="3" fill="none" marker-end="url(#ha)"/>
    <text x="${X(FW.on) - 10}" y="154" text-anchor="end" font-size="12" fill="var(--terracotta-d)">starts below ${FW.on} %</text>
    <text x="${X(78)}" y="${Y(0) - 10}" text-anchor="middle" font-size="11.5" fill="var(--muted)">drying</text>
    <text x="${X(14)}" y="${Y(1) - 10}" text-anchor="middle" font-size="11.5" fill="var(--muted)">watering</text>
  </svg>`;
}

function dayTimeline() {
  const X = (h) => 40 + h * 22.5;
  return `<svg class="diagram" viewBox="0 0 620 150" role="img" aria-label="24 hour timeline">
    <rect x="${X(0)}" y="50" width="${X(24) - X(0)}" height="34" rx="8" fill="#e6ebe0"/>
    <rect x="${X(6)}" y="50" width="${X(18) - X(6)}" height="34" fill="#f3ecd2"/>
    <rect x="${X(12)}" y="44" width="${X(14) - X(12)}" height="46" rx="6" fill="var(--ochre)"/>
    <text x="${(X(12) + X(14)) / 2}" y="71" text-anchor="middle" font-size="10.5" font-weight="700" fill="#fff">BLOCK</text>
    ${Array.from({ length: 13 }, (_, i) => i * 2).map((h) => `<line x1="${X(h)}" y1="86" x2="${X(h)}" y2="92" stroke="var(--muted)"/><text x="${X(h)}" y="106" text-anchor="middle" font-size="11.5" fill="var(--muted)">${String(h).padStart(2, '0')}:00</text>`).join('')}
    <text x="${(X(12) + X(14)) / 2}" y="34" text-anchor="middle" font-size="12" fill="#7a5d1e">12:00 - 14:00: auto watering stops (a running one too)</text>
    <text x="310" y="132" text-anchor="middle" font-size="12" fill="var(--ink-2)">Automatic watering allowed outside the block. Manual M,ON still works inside it.</text>
  </svg>`;
}

export function initHow(app) {
  const el = document.getElementById('howBody');
  el.innerHTML = `
  <div class="how-grid">
    <section class="paper how-card wide" id="howFlow">
      <h3>${app.icon('git-branch', 18)}Control loop - what the firmware does every second <span class="fc-src" id="fcSrc"><span class="source-badge small sim">SIMULATION</span></span></h3>
      <p class="fc-now" id="fcNow">--</p>
      <div class="fc-wrap">${flowchart()}</div>
      <div class="fc-legend">
        <span>${legendLine(FC_COL.data)}sensor data</span><span>${legendLine(FC_COL.ctrl)}control signal</span><span>${legendLine(FC_COL.water, '', 4.5)}water flow</span>
        <span>${legendLine(FC_COL.yes)}YES branch</span><span>${legendLine(FC_COL.no, '6 5')}NO branch</span><span>${legendLine(FC_COL.loop)}back to the next reading</span>
        <span>The highlighted path follows the active source right now; hover a box for details.</span>
      </div>
    </section>
    <section class="paper how-card wide" id="howBlock">
      <h3>${app.icon('workflow', 18)}Block diagram - a closed feedback loop</h3>
      <p>The probe measures the soil, the ESP32 decides, the MOSFET module switches the 12 V pump, the water goes into the pot and the probe measures the result. The LDR is only logged. The laptop sets the clock and receives one CSV line per second. There is no Wi-Fi (GPIO4 and GPIO15 are ADC2 pins).</p>
      ${blockDiagram()}
    </section>
    <section class="paper how-card">
      <h3>${app.icon('cable', 18)}Wiring (from the firmware)</h3>
      <table class="wiring"><thead><tr><th>Pin</th><th></th><th>Connected to</th><th>Notes</th></tr></thead><tbody>
        ${PINS.map((p) => `<tr><td>${p.pin}</td><td><span class="pin-dir ${p.dir}">${p.dir.toUpperCase()}</span></td><td>${p.part} <small>${p.signal}</small></td><td><small>${p.note}</small></td></tr>`).join('')}
      </tbody></table>
      <p class="hint">Soil calibration: raw ${FW.soilRawDry} in air = 0 %, raw about ${FW.soilRawWet} in water = 100 %. GPIO23 is written LOW before it becomes an output, so the pump is OFF at boot.</p>
    </section>
    <section class="paper how-card">
      <h3>${app.icon('list-tree', 18)}Control logic - states</h3>
      ${stateDiagram()}
    </section>
    <section class="paper how-card" id="howHyst">
      <h3>${app.icon('activity', 18)}Why ON at ${FW.on} % and OFF at ${FW.off} %</h3>
      <p>Two thresholds (hysteresis) stop the pump from switching on and off around one value. Between ${FW.on} and ${FW.off} % nothing changes. Each watering is also limited to ${FW.maxPumpMs / 1000} s (test mode) and followed by a ${FW.soakS} s soak, so the probe sees the water before the next decision.</p>
      ${hysteresis()}
    </section>
    <section class="paper how-card">
      <h3>${app.icon('ban', 18)}No automatic watering 12:00-14:00</h3>
      <p>Watering in the midday heat wastes water to evaporation. The clock comes from the laptop (T,HH:MM:SS); until it is set the block is ignored.</p>
      ${dayTimeline()}
      <div class="callout">${app.icon('droplets', 20)}<span><b>Water volume is estimated, not measured.</b> There is no flow sensor: volume = measured flow rate (${FW.flowMlS.toFixed(2)} mL/s, from a timed cup test) x pump ON time. One ${FW.maxPumpMs / 1000} s watering is about ${(FW.flowMlS * FW.maxPumpMs / 1000).toFixed(0)} mL.</span></div>
    </section>
  </div>`;

  // ---- keep the flowchart in step with the active source
  const svg = el.querySelector('svg.fc');
  const nodeEls = Object.fromEntries([...svg.querySelectorAll('[data-node]')].map((n) => [n.dataset.node, n]));
  const edgeEls = Object.fromEntries([...svg.querySelectorAll('[data-edge]')].map((n) => [n.dataset.edge, n]));
  const reduce = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let lastKey = '', lastSrc = '';
  function pickSource() {
    const L = app.liveChannel;
    if (L.latest && (app.serial.connected || app.replay.playing || (L.kind === 'replay' && L.rows.length))) return { ch: L, kind: L.kind === 'replay' ? 'replay' : 'live' };
    return { ch: app.simChannel, kind: 'sim' };
  }
  function sync() {
    if (app.activeTab !== 'how') return;
    if (reduce()) svg.pauseAnimations(); else svg.unpauseAnimations();
    const { ch, kind } = pickSource();
    const r = ch.latest, P = fcPath(r);
    if (kind !== lastSrc) {
      lastSrc = kind;
      const lab = { sim: ['sim', 'SIMULATION'], live: ['live', 'LIVE'], replay: ['replay', 'REPLAY'] }[kind];
      document.getElementById('fcSrc').innerHTML = `following <span class="source-badge small ${lab[0]}">${lab[1]}</span>`;
    }
    const now = document.getElementById('fcNow');
    const txt = r ? `Now (${r.clock !== 'unset' ? r.clock : 't = ' + r.time_s + ' s'}): ${P.text}` : P.text;
    if (now.textContent !== txt) now.innerHTML = txt.replace(/^(Now \([^)]*\):)/, '<b>$1</b>');
    const key = P.nodes.join() + '|' + P.active;
    if (key === lastKey) return;
    lastKey = key;
    for (const [id, n] of Object.entries(nodeEls)) {
      const lit = P.nodes.includes(id);
      n.classList.toggle('lit', lit); n.classList.toggle('active', id === P.active); n.classList.toggle('dim', !!r && !lit);
    }
    for (const [id, e] of Object.entries(edgeEls)) { const on = P.edges.includes(id); e.classList.toggle('on', on); e.classList.toggle('off', !!r && !on); }
    // decisions "evaluate" one after another along the active path
    if (!reduce()) P.nodes.filter((id) => FC_NODES[id][0] === 'dec').forEach((id, i) => {
      const n = nodeEls[id]; n.classList.remove('eval'); void n.getBoundingClientRect(); n.style.animationDelay = `${i * 110}ms`; n.classList.add('eval');
      setTimeout(() => n.classList.remove('eval'), 700 + i * 110);
    });
  }
  setInterval(sync, 250);
  return { show() { lastKey = ''; lastSrc = ''; sync(); }, fcPath };
}
