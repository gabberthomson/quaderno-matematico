export const FORMAT = 'qmath';
export const VERSION = 1;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const colors = {
  yellow: ['#ffec9e', 'Giallo'],
  green: ['#c5f0d7', 'Verde'],
  blue: ['#cce8ff', 'Azzurro'],
  pink: ['#f9d1e4', 'Rosa']
};
export const labels = {
  title: 'Titolo', text: 'Testo', math: 'Espressione', column: 'Operazione in colonna',
  grid: 'Griglia libera', image: 'Immagine', space: 'Spazio vuoto'
};
export const templates = {
  add: ['Addizione', '+'], subtract: ['Sottrazione', '−'],
  multiply: ['Moltiplicazione', '×'], divide: ['Divisione', ':']
};

export const uid = () => crypto.randomUUID();
export const clone = (value) => structuredClone(value);
export const newStep = (latex = '', equal = false) => ({ id: uid(), latex, equal, note: '', done: false });

export function newBlock(type, template = 'add') {
  const base = { id: uid(), type };
  if (type === 'math') return { ...base, number: '', steps: [newStep()] };
  if (type === 'title' || type === 'text') return { ...base, text: '' };
  if (type === 'space') return { ...base, height: 72 };
  if (type === 'image') return { ...base, source: '', alt: '' };
  const grid = {
    ...base, number: '', note: '', rows: type === 'grid' ? 8 : 7, cols: 12, cells: {}, lines: []
  };
  if (type === 'column') {
    grid.template = template;
    grid.done = false;
    if (template === 'add' || template === 'multiply') {
      grid.columnLayout = 'right';
      grid.rows++;
      grid.lines.push({ axis: 'h', r: 3, c: 0, length: grid.cols });
    } else if (template === 'divide') {
      grid.lines.push({ axis: 'v', r: 0, c: 7, length: 5 }, { axis: 'h', r: 2, c: 7, length: 5 });
    } else {
      grid.cells['1,0'] = { main: templates[template][1] };
      grid.lines.push({ axis: 'h', r: 2, c: 0, length: 12 });
    }
  }
  return grid;
}

export const newPage = () => ({ id: uid(), name: '', blocks: [] });

export function newDocument(title = 'Quaderno senza titolo') {
  return {
    format: FORMAT, version: VERSION, id: uid(), title,
    settings: { squared: true, printSquared: false, cellSize: 28, fontSize: 24, advance: true,
      header: { enabled: false, name: '', className: '', date: '', subject: '' } },
    pages: [newPage()]
  };
}

export function duplicate(block) {
  const copy = clone(block);
  copy.id = uid();
  copy.steps?.forEach(step => { step.id = uid(); step.done = false; });
  if (copy.type === 'column') copy.done = false;
  return copy;
}

export const pageLabel = (page, index) => page.name.trim() || `Pagina ${index + 1}`;
export const gridKey = (r, c) => `${r},${c}`;
export const isGrid = block => block?.type === 'grid' || block?.type === 'column';
export const hasRightColumnLayout = block =>
  block.type === 'column' && block.columnLayout === 'right' &&
  (block.template === 'add' || block.template === 'multiply');

export function columnSeparator(block, after = 1) {
  const numbers = Object.entries(block.cells).flatMap(([key, cell]) =>
    /[0-9]/.test(cell.main ?? '') ? [key.split(',').map(Number)] : []);
  return block.lines.filter(line => line.axis === 'h' && line.r > after &&
    numbers.every(([r, c]) => r >= line.r || (c >= line.c && c < line.c + line.length)))
    .sort((a, b) => a.r - b.r || b.length - a.length)[0];
}

export function columnSigns(block) {
  const signs = new Map();
  if (!hasRightColumnLayout(block)) return signs;
  const separator = columnSeparator(block);
  if (!separator) return signs;

  const last = separator.r - 1;
  const values = r => Array.from({ length: block.cols }, (_, c) => block.cells[gridKey(r, c)]?.main ?? '');
  const hasDigit = value => /^[0-9]$/.test(value);
  function place(r, row, sign) {
    if (!row.some(hasDigit) || row.includes(sign) || (sign === '×' && row.some(value => /^[xX*]$/.test(value)))) return;
    const after = row.findLastIndex(value => /^[0-9,.]$/.test(value)) + 1;
    if (!row[after]) signs.set(gridKey(r, after), sign);
  }
  for (let r = 1; r < last; r++) {
    const row = values(r);
    if (!row.some(hasDigit)) continue;
    place(r, row, templates[block.template][1]);
    break;
  }
  place(last, values(last), '=');
  return signs;
}

const str = (value, limit = 10000) => typeof value === 'string' ? value.slice(0, limit) : '';
const num = (value, min, max, fallback) =>
  Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback;
const validImage = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

