// Layout check run inside the page for the visible tab: overlapping text boxes, text clipped by an
// overflow:hidden box or the window edge, and text crossed by SVG strokes (arrows, lines, paths).
export const LAYOUT_JS = `(() => {
  const issues = [];
  const shown = (el) => { for (let e = el; e && e !== document.documentElement; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity < 0.05) return false; } return true; };
  const name = (el) => (el.id ? '#' + el.id : el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : ''));
  const boxes = [];
  const pres = document.querySelector('.present:not([hidden])');
  const roots = pres ? [pres] : [document.querySelector('.app-head'), document.querySelector('.tab:not([hidden])')];
  const seenSvgText = new Set();
  for (const root of roots) {
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const txt = n.textContent.trim(); if (!txt) continue;
      const el = n.parentElement; if (!el || el.closest('.twin-tip,script,style,option') || !shown(el)) continue;
      const svgText = el.closest('text');
      if (svgText) { if (seenSvgText.has(svgText)) continue; seenSvgText.add(svgText); const b = svgText.getBoundingClientRect(); if (b.width > 1) boxes.push({ el: svgText, b, txt: svgText.textContent.trim().slice(0, 28), svg: svgText.ownerSVGElement }); continue; }
      const r = document.createRange(); r.selectNodeContents(n);
      for (const b of r.getClientRects()) if (b.width > 1 && b.height > 1) boxes.push({ el, node: n, b, txt: txt.slice(0, 28) });
    }
  }
  // 1. overlapping text (different elements); boxes shrunk to ignore line-height leading
  const sh = (b, sx, sy) => ({ l: b.left + sx, r: b.right - sx, t: b.top + sy, btm: b.bottom - sy });
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const A = boxes[i], B = boxes[j];
    if (A.el === B.el || A.el.contains(B.el) || B.el.contains(A.el)) continue;
    const a = sh(A.b, 1, A.svg ? 1 : 3), b = sh(B.b, 1, B.svg ? 1 : 3);
    if (Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.btm, b.btm) - Math.max(a.t, b.t) > 1) issues.push('overlap: "' + A.txt + '" / "' + B.txt + '"');
  }
  // 2. clipped text: by an overflow-hidden ancestor (incl. ellipsis) or by the window edge
  for (const B of boxes) {
    if (B.b.right > innerWidth + 1 || B.b.left < -1) { issues.push('off-screen: "' + B.txt + '"'); continue; }
    if (B.svg) { const s = B.svg.getBoundingClientRect(); if (B.b.left < s.left - 1 || B.b.right > s.right + 1 || B.b.top < s.top - 1 || B.b.bottom > s.bottom + 1) issues.push('clipped by svg: "' + B.txt + '"'); continue; }
    for (let e = B.el; e && e !== document.body; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.overflowX === 'hidden' || cs.overflowX === 'clip' || cs.overflowY === 'hidden' || cs.overflowY === 'clip') {
        const c = e.getBoundingClientRect();
        if (B.b.right > c.right + 1 || B.b.left < c.left - 1 || B.b.bottom > c.bottom + 2 || B.b.top < c.top - 2) issues.push('clipped: "' + B.txt + '" in ' + name(e));
        break;
      }
      if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') { if (e.scrollWidth > e.clientWidth + 1) issues.push('scrolls sideways: ' + name(e)); break; }
    }
  }
  // 3. SVG strokes crossing SVG text
  for (const svg of (pres ? [] : document.querySelectorAll('.tab:not([hidden]) svg'))) {
    if (!shown(svg)) continue;
    const texts = boxes.filter((B) => B.svg === svg);
    for (const g of svg.querySelectorAll('path, line, polyline')) {
      if (g.closest('marker, defs') || getComputedStyle(g).stroke === 'none') continue;
      const m = g.getScreenCTM(), L = g.getTotalLength();
      for (let d = 0; d <= L; d += 2) {
        const p = g.getPointAtLength(d), x = m.a * p.x + m.c * p.y + m.e, y = m.b * p.x + m.d * p.y + m.f;
        const hit = texts.find((T) => x > T.b.left + 1 && x < T.b.right - 1 && y > T.b.top + 1 && y < T.b.bottom - 1);
        if (hit) { issues.push('line through text: "' + hit.txt + '"'); break; }
      }
    }
  }
  return [...new Set(issues)];
})()`;
