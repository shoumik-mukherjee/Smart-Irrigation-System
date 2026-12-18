// Lucide icons (vendor/lucide/lucide.min.js, global `lucide`) rendered as inline SVG.
const pascal = (n) => n.replace(/(^|-)(\w)/g, (_, __, c) => c.toUpperCase());

export function icon(name, size = 20, cls = '') {
  const node = window.lucide && window.lucide.icons[pascal(name)];
  if (!node) { console.warn('missing icon', name); return ''; }
  const [, attrs, children] = node;
  const a = { ...attrs, width: size, height: size, class: `icon ${cls}`.trim(), 'aria-hidden': 'true', 'stroke-width': 1.75 };
  const attr = (o) => Object.entries(o).map(([k, v]) => `${k}="${v}"`).join(' ');
  return `<svg ${attr(a)}>${children.map(([t, o]) => `<${t} ${attr(o)}/>`).join('')}</svg>`;
}

// Replace every <i data-icon="name" data-size="18"> inside root
export function hydrateIcons(root = document) {
  root.querySelectorAll('i[data-icon]').forEach((el) => {
    el.outerHTML = icon(el.dataset.icon, +(el.dataset.size || 20), el.className || '');
  });
}
