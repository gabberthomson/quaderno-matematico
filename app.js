import { button, el, icon, input, select, tool } from './ui.js';
import {
  clone, demoDocument, duplicate, hasRightColumnLayout, isGrid, labels, MAX_FILE_BYTES, MAX_IMAGE_BYTES, newBlock,
  newDocument, newPage, pageLabel, parseDocument, templates
} from './model.js';
import { decorateMath, expressionTools, renderExpression, staticFormula } from './expressions.js';
import { addAddend, clearPartialProduct, gridElement, gridKeypad, gridTools, markProductTotal, pasteGrid, setGridLayer } from './grid.js';
import { buildPrint, headerNode } from './printing.js';
import { digest, download, localData, native, request } from './platform.js';
import { checkExercises, paintFeedback, pendingFeedback, unavailableFeedback } from './step-feedback.js';
import { recognizeScreenshot } from './screenshot-import.js';

const $ = id => document.getElementById(id);
const sheet = $('sheet');
const scroller = $('workspace-scroll');
const dialog = $('dialog');
const printRoot = $('print-root');
const compactView = matchMedia('(max-width: 720px), (max-width: 950px) and (pointer: coarse)');
const glyphs = { title: 'title', text: 'text', math: 'math', column: 'grid', grid: 'grid', image: 'image', space: 'space' };
const activeLayout = { zoom: 1, tab: 'math', sidebar: true };
const gridStates = new Map();
const fields = new Map();
const clipboard = {};
let doc = demoDocument();
let pageId = doc.pages[0].id;
let blockId = doc.pages[0].blocks.find(block => block.type === 'math')?.id;
let stepId;
let exam = { active: false, blockOpen: true, blockPaste: true, hideRecent: true, hasPin: false };
let ready = false;
let history = [];
let future = [];
let group;
let dirty = false;
let autosaveTimer;
let statusTimer;
let revision = 0;
let recoveryRevision = -1;
let autosaveQueue = Promise.resolve();
let screenshotQueue = Promise.resolve();
let browserName = '';
let printBusy = false;
let restoreFocus;

function page() {
  return doc.pages.find(page => page.id === pageId) ?? doc.pages[0];
}

function block() {
  return page().blocks.find(block => block.id === blockId);
}

function activeStep() {
  const active = block();
  if (active?.type !== 'math') return null;
  return active.steps.find(step => step.id === stepId) ?? active.steps[0];
}

function gridState(block) {
  if (!gridStates.has(block.id)) {
    const r = hasRightColumnLayout(block) ? 1 : 0;
    gridStates.set(block.id, { r, c: 0, ar: r, ac: 0, layer: 'main' });
  }
  const state = gridStates.get(block.id);
  for (const key of ['r', 'ar']) state[key] = Math.min(state[key], block.rows - 1);
  for (const key of ['c', 'ac']) state[key] = Math.min(state[key], block.cols - 1);
  return state;
}

function snapshot() {
  return { data: JSON.stringify(doc), pageId, blockId, stepId };
}

function pushHistory(before) {
  history.push(before);
  let size = 0;
  let keep = 0;
  for (const item of history.toReversed()) {
    size += item.data.length;
    if (keep && (size > 64 * 1024 * 1024 || keep >= 80)) break;
    keep++;
  }
  history = history.slice(-keep);
  future = [];
  renderHistory();
}

function edit(key, perform) {
  const now = performance.now();
  const grouped = group?.key === key && now - group.time < 900;
  const before = grouped ? null : snapshot();
  perform();
  if (before && before.data !== JSON.stringify(doc)) pushHistory(before);
  group = { key, time: now };
  edited();
}

function change(perform, focus, redraw = true) {
  const before = snapshot();
  group = null;
  perform();
  if (before.data === JSON.stringify(doc)) return;
  pushHistory(before);
  edited();
  if (redraw) {
    render();
    const target = typeof focus === 'function' ? focus() : focus;
    if (target) goFocus(target);
  }
}

function travel(from, to) {
  if (!from.length) return;
  group = null;
  to.push(snapshot());
  const previous = from.pop();
  doc = parseDocument(previous.data);
  pageId = previous.pageId;
  blockId = previous.blockId;
  stepId = previous.stepId;
  edited();
  render();
  if (blockId) goFocus({ blockId, stepId });
}

function setStatus(text, error = false) {
  clearTimeout(statusTimer);
  const target = $('save-status');
  target.textContent = text;
  target.dataset.error = String(error);
}

function message(text, error = false) {
  setStatus(text, error);
  statusTimer = setTimeout(() => setStatus(dirty ? 'Modifiche da salvare' : 'Pronto'), 4200);
}

function edited() {
  dirty = true;
  revision++;
  setStatus('Modifiche da salvare');
  clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(autosave, 450);
}

function autosave() {
  clearTimeout(autosaveTimer);
  if (!dirty || revision === recoveryRevision) return autosaveQueue;
  const data = JSON.stringify(doc);
  const current = revision;
  const pageAtSave = pageId;
  const active = exam.active;
  autosaveQueue = autosaveQueue.catch(() => {}).then(async () => {
    try {
      if (new Blob([data]).size > MAX_FILE_BYTES) throw Error('Il quaderno supera 40 MB.');
      if (native) await request('autosave', { data, pageId: pageAtSave, exam: active });
      else await localData(active ? 'recovery-exam' : 'recovery', { data, pageId: pageAtSave, dirty: true });
      recoveryRevision = current;
      if (current === revision && dirty) setStatus('Recupero automatico pronto');
    } catch (error) {
      if (current === revision) setStatus(`Recupero non riuscito. ${error.message}`, true);
    }
  });
  return autosaveQueue;
}

function activate(id, target = {}) {
  const before = blockId;
  blockId = id;
  if (before !== id || target.stepId) stepId = target.stepId;
  const current = block();
  const tab = isGrid(current) ? 'grid' : current?.type === 'math' ? 'math' : activeLayout.tab;
  const changed = before !== id || tab !== activeLayout.tab;
  activeLayout.tab = tab;
  if (!changed) return;
  markActive();
  renderTools();
}

function markActive() {
  for (const card of sheet.querySelectorAll('.block')) card.classList.toggle('active-block', card.dataset.block === blockId);
  for (const item of $('block-list').querySelectorAll('button')) {
    if (item.dataset.target === blockId) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  }
  $('context-help').textContent = isGrid(block()) ? 'Frecce per spostarti · Maiusc + frecce per selezionare' :
    block()?.type === 'math' ? 'Invio inserisce una riga vuota · Maiusc + Invio duplica · S semplifica frazioni' : '';
}

function getMath() {
  const step = activeStep();
  return step ? fields.get(step.id) : null;
}

function focusBlock(id = blockId) {
  sheet.querySelector(`[data-block="${id}"]`)?.focus();
}

