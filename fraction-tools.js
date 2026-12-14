import { button, el } from './ui.js';
import { strikeNumber } from './formula-layout.js';

const fraction = /^\\[dtc]?frac(?![a-z])/i;
const times = /^(?:\\times|\\cdot|\\cdotp|\\ast|×|·)$/;
const integer = /^[+-]?\d+$/;
const numberedSide = { numerator: 'Numeratore', denominator: 'Denominatore' };
const sideArticle = { numerator: 'un numeratore', denominator: 'un denominatore' };
const toolByField = new WeakMap();
let closeCurrent;

export function wrapPreviousFraction(field) {
  if (!field.selectionIsCollapsed) return false;
  const end = field.position;
  const previous = field.getElementInfo(end);
  if (!fraction.test(previous?.latex ?? '')) return false;
  let start = end - 1;
  while (start > 0 && field.getElementInfo(start)?.depth > previous.depth) start--;
  field.selection = { ranges: [[start, end]] };
  return field.insert(String.raw`\cfrac{#0}{#?}`, { format: 'latex', selectionMode: 'placeholder' });
}

export function insertCompoundFraction(field) {
  if (wrapPreviousFraction(field)) return;
  const template = field.selectionIsCollapsed
    ? String.raw`\cfrac{\frac{#?}{#?}}{\frac{#?}{#?}}`
    : String.raw`\cfrac{#0}{\frac{#?}{#?}}`;
  field.insert(template, { format: 'latex', selectionMode: 'placeholder' });
}

function choices(field) {
  if (!/\\(?:times|cdot|cdotp|ast)(?![a-z])|[×·]/.test(field.value)) return [];
  const atoms = Array.from({ length: field.lastOffset + 1 }, (_item, offset) => field.getElementInfo(offset));
  const products = [];
  const recent = new Map();
  let ordinal = 0;
  for (let end = 1; end < atoms.length; end++) {
    const { depth, latex } = atoms[end] ?? {};
    if (!fraction.test(latex ?? '')) continue;
    let start = end;
    while (start > 0 && atoms[start - 1]?.depth > depth) start--;
    const branches = [];
    for (let offset = start; offset < end; offset++) {
      if (atoms[offset]?.depth === depth + 1 && atoms[offset].latex === '') branches.push(offset);
    }
    const previous = recent.get(depth);
    const separator = previous ? field.getValue(previous.end, start - 1).replace(/\\[,;:! ]|\s/g, '') : '';
    const product = times.test(separator) && previous ? previous.product : [];
    if (!product.length) products.push(product);
    const factor = { end, product, ordinal: ++ordinal, numbers: [] };
    recent.set(depth, factor);
    product.push(factor);
    if (branches.length !== 2) continue;
    for (const [index, side] of ['numerator', 'denominator'].entries()) {
      const first = branches[index];
      const last = (branches[index + 1] ?? end) - 1;
      const value = field.getValue(first, last);
      if (integer.test(value)) factor.numbers.push({ side, value, first, last, factor });
    }
  }
  return products.filter(product => product.length > 1).flatMap(product => {
    const numbers = product.flatMap(factor => factor.numbers);
    return numbers.some(item => item.side === 'numerator') && numbers.some(item => item.side === 'denominator')
      ? numbers : [];
  });
}

function positionButton(node, number, field, box, scale) {
  const rects = [];
  for (let offset = number.first + 1; offset <= number.last; offset++) {
    const bounds = field.getElementInfo(offset)?.bounds;
    if (bounds?.width > 0) rects.push(bounds);
  }
  node.classList.toggle('positioned', rects.length !== 0);
  if (!rects.length) return;
  const left = Math.min(...rects.map(rect => rect.left));
  const right = Math.max(...rects.map(rect => rect.right));
  const top = Math.min(...rects.map(rect => rect.top));
  const bottom = Math.max(...rects.map(rect => rect.bottom));
  node.style.left = `${(left - box.left) / scale - 4}px`;
  node.style.top = `${(top - box.top) / scale + 3}px`;
  node.style.width = `${(right - left) / scale + 8}px`;
  node.style.height = `${Math.max(14, (bottom - top) / scale - 6)}px`;
}

