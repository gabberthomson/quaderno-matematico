import { colors, columnSeparator, columnSigns, gridKey, hasRightColumnLayout, isGrid } from './model.js';
import { button, el, select } from './ui.js';

const layers = { main: 'Cifra', top: 'Sopra', bottom: 'Sotto' };
const clipboardType = 'application/x-qmath-grid+json';
const clip = (value, limit) => Math.min(limit - 1, Math.max(0, value));
const normalKey = key => ({ '-': '−', '*': '×', '/': ':', '.': ',' }[key] ?? key);
const carryLabel = block => block.template === 'subtract' ? 'Prestito' : 'Riporto';
const carryStrip = block => block.template === 'subtract' ? 'prestiti' : 'riporti';
const fitsOperands = block => block.template === 'multiply' ||
  (block.template === 'subtract' && hasRightColumnLayout(block));
const symbol = /^[\p{L}\p{N}\p{Sm}\p{Sc},.:;!?%()[\]{}'’"°·…]$/u;
const symbolsFrom = (value, max = 1) => [...String(value)].map(normalKey)
  .filter(char => symbol.test(char)).slice(0, max).join('');

function rect(state) {
  return {
    top: Math.min(state.r, state.ar), left: Math.min(state.c, state.ac),
    bottom: Math.max(state.r, state.ar), right: Math.max(state.c, state.ac)
  };
}

function positions(box) {
  const cells = [];
  for (let r = box.top; r <= box.bottom; r++) {
    for (let c = box.left; c <= box.right; c++) cells.push([r, c]);
  }
  return cells;
}

function contents(cell = {}) {
  const nodes = [];
  for (const [layer, className] of [['top', 'carry-top'], ['main', 'cell-main'], ['bottom', 'carry-bottom']]) {
    if (cell[layer]) nodes.push(el('span', {
      class: className + (layer === 'main' && cell.strike ? ' struck' : ''), text: cell[layer]
    }));
  }
  return nodes;
}

export function paintGrid(block, root, state, signs = columnSigns(block)) {
  const cols = block.cols + (hasRightColumnLayout(block) ? 1 : 0);
  if (Number(root.getAttribute('aria-rowcount')) !== block.rows ||
      Number(root.getAttribute('aria-colcount')) !== cols) {
    buildGridRows(block, root, !!state);
  }
  const selected = state && rect(state);
  for (const node of root.querySelectorAll('.grid-cell')) {
    const r = Number(node.dataset.r);
    const c = Number(node.dataset.c);
    const key = gridKey(r, c);
    const stored = block.cells[key];
    const sign = signs.get(key);
    const cell = sign ? { ...stored, main: sign } : stored;
    const marked = !!selected && r >= selected.top && r <= selected.bottom &&
      c >= selected.left && c <= selected.right;
    const active = marked && r === state.r && c === state.c;
    node.classList.toggle('selected', marked);
    node.classList.toggle('active-cell', active);
    node.classList.toggle('automatic-sign', !!sign);
    if (state) {
      node.setAttribute('aria-selected', String(marked));
      const location = node.parentElement.classList.contains('grid-carry-row')
        ? `${carryLabel(block)}, colonna ${c + 1}` : `Riga ${r + 1}, colonna ${c + 1}`;
      node.setAttribute('aria-label', [location, cell?.main,
        cell?.strike && 'barrata', cell?.top && `sopra ${cell.top}`,
        cell?.bottom && `sotto ${cell.bottom}`].filter(Boolean).join(', '));
    }
    const color = colors[cell?.color]?.[0];
    if (color) node.style.setProperty('--cell-highlight', color);
    else node.style.removeProperty('--cell-highlight');
    node.replaceChildren(...contents(cell));
    if (active) root.setAttribute('aria-activedescendant', node.id);
  }
  for (const line of root.querySelectorAll('.grid-line')) line.remove();
  for (const { axis, r, c, length } of block.lines) {
    const line = el('span', { class: `grid-line line-${axis}`, 'aria-hidden': 'true' });
    line.style.setProperty('--row', r);
    line.style.setProperty('--col', c);
    const spansGrid = axis === 'h' && c === 0 && length === block.cols && hasRightColumnLayout(block);
    line.style.setProperty('--length', spansGrid ? length + 1 : length);
    root.append(line);
  }
}

function buildGridRows(block, root, editable) {
  const rightLayout = hasRightColumnLayout(block);
  const cols = block.cols + (rightLayout ? 1 : 0);
  const carryRow = root.classList.contains('has-carry-row');
  root.setAttribute('aria-rowcount', String(block.rows));
  root.setAttribute('aria-colcount', String(cols));
  root.style.setProperty('--rows', block.rows);
  root.style.setProperty('--cols', cols);
  root.replaceChildren();
  for (let r = 0; r < block.rows; r++) {
    const row = el('div', { class: carryRow && r === 0 ? 'grid-row grid-carry-row' : 'grid-row',
      role: editable ? 'row' : undefined });
    for (let c = 0; c < cols; c++) {
      row.append(el('div', { class: c === block.cols ? 'grid-cell grid-sign-cell' : 'grid-cell',
        role: editable ? 'gridcell' : undefined, 'aria-readonly': editable && c === block.cols ? 'true' : undefined,
        'data-r': r, 'data-c': c, id: editable ? `cell-${block.id}-${r}-${c}` : undefined }));
    }
    root.append(row);
  }
}

export function gridElement(block, ctx, carryEditor, presentation) {
  const state = ctx?.gridState(block);
  const rightLayout = hasRightColumnLayout(block);
  const carryRow = presentation?.carryRow ?? rightLayout;
  const root = el('div', {
    class: carryRow ? 'cell-grid has-carry-row' : 'cell-grid', 'data-grid': block.id, role: ctx ? 'grid' : undefined,
    'aria-label': 'Griglia dell’operazione', 'aria-multiselectable': 'true', tabindex: ctx ? 0 : undefined
  });
  paintGrid(block, root, state, presentation?.signs);
  if (!ctx) return root;

  let pointer = null;
  let extendTap = false;
  let annotation = '';
  let carryMode = '';
  let carryCell;
  const carryName = carryLabel(block).toLowerCase();
  const carryPrompt = el('span', { class: 'carry-prompt', role: 'status' });
  const carryInput = el('input', { type: 'text', inputmode: 'numeric', maxlength: 5, autocomplete: 'off',
    'aria-label': carryName === 'prestito' ? 'Valore del prestito' : 'Valore del riporto' });
  const carrySave = el('button', { type: 'submit', class: 'small-button', text: 'Conferma' });

  function showCarry(mode) {
    carryMode = mode;
    if (mode !== 'write') carryCell = undefined;
    root.classList.toggle('carry-picking', mode === 'choose');
    root.classList.toggle('carry-writing', mode === 'write');
    carryEditor.hidden = !mode;
    carryInput.hidden = carrySave.hidden = mode !== 'write';
    root.dispatchEvent(new Event('grid-carry-state'));
  }

  function closeCarry() {
    showCarry('');
    root.focus({ preventScroll: true });
  }

  function chooseCarry() {
    if (carryMode) {
      closeCarry();
      return;
    }
    root.focus({ preventScroll: true });
    move(state.r, state.c, false, true);
    carryPrompt.textContent = `Scegli dove scrivere il ${carryName}. Tocca una cella oppure usa le frecce e Invio.`;
    showCarry('choose');
  }

  function writeCarry(initial) {
    const target = block.cells[gridKey(state.r, state.c)];
    if (target?.main && !/^[0-9]$/.test(target.main)) {
      carryPrompt.textContent = 'Scegli una cifra o una casella vuota.';
      return;
    }
    const useStrip = rightLayout && (block.template !== 'multiply' || state.r < (columnSeparator(block)?.r ?? 3));
    const r = useStrip ? 0 : state.r;
    const cell = block.cells[gridKey(r, state.c)];
    carryPrompt.textContent = useStrip ? `Riga dei ${carryStrip(block)}, colonna ${state.c + 1}` : `Riga ${r + 1}, colonna ${state.c + 1}`;
    carryInput.value = initial ?? cell?.top ?? '';
    carryCell = { r, c: state.c };
    showCarry('write');
    carryInput.focus({ preventScroll: true });
    if (initial === undefined) carryInput.select();
  }

  if (carryEditor) {
    carryEditor.append(carryPrompt, carryInput, carrySave,
      button('Annulla', closeCarry, { class: 'small-button' }));
    carryInput.addEventListener('input', () => {
      carryInput.value = carryInput.value.replace(/\D/g, '');
    });
    carryEditor.addEventListener('submit', event => {
      event.preventDefault();
      if (carryMode !== 'write') return;
      const { r, c } = carryCell;
      const value = carryInput.value.replace(/\D/g, '');
      if (value !== (block.cells[gridKey(r, c)]?.top ?? '')) {
        editCells(block, ctx, [[r, c]], cell => { cell.top = value; });
      }
      closeCarry();
    });
    carryEditor.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeCarry();
      }
    });
    root.addEventListener('grid-carry', chooseCarry);
    root.addEventListener('grid-edit', () => { if (carryMode) showCarry(''); });
  }
  root.addEventListener('grid-layer', () => {
    annotation = '';
    if (carryMode) closeCarry();
  });
  function move(r, c, extend = false, scroll = false) {
    state.r = clip(r, block.rows);
    state.c = clip(c, block.cols);
    if (!extend) { state.ar = state.r; state.ac = state.c; }
    annotation = '';
    paintGrid(block, root, state);
    if (!scroll) return;
    const cell = document.getElementById(root.getAttribute('aria-activedescendant'));
    if (scroll === true) cell?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    else {
      const frame = root.parentElement;
      const visible = frame.getBoundingClientRect();
      const target = cell?.getBoundingClientRect();
      if (target && target.left < visible.left) frame.scrollLeft += target.left - visible.left - 3;
      else if (target && target.right > visible.right) frame.scrollLeft += target.right - visible.right + 3;
    }
  }
  root.addEventListener('focus', () => ctx.activate(block.id));
  root.addEventListener('pointerdown', event => {
    const cell = event.target.closest('.grid-cell');
    if (!cell || event.button !== 0 || Number(cell.dataset.c) >= block.cols) return;
    if (carryMode) {
      event.preventDefault();
      move(Number(cell.dataset.r), Number(cell.dataset.c));
      writeCarry();
      return;
    }
    if (event.pointerType === 'mouse') {
      event.preventDefault();
      pointer = event.pointerId;
      root.setPointerCapture(pointer);
    }
    root.focus({ preventScroll: true });
    move(Number(cell.dataset.r), Number(cell.dataset.c), event.shiftKey || (extendTap && event.pointerType !== 'mouse'));
  });
  root.addEventListener('pointermove', event => {
    if (pointer !== event.pointerId) return;
    const cell = document.elementFromPoint(event.clientX, event.clientY)?.closest('.grid-cell');
    if (cell && root.contains(cell) && Number(cell.dataset.c) < block.cols) move(Number(cell.dataset.r), Number(cell.dataset.c), true);
  });
  for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    root.addEventListener(event, () => { pointer = null; });
  }
  function handleKey(event, scroll = true) {
    if (event.isComposing || event.ctrlKey || event.metaKey) return;
    const { r, c } = state;
    const inCarryRow = rightLayout && r === 0;
    const layer = inCarryRow ? 'top' : state.layer;
    const directions = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const delta = directions[event.key];
    if (carryEditor && !event.altKey && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      if (!event.repeat) chooseCarry();
      return;
    }
    if (carryMode) {
      if (delta && !event.altKey) move(r + delta[0], c + delta[1], false, scroll);
      else if (event.key === 'Escape') closeCarry();
      else if (event.key === 'Enter' && !event.altKey) writeCarry();
      else if (/^[0-9]$/.test(event.key) && !event.altKey) writeCarry(event.key);
      else return;
      event.preventDefault();
      return;
    }
    if (delta) {
      event.preventDefault();
      if (event.altKey) shiftCells(block, ctx, ...delta);
      else move(r + delta[0], c + delta[1], event.shiftKey, scroll);
    } else if (event.key === 'Tab') {
      const col = c + (event.shiftKey ? -1 : 1);
      if (col < 0 || col >= block.cols) return;
      event.preventDefault();
      move(r, col, false, scroll);
    } else if (event.key === 'Enter' && !event.altKey) {
      event.preventDefault();
      move(r + 1, c, false, scroll);
    } else if (event.key === 'Escape') {
      ctx.focusBlock(block.id);
    } else if (event.altKey) {
      return;
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      const box = rect(state);
      editCells(block, ctx, positions(box), (cell, row) => {
        const targetLayer = rightLayout && row === 0 ? 'top' : state.layer;
        if (targetLayer === 'main') {
          delete cell.main;
          delete cell.strike;
        } else if (event.key === 'Backspace' && box.top === box.bottom && box.left === box.right) {
          cell[targetLayer] = (cell[targetLayer] ?? '').slice(0, -1);
        } else {
          delete cell[targetLayer];
        }
      });
      annotation = '';
    } else if ([...event.key].length === 1 && symbolsFrom(event.key)) {
      event.preventDefault();
      const key = symbolsFrom(event.key);
      if (inCarryRow && !/^\d$/.test(key)) return;
      const slot = `${r},${c},${layer}`;
      editCells(block, ctx, [[r, c]], cell => {
        if (layer !== 'main') {
          cell[layer] = (annotation === slot ? cell[layer] ?? '' : '') + key;
          cell[layer] = symbolsFrom(cell[layer], 5);
        } else {
          cell.main = key;
          delete cell.strike;
        }
      }, layer === 'main' && fitsOperands(block) && r < (columnSeparator(block)?.r ?? 0));
      annotation = slot;
      if (layer === 'main' && ctx.settings().advance) move(state.r, state.c + 1, false, scroll);
    }
  }
  root.addEventListener('keydown', handleKey);
  root.addEventListener('grid-extend', event => { extendTap = event.detail; });
  root.addEventListener('grid-key', event => {
    root.focus({ preventScroll: true });
    handleKey(new KeyboardEvent('keydown', { key: event.detail, shiftKey: extendTap, cancelable: true }), 'grid');
  });

  for (const eventName of ['copy', 'cut']) {
    root.addEventListener(eventName, event => {
      event.preventDefault();
      const box = rect(state);
      const data = copyCells(block, box);
      delete ctx.clipboard.content;
      ctx.clipboard.grid = data;
      if (event.clipboardData) {
        event.clipboardData.setData(clipboardType, JSON.stringify(data));
        event.clipboardData.setData('text/plain', data.map((row, i) => row.map(cell =>
          rightLayout && box.top + i === 0 ? cell.top ?? '' : cell.main ?? '').join('\t')).join('\n'));
      }
      if (eventName === 'cut') editCells(block, ctx, positions(box), cell => {
        for (const key of Object.keys(cell)) delete cell[key];
      });
    });
  }
  root.addEventListener('paste', event => {
    event.preventDefault();
    let data;
    if (event.clipboardData) {
      try { data = JSON.parse(event.clipboardData.getData(clipboardType)); } catch {}
      const text = event.clipboardData.getData('text/plain');
      if (!data && text) {
        data = text.trimEnd().split(/\r?\n/, 60).map(row =>
          (row.includes('\t') ? row.split('\t', 60) : [...row].slice(0, 60)).map(main => ({ main }))
        );
      }
    }
    pasteGrid(block, ctx, data);
  });
  return root;
}