export function parseDocument(text) {
  if (text.length > MAX_FILE_BYTES) throw Error('Il documento supera la dimensione consentita.');
  const raw = JSON.parse(text);
  if (raw?.format !== FORMAT || raw.version !== VERSION ||
      !Array.isArray(raw.pages) || raw.pages.length === 0) {
    throw Error('Il file non è un quaderno compatibile.');
  }
  const doc = newDocument(str(raw.title, 160));
  const ids = new Set();
  const id = (value) => {
    const next = typeof value === 'string' && /^[\w-]{1,80}$/.test(value) && !ids.has(value) ? value : uid();
    ids.add(next);
    return next;
  };
  doc.id = id(raw.id);
  const settings = raw.settings ?? {};
  const header = settings.header ?? {};
  doc.settings = {
    squared: settings.squared !== false, printSquared: !!settings.printSquared,
    cellSize: num(settings.cellSize, 20, 42, 28), fontSize: num(settings.fontSize, 18, 38, 24),
    advance: settings.advance !== false,
    header: { enabled: !!header.enabled, name: str(header.name, 120), className: str(header.className, 80),
      date: str(header.date, 40), subject: str(header.subject, 120) }
  };
  doc.pages = raw.pages.map(page => {
    if (!Array.isArray(page?.blocks)) throw Error('Una pagina del quaderno è danneggiata.');
    return { id: id(page.id), name: str(page.name, 100), blocks: page.blocks.map(value => {
      if (!Object.hasOwn(labels, value?.type ?? '')) throw Error('Il documento contiene un blocco sconosciuto.');
      const block = { id: id(value.id), type: value.type };
      if (value.type === 'title' || value.type === 'text') return { ...block, text: str(value.text, 200000) };
      if (value.type === 'space') return { ...block, height: num(value.height, 24, 480, 72) };
      if (value.type === 'image') {
        return { ...block, source: typeof value.source === 'string' &&
          value.source.length < MAX_IMAGE_BYTES * 1.4 && validImage.test(value.source) ? value.source : '',
          alt: str(value.alt, 240) };
      }
      block.number = str(value.number, 20);
      if (value.type === 'math') {
        block.steps = Array.isArray(value.steps) ? value.steps.map(s => ({
          id: id(s?.id), latex: str(s?.latex, 100000), equal: !!s?.equal, note: str(s?.note, 4000),
          done: s?.done === true
        })) : [];
        if (!block.steps.length) block.steps.push(newStep());
        return block;
      }
      block.note = str(value.note, 4000);
      block.rows = num(value.rows, 1, 60, 8);
      block.cols = num(value.cols, 1, 60, 12);
      if (Object.hasOwn(templates, value.template ?? '')) block.template = value.template;
      if (value.columnLayout === 'right' && block.type === 'column' &&
          (block.template === 'add' || block.template === 'multiply')) {
        block.columnLayout = 'right';
      }
      if (block.type === 'column') block.done = value.done === true;
      block.cells = {};
      for (const [key, cell] of Object.entries(value.cells ?? {})) {
        const [r, c] = key.split(',').map(Number);
        if (!/^\d{1,2},\d{1,2}$/.test(key) || r >= block.rows || c >= block.cols || !cell) continue;
        block.cells[gridKey(r, c)] = {
          main: str(cell.main, 8), top: str(cell.top, 24), bottom: str(cell.bottom, 24),
          strike: !!cell.strike, color: Object.hasOwn(colors, cell.color ?? '') ? cell.color : ''
        };
      }
      block.lines = Array.isArray(value.lines) ? value.lines.filter(line => {
        if (!line || !Number.isInteger(line.r) || !Number.isInteger(line.c) ||
            !Number.isInteger(line.length) || line.length < 1 || line.r < 0 || line.c < 0) return false;
        if (line.axis === 'h') return line.r <= block.rows && line.c + line.length <= block.cols;
        return line.axis === 'v' && line.c <= block.cols && line.r + line.length <= block.rows;
      }).map(({ axis, r, c, length }) => ({ axis, r, c, length })) : [];
      return block;
    }) };
  });
  return doc;
}

export function demoDocument() {
  const doc = newDocument('Matematica · Esempi');
  const first = doc.pages[0];
  first.name = 'Espressioni';
  const second = newPage();
  second.name = 'Operazioni in colonna';
  doc.pages.push(second);
  first.blocks.push(
    { ...newBlock('title'), text: 'Espressioni e frazioni' },
    { ...newBlock('text'), text: 'Premi Invio per scrivere il prossimo passaggio su una riga vuota. Usa Maiusc + Invio per partire da una copia della formula.' },
    { ...newBlock('math'), number: '1', steps: [
      newStep(String.raw`\left(\frac{3}{4}+\frac{1}{2}\right)^{2}-\frac{1}{16}`),
      newStep(String.raw`\left(\frac{3}{4}+\frac{2}{4}\right)^{2}-\frac{1}{16}`, true)
    ] },
    { ...newBlock('math'), number: '2', steps: [newStep(String.raw`\frac{2x-1}{3}=\frac{x+5}{6}`)] }
  );
  const addition = { ...newBlock('column', 'add'), number: '1', note: 'Esempio di riporto' };
  const subtraction = { ...newBlock('column', 'subtract'), number: '2', note: 'Esempio di prestito' };
  Object.assign(addition.cells, {
    '0,5': { top: '1' }, '1,5': { main: '2' }, '1,6': { main: '7' },
    '2,5': { main: '1' }, '2,6': { main: '8' }, '3,5': { main: '4' }, '3,6': { main: '5' }
  });
  Object.assign(subtraction.cells, {
    '0,5': { main: '5', top: '4', strike: true }, '0,6': { main: '2', top: '12' },
    '1,5': { main: '2' }, '1,6': { main: '7' }, '2,5': { main: '2' }, '2,6': { main: '5' }
  });
  second.blocks.push({ ...newBlock('title'), text: 'Operazioni in colonna' }, addition, subtraction);
  return doc;
}