function goFocus(target) {
  if (!target?.blockId) return;
  activate(target.blockId, target);
  const current = block();
  if (!current) return;
  if (current.type === 'math') {
    const field = getMath();
    if (field) {
      field.focus();
      if (target.selection) field.selection = target.selection;
      else field.position = field.lastOffset;
      return;
    }
  }
  const card = sheet.querySelector(`[data-block="${current.id}"]`);
  (card?.querySelector('.cell-grid, .paper-edit, .image-choose, .space-height') ?? card)?.focus();
}

function focusActive() {
  if (block()?.type === 'math') getMath()?.focus();
  else goFocus({ blockId });
}

function toggleEqual() {
  const active = activeStep();
  if (!active) return;
  change(() => { active.equal = !active.equal; },
    { blockId, stepId: active.id, selection: getMath()?.selection });
}

const ctx = {
  activate, change, edit, gridState, getMath, toggleEqual, focusActive, focusBlock, clipboard,
  getBlock: block, settings: () => doc.settings, message, renderTools, addMenu, addBlock,
  canCheckSteps: () => ready && !exam.active
};

function renderHistory() {
  $('undo').disabled = history.length === 0;
  $('redo').disabled = future.length === 0;
}

function renderTools() {
  $('tab-math').setAttribute('aria-pressed', String(activeLayout.tab === 'math'));
  $('tab-grid').setAttribute('aria-pressed', String(activeLayout.tab === 'grid'));
  const current = activeLayout.tab === 'math' ? expressionTools(ctx) : gridTools(ctx);
  $('editing-tools').replaceChildren(...current);
}

function renderSidebar() {
  $('page-list').replaceChildren(...doc.pages.map((item, index) => {
    const node = button('', () => pickPage(item.id), { class: 'side-page',
      'aria-current': item.id === page().id ? 'page' : undefined });
    node.append(el('span', { class: 'page-chip', text: String(index + 1).padStart(2, '0') }),
      el('span', { class: 'side-page-label', text: pageLabel(item, index) }));
    return node;
  }));
  const index = doc.pages.indexOf(page());
  $('delete-page').disabled = doc.pages.length === 1;
  $('page-up').disabled = index === 0;
  $('page-down').disabled = index === doc.pages.length - 1;
  $('block-list').replaceChildren(...page().blocks.map(item => {
    const name = blockLabel(item);
    const node = button(name, () => {
      if (compactView.matches) setSidebar(false);
      goFocus({ blockId: item.id });
    }, {
      class: 'side-block', 'data-target': item.id, title: name
    }, glyphs[item.type]);
    return node;
  }));
  $('page-position').textContent = `Pagina ${index + 1} di ${doc.pages.length}`;
}

function blockLabel(item) {
  if (item.type === 'title' && item.text.trim()) return item.text.trim().split('\n')[0];
  const base = item.template ? templates[item.template]?.[0] ?? labels[item.type] : labels[item.type];
  return item.number ? `${base} ${item.number}` : base;
}

function render() {
  fields.clear();
  $('document-title').value = doc.title;
  renderSidebar();
  sheet.classList.toggle('squared', doc.settings.squared);
  sheet.style.setProperty('--square', `${doc.settings.cellSize}px`);
  sheet.style.setProperty('--formula-size', `${doc.settings.fontSize}px`);
  sheet.replaceChildren();
  if (doc.settings.header.enabled) sheet.append(headerNode(doc.settings.header));
  for (const item of page().blocks) sheet.append(renderBlock(item));
  sheet.append(button('Aggiungi blocco', () => addMenu(undefined, true), { class: 'add-on-sheet' }, 'plus'));
  for (const field of sheet.querySelectorAll('math-field')) fields.set(field.dataset.step, field);
  for (const edit of sheet.querySelectorAll('textarea')) autosize(edit);
  if (isGrid(block())) activeLayout.tab = 'grid';
  if (block()?.type === 'math') activeLayout.tab = 'math';
  renderHistory();
  renderTools();
  markActive();
  renderExam();
}