export function gridKeypad(grid) {
  const keys = [
    ['7'], ['8'], ['9'], ['+'], ['−'], ['ArrowLeft', '←', 'Cella a sinistra'],
    ['4'], ['5'], ['6'], ['×'], [':'], ['ArrowRight', '→', 'Cella a destra'],
    ['1'], ['2'], ['3'], [','], ['='], ['ArrowDown', '↓', 'Cella sotto'],
    ['0'], ['Backspace', '⌫', 'Cancella nella cella'], ['ArrowUp', '↑', 'Cella sopra']
  ];
  const buttons = keys.map(([key, face = key, label = face]) => button(face, () => {
    grid.dispatchEvent(new CustomEvent('grid-key', { detail: key }));
  }, { class: 'small-button', 'aria-label': label }));
  const extend = button('Seleziona celle', () => {
    const active = extend.getAttribute('aria-pressed') !== 'true';
    extend.setAttribute('aria-pressed', String(active));
    grid.dispatchEvent(new CustomEvent('grid-extend', { detail: active }));
  }, { class: 'small-button grid-extend', 'aria-pressed': 'false' });
  return el('details', { class: 'grid-keypad' }, el('summary', { text: 'Tastiera numerica' }),
    el('div', { class: 'grid-keys', role: 'group', 'aria-label': 'Tasti della griglia' }, ...buttons, extend));
}

