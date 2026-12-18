// Procedural models for the digital twin. Neat bench layout on a wooden table (left to right):
//   steel tumbler tank (1 L, cut away so the 12 V pump inside is visible) -> terracotta pot with plant
//   -> electronics (breadboard + ESP32, HW-080 board and LDR module in front, MOSFET module and 12 V adapter behind).
// Wires are real connections only, routed flat along the table with rounded bends:
//   red = 12 V, black = GND, orange = 3V3, green = GPIO4 (soil AO), purple = GPIO15 (LDR AO), yellow = GPIO23 -> TRIG.
// Every part carries userData.label { title, text } for the hover tooltip.
import * as THREE from 'three';

export const POT_S = 0.72;                                     // pot + plant scale
export const SOIL_Y = 0.222 * POT_S;
export const TANK = { x: -0.36, z: 0.0, r0: 0.048, r1: 0.056, h: 0.15 };
export const TABLE = { x0: -0.68, x1: 0.82, z0: -0.36, z1: 0.3, t: 0.035 };
const BB = { x: 0.42, z: 0.0, w: 0.24, d: 0.08, h: 0.012 };   // breadboard
export const ESP_POS = { x: BB.x, y: BB.h + 0.003, z: BB.z };
const R = 0.0024;                                              // jumper wire radius
const COL = { v12: 0xd63a2f, gnd: 0x1d1d1f, v33: 0xf08a24, gpio4: 0x2e9e4f, gpio15: 0x7b4fc4, gpio23: 0xe8c21e, probe: 0x9aa4ad, usb: 0xf2f2ee, mains: 0x3a3d40 };

const V = (x, y, z) => new THREE.Vector3(x, y, z);
const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0, ...o });
const label = (obj, title, text) => { obj.userData.label = { title, text }; return obj; };

function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  t.anisotropy = 4;
  return t;
}
function rand(seed) { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
const shadowAll = (g) => { g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } }); return g; };

// ------------------------------------------------------------------ path helpers
// polyline with rounded corners (fillet radius rad) -> CurvePath usable by TubeGeometry
export function filletPath(pts, rad = 0.012) {
  const path = new THREE.CurvePath();
  let cur = pts[0].clone();
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (i === pts.length - 1) { if (p.distanceTo(cur) > 1e-6) path.add(new THREE.LineCurve3(cur, p.clone())); break; }
    const dIn = p.clone().sub(pts[i - 1]), dOut = pts[i + 1].clone().sub(p);
    const f = Math.min(rad, dIn.length() / 2, dOut.length() / 2);
    const a = p.clone().addScaledVector(dIn.normalize(), -f), b = p.clone().addScaledVector(dOut.normalize(), f);
    if (a.distanceTo(cur) > 1e-6) path.add(new THREE.LineCurve3(cur, a));
    if (f > 1e-6) path.add(new THREE.QuadraticBezierCurve3(a, p.clone(), b));
    cur = b;
  }
  return path;
}
// offset a polyline sideways in the table plane (for cable pairs); vertical segments take the neighbour's normal
function offsetPts(pts, d) {
  const n = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x, dz = pts[i + 1].z - pts[i].z, l = Math.hypot(dx, dz);
    n.push(l > 1e-6 ? new THREE.Vector2(-dz / l, dx / l) : null);
  }
  const prevN = (i) => { for (let k = i - 1; k >= 0; k--) if (n[k]) return n[k]; return null; };
  const nextN = (i) => { for (let k = i; k < n.length; k++) if (n[k]) return n[k]; return null; };
  return pts.map((p, i) => {
    const a = prevN(i) || nextN(i), b = nextN(i) || a;
    const m = new THREE.Vector2(a.x + b.x, a.y + b.y); if (m.lengthSq() < 1e-9) m.set(a.x, a.y);
    m.normalize(); const k = 1 / Math.max(0.5, m.dot(a));
    return V(p.x + m.x * d * k, p.y, p.z + m.y * d * k);
  });
}

