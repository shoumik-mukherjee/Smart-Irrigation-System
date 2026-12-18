// Restrained motion helpers: scroll reveal (once), header shrink, number tweens.
// Everything is off when the user prefers reduced motion.
export const reducedMotion = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

// cards and graphs fade/slide in once as they first enter the view
export function initReveal(root = document) {
  const els = [...root.querySelectorAll('main .paper, main .cards')];
  if (reducedMotion() || !('IntersectionObserver' in window)) return;
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add('revealed'); io.unobserve(e.target); }
  }, { rootMargin: '0px 0px -40px 0px', threshold: 0.05 });
  els.forEach((el) => { el.classList.add('will-reveal'); io.observe(el); });
}

// header shrinks smoothly once the page is scrolled
export function initHeaderShrink(head) {
  let compact = null, due = false;
  const apply = () => { due = false; const c = window.scrollY > 24; if (c !== compact) { compact = c; head.classList.toggle('compact', c); } };
  window.addEventListener('scroll', () => { if (!due) { due = true; requestAnimationFrame(apply); } }, { passive: true });
  apply();
}

// number tween: eases the shown value towards the latest target (~250 ms), one rAF loop for all
const tweens = new Map();
let raf = 0, last = 0;
function step(now) {
  const dt = Math.min(100, now - (last || now)); last = now;
  const k = 1 - Math.exp(-dt / 70);
  for (const [el, t] of tweens) {
    t.shown += (t.target - t.shown) * k;
    if (Math.abs(t.target - t.shown) < 0.5 * 10 ** -t.dec) { t.shown = t.target; tweens.delete(el); }
    t.write(t.shown.toFixed(t.dec));
  }
  raf = tweens.size ? requestAnimationFrame(step) : 0;
  if (!raf) last = 0;
}
export function tweenNumber(el, from, to, dec, write) {
  if (reducedMotion() || !Number.isFinite(from) || from === to) { tweens.delete(el); write(to.toFixed(dec)); return; }
  const t = tweens.get(el);
  if (t) { t.target = to; t.dec = dec; t.write = write; }
  else tweens.set(el, { shown: from, target: to, dec, write });
  if (!raf) raf = requestAnimationFrame(step);
}

// styled tooltips for controls: the element's title becomes data-tip (no double native tooltip)
export function initTooltips() {
  const tip = document.getElementById('uiTip');
  if (!tip) return;
  const SEL = 'button[title], select[title], input[title], label[title], .conn-pill[title], .brush[title], [data-tip]';
  let cur = null, timer = 0;
  const hide = () => { clearTimeout(timer); cur = null; tip.classList.remove('show'); tip.hidden = true; };
  const showFor = (el, delay) => {
    if (el.title) { el.dataset.tip = el.title; el.setAttribute('aria-label', el.getAttribute('aria-label') || el.title); el.removeAttribute('title'); }
    if (!el.dataset.tip || el === cur) return;
    cur = el; clearTimeout(timer);
    timer = setTimeout(() => {
      if (cur !== el || !el.isConnected) return;
      tip.textContent = el.dataset.tip; tip.hidden = false;
      const b = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
      let x = Math.min(Math.max(8, b.left + b.width / 2 - w / 2), innerWidth - w - 8);
      let y = b.bottom + 8; if (y + h > innerHeight - 8) y = b.top - h - 8;
      tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      tip.classList.add('show');
    }, delay);
  };
  // move every title now, so native tooltips never appear on top of ours
  document.querySelectorAll(SEL).forEach((el) => { if (el.title) { el.dataset.tip = el.title; if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', el.title); el.removeAttribute('title'); } });
  document.addEventListener('pointerover', (e) => { const el = e.target.closest && e.target.closest(SEL); if (el) showFor(el, 380); else if (cur) hide(); });
  document.addEventListener('focusin', (e) => { const el = e.target.closest && e.target.closest(SEL); if (el && el.matches(':focus-visible')) showFor(el, 150); });
  document.addEventListener('focusout', hide);
  document.addEventListener('pointerdown', hide);
  window.addEventListener('scroll', hide, { passive: true });
}