function update(block, ctx, action, fit = false) {
  const state = ctx.gridState(block);
  ctx.change(() => {
    action();
    if (fit) fitColumn(block, state);
    if (block.type === 'column') block.done = false;
  }, null, false);
  const root = document.querySelector(`[data-grid="${block.id}"]`);
  if (root) {
    paintGrid(block, root, state);
    root.dispatchEvent(new Event('grid-edit', { bubbles: true }));
  }
}

function writeCell(block, r, c, cell) {
  const cleaned = Object.fromEntries(Object.entries(cell).filter(([, value]) => value));
  const key = gridKey(r, c);
  if (Object.keys(cleaned).length) block.cells[key] = cleaned;
  else delete block.cells[key];
}

function editCells(block, ctx, cells, action, fit) {
  update(block, ctx, () => {
    for (const [r, c] of cells) {
      const cell = { ...block.cells[gridKey(r, c)] };
      action(cell, r);
      writeCell(block, r, c, cell);
    }
  }, fit);
}

function copyCells(block, box) {
  return Array.from({ length: box.bottom - box.top + 1 }, (_, r) =>
    Array.from({ length: box.right - box.left + 1 }, (_, c) =>
      ({ ...block.cells[gridKey(r + box.top, c + box.left)] })));
}

export function pasteGrid(block, ctx, data) {
  if (!Array.isArray(data)) return;
  const { top, left } = rect(ctx.gridState(block));
  update(block, ctx, () => {
    data.slice(0, block.rows - top).forEach((row, r) => {
      if (!Array.isArray(row)) return;
      row.slice(0, block.cols - left).forEach((cell, c) => {
        const carry = hasRightColumnLayout(block) && top + r === 0;
        writeCell(block, r + top, c + left, {
          main: carry ? '' : symbolsFrom(cell?.main ?? ''),
          top: carry ? String(cell?.top || cell?.main || '').replace(/\D/g, '').slice(0, 5)
            : symbolsFrom(cell?.top ?? '', 5),
          bottom: carry ? '' : symbolsFrom(cell?.bottom ?? '', 5), strike: !carry && !!cell?.strike,
          color: Object.hasOwn(colors, cell?.color ?? '') ? cell.color : ''
        });
      });
    });
  }, fitsOperands(block) && top < (columnSeparator(block)?.r ?? 0));
}