export function prepareSimplification(field, commit, message) {
  const editor = el('div', { class: 'fraction-editor' }, field);
  const overlay = el('div', { class: 'cancellation-choices', role: 'group', 'aria-label': 'Numeri da semplificare', hidden: true });
  const help = el('span', { role: 'status' });
  const cancel = button('Annulla', () => close(true), { class: 'small-button' });
  const bar = el('div', { class: 'cancellation-bar', hidden: true }, help, cancel);
  editor.append(overlay);
  let picked;
  let original;
  let entries = [];

  function close(focus) {
    overlay.hidden = true;
    bar.hidden = true;
    overlay.replaceChildren();
    picked = undefined;
    entries = [];
    if (closeCurrent === close) closeCurrent = undefined;
    if (focus) field.focus();
  }

  function align() {
    if (overlay.hidden) return;
    const box = editor.getBoundingClientRect();
    const scale = box.width / editor.offsetWidth || 1;
    for (const { node, number } of entries) positionButton(node, number, field, box, scale);
  }

  function choose(number) {
    if (field.value !== original) { close(true); return; }
    if (picked !== number && picked) {
      const pair = [picked, number].sort((a, b) => b.first - a.first);
      close(true);
      for (const item of pair) {
        field.selection = { ranges: [[item.first, item.last]] };
        const command = item.side === 'denominator' ? 'underset' : 'overset';
        const inserted = field.insert(`\\${command}{#?}{${strikeNumber(item.value)}}`,
          { format: 'latex', selectionMode: 'placeholder', silenceNotifications: true });
        if (!inserted) {
          field.setValue(original, { silenceNotifications: true });
          message('Il numero selezionato non è più disponibile.');
          return;
        }
      }
      commit();
      message('Scrivi i valori nelle caselle. Usa Tab per passare alla seconda.');
      return;
    }
    picked = picked ? undefined : number;
    const other = picked?.side === 'numerator' ? 'denominator' : 'numerator';
    help.textContent = picked ? `Scegli ${sideArticle[other]} dello stesso prodotto.` :
      'Scegli due numeri da semplificare, uno sopra e uno sotto.';
    for (const { node, number: option } of entries) {
      node.setAttribute('aria-pressed', String(option === picked));
      node.disabled = !!picked && option !== picked &&
        (option.side === picked.side || option.factor.product !== picked.factor.product);
    }
    if (picked) entries.find(entry => entry.number !== picked && !entry.node.disabled)?.node.focus({ preventScroll: true });
  }

  function toggle(announce = false) {
    if (!overlay.hidden) { close(true); return true; }
    const candidates = choices(field);
    if (!candidates.length) {
      if (announce) message('Scegli un prodotto di frazioni con un numero intero sopra e uno sotto.');
      return false;
    }
    if (closeCurrent) closeCurrent(false);
    closeCurrent = close;
    original = field.value;
    picked = undefined;
    help.textContent = 'Scegli due numeri da semplificare, uno sopra e uno sotto.';
    entries = candidates.map(number => {
      const label = `${numberedSide[number.side]} ${number.value}, frazione ${number.factor.ordinal}`;
      const node = button('', () => choose(number), {
        class: 'cancellation-number', 'aria-label': label, title: label, 'aria-pressed': 'false'
      });
      return { node, number };
    });
    overlay.replaceChildren(...entries.map(entry => entry.node));
    overlay.hidden = false;
    bar.hidden = false;
    const opening = entries;
    requestAnimationFrame(() => {
      if (entries !== opening) return;
      align();
      entries.find(entry => entry.node.classList.contains('positioned'))?.node.focus({ preventScroll: true });
    });
    return true;
  }

  editor.addEventListener('keydown', event => {
    if (overlay.hidden || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }, { capture: true });
  field.shadowRoot?.addEventListener('scroll', align, { capture: true });
  toolByField.set(field, toggle);
  return { editor, bar, toggle };
}

export function startSimplification(field) {
  toolByField.get(field)?.(true);
}