// ------------------------------------------------------------------ table
export function makeTable() {
  const g = new THREE.Group();
  const wood = canvasTex(1024, 512, (c, w, h) => {
    c.fillStyle = '#d6b88f'; c.fillRect(0, 0, w, h);
    const r = rand(5);
    for (let i = 0; i < 140; i++) {
      const y = r() * h, a = 0.04 + r() * 0.08;
      c.strokeStyle = r() > 0.5 ? `rgba(140,98,58,${a})` : `rgba(255,236,205,${a})`; c.lineWidth = 1 + r() * 3;
      c.beginPath(); c.moveTo(0, y); for (let x = 0; x <= w; x += 64) c.lineTo(x, y + Math.sin(x / 140 + i) * 4 * r()); c.stroke();
    }
    c.strokeStyle = 'rgba(110,80,50,0.18)'; c.lineWidth = 2; for (let x = 0; x < w; x += w / 4) { c.beginPath(); c.moveTo(x, 0); c.lineTo(x, h); c.stroke(); }
  }, [1, 1]);
  const W = TABLE.x1 - TABLE.x0, D = TABLE.z1 - TABLE.z0;
  const top = new THREE.Mesh(new THREE.BoxGeometry(W, TABLE.t, D), [mat(0xb89468), mat(0xb89468), mat(0xffffff, { map: wood, roughness: 0.62 }), mat(0xa9875c), mat(0xb89468), mat(0xb89468)]);
  top.position.set((TABLE.x0 + TABLE.x1) / 2, -TABLE.t / 2, (TABLE.z0 + TABLE.z1) / 2);
  top.receiveShadow = true; top.castShadow = true;
  g.add(top);
  const legMat = mat(0x8c6a45);
  for (const x of [TABLE.x0 + 0.06, TABLE.x1 - 0.06]) for (const z of [TABLE.z0 + 0.06, TABLE.z1 - 0.06]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.7, 0.05), legMat); leg.position.set(x, -TABLE.t - 0.35, z); leg.castShadow = true; g.add(leg);
  }
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), mat(0xd9d2c1, { roughness: 1 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = -TABLE.t - 0.7; floor.receiveShadow = true;
  g.add(floor);
  return g;
}

// ------------------------------------------------------------------ pot + soil
export function makePot() {
  const g = new THREE.Group();
  const pts = [
    [0.0, 0.0], [0.128, 0.0], [0.132, 0.006], [0.175, 0.2], [0.184, 0.232], [0.206, 0.236], [0.208, 0.262],
    [0.196, 0.266], [0.186, 0.262], [0.178, 0.236], [0.168, 0.2], [0.124, 0.016], [0.0, 0.016],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const tex = canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = '#c66d43'; c.fillRect(0, 0, w, h);
    const r = rand(3);
    for (let i = 0; i < 1800; i++) { c.fillStyle = r() > 0.5 ? `rgba(120,55,30,${r() * 0.08})` : `rgba(240,180,140,${r() * 0.07})`; c.fillRect(r() * w, r() * h, 3, 2); }
  });
  const pot = new THREE.Mesh(new THREE.LatheGeometry(pts, 64), mat(0xffffff, { map: tex, roughness: 0.92, side: THREE.DoubleSide }));
  pot.castShadow = true; pot.receiveShadow = true;
  g.add(label(pot, 'Plant pot', 'Terracotta pot - the HW-080 probe measures this soil'));

  const soilTex = canvasTex(256, 256, (c, w, h) => {
    c.fillStyle = '#ffffff'; c.fillRect(0, 0, w, h);
    const r = rand(11);
    for (let i = 0; i < 5000; i++) { const v = 140 + Math.floor(r() * 115); c.fillStyle = `rgb(${v},${v},${v})`; c.beginPath(); c.arc(r() * w, r() * h, r() * 2.4, 0, 7); c.fill(); }
  });
  const soilMat = mat(0x6b4a30, { map: soilTex, roughness: 1 });
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.17, 0.02, 48), soilMat);
  soil.position.y = 0.222 - 0.01;
  soil.receiveShadow = true;
  g.add(label(soil, 'Soil', 'Colour follows the moisture reading: darker = wetter'));
  g.scale.setScalar(POT_S);
  return { group: g, soilMat };
}

// ------------------------------------------------------------------ plant
function leafGeometry(len, wid) {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.bezierCurveTo(wid * 0.9, len * 0.2, wid * 0.7, len * 0.75, 0, len);
  s.bezierCurveTo(-wid * 0.7, len * 0.75, -wid * 0.9, len * 0.2, 0, 0);
  const geo = new THREE.ShapeGeometry(s, 8);
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i);
    p.setZ(i, -0.35 * (y / len) ** 2 * len + 0.6 * (x / wid) ** 2 * wid * 0.25);
  }
  geo.computeVertexNormals();
  return geo;
}

