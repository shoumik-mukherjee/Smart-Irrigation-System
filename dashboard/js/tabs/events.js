// EVENTS & ALERTS tab: timeline of everything + alert history.
import { bus } from '../store.js';
import { EVENT_TYPES } from '../events.js';

const MAX = 3000;

export function initEvents(app) {
  const $ = (id) => document.getElementById(id);
  const events = [], alerts = [];
  let typeFilter = 'all', srcFilter = 'all', dirty = true, unseen = 0;

  const types = ['all', 'water', 'soak', 'block', 'manual', 'tank', 'conn', 'alert'];
  $('evFilters').innerHTML = types.map((t) => `<button data-type="${t}" class="${t === 'all' ? 'active' : ''}">${t === 'all' ? 'All' : EVENT_TYPES[t].label}</button>`).join('') +
    '<span class="sep"></span>' + ['all', 'LIVE', 'REPLAY', 'SIM'].map((s) => `<button data-src="${s}" class="${s === 'all' ? 'active' : ''}">${s === 'all' ? 'All sources' : s}</button>`).join('');
  $('evFilters').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.type) { typeFilter = b.dataset.type; $('evFilters').querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('active', x === b)); }
    if (b.dataset.src) { srcFilter = b.dataset.src; $('evFilters').querySelectorAll('[data-src]').forEach((x) => x.classList.toggle('active', x === b)); }
    dirty = true; render();
  };
  $('evClear').onclick = () => { events.length = 0; alerts.length = 0; unseen = 0; dirty = true; render(); badge(); };

  bus.on('event', (ev) => { events.push(ev); if (events.length > MAX) events.splice(0, events.length - MAX); dirty = true; });
  bus.on('alert', (a) => { alerts.push(a); if (alerts.length > 300) alerts.shift(); if (app.activeTab !== 'events') unseen++; badge(); dirty = true; });

  function badge() { const c = $('alertCount'); c.hidden = unseen === 0; c.textContent = unseen; }

  function render() {
    if (!dirty || app.activeTab !== 'events') return;
    dirty = false;
    const list = events.filter((e) => (typeFilter === 'all' || e.type === typeFilter) && (srcFilter === 'all' || e.source === srcFilter)).slice(-400).reverse();
    $('evEmpty').hidden = list.length > 0;
    $('evList').innerHTML = list.map((e) => {
      const T = EVENT_TYPES[e.type] || EVENT_TYPES.info;
      return `<li><span class="badge-circle sm ${T.tone}">${app.icon(T.icon, 15)}</span>
        <div><div class="ttl">${esc(e.title)}<span class="tag ${e.source}">${e.source}</span></div><div class="det">${esc(e.detail)}</div></div>
        <div class="t"><b>${e.clock && e.clock !== 'unset' ? e.clock : '--:--:--'}</b>${e.at.toLocaleTimeString()}</div></li>`;
    }).join('');
    $('alertEmpty').hidden = alerts.length > 0;
    $('alertList').innerHTML = alerts.slice().reverse().slice(0, 100).map((a) =>
      `<li class="${a.severity === 'critical' ? 'critical' : 'warn'}"><span class="badge-circle sm ${a.severity === 'critical' ? 'terracotta' : 'ochre'}">${app.icon(a.severity === 'critical' ? 'octagon-alert' : 'triangle-alert', 15)}</span>
        <div><span class="sev">${a.severity === 'critical' ? 'CRITICAL' : 'WARNING'}</span> <b>${esc(a.title)}</b> <span class="tag ${a.source}">${a.source}</span></div><small>${esc(a.detail)}</small><small>${a.clock || ''} - ${a.at.toLocaleTimeString()}</small></li>`).join('');
  }
  setInterval(render, 500);
  return { show() { unseen = 0; badge(); dirty = true; render(); }, events, alerts };
}

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