function fitColumn(block, state) {
  const bar = columnSeparator(block);
  if (!bar) return;
  function operand(r) {
    const row = Array.from({ length: block.cols }, (_, c) => block.cells[gridKey(r, c)]?.main ?? '');
    const first = row.findIndex(value => /^[0-9]$/.test(value));
    const last = row.findLastIndex(value => /^[0-9]$/.test(value));
    if (first < 0) return;
    const digits = row.slice(first, last + 1).map(value => value || ' ').join('');
    if (!/^\d+([,.]\d+)?$/.test(digits)) return;
    const [integer, fraction = ''] = digits.split(/[,.]/);
    return { last, integer, fraction, count: integer.length + fraction.length };
  }
  const first = operand(bar.r - 2);
  const second = operand(bar.r - 1);
  if (!first || !second) return;

  let required;
  if (block.template === 'multiply') {
    const partials = second.count > 1 ? second.count : 0;
    block.rows = Math.max(block.rows, Math.min(60, bar.r + partials + 1));
    const width = first.count + second.count + (first.fraction || second.fraction ? 1 : 0);
    required = width - first.last - 1;
  } else {
    const units = number => number.last - (number.fraction ? number.fraction.length + 1 : 0);
    if (units(first) !== units(second)) return;
    const scale = Math.max(first.fraction.length, second.fraction.length);
    const scaled = number => BigInt(number.integer + number.fraction.padEnd(scale, '0'));
    const difference = scaled(second) - scaled(first);
    if (difference <= 0n) return;
    const integerWidth = Math.max(1, String(difference).length - scale);
    required = integerWidth - units(first);
  }
  if (required <= 0) return;

  const cells = Object.entries(block.cells).map(([key, cell]) => [key.split(',').map(Number), cell]);
  const fullLine = line => line.axis === 'h' && line.c === 0 && line.length === block.cols;
  const edge = Math.max(first.last + 1, second.last + 1, ...cells.map(([[, c]]) => c + 1),
    ...block.lines.filter(line => !fullLine(line)).map(line => line.c + (line.axis === 'h' ? line.length : 0)));
  const offset = Math.min(required, 60 - edge);
  if (offset <= 0) return;
  const cols = Math.max(block.cols, edge + offset);
  block.cells = Object.fromEntries(cells.map(([[r, c], cell]) => [gridKey(r, c + offset), cell]));
  block.lines = block.lines.map(line => fullLine(line) ? { ...line, length: cols } : { ...line, c: line.c + offset });
  block.cols = cols;
  state.c += offset;
  state.ac += offset;
}