export function makePlant() {
  const g = new THREE.Group();
  const r = rand(42);
  const stemMat = mat(0x6d5a34, { roughness: 0.9 });
  const leafMats = [0x4f7d36, 0x5e8c3a, 0x6f9a45, 0x7fa650, 0x8fae5a].map((c) => mat(c, { side: THREE.DoubleSide, roughness: 0.65 }));
  const leaves = [];
  // stems kept away from the pipe outlet (-x side) and the probe (front right)
  const stems = [
    [[-0.01, 0, 0.0], [-0.03, 0.22, -0.04], [-0.1, 0.38, -0.1], [-0.2, 0.46, -0.12]],
    [[0.02, 0, 0.0], [0.05, 0.24, -0.03], [0.11, 0.4, -0.07], [0.2, 0.48, -0.06]],
    [[0.0, 0, -0.02], [0.0, 0.26, -0.05], [-0.02, 0.46, -0.08], [-0.04, 0.58, -0.1]],
    [[0.01, 0, 0.02], [0.03, 0.24, 0.03], [0.05, 0.44, 0.05], [0.04, 0.56, 0.08]],
    [[-0.02, 0, 0.01], [-0.05, 0.2, 0.05], [-0.1, 0.34, 0.1], [-0.16, 0.4, 0.14]],
  ];
  for (const s of stems) {
    const curve = new THREE.CatmullRomCurve3(s.map(([x, y, z]) => V(x, 0.222 + y, z)));
    const stem = new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.006, 6, false), stemMat);
    stem.castShadow = true;
    g.add(stem);
    const n = 7 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) {
      const u = 0.35 + (i / n) * 0.67;
      const p = curve.getPointAt(Math.min(u, 1));
      const len = 0.09 + r() * 0.05;
      const leaf = new THREE.Mesh(leafGeometry(len, len * 0.42), leafMats[Math.floor(r() * leafMats.length)]);
      leaf.castShadow = true;
      const pivot = new THREE.Group();
      pivot.position.copy(p);
      pivot.rotation.y = r() * Math.PI * 2;
      const baseTilt = -0.55 - r() * 0.5;
      leaf.rotation.x = baseTilt;
      pivot.add(leaf);
      g.add(pivot);
      leaves.push({ leaf, baseTilt, phase: r() * 6.28, amp: 0.03 + r() * 0.03 });
    }
  }
  g.scale.setScalar(POT_S);
  return { group: label(g, 'Plant', 'Leaves droop a little when the soil is dry'), leaves };
}

// ------------------------------------------------------------------ HW-080 probe in the soil
export const PROBE = V(0.064, SOIL_Y, 0.064);
export function makeProbe() {
  const g = new THREE.Group();
  const nickel = mat(0xd4d2c8, { metalness: 0.85, roughness: 0.28 });
  const pcb = mat(0x1f4fa0, { roughness: 0.55 });
  for (const dx of [-0.008, 0.008]) {
    const prong = new THREE.Mesh(new THREE.BoxGeometry(0.0055, 0.07, 0.002), nickel);
    prong.position.set(dx, 0.005, 0); g.add(prong);
  }
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.022, 0.0025), pcb); head.position.y = 0.05; g.add(head);
  const pins = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.006, 0.006), mat(0x111111)); pins.position.set(0, 0.063, 0); g.add(pins);
  g.position.copy(PROBE).add(V(0, -0.012, 0));
  g.rotation.y = -Math.PI / 4;
  shadowAll(g);
  return { group: label(g, 'Soil probe (HW-080 fork)', 'Resistive fork in the soil: wet soil = lower resistance = lower ADC value') };
}

