// Digital twin: one WebGL renderer shared by the Simulate and Live tabs.
// Driven only by data: pump, moisture_pct, tank fraction, light level, clock.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/RoomEnvironment.js';
import { makeTable, makePot, makePlant, makeProbe, makeTank, makePipe, makeElectronics, makeWiring, SOIL_Y, TANK, POT_S, PROBE, ESP_POS } from './models.js';

const HOME = { pos: new THREE.Vector3(0.12, 0.98, 1.42), target: new THREE.Vector3(0.12, 0.21, -0.02) };
// preset camera views (animated moves; drag-rotate and scroll-zoom stay available)
export const VIEWS = {
  home: HOME,
  tank: { pos: new THREE.Vector3(-0.27, 0.36, 0.52), target: new THREE.Vector3(-0.33, 0.07, 0) },
  pot: { pos: new THREE.Vector3(0.06, 0.6, 0.66), target: new THREE.Vector3(0.0, 0.14, 0) },
  electronics: { pos: new THREE.Vector3(0.46, 0.5, 0.55), target: new THREE.Vector3(0.45, 0.01, -0.03) },
  top: { pos: new THREE.Vector3(0.07, 1.75, 0.32), target: new THREE.Vector3(0.07, 0.0, -0.02) },
};
const DRY = new THREE.Color(0xa88458), WET = new THREE.Color(0x3a2618);
const QUALITY = {
  high: { ratio: Math.min(window.devicePixelRatio || 1, 2), shadows: true },
  medium: { ratio: 1.25, shadows: true },
  low: { ratio: 0.85, shadows: false },
};
const FILL_S = 0.5, DRAIN_S = 0.7, MIN_VISIBLE_S = 1.2;
const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const ease = (k) => 1 - Math.pow(1 - k, 3);

export class Twin {
  constructor() {
    this.state = { pump: 0, moisture: 40, tankFrac: 0.9, light: 0.7, clockSec: 10 * 3600, hasData: false };
    this.quality = 'high'; this.mode = 'auto';
    this.container = null; this.running = false;
    this.listeners = new Set();
    this.vis = { head: 0, tail: 0, stream: 0, wet: 0, hold: 0, lastPump: 0, tank: 0.9, led: 0, glow: 0, low: 0, pulse: 9, dry: 0 };
    this.onScreen = true; this.fpsLast = 0;
  }

  init() {
    if (this.renderer) return;
    const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.0;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.domElement.className = 'twin-canvas';

    const s = this.scene = new THREE.Scene();
    s.background = new THREE.Color(0xe9e2cf);
    s.fog = new THREE.Fog(0xe9e2cf, 3.2, 7);
    const pm = new THREE.PMREMGenerator(r);
    s.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    s.environmentIntensity = 0.55;

    this.camera = new THREE.PerspectiveCamera(34, 1, 0.02, 20);
    this.camera.position.copy(HOME.pos);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.target.copy(HOME.target);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 0.4; this.controls.maxDistance = 3.2;
    this.controls.maxPolarAngle = Math.PI * 0.47;
    this.controls.update();

    this.hemi = new THREE.HemisphereLight(0xfff6e2, 0xb9a98a, 0.9);
    s.add(this.hemi);
    const sun = this.sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 1024);
    Object.assign(sun.shadow.camera, { left: -1.1, right: 1.1, top: 0.8, bottom: -0.8, near: 0.1, far: 6 });
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.02;
    sun.target.position.set(0.05, 0, 0);
    s.add(sun, sun.target);
    this.lamp = new THREE.PointLight(0xffc98a, 0, 3, 1.6);
    this.lamp.position.set(0.3, 1.4, 0.5);
    s.add(this.lamp);
    // soft fill light in front of the cut-away tank so the pump is always readable
    this.pumpLight = new THREE.PointLight(0xffffff, 0.08, 0.35, 2);
    this.pumpLight.position.set(TANK.x + 0.02, 0.09, 0.12);
    s.add(this.pumpLight);