function shiftCells(block, ctx, dr, dc) {
  const state = ctx.gridState(block);
  const box = rect(state);
  if (dr && hasRightColumnLayout(block) && (box.top === 0 || box.top + dr === 0)) {
    ctx.message(`La prima riga è riservata ai ${carryStrip(block)}.`);
    return;
  }
  if (box.top + dr < 0 || box.left + dc < 0 ||
      box.bottom + dr >= block.rows || box.right + dc >= block.cols) {
    ctx.message('La selezione ha raggiunto il bordo della griglia.');
    return;
  }
  const data = copyCells(block, box);
  update(block, ctx, () => {
    for (const [r, c] of positions(box)) delete block.cells[gridKey(r, c)];
    data.forEach((row, r) => row.forEach((cell, c) => {
      writeCell(block, box.top + dr + r, box.left + dc + c, cell);
    }));
    state.r += dr;
    state.ar += dr;
    state.c += dc;
    state.ac += dc;
  });
}

function resize(block, ctx, axis, insert, at, afterResize) {
  const state = ctx.gridState(block);
  const vertical = axis === 'r';
  const dim = vertical ? 'rows' : 'cols';
  const protectedRow = vertical && hasRightColumnLayout(block) && (at ?? state[axis]) === 0;
  if (protectedRow && !insert) {
    ctx.message(`La prima riga è riservata ai ${carryStrip(block)}.`);
    return;
  }
  const index = protectedRow ? 1 : at ?? state[axis];
  if (insert ? block[dim] >= 60 : block[dim] <= 1) {
    ctx.message(insert ? 'La griglia è già alla dimensione massima.' : 'Conserva almeno una cella.');
    return;
  }
  ctx.change(() => {
    const cells = {};
    for (const [key, cell] of Object.entries(block.cells)) {
      const coordinates = key.split(',').map(Number);
      const offset = vertical ? 0 : 1;
      const at = coordinates[offset];
      if (!insert && at === index) continue;
      if (at >= index) coordinates[offset] += insert ? 1 : -1;
      cells[gridKey(...coordinates)] = cell;
    }
    block.cells = cells;
    block[dim] += insert ? 1 : -1;
    block.lines = block.lines.map(line => {
      const copy = { ...line };
      const along = vertical ? line.axis === 'v' : line.axis === 'h';
      if (along && line[axis] < index && index < line[axis] + line.length) copy.length += insert ? 1 : -1;
      else if (along && !insert && line[axis] === index) copy.length--;
      else if (copy[axis] > index || (insert && copy[axis] === index)) copy[axis] += insert ? 1 : -1;
      return copy;
    }).filter(line => line.length > 0);
    if (block.type === 'column') block.done = false;
    afterResize?.(state);
    state.r = state.ar = clip(state.r, block.rows);
    state.c = state.ac = clip(state.c, block.cols);
  }, { blockId: block.id });
}