// ------------------------------------------------------------------ tank (cut-away steel tumbler) + pump
export function makeTank() {
  const g = new THREE.Group();
  const { r0, r1, h } = TANK;
  const cut = 1.0;   // front window (radians) so the pump is visible
  const steel = new THREE.MeshStandardMaterial({ color: 0xdfe2e2, metalness: 0.95, roughness: 0.25, side: THREE.DoubleSide });
  const prof = [V(0, 0), V(r0, 0), V(r0 + 0.002, 0.004), V(r1, h), V(r1 + 0.002, h + 0.003), V(r1 - 0.002, h + 0.003), V(r1 - 0.004, h), V(r0 - 0.003, 0.006), V(0, 0.006)].map((p) => new THREE.Vector2(p.x, p.y));
  const body = new THREE.Mesh(new THREE.LatheGeometry(prof, 56, cut / 2, Math.PI * 2 - cut), steel);
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(r0, r0, 0.006, 40), steel); base.position.y = 0.003; g.add(base);
  // cut edges, dark so the cut-away reads clearly
  const edgeMat = mat(0x6f7476, { metalness: 0.6, roughness: 0.4 });
  for (const a of [cut / 2, -cut / 2]) {
    const e = new THREE.Mesh(new THREE.BoxGeometry(0.004, h, 0.003), edgeMat);
    const rm = (r0 + r1) / 2;
    e.position.set(Math.sin(a) * rm, h / 2 + 0.003, Math.cos(a) * rm); e.rotation.y = a; e.rotation.x = 0; g.add(e);
  }
  // water column (height follows the tank estimate)
  const waterMat = new THREE.MeshStandardMaterial({ color: 0x3fa2e8, roughness: 0.05, metalness: 0, transparent: true, opacity: 0.36, depthWrite: false });
  const water = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 48, 1, true), waterMat);
  const surfMat = new THREE.MeshStandardMaterial({ color: 0x7cc3f0, roughness: 0.05, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide });
  const surf = new THREE.Mesh(new THREE.CircleGeometry(1, 48), surfMat); surf.rotation.x = -Math.PI / 2;
  water.renderOrder = 3; surf.renderOrder = 3;
  g.add(water, surf);
  label(body, 'Water tank', 'Steel tumbler, 1 L - level shown is the firmware estimate (flow x time)');
  water.raycast = () => {}; surf.raycast = () => {};   // see-through water never hides the pump from the hover tooltip

  // submersible 12 V pump: solid, well lit, centred on the bottom
  const pump = new THREE.Group();
  const body1 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.042, 28), mat(0x2c3238, { roughness: 0.42, metalness: 0.25 }));
  body1.position.y = 0.027; pump.add(body1);
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0225, 0.0225, 0.007, 28), mat(0xe07b24, { roughness: 0.5 }));
  band.position.y = 0.03; pump.add(band);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.022, 0.008, 28), mat(0x4a525a, { roughness: 0.4, metalness: 0.3 }));
  cap.position.y = 0.052; pump.add(cap);
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0065, 0.018, 14), mat(0x4a525a, { roughness: 0.4 }));
  nozzle.position.y = 0.064; pump.add(nozzle);
  const grille = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.003, 8, 28), mat(0x1a1d20)); grille.rotation.x = Math.PI / 2; grille.position.y = 0.009; pump.add(grille);
  pump.position.y = 0.006;
  shadowAll(pump);
  g.add(label(pump, '12 V pump', 'Submersible pump inside the tank - switched by the MOSFET module (GPIO23 HIGH = ON)'));

  g.position.set(TANK.x, 0, TANK.z);
  const setLevel = (frac) => {
    frac = Math.min(1, Math.max(0.02, frac));
    const hh = 0.006 + frac * (h - 0.02);
    const rr = r0 - 0.004 + (r1 - r0) * (hh / h);
    water.scale.set(rr, hh, rr); water.position.y = 0.006 + hh / 2;
    surf.scale.set(rr, rr, 1); surf.position.y = 0.006 + hh;
  };
  setLevel(0.9);
  return { group: g, setLevel, pumpTop: V(TANK.x, 0.08, TANK.z) };
}

// ------------------------------------------------------------------ delivery pipe: pump -> over the tank rim -> into the pot
export function makePipe() {
  const tx = TANK.x;
  const pts = [V(tx, 0.08, 0), V(tx, 0.17, 0), V(tx + 0.03, 0.2, 0), V(tx + 0.085, 0.205, 0), V(-0.2, 0.245, 0), V(-0.12, 0.26, 0), V(-0.08, 0.245, 0), V(-0.072, 0.225, 0)];
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.35);
  const g = new THREE.Group();
  const tubeMat = new THREE.MeshStandardMaterial({ color: 0x8fc0d6, roughness: 0.2, metalness: 0, transparent: true, opacity: 0.62, depthWrite: false });
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 240, 0.0095, 16, false), tubeMat);
  tube.renderOrder = 4;
  const outline = new THREE.Mesh(new THREE.TubeGeometry(curve, 240, 0.0112, 16, false), new THREE.MeshBasicMaterial({ color: 0x2f5b70, side: THREE.BackSide }));
  outline.renderOrder = 1;
  // bright water core, revealed from the pump end while the pump runs
  const stripes = canvasTex(256, 16, (c, w, h) => {
    c.fillStyle = '#1a86ee'; c.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 32) { const gr = c.createLinearGradient(x, 0, x + 32, 0); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.5, 'rgba(120,200,255,0.6)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); c.fillStyle = gr; c.fillRect(x, 0, 32, h); }
  }, [14, 1]);
  const coreSeg = 240, coreRad = 8;
  const coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: stripes, toneMapped: false });
  const core = new THREE.Mesh(new THREE.TubeGeometry(curve, coreSeg, 0.0068, coreRad, false), coreMat);
  core.renderOrder = 2;
  core.geometry.setDrawRange(0, 0);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.0095, 0.0022, 8, 20), mat(0x2f5b70));
  const end = curve.getPointAt(1), endT = curve.getTangentAt(1);
  rim.position.copy(end); rim.lookAt(end.clone().add(endT));
  g.add(outline, core, tube, rim);
  for (const m of [tube, outline, core, rim]) label(m, 'Delivery pipe', 'From the pump, over the tank rim, into the pot - water shows only while the pump runs');
  return { group: g, curve, outlet: end, core, coreSeg, coreRad, stripes, tubeMat };
}

