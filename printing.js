import { el } from './ui.js';
import { gridElement } from './grid.js';
import { staticFormula } from './expressions.js';
import { columnSigns, gridKey, hasRightColumnLayout, isGrid } from './model.js';

export function headerNode(settings) {
  const values = [['Nome', settings.name], ['Classe', settings.className],
    ['Data', settings.date], ['Materia', settings.subject]];
  return el('div', { class: 'paper-header' }, ...values.map(([label, value]) => el('span', {},
    el('b', { text: label }), document.createTextNode(` ${value || '────────'}`)
  )));
}

function splitGrid(block, first, count) {
  const last = first + count;
  const cells = {};
  for (const [key, cell] of Object.entries(block.cells)) {
    const [r, c] = key.split(',').map(Number);
    if (r >= first && r < last) cells[gridKey(r - first, c)] = cell;
  }
  const lines = block.lines.flatMap(line => {
    if (line.axis === 'h') return line.r >= first && line.r <= last ? [{ ...line, r: line.r - first }] : [];
    const start = Math.max(line.r, first);
    const end = Math.min(line.r + line.length, last);
    return end > start ? [{ ...line, r: start - first, length: end - start }] : [];
  });
  return { ...block, cells, lines, rows: count };
}

export async function buildPrint(doc, root) {
  root.replaceChildren();
  root.style.setProperty('--square', `${doc.settings.cellSize}px`);
  root.style.setProperty('--formula-size', `${doc.settings.fontSize}px`);
  await document.fonts.ready;
  let page;
  let body;
  let count;
  const squared = doc.settings.printSquared;

  function startPage() {
    page = el('article', { class: `print-sheet${squared ? ' squared' : ''}` });
    body = el('div', { class: 'print-body' });
    if (doc.settings.header.enabled) body.append(headerNode(doc.settings.header));
    page.append(body);
    root.append(page);
    count = 0;
  }

  function adjustWidth(node) {
    for (const formula of node.querySelectorAll('.static-formula')) {
      const room = formula.clientWidth;
      if (room && formula.scrollWidth > room) {
        formula.style.fontSize = `${Math.max(1, doc.settings.fontSize * (room - 4) / formula.scrollWidth)}px`;
      }
    }
  }

  function hasRoom() {
    return body.scrollHeight <= body.clientHeight + 1;
  }

  function place(node) {
    body.append(node);
    adjustWidth(node);
    if (count && !hasRoom()) {
      startPage();
      body.append(node);
    }
    count++;
  }

  function placeText(value) {
    if (!value) return;
    let offset = 0;
    while (offset < value.length) {
      const node = el('p', { class: 'print-text', text: value.slice(offset) });
      body.append(node);
      if (hasRoom()) {
        count++;
        return;
      }
      let lo = 0;
      let hi = value.length - offset;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        node.textContent = value.slice(offset, offset + mid);
        if (hasRoom()) lo = mid;
        else hi = mid - 1;
      }
      if (lo) {
        const end = offset + lo;
        const space = value.slice(offset, end).search(/\s\S*$/);
        const length = space > lo - 24 && space > 0 ? space + 1 : lo;
        node.textContent = value.slice(offset, offset + length);
        offset += length;
      } else {
        node.remove();
      }
      if (!lo && !count) {
        node.textContent = value.slice(offset, offset + 1);
        body.append(node);
        offset++;
      }
      startPage();
    }
  }

  // Load math fonts and image dimensions before measuring page breaks.
  const warmup = el('div', { class: 'print-warmup' },
    staticFormula(String.raw`x+\frac{1}{2}+\sqrt[3]{y}+\boldsymbol{x}+\mathbb{R}`));
  root.append(warmup);
  const css = await document.fonts.ready;
  await Promise.allSettled([...css].filter(font => font.family.startsWith('KaTeX')).map(font => font.load()));
  const images = new Map();
  await Promise.all(doc.pages.flatMap(modelPage => modelPage.blocks.filter(block => block.type === 'image' && block.source)
    .map(async block => {
      const img = new Image();
      img.src = block.source;
      img.alt = block.alt;
      try { await img.decode(); images.set(block.id, img); } catch {}
    })));
  warmup.remove();

  for (const modelPage of doc.pages) {
    startPage();
    for (const block of modelPage.blocks) {
      if (block.type === 'title') place(el('h1', { class: 'print-title', text: block.text }));
      if (block.type === 'text') placeText(block.text);
      if (block.type === 'space') {
        const space = el('div', { class: 'print-space' });
        space.style.height = `${block.height}px`;
        place(space);
      }
      if (block.type === 'image' && images.has(block.id)) {
        const figure = el('figure', { class: 'print-image' }, images.get(block.id));
        if (block.alt) figure.append(el('figcaption', { text: block.alt }));
        place(figure);
      }
      if (block.type === 'math') {
        block.steps.forEach((step, index) => {
          const line = el('div', { class: `print-equation${index === 0 ? ' first-step' : ''}` },
            el('div', { class: 'print-number', text: index === 0 && block.number ? block.number : '' }),
            el('div', { class: 'print-equal', text: step.equal ? '=' : '' }), staticFormula(step.latex)
          );
          place(line);
          if (step.note) placeText(step.note);
        });
      }
      if (isGrid(block)) {
        const rightLayout = hasRightColumnLayout(block);
        const notation = [...columnSigns(block)].map(([key, sign]) => [...key.split(',').map(Number), sign]);
        const unit = Math.min(doc.settings.cellSize, Math.floor(640 / (block.cols + (rightLayout ? 1 : 0))));
        if (block.number || block.note) {
          place(el('div', { class: 'print-grid-label' },
            el('b', { text: block.number }), el('span', { text: block.note })
          ));
        }
        let first = 0;
        while (first < block.rows) {
          const room = body.clientHeight - (body.lastElementChild?.offsetTop ?? 0) -
            (body.lastElementChild?.offsetHeight ?? 0);
          const fit = Math.floor((room - 20) / unit);
          if (fit < 1 && count) { startPage(); continue; }
          const length = Math.min(Math.max(1, fit), block.rows - first);
          const signs = new Map(notation.filter(([r]) => r >= first && r < first + length)
            .map(([r, c, sign]) => [gridKey(r - first, c), sign]));
          const grid = gridElement(splitGrid(block, first, length), undefined, undefined,
            { carryRow: rightLayout && first === 0, signs });
          grid.style.setProperty('--cell', `${unit}px`);
          place(el('div', { class: 'print-grid' }, grid));
          first += length;
        }
      }
    }
  }
  root.querySelectorAll('.print-sheet').forEach((sheet, index, pages) => {
    sheet.append(el('div', { class: 'print-page-number', text: `${index + 1} / ${pages.length}` }));
  });
}