export function addAddend(block, ctx) {
  const line = columnSeparator(block);
  if (!line || line.r >= block.rows) {
    ctx.message('Metti una linea tra gli addendi e la riga del risultato.');
    return;
  }
  const previous = line.r - 1;
  const row = Array.from({ length: block.cols }, (_, c) => block.cells[gridKey(previous, c)]?.main ?? '');
  const firstDigit = row.findIndex(value => /^[0-9]$/.test(value));
  const equal = row.indexOf('=');
  const plus = row.indexOf('+');
  const marker = equal >= 0 ? equal : plus >= 0 && (firstDigit === -1 || plus < firstDigit) ? plus : -1;
  resize(block, ctx, 'r', true, line.r, state => {
    if (marker >= 0) {
      const current = { ...block.cells[gridKey(previous, marker)] };
      delete current.main;
      delete current.strike;
      if (!hasRightColumnLayout(block)) {
        if (equal >= 0 && Array.from({ length: previous }, (_, r) => block.cells[gridKey(r, marker)]?.main)
          .includes('+')) current.main = '+';
        writeCell(block, line.r, marker, { main: row[marker] });
      }
      writeCell(block, previous, marker, current);
    }
    state.r = line.r;
    state.c = firstDigit >= 0 ? firstDigit : marker === line.c ? marker + 1 : line.c;
    state.layer = 'main';
  });
}