// ------------------------------------------------------------------ electronics
function pcbBox(w, d, color, h = 0.003) { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, { roughness: 0.5 })); m.position.y = 0.002 + h / 2; return m; }
function header(n, pitch, axis = 'z') {   // row of right-angle header pins
  const g = new THREE.Group();
  const blk = new THREE.Mesh(new THREE.BoxGeometry(axis === 'z' ? 0.004 : n * pitch, 0.004, axis === 'z' ? n * pitch : 0.004), mat(0x151515)); g.add(blk);
  for (let i = 0; i < n; i++) { const p = new THREE.Mesh(new THREE.BoxGeometry(axis === 'z' ? 0.008 : 0.0012, 0.0012, axis === 'z' ? 0.0012 : 0.008), mat(0xd8b74a, { metalness: 0.8, roughness: 0.3 })); const o = (i - (n - 1) / 2) * pitch; if (axis === 'z') p.position.set(0.004, 0, o); else p.position.set(o, 0, 0.004); g.add(p); }
  return g;
}

export function makeElectronics() {
  const g = new THREE.Group();
  // breadboard with red (+) / blue (-) rails along both long edges
  const holes = canvasTex(768, 256, (c, w, h) => {
    c.fillStyle = '#f4f3ec'; c.fillRect(0, 0, w, h);
    const zpx = (z) => (z + BB.d / 2) / BB.d * h;            // z (front = +) to pixel row (front at bottom)
    c.fillStyle = '#dcdad0'; c.fillRect(0, zpx(-0.004), w, zpx(0.004) - zpx(-0.004));
    const line = (z, col) => { c.strokeStyle = col; c.lineWidth = 3; c.beginPath(); c.moveTo(10, zpx(z)); c.lineTo(w - 10, zpx(z)); c.stroke(); };
    line(0.0255, '#d0473c'); line(0.0385, '#3b6fb3'); line(-0.0255, '#d0473c'); line(-0.0385, '#3b6fb3');
    c.fillStyle = '#6a6862';
    for (let x = 12; x < w - 8; x += 11) {
      for (const z of [0.029, 0.035, -0.029, -0.035]) c.fillRect(x, zpx(z) - 2, 4, 4);
      for (let z = 0.008; z <= 0.022; z += 0.0035) { c.fillRect(x, zpx(z) - 2, 4, 4); c.fillRect(x, zpx(-z) - 2, 4, 4); }
    }
  });
  const bbTopMat = mat(0xffffff, { map: holes, roughness: 0.7 });
  const bb = new THREE.Mesh(new THREE.BoxGeometry(BB.w, BB.h, BB.d), [mat(0xeeeee6), mat(0xeeeee6), bbTopMat, mat(0xeeeee6), mat(0xeeeee6), mat(0xeeeee6)]);
  bb.position.set(BB.x, BB.h / 2, BB.z);
  bb.castShadow = true; bb.receiveShadow = true;
  g.add(label(bb, 'Breadboard', 'Front rails: red = 3V3, blue = GND - shared by the ESP32, HW-080 board and LDR module'));

  // ESP32 DevKit V1 straddling the centre gap; USB to the laptop on the right
  const esp = new THREE.Group();
  esp.add(pcbBox(0.064, 0.028, 0x1d2427, 0.003));
  const shield = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.004, 0.017), mat(0xc4c8c9, { metalness: 0.9, roughness: 0.3 })); shield.position.set(-0.016, 0.0065, 0); esp.add(shield);
  const ant = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.0012, 0.017), mat(0x2a3035)); ant.position.set(-0.03, 0.0052, 0); esp.add(ant);
  const usb = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.004, 0.009), mat(0xc0c4c5, { metalness: 0.9, roughness: 0.3 })); usb.position.set(0.03, 0.0065, 0); esp.add(usb);
  const chip = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.0015, 0.005), mat(0x111111)); chip.position.set(0.012, 0.0052, 0); esp.add(chip);
  const ledMat = new THREE.MeshStandardMaterial({ color: 0xff3b2f, emissive: 0xff2a1a, emissiveIntensity: 2.0 });
  const led = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.002, 0.002), ledMat); led.position.set(0.022, 0.0055, 0.009); esp.add(led);
  for (const z of [-0.0115, 0.0115]) { const pins = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.006, 0.0025), mat(0x111111)); pins.position.set(0, -0.001, z); esp.add(pins); }
  esp.position.set(BB.x, BB.h + 0.003, BB.z);
  g.add(label(shadowAll(esp), 'ESP32 DevKit V1', 'Runs the control logic. GPIO4 = soil AO, GPIO15 = LDR AO, GPIO23 = MOSFET TRIG; USB to the laptop'));

  // HW-080 comparator board (front left of the breadboard)
  const hw = new THREE.Group();
  hw.add(pcbBox(0.032, 0.03, 0x1f4fa0));
  const pot = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.007, 0.008), mat(0x2f6fd0)); pot.position.set(-0.004, 0.0085, -0.006); hw.add(pot);
  const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.0025, 0.0025, 0.0015, 12), mat(0xd8d8d0, { metalness: 0.8 })); screw.position.set(-0.004, 0.0125, -0.006); hw.add(screw);
  const ic = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.002, 0.005), mat(0x111111)); ic.position.set(0.004, 0.006, 0.006); hw.add(ic);
  const h1 = header(3, 0.008); h1.position.set(0.016, 0.007, 0); hw.add(h1);
  const h2 = header(2, 0.008); h2.position.set(-0.02, 0.007, 0); h2.rotation.y = Math.PI; hw.add(h2);
  hw.position.set(0.255, 0, 0.118);
  g.add(label(shadowAll(hw), 'HW-080 board', 'Comparator board for the soil probe: VCC = 3V3, GND, AO -> GPIO4 (ADC2)'));

  // LDR module (front right)
  const ldr = new THREE.Group();
  ldr.add(pcbBox(0.034, 0.03, 0x1f4fa0));
  const cell = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.003, 20), mat(0xc58a3a, { roughness: 0.4 })); cell.position.set(0.008, 0.008, 0); ldr.add(cell);
  const track = new THREE.Mesh(new THREE.TorusGeometry(0.0028, 0.0006, 6, 16), mat(0x7a3d14)); track.rotation.x = Math.PI / 2; track.position.set(0.008, 0.0097, 0); ldr.add(track);
  const h3 = header(3, 0.008); h3.position.set(-0.021, 0.007, 0); h3.rotation.y = Math.PI; ldr.add(h3);
  ldr.position.set(0.62, 0, 0.118);
  g.add(label(shadowAll(ldr), 'LDR module', 'Light sensor: VCC = 3V3, GND, AO -> GPIO15 (ADC2) - logged only'));

  // dual-MOSFET trigger module (behind the breadboard)
  const mos = new THREE.Group();
  mos.add(pcbBox(0.07, 0.032, 0x1c5fae));
  for (const x of [0.0, 0.014]) { const fet = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.003, 0.008), mat(0x151515)); fet.position.set(x, 0.0065, -0.004); mos.add(fet); }
  const term = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.011, 0.032), mat(0x2f8a4e, { roughness: 0.6 })); term.position.set(-0.029, 0.01, 0); mos.add(term);
  for (const z of [-0.012, -0.004, 0.004, 0.012]) { const s = new THREE.Mesh(new THREE.CylinderGeometry(0.0022, 0.0022, 0.002, 10), mat(0xcfcfc8, { metalness: 0.85, roughness: 0.3 })); s.position.set(-0.029, 0.0165, z); mos.add(s); }
  const h4 = header(2, 0.008); h4.position.set(0.035, 0.007, 0); mos.add(h4);
  const mosLedMat = new THREE.MeshStandardMaterial({ color: 0x1d3b22, emissive: 0x2cff6a, emissiveIntensity: 0 });
  const mled = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.002, 0.003), mosLedMat); mled.position.set(0.022, 0.0055, 0.01); mos.add(mled);
  mos.position.set(0.42, 0, -0.135);
  g.add(label(shadowAll(mos), 'Dual-MOSFET module', 'TRIG <- GPIO23 (HIGH = pump ON), GND <- ESP32 GND, VIN <- 12 V adapter, OUT -> pump'));

  // 12 V adapter (behind, right)
  const ad = new THREE.Group();
  const brick = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.045, 0.055), mat(0x2b2d30, { roughness: 0.55 })); brick.position.y = 0.0225; ad.add(brick);
  const lbl = new THREE.Mesh(new THREE.PlaneGeometry(0.04, 0.02), mat(0xdedad0)); lbl.rotation.x = -Math.PI / 2; lbl.position.set(0.004, 0.0455, 0); ad.add(lbl);
  const plug = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.012, 12), mat(0x18191b)); plug.rotation.z = Math.PI / 2; plug.position.set(-0.043, 0.012, 0); ad.add(plug);
  ad.position.set(0.635, 0, -0.22);
  g.add(label(shadowAll(ad), '12 V adapter', 'Powers the pump only, through the MOSFET module (VIN+ / VIN-)'));

  return { group: g, mosLedMat, ledMat };
}

// ------------------------------------------------------------------ wiring (real connections only)
const tbl = (x, z) => V(x, R, z);
const bbTop = BB.h;
const onBB = (x, z) => V(x, bbTop + R, z);
const hole = (x, z) => V(x, bbTop + 0.0005, z);
const FRONT = BB.z + BB.d / 2 + 0.006, BACK = BB.z - BB.d / 2 - 0.006;
// pin positions (breadboard holes next to the ESP32 pins and on the rails)
const P = { gpio4: [0.405, 0.018], gpio15: [0.418, 0.018], v33esp: [0.432, 0.018], gndesp: [0.444, 0.018], railV: 0.029, railG: 0.035, gpio23: [0.427, -0.018], gndBack: [0.435, -0.018] };

export function makeWiring() {
  const g = new THREE.Group();
  const add = (pts, color, title, text, r = R, rad = 0.01) => {
    const path = filletPath(pts, rad);
    const len = path.getLength();
    const m = new THREE.Mesh(new THREE.TubeGeometry(path, Math.max(20, Math.round(len * 450)), r, 7, false), mat(color, { roughness: 0.45 }));
    m.castShadow = true; g.add(label(m, title, text)); return m;
  };
  const pair = (pts, d, colors, titles, texts, r = R) => colors.forEach((c, i) => add(offsetPts(pts, i === 0 ? d : -d), c, titles[i], texts[i], r));
  const fromPin = (x, z, dir) => [V(x, 0.007, z), V(x + dir * 0.01, R, z)];
  const climbFront = (x) => [tbl(x, FRONT), onBB(x, FRONT), onBB(x, BB.z + BB.d / 2 - 0.003)];
  const down = (x, z) => [onBB(x, z + 0.004 * Math.sign(z || 1)), hole(x, z)];

  // HW-080 board -> rails + GPIO4 (pins at x 0.275, z 0.110 / 0.118 / 0.126)
  add([...fromPin(0.275, 0.11, 1), tbl(0.316, 0.11), ...climbFront(0.316), ...down(0.316, P.railV)], COL.v33, '3V3 (orange)', 'HW-080 VCC <- breadboard 3V3 rail (from the ESP32 3V3 pin)');
  add([...fromPin(0.275, 0.118, 1), tbl(0.328, 0.118), ...climbFront(0.328), ...down(0.328, P.railG)], COL.gnd, 'GND (black)', 'HW-080 GND <- breadboard GND rail');
  add([...fromPin(0.275, 0.126, 1), tbl(P.gpio4[0], 0.126), ...climbFront(P.gpio4[0]), ...down(...P.gpio4)], COL.gpio4, 'Soil signal (green)', 'HW-080 AO -> ESP32 GPIO4 (ADC2)');
  // LDR module -> rails + GPIO15 (pins at x 0.595)
  add([...fromPin(0.595, 0.11, -1), tbl(0.53, 0.11), ...climbFront(0.53), ...down(0.53, P.railV)], COL.v33, '3V3 (orange)', 'LDR module VCC <- 3V3 rail');
  add([...fromPin(0.595, 0.118, -1), tbl(0.518, 0.118), ...climbFront(0.518), ...down(0.518, P.railG)], COL.gnd, 'GND (black)', 'LDR module GND <- GND rail');
  add([...fromPin(0.595, 0.126, -1), tbl(P.gpio15[0], 0.126), ...climbFront(P.gpio15[0]), ...down(...P.gpio15)], COL.gpio15, 'Light signal (purple)', 'LDR module AO -> ESP32 GPIO15 (ADC2)');
  // ESP32 3V3 / GND pins -> front rails (short jumpers on the board)
  add([hole(P.v33esp[0], P.v33esp[1]), onBB(P.v33esp[0], P.v33esp[1] + 0.003), onBB(P.v33esp[0], P.railV - 0.003), hole(P.v33esp[0], P.railV)], COL.v33, '3V3 (orange)', 'ESP32 3V3 pin -> 3V3 rail', R, 0.003);
  add([hole(P.gndesp[0], P.gndesp[1]), onBB(P.gndesp[0], P.gndesp[1] + 0.003), onBB(P.gndesp[0], P.railG - 0.003), hole(P.gndesp[0], P.railG)], COL.gnd, 'GND (black)', 'ESP32 GND pin -> GND rail', R, 0.003);

  // soil probe (fork in the pot) -> HW-080 board: two-core lead over the pot rim, down the outside, along the table
  const pt = PROBE.clone().add(V(0, 0.05, 0));
  const probePath = [pt, V(0.075, SOIL_Y + 0.075, 0.075), V(0.122, SOIL_Y + 0.08, 0.122), V(0.132, 0.12, 0.132), V(0.132, R, 0.132), V(0.15, R, 0.118), V(0.229, R, 0.118), V(0.233, 0.007, 0.118)];
  pair(probePath, 0.004, [COL.probe, 0x5d6870], ['Probe lead', 'Probe lead'], ['Soil probe -> HW-080 board', 'Soil probe -> HW-080 board'], 0.0022);

  // GPIO23 + GND -> MOSFET TRIG / GND (from the back of the breadboard)
  const trig = [V(0.459, 0.007, -0.135), V(0.47, R, -0.135), V(0.48, R, -0.135), tbl(0.48, BACK), onBB(0.48, BACK), onBB(0.48, -0.026), onBB(0.431, -0.026), hole(0.431, -0.018)];
  pair(trig, 0.004, [COL.gnd, COL.gpio23], ['GND (black)', 'Pump signal (yellow)'], ['ESP32 GND -> MOSFET module GND', 'ESP32 GPIO23 -> MOSFET module TRIG/PWM (HIGH = pump ON)']);

  // 12 V adapter -> MOSFET VIN+ / VIN- (terminal block on the left end, rear two screws)
  const vin = [V(0.391, 0.014, -0.143), V(0.375, R, -0.143), tbl(0.35, -0.143), tbl(0.35, -0.22), tbl(0.592, -0.22)];
  pair(vin, 0.0035, [COL.v12, COL.gnd], ['12 V (red)', 'GND (black)'], ['12 V adapter + -> MOSFET VIN+', '12 V adapter - -> MOSFET VIN-'], 0.0028);
  // adapter mains lead off the back-right edge of the table
  add([V(0.673, 0.02, -0.22), tbl(0.7, -0.22), tbl(TABLE.x1 - 0.01, -0.22), V(TABLE.x1 + 0.006, -0.01, -0.22), V(TABLE.x1 + 0.006, -0.25, -0.22)], COL.mains, 'Mains lead', '12 V adapter to the wall socket', 0.0035);

  // MOSFET OUT+ / OUT- -> pump: behind the pot, up the back of the tank, over the rim, down to the pump
  const tx = TANK.x, wr = (y) => TANK.r0 + (TANK.r1 - TANK.r0) * (y / TANK.h) + 0.0045;
  const out = [V(0.391, 0.014, -0.127), V(0.375, R, -0.127), tbl(0.3, -0.127), tbl(0.3, -0.3), tbl(tx, -0.3), tbl(tx, -wr(0)), V(tx, 0.05, -wr(0.05)), V(tx, TANK.h, -wr(TANK.h)), V(tx, TANK.h + 0.014, -wr(TANK.h) + 0.004), V(tx, TANK.h + 0.008, -TANK.r1 + 0.008), V(tx, 0.11, -TANK.r0 + 0.006), V(tx, 0.062, -0.02)];
  pair(out, 0.003, [COL.v12, COL.gnd], ['Pump +12 V (red)', 'Pump - (black)'], ['MOSFET OUT+ -> pump +', 'MOSFET OUT- -> pump -'], 0.0026);

  // USB cable: ESP32 -> laptop (off the right edge)
  add([V(BB.x + 0.034, bbTop + 0.0095, 0), V(BB.x + 0.05, bbTop + 0.005, 0), V(BB.x + BB.w / 2 + 0.006, bbTop + 0.005, 0), V(BB.x + BB.w / 2 + 0.008, 0.004, 0), tbl(TABLE.x1 - 0.01, 0), V(TABLE.x1 + 0.006, -0.01, 0), V(TABLE.x1 + 0.006, -0.25, 0)], COL.usb, 'USB cable', 'ESP32 <-> laptop: power, clock (T,HH:MM:SS) and the CSV log', 0.0034);
  return g;
}