function autosize(area) {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight + 2}px`;
}

function renderGrid(item, card) {
  const hasCarry = item.type === 'column' && ['add', 'subtract', 'multiply'].includes(item.template);
  const editor = hasCarry ? el('form', { class: 'carry-editor', id: `carry-${item.id}`, hidden: true }) : undefined;
  const grid = gridElement(item, ctx, editor);
  const note = input('Annotazione griglia', item.note, value => edit(`nota:${item.id}`, () => { item.note = value; }),
    { class: 'grid-note', placeholder: 'Annotazione', maxlength: 4000 });
  card.append(el('div', { class: 'grid-scroll' }, grid), gridKeypad(grid));
  if (item.type !== 'column') {
    card.append(note);
    return;
  }

  const footer = el('div', { class: 'column-footer' }, note);
  if (editor) {
    const caption = item.template === 'subtract' ? 'Prestiti' : 'Riporti';
    const carry = button(caption, () => {
      activate(item.id);
      grid.dispatchEvent(new Event('grid-carry'));
    }, { class: 'small-button', title: 'Scegli dove scrivere (R)', 'aria-keyshortcuts': 'R',
      'aria-controls': editor.id, 'aria-expanded': 'false' });
    grid.addEventListener('grid-carry-state', () => carry.setAttribute('aria-expanded', String(!editor.hidden)));
    card.append(editor);
    footer.append(carry);
  }
  if (item.template === 'add') footer.append(button('Aggiungi addendo', () => {
    activate(item.id);
    addAddend(item, ctx);
  }, { class: 'small-button' }));
  if (item.template === 'multiply') {
    footer.append(button('Cancella parziale', () => {
      activate(item.id);
      clearPartialProduct(item, ctx);
    }, { class: 'small-button', title: 'Svuota la riga del prodotto parziale selezionato' }),
    button('Linea del totale', () => {
      activate(item.id);
      markProductTotal(item, ctx);
    }, { class: 'small-button', title: 'Aggiungi o rimuovi la linea sotto l’ultimo prodotto parziale' }));
  }

  const done = el('input', { type: 'checkbox', 'aria-label': 'Fatto, operazione in colonna' });
  const feedback = el('div', { class: 'step-feedback', role: 'status', hidden: true });
  let version = 0;
  async function check() {
    const current = ++version;
    done.checked = item.done;
    feedback.hidden = true;
    if (!item.done || !ctx.canCheckSteps()) return;
    paintFeedback(feedback, pendingFeedback);
    let result;
    try { [[result]] = await checkExercises([item]); } catch {}
    if (current === version && feedback.isConnected && ctx.canCheckSteps()) {
      paintFeedback(feedback, result ?? unavailableFeedback);
    }
  }
  done.onchange = () => {
    change(() => { item.done = done.checked; }, null, false);
    void check();
  };
  grid.addEventListener('grid-edit', () => { void check(); });
  footer.append(el('label', { class: 'step-done' }, done, 'Fatto'));
  card.append(footer, feedback);
  void check();
}

function renderBlock(item) {
  const card = el('article', { class: `block block-${item.type}`, 'data-block': item.id,
    'aria-label': blockLabel(item), tabindex: -1,
    onfocusin: () => activate(item.id),
    onpointerdown: () => activate(item.id)
  });
  const blocks = page().blocks;
  const index = blocks.indexOf(item);
  const up = tool('up', 'Sposta blocco in alto', () => reorderBlock(item, -1));
  const down = tool('down', 'Sposta blocco in basso', () => reorderBlock(item, 1));
  up.disabled = index === 0;
  down.disabled = index === blocks.length - 1;
  const controls = el('div', { class: 'block-controls', role: 'group', 'aria-label': 'Azioni blocco' },
    up, down, tool('copy', 'Duplica blocco', () => {
      const copy = duplicate(item);
      change(() => blocks.splice(index + 1, 0, copy), { blockId: copy.id });
    })
  );
  if (doc.pages.length > 1) controls.append(tool('arrow', 'Sposta blocco in un’altra pagina', () => moveBlock(item)));
  controls.append(tool('trash', 'Elimina blocco', () => change(() => {
    blocks.splice(index, 1);
    blockId = blocks[Math.min(index, blocks.length - 1)]?.id;
    stepId = undefined;
  }, () => ({ blockId }))));

  if (item.type === 'math' || isGrid(item)) {
    const number = input('Numero esercizio', item.number, value => {
      edit(`numero:${item.id}`, () => { item.number = value; });
      const entry = $('block-list').querySelector(`[data-target="${item.id}"]`);
      if (entry) {
        entry.querySelector('span').textContent = blockLabel(item);
        entry.title = blockLabel(item);
      }
    }, { placeholder: 'N.', maxlength: 20, class: 'exercise-number' });
    card.append(el('div', { class: 'exercise-heading' }, number,
      el('span', { class: 'exercise-type', text: item.template ? templates[item.template][0] : labels[item.type] })
    ));
  }
  if (item.type === 'math') card.append(renderExpression(item, ctx));
  if (isGrid(item)) renderGrid(item, card);
  if (item.type === 'title' || item.type === 'text') {
    const editor = el('textarea', { class: 'paper-edit', rows: 1, spellcheck: 'false',
      'aria-label': labels[item.type], maxlength: '200000', placeholder: labels[item.type] });
    editor.value = item.text;
    editor.addEventListener('input', () => {
      edit(`testo:${item.id}`, () => { item.text = editor.value; });
      autosize(editor);
      if (item.type === 'title') {
        const entry = $('block-list').querySelector(`[data-target="${item.id}"]`);
        if (entry) {
          entry.querySelector('span').textContent = blockLabel(item);
          entry.title = blockLabel(item);
        }
      }
    });
    card.append(editor);
  }
  if (item.type === 'image') {
    if (item.source) card.append(el('img', { class: 'paper-image', src: item.source, alt: item.alt, draggable: 'false' }));
    card.append(
      button(item.source ? 'Sostituisci immagine' : 'Scegli immagine', () => chooseImage(item), { class: 'image-choose small-button' }, 'image'),
      input('Descrizione immagine', item.alt, value => {
        edit(`alt:${item.id}`, () => { item.alt = value; });
        const image = card.querySelector('img');
        if (image) image.alt = value;
      }, { class: 'image-alt', placeholder: 'Descrizione immagine', maxlength: 240 })
    );
  }
  if (item.type === 'space') {
    const spacer = el('div', { class: 'space-area' });
    spacer.style.height = `${item.height}px`;
    const size = input('Altezza dello spazio', item.height, value => {
      edit(`spazio:${item.id}`, () => { item.height = Number(value); });
      spacer.style.height = `${value}px`;
    }, { type: 'range', min: 24, max: 480, step: 12, class: 'space-height' });
    card.append(spacer, el('label', { class: 'space-label' }, 'Altezza dello spazio', size));
  }
  card.append(controls);
  return card;
}

function reorderBlock(item, dir) {
  const blocks = page().blocks;
  const index = blocks.indexOf(item);
  const to = index + dir;
  if (to < 0 || to >= blocks.length) return;
  change(() => { [blocks[index], blocks[to]] = [blocks[to], blocks[index]]; }, { blockId: item.id });
}

function moveBlock(item) {
  const other = doc.pages.filter(candidate => candidate !== page());
  const menu = select('Pagina di destinazione',
    other.map(candidate => [candidate.id, pageLabel(candidate, doc.pages.indexOf(candidate))]),
    other[0]?.id, () => {});
  openDialog('Sposta blocco', el('label', { class: 'field-label' }, 'Pagina di destinazione', menu), [
    ['Annulla', closeDialog],
    ['Sposta', () => {
      const old = page();
      const next = other.find(candidate => candidate.id === menu.value);
      closeDialog();
      change(() => {
        old.blocks.splice(old.blocks.indexOf(item), 1);
        next.blocks.push(item);
        pageId = next.id;
        blockId = item.id;
      }, { blockId: item.id });
    }, true]
  ]);
}

function pickPage(id) {
  if (compactView.matches) setSidebar(false, true);
  if (page().id === id) return;
  pageId = id;
  blockId = page().blocks.find(item => isGrid(item) || item.type === 'math')?.id;
  stepId = undefined;
  group = null;
  scroller.scrollTop = 0;
  render();
  if (!compactView.matches) $('page-list').querySelector('[aria-current="page"]')?.focus();
}

function addPage() {
  const next = newPage();
  change(() => {
    doc.pages.splice(doc.pages.indexOf(page()) + 1, 0, next);
    pageId = next.id;
    blockId = undefined;
    stepId = undefined;
  });
  scroller.scrollTop = 0;
  if (compactView.matches) setSidebar(false, true);
  $('page-list').querySelector('[aria-current="page"]')?.focus();
}

function reorderPage(dir) {
  const index = doc.pages.indexOf(page());
  const target = index + dir;
  if (target < 0 || target >= doc.pages.length) return;
  change(() => { [doc.pages[index], doc.pages[target]] = [doc.pages[target], doc.pages[index]]; });
}

function deletePage() {
  if (doc.pages.length < 2) return;
  change(() => {
    const index = doc.pages.indexOf(page());
    doc.pages.splice(index, 1);
    pageId = doc.pages[Math.min(index, doc.pages.length - 1)].id;
    blockId = undefined;
    stepId = undefined;
  });
}

function duplicatePage() {
  const duplicatePage = { ...newPage(), name: page().name, blocks: page().blocks.map(duplicate) };
  change(() => {
    doc.pages.splice(doc.pages.indexOf(page()) + 1, 0, duplicatePage);
    pageId = duplicatePage.id;
    blockId = undefined;
    stepId = undefined;
  });
}

function addBlock(type, template) {
  const next = newBlock(type, template);
  change(() => {
    const blocks = page().blocks;
    const index = blocks.findIndex(item => item.id === blockId);
    blocks.splice(index < 0 ? blocks.length : index + 1, 0, next);
    blockId = next.id;
    stepId = undefined;
  }, { blockId: next.id });
}

function addMenu(filter, append = false) {
  const list = el('div', { class: 'menu-grid' });
  const add = (type, template) => {
    closeDialog();
    if (append) blockId = undefined;
    addBlock(type, template);
  };
  if (filter !== 'column') {
    for (const type of ['title', 'text', 'math', 'grid', 'image', 'space']) {
      list.append(button(labels[type], () => add(type), { class: 'menu-tile' }, glyphs[type]));
    }
    if (native && allowedOpen()) list.append(button('Da screenshot', () => {
      const picker = $('screenshot-file');
      picker.value = '';
      picker.onchange = () => {
        if (picker.files[0] && allowedOpen()) importScreenshot(picker.files[0], 'file');
      };
      closeDialog();
      picker.click();
    }, { class: 'menu-tile' }, 'image'));
    list.append(el('h3', { text: 'Operazioni in colonna' }));
  }
  for (const [key, [label, symbol]] of Object.entries(templates)) {
    const entry = button(label, () => add('column', key), { class: 'menu-tile' });
    entry.prepend(el('span', { class: 'menu-symbol', text: symbol, 'aria-hidden': 'true' }));
    list.append(entry);
  }
  openDialog(filter === 'column' ? 'Operazioni in colonna' : 'Aggiungi blocco', list, [['Chiudi', closeDialog]]);
}

function insertScreenshotBlocks(entries, destination, focus) {
  const incoming = entries.map(entry => {
    const item = newBlock(entry.type);
    if (entry.type === 'text') item.text = entry.content.trim().slice(0, 200000);
    else {
      item.number = (entry.number ?? '').trim().slice(0, 20);
      item.steps[0].latex = entry.content.trim().slice(0, 100000);
    }
    return item;
  });
  const active = document.activeElement;
  const editing = page() === destination && active?.matches('math-field, .cell-grid, .paper-edit');
  const selection = active?.matches('.paper-edit') ? [active.selectionStart, active.selectionEnd] : undefined;
  const target = focus ? { blockId: incoming[0].id } :
    editing ? { blockId, stepId, selection: getMath()?.selection } : null;
  change(() => {
    destination.blocks.push(...incoming);
    if (focus) {
      blockId = incoming[0].id;
      stepId = undefined;
    }
  }, target, page() === destination);
  if (!focus && editing && selection) document.activeElement?.setSelectionRange?.(...selection);
}

function importScreenshot(file, source = 'paste') {
  if (!/^image\/(png|jpeg|webp|gif|bmp)$/.test(file.type) || file.size > 25 * 1024 * 1024) {
    message('Scegli uno screenshot PNG, JPEG, WebP, GIF o BMP fino a 25 MB.', true);
    return;
  }
  const notebook = doc;
  const destination = page();
  const examMode = exam.active;
  const revisionAtPaste = revision;
  const activeAtPaste = blockId;
  const targetExists = () => doc === notebook && doc.pages.includes(destination) && exam.active === examMode;
  screenshotQueue = screenshotQueue.then(async () => {
    if (!targetExists()) return;
    setStatus('Luna sta leggendo lo screenshot…');
    const entries = await recognizeScreenshot(file, source, examMode);
    if (!targetExists()) return;
    if (!entries.length) {
      message('Luna non ha trovato esercizi leggibili nello screenshot.', true);
      return;
    }
    const focus = !dialog.open && page() === destination && blockId === activeAtPaste && revision === revisionAtPaste;
    insertScreenshotBlocks(entries, destination, focus);
    message(entries.length === 1 ? 'Luna ha aggiunto un blocco.' : `Luna ha aggiunto ${entries.length} blocchi.`);
  }).catch(error => {
    if (targetExists()) message(error.message, true);
  });
}

function chooseImage(item) {
  const picker = $('image-file');
  picker.value = '';
  picker.onchange = () => {
    const file = picker.files[0];
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
      message('Scegli un’immagine PNG, JPEG, WebP o GIF fino a 5 MB.', true);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (!page().blocks.includes(item)) return;
      change(() => { item.source = reader.result; }, { blockId: item.id });
    };
    reader.onerror = () => message('Immagine non leggibile.', true);
    reader.readAsDataURL(file);
  };
  picker.click();
}

function selectTab(tab) {
  activeLayout.tab = tab;
  if ((tab === 'math' && block()?.type !== 'math') || (tab === 'grid' && !isGrid(block()))) {
    const match = page().blocks.find(item => tab === 'math' ? item.type === 'math' : isGrid(item));
    if (match) goFocus({ blockId: match.id });
  }
  renderTools();
}

function openDialog(title, body, actions = [], options = {}) {
  if (!dialog.open) restoreFocus = document.activeElement;
  dialog.className = options.className ?? '';
  dialog.setAttribute('aria-labelledby', 'dialog-title');
  dialog.oncancel = event => {
    event.preventDefault();
    if (options.cancel) options.cancel();
    else closeDialog();
  };
  dialog.replaceChildren(
    el('header', { class: 'dialog-heading' }, el('h2', { id: 'dialog-title', text: title }),
      tool('close', 'Chiudi finestra', options.cancel ?? closeDialog)),
    el('div', { class: 'dialog-body' }, body),
    el('footer', { class: 'dialog-actions' }, ...actions.map(([label, action, primary]) =>
      button(label, action, { class: primary ? 'primary-button' : 'small-button' })))
  );
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('[autofocus], .dialog-body button, .dialog-body input, .dialog-body select')?.focus();
}

function closeDialog() {
  if (!dialog.open) return;
  dialog.close();
  restoreFocus?.focus?.({ preventScroll: true });
  restoreFocus = null;
}

function settingsMenu() {
  const settings = clone(doc.settings);
  const form = el('div', { class: 'settings-form' });
  const check = (label, current, action) => {
    const node = el('input', { type: 'checkbox' });
    node.checked = current;
    node.onchange = () => action(node.checked);
    return el('label', { class: 'check-label' }, node, label);
  };
  const slider = (label, current, min, max, action) => {
    const value = el('output', { text: `${current} px` });
    const slider = input(label, current, next => {
      action(Number(next));
      value.value = `${next} px`;
    }, { type: 'range', min, max });
    return el('label', { class: 'field-label' }, el('span', {}, label, ' ', value), slider);
  };
  form.append(
    check('Foglio a quadretti', settings.squared, value => { settings.squared = value; }),
    check('Stampa sfondo a quadretti', settings.printSquared, value => { settings.printSquared = value; }),
    slider('Dimensione dei quadretti', settings.cellSize, 20, 42, value => { settings.cellSize = value; }),
    slider('Dimensione delle formule', settings.fontSize, 18, 38, value => { settings.fontSize = value; }),
    check('Avanzamento automatico in griglia', settings.advance, value => { settings.advance = value; }),
    el('h3', { text: 'Intestazione del foglio' }),
    check('Mostra intestazione', settings.header.enabled, value => { settings.header.enabled = value; })
  );
  const header = el('div', { class: 'header-fields' });
  for (const [key, label] of [['name', 'Nome'], ['className', 'Classe'], ['date', 'Data'], ['subject', 'Materia']]) {
    header.append(el('label', { class: 'field-label' }, label,
      input(label, settings.header[key], value => { settings.header[key] = value; }, { maxlength: 120 })));
  }
  const name = input('Nome pagina', page().name, () => {}, { maxlength: 100 });
  form.append(header, el('label', { class: 'field-label' }, 'Nome della pagina corrente', name));
  openDialog('Impostazioni del foglio', form, [['Annulla', closeDialog], ['Applica', () => {
    closeDialog();
    change(() => { doc.settings = settings; page().name = name.value; });
  }, true]]);
}

function helpMenu() {
  const groups = [
    ['Quaderno', [
      ['Ctrl + N', 'Nuovo'], ['Ctrl + O', 'Apri'], ['Ctrl + S', 'Salva'], ['Ctrl + Maiusc + S', 'Salva con nome'],
      ['Ctrl + P', 'Anteprima di stampa'], ['Ctrl + Z / Ctrl + Y', 'Annulla / ripristina'],
      ['F2', 'Aggiungi blocco'], ['F6', 'Vai al blocco attivo'], ['Ctrl + Alt + M', 'Aggiungi espressione'], ['Ctrl + Alt + G', 'Aggiungi griglia'],
      ['F11', 'Schermo intero'], ['F1', 'Mostra queste scorciatoie']
    ]],
    ['Espressioni', [
      ['Invio', 'Inserisci un passaggio vuoto'], ['Maiusc + Invio', 'Duplica il passaggio'],
      ['Frecce', 'Sposta il cursore dentro e fuori dai gruppi'],
      ['Maiusc + frecce', 'Seleziona una parte della formula'], ['Alt + =', 'Mostra o nascondi l’uguale grafico'],
      ['Alt + X / Alt + A', 'Barra / barra e annota la selezione'], ['/, ^', 'Scrivi una frazione o una potenza'],
      ['S', 'Evidenzia i numeri da semplificare in un prodotto di frazioni'],
      ['Tab', 'Passa alla casella successiva della semplificazione'],
      ['→, poi /', 'Esci dalla frazione e usala come numeratore della frazione composta'],
      ['*', 'Scrivi il segno di moltiplicazione ×']
    ]],
    ['In colonna', [
      ['Frecce / Maiusc + frecce', 'Spostati / estendi la selezione'],
      ['Alt + frecce', 'Sposta le celle selezionate'], ['Tab / Maiusc + Tab', 'Cella a destra / a sinistra'],
      ['Invio', 'Riga successiva'], ['Alt + 1 / 2 / 3', 'Scrivi nella cella / sopra / sotto'],
      ['R', 'Scegli la casella per un riporto o un prestito'],
      ['Canc / Backspace', 'Cancella il contenuto del livello attivo'], ['Esc', 'Esci dalla griglia'],
      ['Ctrl + C / X / V', 'Copia / taglia / incolla']
    ]]
  ];
  openDialog('Scorciatoie da tastiera', el('div', { class: 'shortcuts' }, ...groups.map(([name, list]) =>
    el('section', {}, el('h3', { text: name }), el('dl', {}, ...list.flatMap(([key, text]) => [
      el('dt', {}, el('kbd', { text: key })), el('dd', { text })
    ])))
  )), [['Chiudi', closeDialog, true]]);
}

function zoom(next) {
  activeLayout.zoom = Math.max(.5, Math.min(1.75, next));
  sheet.style.zoom = activeLayout.zoom;
  $('zoom-label').textContent = `${Math.round(activeLayout.zoom * 100)}%`;
}

async function fullscreen() {
  try {
    if (native) await request('fullscreen');
    else if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen();
  } catch (error) { message(error.message, true); }
}

function cleanState(next, name = '', recovered = null) {
  doc = next;
  revision++;
  pageId = doc.pages.find(page => page.id === recovered?.pageId)?.id ?? doc.pages[0].id;
  blockId = page().blocks.find(item => isGrid(item) || item.type === 'math')?.id;
  stepId = undefined;
  gridStates.clear();
  history = [];
  future = [];
  group = null;
  dirty = !!recovered?.dirty;
  browserName = name;
  scroller.scrollTop = 0;
  render();
  setStatus(dirty ? 'Lavoro recuperato' : 'Pronto');
}

async function canReplace() {
  if (!dirty) return true;
  return new Promise(resolve => {
    const cancel = () => { closeDialog(); resolve(false); };
    openDialog('Salvare le modifiche?', el('p', { text: `Quaderno corrente: ${doc.title || 'Senza titolo'}` }), [
      ['Annulla', cancel],
      ['Continua senza salvare', () => { closeDialog(); resolve(true); }],
      ['Salva', async () => { closeDialog(); resolve(await saveDocument()); }, true]
    ], { cancel });
  });
}

async function replaceDocument(next, name = '', reset = true) {
  await autosaveQueue;
  clearTimeout(autosaveTimer);
  if (reset) {
    if (native) await request('resetFile', { exam: exam.active });
    else await localData(exam.active ? 'recovery-exam' : 'recovery', null);
  }
  cleanState(next, name);
}

async function newNotebook() {
  try {
    if (await canReplace()) await replaceDocument(newDocument());
  } catch (error) { message(error.message, true); }
}

const allowedOpen = () => !exam.active || !exam.blockOpen;
const allowedRecent = () => (!exam.active || !exam.hideRecent) && allowedOpen();
const isCheckable = block => block.type === 'math' || block.type === 'column';
const hasExercises = notebook => notebook.pages.some(page => page.blocks.some(isCheckable));

function renderExam() {
  $('file-open').disabled = !allowedOpen() && !allowedRecent();
  $('exam').setAttribute('aria-pressed', String(exam.active));
  $('exam').lastElementChild.textContent = exam.active ? 'Verifica attiva' : 'Modalità verifica';
  $('teacher-review').hidden = !ready || exam.active;
  $('teacher-review').disabled = !hasExercises(doc);
  document.body.classList.toggle('exam-active', exam.active);
}

async function openNotebook() {
  if (!allowedOpen() && !allowedRecent()) return;
  try {
    if (!await canReplace()) return;
    let recent = [];
    if (allowedRecent()) recent = native ? await request('recent') : (await localData('recent') ?? []);
    const items = el('div', { class: 'open-menu' });
    if (allowedOpen()) items.append(button('Scegli file .qmath', async () => {
      closeDialog();
      if (!native) {
        $('open-file').value = '';
        $('open-file').click();
        return;
      }
      try {
        const picked = await request('open');
        if (picked) await acceptNativeDocument(picked);
      } catch (error) { message(error.message, true); }
    }, { class: 'primary-button' }, 'folder'));
    if (!exam.active) items.append(button('Apri quaderno dimostrativo', async () => {
      closeDialog();
      try { await replaceDocument(demoDocument()); }
      catch (error) { message(error.message, true); }
    }, { class: 'small-button' }, 'math'));
    if (recent.length) {
      items.append(el('h3', { text: 'Recenti' }));
      for (const entry of recent) {
        items.append(button(entry.title, async () => {
          closeDialog();
          try {
            if (native) await acceptNativeDocument(await request('openRecent', { key: entry.key }));
            else await replaceDocument(parseDocument(entry.data), entry.title);
          } catch (error) { message(error.message, true); }
        }, { class: 'recent-item' }, 'folder'));
      }
    }
    openDialog('Apri quaderno', items, [['Chiudi', closeDialog]]);
  } catch (error) { message(error.message, true); }
}

async function acceptNativeDocument(picked) {
  const next = parseDocument(picked.data);
  await autosaveQueue;
  clearTimeout(autosaveTimer);
  await request('acceptOpen', { token: picked.token, exam: exam.active });
  await replaceDocument(next, '', false);
}

function extension(name) {
  const clean = name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/[. ]+$/g, '').slice(0, 100);
  if (!clean) return 'Quaderno.qmath';
  return /\.qmath$/i.test(clean) ? clean : `${clean}.qmath`;
}

function chooseDownloadName() {
  return new Promise(resolve => {
    const name = input('Nome del file', extension(doc.title), () => {}, { maxlength: 106, autofocus: true });
    const cancel = () => { closeDialog(); resolve(''); };
    const confirm = () => { closeDialog(); resolve(extension(name.value)); };
    name.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); confirm(); }
    };
    openDialog('Salva con nome', el('label', { class: 'field-label' }, 'Nome del file', name),
      [['Annulla', cancel], ['Salva', confirm, true]], { cancel });
  });
}

async function saveDocument(as = false) {
  try {
    const data = JSON.stringify(doc);
    if (new Blob([data]).size > MAX_FILE_BYTES) throw Error('Il quaderno supera 40 MB.');
    const current = revision;
    await autosaveQueue;
    if (native) {
      const completed = await request('save', { data, as, title: extension(doc.title), pageId, exam: exam.active });
      if (!completed) return false;
    } else {
      const filename = as ? await chooseDownloadName() : browserName || extension(doc.title);
      if (!filename) return false;
      download(data, filename);
      browserName = filename;
      const key = exam.active ? 'recovery-exam' : 'recovery';
      await localData(key, { data, pageId, dirty: false });
      if (!exam.active) {
        const records = (await localData('recent') ?? []).filter(entry => entry.key !== doc.id);
        await localData('recent', [{ key: doc.id, title: filename, data }, ...records].slice(0, 8));
      }
    }
    if (current === revision) {
      dirty = false;
      clearTimeout(autosaveTimer);
      setStatus('Salvato');
    }
    group = null;
    return true;
  } catch (error) {
    message(`Salvataggio non riuscito. ${error.message}`, true);
    return false;
  }
}

async function preparePrint(pdf = false, preview = false) {
  if (printBusy) return;
  printBusy = true;
  try {
    await buildPrint(clone(doc), printRoot);
    if (preview) {
      const content = el('div', { class: 'preview-sheets' }, ...[...printRoot.children].map(node => node.cloneNode(true)));
      content.style.cssText = printRoot.style.cssText;
      openDialog('Anteprima di stampa', content, [
        ['Chiudi', closeDialog],
        ['Esporta PDF', () => preparePrint(true)],
        ['Stampa', () => preparePrint(false), true]
      ], { className: 'preview-dialog' });
    } else if (native) {
      const result = await request(pdf ? 'pdf' : 'print', { title: doc.title, backgrounds: doc.settings.printSquared });
      if (result && pdf) message('PDF esportato');
    } else {
      if (pdf) {
        $('page-format').textContent = 'A4 · Scegli «Salva come PDF» nella stampa';
      }
      window.print();
      $('page-format').textContent = 'A4';
    }
  } catch (error) { message(`Stampa non riuscita. ${error.message}`, true); }
  finally { printBusy = false; }
}

function openReview(notebook) {
  const groups = notebook.pages.flatMap((page, index) => page.blocks
    .filter(isCheckable)
    .map((block, ordinal) => ({ page: pageLabel(page, index), block, number: block.number || ordinal + 1 })));
  const content = el('div', { class: 'review-content' });
  const status = el('p', { role: 'status', text: groups.length ? 'Controllo in corso…' : 'Il quaderno è privo di esercizi da controllare.' });
  content.append(status);
  openDialog('Correzione dei passaggi', content, [['Chiudi', closeDialog, true]], { className: 'review-dialog' });
  if (!groups.length) return;
  checkExercises(groups.map(group => group.block)).then(results => {
    if (!content.isConnected || !dialog.open) return;
    const outcomes = results.flat().map(({ status, comparison, checks = [] }) => {
      const statuses = [status, comparison?.status, ...checks.map(check => check.status)];
      if (statuses.includes('incorrect')) return 'incorrect';
      if (statuses.includes('review')) return 'review';
      return status;
    });
    const wrong = outcomes.filter(outcome => outcome === 'incorrect').length;
    const manual = outcomes.filter(outcome => outcome === 'review').length;
    const correct = outcomes.filter(outcome => outcome === 'correct').length;
    status.textContent = `${outcomes.length} controlli · ${correct} corretti · ${wrong} da ricontrollare · ${manual} da rivedere a mano`;
    groups.forEach(({ page, block, number }, index) => {
      const name = templates[block.template]?.[0] ?? labels[block.type];
      const section = el('section', { class: 'review-group' }, el('h3', { text: `${page} · ${name} ${number}` }));
      if (block.type === 'column') {
        const feedback = el('div');
        paintFeedback(feedback, results[index][0]);
        section.append(el('div', { class: 'grid-scroll' }, gridElement(block)), feedback);
        content.append(section);
        return;
      }
      const entries = el('ol', { class: 'review-steps' });
      block.steps.forEach((step, stepIndex) => {
        const note = el('div');
        paintFeedback(note, results[index][stepIndex]);
        const formula = el('div', { class: 'review-formula' },
          step.equal ? el('span', { text: '=' }) : '', staticFormula(step.latex)
        );
        entries.append(el('li', { class: 'review-step' },
          el('span', { class: 'review-step-label', text: `Passaggio ${stepIndex + 1}` }), formula, note));
      });
      section.append(entries);
      content.append(section);
    });
  }).catch(() => { status.textContent = unavailableFeedback.detail; });
}

function teacherReview() {
  if (exam.active || !ready) return;
  const caption = exam.hasPin ? 'PIN docente' : 'Imposta un PIN docente da 4 a 12 cifre';
  const pin = input(caption, '', () => {}, { type: 'password', inputmode: 'numeric',
    autocomplete: 'off', maxlength: 12, autofocus: true });
  const error = el('p', { class: 'form-error', role: 'alert' });
  const content = el('div', { class: 'settings-form' }, el('label', { class: 'field-label' }, caption, pin), error);
  let busy = false;
  const confirm = async () => {
    if (busy) return;
    if (!/^\d{4,12}$/.test(pin.value)) {
      error.textContent = 'Inserisci un PIN da 4 a 12 cifre.';
      return;
    }
    busy = true;
    try {
      const hash = await digest(pin.value);
      if (native) exam = await request('review', { hash });
      else {
        const stored = await localData('exam');
        if (stored?.hash && stored.hash !== hash) throw Error('PIN non valido.');
        exam = { ...exam, hasPin: true };
        await localData('exam', { ...exam, hash });
      }
      if (!content.isConnected || !dialog.open) return;
      pin.value = '';
      openReview(doc);
    } catch (failure) { error.textContent = failure.message; }
    finally { busy = false; }
  };
  pin.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); void confirm(); } };
  openDialog('Correzione docente', content, [['Annulla', closeDialog], ['Controlla tutti i passaggi', confirm, true]]);
}

function examMenu() {
  const error = el('p', { class: 'form-error', role: 'alert' });
  const pin = input('PIN docente', '', () => {}, { type: 'password', inputmode: 'numeric',
    autocomplete: 'off', maxlength: 12, autofocus: true });
  const content = el('div', { class: 'settings-form' },
    el('p', { text: 'Le impostazioni valgono all’interno di Quaderno Matematico. Le altre applicazioni restano accessibili.' })
  );
  const current = { ...exam };
  if (!exam.active) {
    content.append(el('p', { text: 'Durante la verifica, Fatto segna i passaggi e le operazioni completate. La correzione si apre quando il docente termina la verifica.' }));
    for (const [key, text] of [
      ['blockOpen', 'Disabilita l’apertura di documenti esistenti'],
      ['blockPaste', 'Consenti l’incollaggio solo dall’interno del quaderno'],
      ['hideRecent', 'Nascondi i documenti recenti']
    ]) {
      const check = el('input', { type: 'checkbox' });
      check.checked = current[key];
      check.onchange = () => { current[key] = check.checked; };
      content.append(el('label', { class: 'check-label' }, check, text));
    }
  }
  content.append(el('label', { class: 'field-label' }, 'PIN docente (da 4 a 12 cifre)', pin), error);
  let busy = false;
  const confirm = async () => {
    if (busy) return;
    if (!/^\d{4,12}$/.test(pin.value)) {
      error.textContent = 'Inserisci un PIN da 4 a 12 cifre.';
      pin.focus();
      return;
    }
    busy = true;
    try {
      await autosave();
      const active = !exam.active;
      const completed = active ? null : doc;
      const hash = await digest(pin.value);
      let recovery;
      if (native) {
        const result = await request('exam', { ...current, active, hash });
        exam = result.exam;
        recovery = result.recovery;
      } else {
        const stored = await localData('exam');
        if (!active && stored?.hash !== hash) throw Error('PIN non valido.');
        exam = { ...current, active, hasPin: true };
        await localData('exam', { ...exam, hash });
        recovery = active ? null : await localData('recovery');
        if (active) await localData('recovery-exam', null);
      }
      for (const key of Object.keys(clipboard)) delete clipboard[key];
      closeDialog();
      cleanState(recovery ? parseDocument(recovery.data) : newDocument(active ? 'Verifica di matematica' : undefined), '', recovery);
      pin.value = '';
      message(active ? 'Modalità verifica attiva' : 'Modalità verifica disattivata');
      if (completed && hasExercises(completed)) openReview(completed);
    } catch (failure) { error.textContent = failure.message; }
    finally { busy = false; }
  };
  pin.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); void confirm(); } };
  openDialog(exam.active ? 'Termina verifica' : 'Avvia modalità verifica', content,
    [['Annulla', closeDialog], [exam.active ? 'Termina verifica' : 'Avvia verifica', confirm, true]]);
}

function restrictedPaste() {
  return exam.active && exam.blockPaste;
}

function copyWithin(event) {
  if (!restrictedPaste()) return;
  const path = event.composedPath().filter(node => node instanceof Element);
  const target = path.find(node => node.matches('math-field, .cell-grid')) ??
    path.find(node => node.matches('input, textarea'));
  if (!target || target.matches('.cell-grid')) return;
  if (target.matches('math-field')) {
    if (target.selectionIsCollapsed) return;
    delete clipboard.grid;
    clipboard.content = { latex: target.getValue(target.selection, 'latex') };
  } else if (target.type !== 'password' && target.selectionEnd > target.selectionStart) {
    delete clipboard.grid;
    clipboard.content = { text: target.value.slice(target.selectionStart, target.selectionEnd) };
  }
}

function pasteWithin(event) {
  if (!restrictedPaste()) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  const path = event.composedPath().filter(node => node instanceof Element);
  const target = path.find(node => node.matches('math-field, .cell-grid')) ??
    path.find(node => node.matches('input, textarea'));
  if (!target) return;
  if (target.matches('.cell-grid')) {
    const active = block();
    if (isGrid(active)) pasteGrid(active, ctx, clipboard.grid);
  } else if (target.matches('math-field')) {
    if (clipboard.content) target.insert(clipboard.content.latex ?? clipboard.content.text, {
      format: clipboard.content.latex === undefined ? 'text' : 'latex'
    });
  } else if (target.type !== 'password' && clipboard.content && typeof target.selectionStart === 'number') {
    target.setRangeText(clipboard.content.text ?? clipboard.content.latex, target.selectionStart, target.selectionEnd, 'end');
    target.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

const desktopActions = [
  ['file-new', 'Nuovo', 'new', newNotebook, 'Ctrl+N'],
  ['file-open', 'Apri', 'folder', openNotebook, 'Ctrl+O'],
  ['file-save', 'Salva', 'save', () => saveDocument(), 'Ctrl+S'],
  ['file-save-as', 'Salva con nome', 'saveAs', () => saveDocument(true), 'Ctrl+Maiusc+S'],
  ['file-print', 'Stampa', 'print', () => preparePrint(false, true), 'Ctrl+P'],
  ['file-pdf', 'Esporta PDF', 'pdf', () => preparePrint(true), '']
];
document.querySelector('.file-tools').append(...desktopActions.map(([id, label, glyph, action, shortcut]) =>
  button(label, action, { id, title: shortcut ? `${label} (${shortcut})` : label, class: 'file-button' }, glyph)
));

function wire(id, glyph, action, label) {
  const node = $(id);
  if (glyph) node.append(icon(glyph, 18));
  if (label) node.append(el('span', { text: label }));
  node.addEventListener('click', action);
}

wire('undo', 'undo', () => travel(history, future));
wire('redo', 'redo', () => travel(future, history));
wire('tab-math', null, () => selectTab('math'));
wire('tab-grid', null, () => selectTab('grid'));
function setSidebar(open, restoreFocus = false) {
  activeLayout.sidebar = open;
  $('sidebar').hidden = !open;
  $('sidebar-dismiss').hidden = !(open && compactView.matches);
  $('workspace').inert = open && compactView.matches;
  $('toggle-sidebar').setAttribute('aria-expanded', String(open));
  if (restoreFocus) $('toggle-sidebar').focus({ preventScroll: true });
}

wire('toggle-sidebar', 'panel', () => setSidebar(!activeLayout.sidebar));
$('sidebar-dismiss').addEventListener('click', () => setSidebar(false, true));
compactView.addEventListener('change', () => setSidebar(!compactView.matches));
setSidebar(!compactView.matches);
wire('zoom-in', 'plus', () => zoom(activeLayout.zoom + .1));
wire('zoom-out', 'minus', () => zoom(activeLayout.zoom - .1));
wire('zoom-label', null, () => zoom(1));
wire('fullscreen', 'expand', fullscreen);
wire('add-page', 'plus', addPage);
wire('duplicate-page', 'copy', duplicatePage);
wire('page-up', 'up', () => reorderPage(-1));
wire('page-down', 'down', () => reorderPage(1));
wire('delete-page', 'trash', deletePage);
wire('add-block-side', 'plus', () => addMenu());
wire('settings', 'settings', settingsMenu, 'Impostazioni');
wire('exam', 'lock', examMenu, 'Modalità verifica');
wire('teacher-review', 'check', teacherReview, 'Correzione docente');
wire('help', 'help', helpMenu);
$('document-title').addEventListener('input', event =>
  edit('nome', () => { doc.title = event.target.value; })
);
$('open-file').addEventListener('change', async event => {
  if (!allowedOpen()) return;
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (file.size > MAX_FILE_BYTES) throw Error('Il quaderno supera 40 MB.');
    await replaceDocument(parseDocument(await file.text()), file.name);
  } catch (error) { message(error.message, true); }
});
document.addEventListener('keydown', event => {
  if (event.isComposing || dialog.open || event.defaultPrevented) return;
  const key = event.key.toLowerCase();
  if (key === 'escape' && compactView.matches && activeLayout.sidebar) {
    event.preventDefault();
    setSidebar(false, true);
    return;
  }
  const mod = event.ctrlKey || event.metaKey;
  let action;
  if (restrictedPaste() && (key === 'paste' || (mod && key === 'v') || (event.shiftKey && key === 'insert'))) {
    pasteWithin(event);
    return;
  }
  if (key === 'f1') action = helpMenu;
  else if (key === 'f2') action = () => addMenu();
  else if (key === 'f6') action = () => block() ? focusActive() : addMenu();
  else if (key === 'f11') action = fullscreen;
  else if (mod && event.altKey && key === 'm') action = () => addBlock('math');
  else if (mod && event.altKey && key === 'g') action = () => addBlock('grid');
  else if (mod && !event.altKey) {
    if (key === 'n') action = newNotebook;
    if (key === 'o') action = openNotebook;
    if (key === 's') action = () => saveDocument(event.shiftKey);
    if (key === 'p') action = () => preparePrint(false, true);
    if (key === 'z') action = () => event.shiftKey ? travel(future, history) : travel(history, future);
    if (key === 'y') action = () => travel(future, history);
  } else if (event.altKey && !mod) {
    if (key === '=' && activeStep()) action = toggleEqual;
    if (key === 'x' && activeStep()) action = () => decorateMath(ctx, false);
    if (key === 'a' && activeStep()) action = () => decorateMath(ctx, true);
    if (['1', '2', '3'].includes(key) && isGrid(block())) action = () =>
      setGridLayer(block(), ctx, ['main', 'top', 'bottom'][Number(key) - 1]);
  }
  if (action) {
    event.preventDefault();
    event.stopImmediatePropagation();
    void action();
  }
}, { capture: true });
document.addEventListener('copy', copyWithin, { capture: true });
document.addEventListener('cut', copyWithin, { capture: true });
document.addEventListener('paste', event => {
  if (restrictedPaste()) {
    pasteWithin(event);
    return;
  }
  if (!ready || dialog.open || event.defaultPrevented) return;
  const transfer = event.clipboardData;
  const image = [...(transfer?.files ?? [])].find(file => file.type.startsWith('image/')) ??
    [...(transfer?.items ?? [])].find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile();
  if (!image) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  importScreenshot(image);
}, { capture: true });
document.addEventListener('dragover', event => {
  if (restrictedPaste()) event.preventDefault();
}, { capture: true });
document.addEventListener('drop', event => {
  if (restrictedPaste()) { event.preventDefault(); event.stopImmediatePropagation(); }
}, { capture: true });
setInterval(() => { if (dirty) void autosave(); }, 15000);
document.addEventListener('visibilitychange', () => { if (document.hidden && dirty) void autosave(); });
window.addEventListener('pagehide', () => { if (dirty) void autosave(); });
window.chrome?.webview?.addEventListener('message', async ({ data }) => {
  if (data.event !== 'closing') return;
  await autosave();
  await request('closeReady');
});

render();
try {
  const startup = native ? await request('bootstrap') : null;
  const savedExam = native ? startup.exam : await localData('exam');
  if (savedExam) {
    const { hash, ...preferences } = savedExam;
    exam = { ...preferences, hasPin: native ? preferences.hasPin : !!hash };
  }
  ready = true;
  const recovered = native ? startup.recovery : await localData(exam.active ? 'recovery-exam' : 'recovery');
  if (startup?.initial) await acceptNativeDocument(startup.initial);
  else if (recovered?.data) cleanState(parseDocument(recovered.data), '', recovered);
  else if (exam.active) cleanState(newDocument('Verifica di matematica'));
  else renderExam();
} catch (error) {
  message(`Recupero non riuscito. ${error.message}`, true);
}