export function markProductTotal(block, ctx) {
  const first = columnSeparator(block);
  const state = ctx.gridState(block);
  const row = state.r + 1;
  if (!first || state.r < first.r || row >= block.rows) {
    ctx.message('Seleziona l’ultima riga dei prodotti parziali, con una riga libera sotto.');
    return;
  }
  update(block, ctx, () => {
    const alreadyThere = block.lines.some(line =>
      line.axis === 'h' && line.r === row && line.c === 0 && line.length === block.cols);
    block.lines = block.lines.filter(line =>
      !(line.axis === 'h' && line.r > first.r && line.c === 0 && line.length === block.cols));
    if (!alreadyThere) {
      block.lines.push({ axis: 'h', r: row, c: 0, length: block.cols });
      state.r = state.ar = row;
      state.ac = state.c;
    }
  });
  ctx.focusActive();
}

export function clearPartialProduct(block, ctx) {
  const first = columnSeparator(block);
  const total = first && columnSeparator(block, first.r);
  const { r } = ctx.gridState(block);
  if (!first || r < first.r || (total && r >= total.r)) {
    ctx.message('Seleziona una casella nella riga del prodotto parziale da cancellare.');
    return;
  }
  update(block, ctx, () => {
    for (let c = 0; c < block.cols; c++) delete block.cells[gridKey(r, c)];
  });
  ctx.focusActive();
}