    s.add(makeTable());
    const pot = makePot(); s.add(pot.group); this.soilMat = pot.soilMat;
    const plant = makePlant(); s.add(plant.group); this.leaves = plant.leaves;
    s.add(makeProbe().group);
    const tank = makeTank(); s.add(tank.group); this.setTankLevel = tank.setLevel;
    const pipe = this.pipe = makePipe(); s.add(pipe.group); this.outlet = pipe.outlet;
    const el = makeElectronics(); s.add(el.group); this.mosLedMat = el.mosLedMat; this.espLedMat = el.ledMat;
    s.add(makeWiring());

    // falling stream from the outlet into the soil
    const fall = this.outlet.y - SOIL_Y;
    this.streamTex = pipe.stripes.clone(); this.streamTex.needsUpdate = true; this.streamTex.repeat.set(1, 3); this.streamTex.rotation = Math.PI / 2; this.streamTex.center.set(0.5, 0.5);
    this.streamMat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: this.streamTex, toneMapped: false, transparent: true, opacity: 0.95 });
    this.stream = new THREE.Mesh(new THREE.CylinderGeometry(0.0062, 0.0085, fall, 16, 1, true), this.streamMat);
    this.stream.position.set(this.outlet.x, SOIL_Y + fall / 2, this.outlet.z);
    this.stream.visible = false;
    s.add(this.stream);
    // splash rings + droplets where the stream lands
    this.rings = Array.from({ length: 3 }, (_, i) => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.008, 0.012, 36), new THREE.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
      m.rotation.x = -Math.PI / 2; m.position.set(this.outlet.x, SOIL_Y + 0.0015 + i * 0.0002, this.outlet.z); s.add(m);
      return { m, t: i / 3 };
    });
    this.dropMat = new THREE.MeshBasicMaterial({ color: 0x3aa0f2, toneMapped: false });
    this.splash = new THREE.InstancedMesh(new THREE.SphereGeometry(0.0028, 8, 6), this.dropMat, 16);
    this.splash.frustumCulled = false; s.add(this.splash);
    this.splashState = Array.from({ length: 16 }, () => ({ alive: false, p: new THREE.Vector3(), v: new THREE.Vector3(), life: 0 }));
    this.splashTimer = 0;
    // wet patch on the soil where the water lands
    this.wetMat = new THREE.MeshBasicMaterial({ color: 0x1e120a, transparent: true, opacity: 0, depthWrite: false });
    const wet = new THREE.Mesh(new THREE.CircleGeometry(0.045, 40), this.wetMat);
    wet.rotation.x = -Math.PI / 2; wet.position.set(this.outlet.x + 0.012, SOIL_Y + 0.0008, this.outlet.z);
    s.add(wet);

    // droplets falling inside the stream
    this.drops = new THREE.InstancedMesh(new THREE.SphereGeometry(0.0034, 8, 6), this.dropMat, 10);
    this.drops.frustumCulled = false; s.add(this.drops);
    this.dropT = Array.from({ length: 10 }, (_, i) => ({ t: i / 10, dx: (Math.random() - 0.5) * 0.008, dz: (Math.random() - 0.5) * 0.008 }));
    this.fall = fall;
    // dry soil: fine crack pattern that fades in as the soil dries
    const crackTex = crackTexture();
    this.crackMat = new THREE.MeshBasicMaterial({ map: crackTex, transparent: true, opacity: 0, depthWrite: false });
    const cracks = new THREE.Mesh(new THREE.CircleGeometry(0.168 * POT_S, 48), this.crackMat);
    cracks.rotation.x = -Math.PI / 2; cracks.position.set(0, SOIL_Y + 0.0005, 0); cracks.raycast = () => {};
    s.add(cracks);
    // pump ON glow: soft blue halo around the pump body
    this.glowMat = new THREE.MeshBasicMaterial({ color: 0x6fd2ff, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending });
    this.glow = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.006, 10, 40), this.glowMat);
    this.glow.rotation.x = Math.PI / 2; this.glow.position.set(TANK.x, 0.036, TANK.z); this.glow.raycast = () => {};
    s.add(this.glow);
    // tank low: terracotta warning ring on the table around the tank
    this.lowMat = new THREE.MeshBasicMaterial({ color: 0xe0562f, transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
    const low = new THREE.Mesh(new THREE.RingGeometry(TANK.r0 + 0.008, TANK.r0 + 0.02, 48), this.lowMat);
    low.rotation.x = -Math.PI / 2; low.position.set(TANK.x, 0.0012, TANK.z); low.raycast = () => {};
    s.add(low);
    // reading pulses: a ring on the soil around the probe and one over the ESP32
    const pulseRing = (pos, color) => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.012, 0.016, 36), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }));
      m.rotation.x = -Math.PI / 2; m.position.copy(pos); m.raycast = () => {}; s.add(m); return m;
    };
    this.pulses = [pulseRing(new THREE.Vector3(PROBE.x, SOIL_Y + 0.0012, PROBE.z), 0x8ce99a), pulseRing(new THREE.Vector3(ESP_POS.x, ESP_POS.y + 0.012, ESP_POS.z), 0x8ce99a)];

    this.dummy = new THREE.Object3D();
    this.clock = new THREE.Clock();
    this.fps = { frames: 0, time: 0, low: 0 };
    this.soilColor = DRY.clone();
    this.raycaster = new THREE.Raycaster();
    this.mouse = null; this.pickDue = false;
    this.applyQuality('high');
    this.applyState(true);

    // hover tooltips
    const cv = r.domElement;
    cv.addEventListener('pointermove', (e) => { const b = cv.getBoundingClientRect(); this.mouse = { x: e.clientX - b.left, y: e.clientY - b.top, w: b.width, h: b.height, drag: e.buttons !== 0 }; this.pickDue = true; });
    cv.addEventListener('pointerleave', () => { this.mouse = null; this.hideTip(); });
    this.tip = document.createElement('div');
    this.tip.className = 'twin-tip'; this.tip.setAttribute('role', 'tooltip'); this.tip.hidden = true;

    this.ro = new ResizeObserver(() => this.resize());
    // pause rendering while the 3D view is scrolled out of sight
    this.io = 'IntersectionObserver' in window ? new IntersectionObserver((es) => { for (const e of es) { this.onScreen = e.isIntersecting; this.onScreen ? this.start() : this.stop(); } }) : null;
    document.addEventListener('visibilitychange', () => (document.hidden ? this.stop() : this.start()));
  }

  onInfo(fn) { this.listeners.add(fn); }
  info(msg) { for (const fn of this.listeners) fn(msg); }

  mount(el) {
    this.init();
    if (this.container === el) { this.start(); return; }
    if (this.container) { this.ro.unobserve(this.container); if (this.io) this.io.unobserve(this.container); }
    this.container = el; this.onScreen = true;
    if (this.io) this.io.observe(el);
    el.appendChild(this.renderer.domElement);
    el.appendChild(this.tip);
    this.ro.observe(el);
    this.resize();
    this.start();
  }

  unmount() { this.stop(); this.hideTip(); }

  resize() {
    if (!this.container) return;
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    // keep the whole bench in view on narrower stages
    this.camera.fov = w / h < 1.5 ? 34 * (1.5 / (w / h)) ** 0.8 : 34;
    this.camera.updateProjectionMatrix();
  }

  start() {
    if (this.running || !this.container || document.hidden || !this.onScreen) return;
    this.running = true;
    this.clock.getDelta();
    const loop = () => { if (!this.running) return; this.frame(); this.raf = requestAnimationFrame(loop); };
    this.raf = requestAnimationFrame(loop);
  }

  stop() { this.running = false; cancelAnimationFrame(this.raf); }

  // smooth camera move back to the default framing
  resetView() { this.goTo('home'); }

  // animated move to a preset view (instant under reduced motion)
  goTo(name) {
    const V = VIEWS[name] || HOME;
    if (!this.camera) return;
    this.view = name;
    if (reducedMotion() || !this.running) { this.camera.position.copy(V.pos); this.controls.target.copy(V.target); this.controls.update(); this.tween = null; return; }
    this.tween = { t: 0, dur: 0.8, p0: this.camera.position.clone(), t0: this.controls.target.clone(), to: V };
  }

  // a new reading arrived: short pulse on the probe and the ESP32 (throttled)
  pulse() { if (this.vis.pulse > 0.6) this.vis.pulse = 0; }

  setQualityMode(mode) { this.mode = mode; this.applyQuality(mode === 'auto' ? 'high' : mode); }

  applyQuality(q) {
    this.quality = q;
    const Q = QUALITY[q];
    this.renderer.setPixelRatio(Q.ratio);
    this.renderer.shadowMap.enabled = Q.shadows;
    this.sun.castShadow = Q.shadows;
    this.scene.traverse((o) => { if (o.material) [].concat(o.material).forEach((m) => { m.needsUpdate = true; }); });
    this.resize();
    this.info({ quality: q });
  }

  // data -> visuals (colours and levels ease in frame())
  set(s) {
    if (s.pump && !this.state.pump) this.vis.hold = MIN_VISIBLE_S;   // even a very short (or fast-forwarded) run stays visible
    Object.assign(this.state, s);
    if (this.renderer) this.applyState(false);
  }

  applyState(snap) {
    const st = this.state;
    const m = Math.min(100, Math.max(0, st.moisture)) / 100;
    this.soilTarget = DRY.clone().lerp(WET, Math.pow(m, 0.8));
    this.tankTarget = st.tankFrac;
    if (snap || reducedMotion()) { this.soilColor.copy(this.soilTarget); this.soilMat.color.copy(this.soilColor); this.vis.tank = st.tankFrac; this.setTankLevel(st.tankFrac); }
    // lighting from clock (sun) and LDR light level
    const sec = st.clockSec == null ? 11 * 3600 : st.clockSec;
    const hr = sec / 3600;
    const day = smooth(5.5, 7.5, hr) * (1 - smooth(17.5, 19.5, hr));
    const elev = Math.sin(Math.PI * Math.min(1, Math.max(0, (hr - 6) / 12)));
    const az = (hr - 12) / 12 * Math.PI;
    this.sun.position.set(0.05 + Math.sin(az) * 1.6, 0.45 + elev * 1.8, 1.0 + Math.cos(az) * 0.4);
    const warm = 1 - elev;
    this.sun.color.setRGB(1, 0.93 - warm * 0.18, 0.82 - warm * 0.35);
    const light = Math.min(1, Math.max(0, st.light));
    const level = 0.35 + 0.65 * light;
    this.sun.intensity = (0.25 + 2.3 * day) * level;
    this.hemi.intensity = (0.35 + 0.6 * day) * level + 0.15;
    this.hemi.color.setRGB(0.75 + 0.25 * day, 0.8 + 0.17 * day, 0.92 - 0.05 * day);
    this.lamp.intensity = (1 - day) * 1.6 * (0.4 + 0.6 * light);
    this.scene.environmentIntensity = 0.3 + 0.35 * day;
    const bg = new THREE.Color(0x2f3a44).lerp(new THREE.Color(0xe9e2cf), 0.25 + 0.75 * day * (0.55 + 0.45 * light));
    this.scene.background.copy(bg); this.scene.fog.color.copy(bg);
  }

  frame() {
    const dt = Math.min(0.1, this.clock.getDelta());
    const t = this.clock.elapsedTime;
    const st = this.state, v = this.vis;
    const k = (rate) => 1 - Math.exp(-dt * rate);

    // eased data-driven values
    this.soilColor.lerp(this.soilTarget, k(3)); this.soilMat.color.copy(this.soilColor);
    v.tank += (this.tankTarget - v.tank) * k(4); this.setTankLevel(v.tank);
    v.hold = Math.max(0, v.hold - dt);
    const pumping = !!st.pump || v.hold > 0;
    v.led += ((pumping ? 3 : 0) - v.led) * k(14); this.mosLedMat.emissiveIntensity = v.led;
    v.glow += ((pumping ? 1 : 0) - v.glow) * k(6);
    this.glowMat.opacity = v.glow * (0.55 + 0.25 * Math.sin(t * 6));
    this.glow.visible = v.glow > 0.01;
    this.pumpLight.intensity = 0.08 + v.glow * 0.25;
    const lowNow = st.hasData !== false && st.tankFrac <= 0.2 ? 1 : 0;
    v.low += (lowNow - v.low) * k(3);
    this.lowMat.opacity = v.low * (0.35 + 0.3 * Math.sin(t * 3.2));
    v.dry += (Math.max(0, Math.min(1, (32 - st.moisture) / 22)) - v.dry) * k(2);
    this.crackMat.opacity = 0.75 * v.dry;
    v.pulse += dt;
    const pk = Math.min(1, v.pulse / 0.6);
    for (const p of this.pulses) { p.scale.setScalar(0.6 + pk * 2.2); p.material.opacity = 0.8 * (1 - pk); }
    this.espLedMat.emissiveIntensity = 2 + 5 * Math.max(0, 1 - v.pulse / 0.25);

    // water in the pipe: fills from the pump end, drains out of the outlet after the pump stops
    if (pumping) { if (v.tail > 0) { v.tail = 0; v.head = Math.min(v.head, 0.02); } v.head = Math.min(1, v.head + dt / FILL_S); }
    else if (v.head > 0) { v.tail = Math.min(v.head, v.tail + dt / DRAIN_S); if (v.tail >= v.head - 1e-4) { v.head = 0; v.tail = 0; } }
    const P = this.pipe, perSeg = P.coreRad * 6;
    const s0 = Math.floor(v.tail * P.coreSeg), s1 = Math.floor(v.head * P.coreSeg);
    P.core.geometry.setDrawRange(s0 * perSeg, Math.max(0, s1 - s0) * perSeg);
    P.stripes.offset.x -= dt * 2.4;
    P.tubeMat.opacity = 0.62 - 0.3 * Math.min(1, v.head * 4);   // mostly opaque when empty, clearer while water flows

    // stream into the pot while water reaches the outlet
    const outflow = v.head >= 1 && v.tail < 0.98 ? 1 : 0;
    v.stream += (outflow - v.stream) * k(outflow ? 10 : 7);
    this.stream.visible = v.stream > 0.02;
    this.stream.scale.set(Math.max(0.05, v.stream), 1, Math.max(0.05, v.stream));
    this.streamTex.offset.y -= dt * 3.2;
    this.streamMat.opacity = 0.95 * Math.min(1, v.stream * 1.4);

    // splash rings + droplets
    for (const r of this.rings) {
      r.t += dt / 0.55;
      if (r.t >= 1) r.t -= 1;
      r.m.scale.setScalar(0.6 + r.t * 3.2);
      r.m.material.opacity = v.stream * 0.75 * (1 - r.t);
    }
    this.splashTimer -= dt;
    if (v.stream > 0.5 && this.splashTimer <= 0) {
      this.splashTimer = 0.05;
      const d = this.splashState.find((x) => !x.alive);
      if (d) { const a = Math.random() * Math.PI * 2, sp = 0.12 + Math.random() * 0.12; d.alive = true; d.life = 0; d.p.set(this.outlet.x, SOIL_Y + 0.004, this.outlet.z); d.v.set(Math.cos(a) * sp, 0.35 + Math.random() * 0.25, Math.sin(a) * sp); }
    }
    this.splashState.forEach((d, i) => {
      if (d.alive) { d.life += dt; d.v.y -= 9.8 * dt; d.p.addScaledVector(d.v, dt); if (d.p.y < SOIL_Y + 0.002 || d.life > 0.5) d.alive = false; }
      this.dummy.position.copy(d.p); this.dummy.scale.setScalar(d.alive ? 1 : 0); this.dummy.updateMatrix(); this.splash.setMatrixAt(i, this.dummy.matrix);
    });
    this.splash.instanceMatrix.needsUpdate = true;
    // droplets riding down the stream
    this.dropT.forEach((d, i) => {
      d.t += dt * 2.2; if (d.t >= 1) { d.t -= 1; d.dx = (Math.random() - 0.5) * 0.008; d.dz = (Math.random() - 0.5) * 0.008; }
      const on = v.stream > 0.3;
      this.dummy.position.set(this.outlet.x + d.dx * d.t, this.outlet.y - d.t * d.t * this.fall, this.outlet.z + d.dz * d.t);
      this.dummy.scale.setScalar(on ? 1 : 0); this.dummy.updateMatrix(); this.drops.setMatrixAt(i, this.dummy.matrix);
    });
    this.drops.instanceMatrix.needsUpdate = true;
    // wet patch darkens while water lands, then slowly fades
    v.wet = outflow ? Math.min(1, v.wet + dt * 1.2 * v.stream) : Math.max(0, v.wet - dt * 0.04);
    this.wetMat.opacity = 0.62 * ease(v.wet);

    // leaves: gentle sway, droop a little when the soil is dry
    const droop = Math.max(0, (35 - st.moisture) / 35) * 0.35;
    for (const l of this.leaves) l.leaf.rotation.x = l.baseTilt - droop + Math.sin(t * 0.9 + l.phase) * l.amp;

    // camera tween (reset view)
    if (this.tween) {
      const tw = this.tween; tw.t = Math.min(1, tw.t + dt / tw.dur); const e = ease(tw.t);
      this.camera.position.lerpVectors(tw.p0, tw.to.pos, e); this.controls.target.lerpVectors(tw.t0, tw.to.target, e);
      if (tw.t >= 1) this.tween = null;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    if (this.pickDue) { this.pickDue = false; this.pick(); }
    this.measure(dt);
  }

  // hover tooltip for the part under the pointer
  pick() {
    const m = this.mouse;
    if (!m || m.drag) { this.hideTip(); return; }
    this.raycaster.setFromCamera(new THREE.Vector2((m.x / m.w) * 2 - 1, -(m.y / m.h) * 2 + 1), this.camera);
    const hits = this.raycaster.intersectObjects(this.scene.children, true);
    let lab = null;
    for (const h of hits) { let o = h.object; while (o && !o.userData.label) o = o.parent; if (o) { lab = o.userData.label; break; } }
    if (!lab) { this.hideTip(); return; }
    const tip = this.tip;
    if (tip.dataset.key !== lab.title + lab.text) { tip.innerHTML = `<b>${lab.title}</b><span>${lab.text}</span>`; tip.dataset.key = lab.title + lab.text; }
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    const x = Math.min(m.x + 16, m.w - tw - 8), y = m.y + 18 + th > m.h - 8 ? m.y - th - 12 : m.y + 18;
    tip.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  }
  hideTip() { if (this.tip) this.tip.hidden = true; }

  // auto quality: step down if the frame rate stays low
  measure(dt) {
    const f = this.fps;
    f.frames++; f.time += dt;
    if (f.time < 2) return;
    const fps = f.frames / f.time;
    f.frames = 0; f.time = 0;
    this.fpsLast = fps;
    if (this.mode !== 'auto') return;
    if (fps < 40) {
      f.low++;
      if (f.low >= 2 && this.quality !== 'low') { this.applyQuality(this.quality === 'high' ? 'medium' : 'low'); f.low = 0; }
    } else f.low = 0;
    this.info({ fps: Math.round(fps) });
  }

  snapshot() { return this.renderer ? this.renderer.domElement.toDataURL('image/png') : null; }
}

function crackTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const g = c.getContext('2d');
  let seed = 7; const r = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  g.strokeStyle = 'rgba(70, 45, 25, 0.85)'; g.lineCap = 'round';
  for (let i = 0; i < 34; i++) {
    let x = r() * 512, y = r() * 512, a = r() * Math.PI * 2;
    g.lineWidth = 1 + r() * 2.2; g.beginPath(); g.moveTo(x, y);
    for (let j = 0; j < 7; j++) { a += (r() - 0.5) * 1.2; x += Math.cos(a) * 22; y += Math.sin(a) * 22; g.lineTo(x, y); }
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

function smooth(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }
