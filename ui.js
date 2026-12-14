const paths = {
  new: 'M6 3h8l4 4v14H6z M14 3v5h5 M9 14h6m-3-3v6',
  folder: 'M3 7V5h6l2 2h10v12H3z M3 9h18',
  save: 'M4 3h13l3 3v14H4z M8 3v6h8V3 M8 20v-7h8v7',
  saveAs: 'M7 17h-3V4h13l3 3v3 M7 4v5h9V4 M10 20l1-4 7-7 3 3-7 7z',
  print: 'M7 8V3h10v5 M7 17H4V9h16v8h-3 M7 14h10v7H7z M16 11h1',
  pdf: 'M6 3h8l4 4v14H6z M14 3v5h5 M12 10v7m-3-3 3 3 3-3',
  undo: 'm9 6-5 5 5 5 M4 11h11a5 5 0 0 1 5 5v2',
  redo: 'm15 6 5 5-5 5 M20 11H9a5 5 0 0 0-5 5v2',
  panel: 'M3 5h18v14H3z M9 5v14',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0z M9 9a3 3 0 0 1 6 0c0 2-3 2-3 4 M12 17h.01',
  plus: 'M12 5v14 M5 12h14',
  minus: 'M5 12h14',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  copy: 'M8 8h12v12H8z M16 5V4H4v12h1',
  trash: 'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v5m4-5v5',
  settings: 'M4 7h16M4 12h16M4 17h16 M8 5v4m8 1v4m-6 1v4',
  lock: 'M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v2',
  math: 'M18 5H6l6 7-6 7h12',
  grid: 'M4 4h16v16H4z M4 12h16 M12 4v16',
  text: 'M4 6h16M4 10h16M4 14h16M4 18h10',
  title: 'M5 6h14m-7 0v13m-4 0h8M5 6v3m14-3v3',
  image: 'M4 4h16v16H4z M4 17l5-5 4 4 3-3 4 4 M14 8h.01',
  space: 'M7 4h10M7 20h10m-5-13v10m-2-2 2 2 2-2m-4-6 2-2 2 2',
  check: 'm5 12 4 4 10-10',
  close: 'm6 6 12 12M6 18 18 6',
};

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children);
  return node;
}

export function icon(name, size = 20) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

export function button(text, action, attrs = {}, glyph) {
  const node = el('button', { type: 'button', onclick: action, ...attrs });
  if (glyph) node.append(icon(glyph, 18));
  if (text) node.append(el('span', { text }));
  return node;
}

export function tool(glyph, label, action) {
  return button('', action, { class: 'icon-button', title: label, 'aria-label': label }, glyph);
}

export function input(label, value, oninput, attrs = {}) {
  const node = el('input', { 'aria-label': label, spellcheck: 'false', ...attrs });
  node.value = value;
  node.addEventListener('input', () => oninput(node.value));
  return node;
}

export function select(label, options, value, onchange, attrs = {}) {
  const node = el('select', { 'aria-label': label, ...attrs });
  for (const [key, text] of options) node.add(el('option', { value: key, text }));
  node.value = value;
  node.addEventListener('change', () => onchange(node.value));
  return node;
}