function lineFor(block, ctx, axis) {
  const { top, left, bottom, right } = rect(ctx.gridState(block));
  const line = axis === 'h' ? { axis, r: bottom + 1, c: left, length: right - left + 1 } :
    { axis, r: top, c: right + 1, length: bottom - top + 1 };
  const existing = block.lines.findIndex(value => Object.keys(line).every(key => value[key] === line[key]));
  update(block, ctx, () => {
    if (existing < 0) block.lines.push(line);
    else block.lines.splice(existing, 1);
  });
}

function removeLines(block, ctx) {
  const { top, left, bottom, right } = rect(ctx.gridState(block));
  update(block, ctx, () => {
    block.lines = block.lines.filter(line => line.axis === 'h'
      ? line.r < top || line.r > bottom + 1 || line.c > right || line.c + line.length <= left
      : line.c < left || line.c > right + 1 || line.r > bottom || line.r + line.length <= top);
  });
}

export function gridTools(ctx) {
  const block = ctx.getBlock();
  if (!isGrid(block)) {
    return [button('Aggiungi operazione', () => ctx.addMenu('column'), { class: 'small-button' }),
      button('Aggiungi griglia', () => ctx.addBlock('grid'), { class: 'small-button' })];
  }
  const state = ctx.gridState(block);
  const focus = () => ctx.focusActive();
  const action = (label, title, run) => button(label, () => { run(); focus(); },
    { class: 'small-button', title, 'aria-label': title, onmousedown: event => event.preventDefault() });
  const mode = select('Scrivi nella cella', Object.entries(layers), state.layer, value => setGridLayer(block, ctx, value));
  const edit = select('Modifica griglia', [
    ['', 'Griglia'], ['r+', 'Inserisci riga sopra'], ['r-', 'Elimina riga'],
    ['c+', 'Inserisci colonna a sinistra'], ['c-', 'Elimina colonna'], ['erase', 'Rimuovi linee nella selezione'],
    ['u', 'Sposta celle in alto'], ['d', 'Sposta celle in basso'],
    ['l', 'Sposta celle a sinistra'], ['ri', 'Sposta celle a destra']
  ], '', value => {
    if (value === 'erase') removeLines(block, ctx);
    else if (value === 'u') shiftCells(block, ctx, -1, 0);
    else if (value === 'd') shiftCells(block, ctx, 1, 0);
    else if (value === 'l') shiftCells(block, ctx, 0, -1);
    else if (value === 'ri') shiftCells(block, ctx, 0, 1);
    else if (value) resize(block, ctx, value[0], value[1] === '+');
    edit.value = '';
    focus();
  });
  const highlight = select('Evidenzia celle', [['', 'Evidenzia'],
    ...Object.entries(colors).map(([key, [, text]]) => [key, text]), ['none', 'Rimuovi colore']], '', value => {
    if (value) editCells(block, ctx, positions(rect(state)), cell => { cell.color = value === 'none' ? '' : value; });
    highlight.value = '';
    focus();
  });
  return [
    mode,
    action('━', 'Linea orizzontale sotto la selezione', () => lineFor(block, ctx, 'h')),
    action('┃', 'Linea verticale a destra della selezione', () => lineFor(block, ctx, 'v')),
    action('╱', 'Barra le cifre selezionate', () => editCells(block, ctx, positions(rect(state)), cell => {
      if (cell.main) cell.strike = !cell.strike;
    })),
    highlight, edit,
    button('Avanza', () => {
      ctx.change(() => { ctx.settings().advance = !ctx.settings().advance; }, null, false);
      ctx.renderTools();
      focus();
    }, { class: 'small-button', 'aria-pressed': String(ctx.settings().advance),
      title: 'Avanza automaticamente dopo la digitazione' })
  ];
}

export function setGridLayer(block, ctx, layer) {
  ctx.gridState(block).layer = layer;
  document.querySelector(`[data-grid="${block.id}"]`)?.dispatchEvent(new Event('grid-layer', { bubbles: true }));
  ctx.renderTools();
  ctx.focusActive();
}
