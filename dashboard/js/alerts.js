// Small, tasteful toast notifications for alerts (also listed in the Events tab).
import { bus } from './store.js';
import { icon } from './icons.js';

const recent = new Map();   // de-duplicate the same alert within 20 s

export function initToasts(actions) {
  const box = document.getElementById('toasts');
  bus.on('alert', (a) => {
    const key = `${a.source}:${a.alertKind}`;
    const now = Date.now();
    if (recent.has(key) && now - recent.get(key) < 20000) return;
    recent.set(key, now);
    const el = document.createElement('div');
    el.className = `toast ${a.severity === 'critical' ? 'critical' : ''}`;
    el.innerHTML = `
      <span class="badge-circle sm ${a.severity === 'critical' ? 'terracotta' : 'ochre'}">${icon(a.severity === 'critical' ? 'octagon-alert' : 'triangle-alert', 16)}</span>
      <div><span class="src">${a.source}${a.clock ? ' - ' + a.clock : ''}</span><b>${a.title}</b><p>${a.detail}</p>
        ${a.actions.includes('stop') && a.source === 'LIVE' ? `<div class="actions"><button class="btn small danger" data-stop>${icon('power-off', 14)}Stop pump (M,OFF)</button></div>` : ''}</div>
      <button class="x" aria-label="Dismiss">${icon('x', 16)}</button>`;
    const leave = () => { if (el.classList.contains('leaving')) return; el.classList.add('leaving'); setTimeout(() => el.remove(), 260); };   // slide out
    el.querySelector('.x').onclick = leave;
    const stop = el.querySelector('[data-stop]');
    if (stop) stop.onclick = () => { actions.stopPump(); leave(); };
    box.prepend(el);
    while (box.children.length > 3) box.lastElementChild.remove();
    if (a.severity !== 'critical') setTimeout(leave, 9000);
  });
}
