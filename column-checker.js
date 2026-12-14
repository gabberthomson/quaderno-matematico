import { columnSeparator, gridKey, hasRightColumnLayout, templates } from './model.js';

const review = detail => ({ status: 'review', detail });
const digit = value => /^[0-9]$/.test(value);
const pow10 = exponent => 10n ** BigInt(exponent);
const normalized = { '-': '−', '–': '−', x: '×', X: '×', '*': '×', '/': ':', '÷': ':' };

function readRows(block, top, bottom, left, right, marker, { signed = false, allowDashes = false } = {}) {
  const rows = [];
  for (let r = top; r < bottom; r++) {
    const entries = [];
    for (let c = left; c < right; c++) {
      const value = block.cells[gridKey(r, c)]?.main;
      if (value) entries.push({ c, value: Object.hasOwn(normalized, value) ? normalized[value] : value });
    }
    if (!entries.length) continue;

    const parts = entries.filter(({ value }) => digit(value) || value === ',' || value === '.');
    const first = parts[0]?.c;
    const last = parts.at(-1)?.c;
    const sign = entries[0];
    const negative = signed && sign.value === '−' && sign.c < first;
    const dashes = allowDashes ? entries.filter(({ c, value }) => c > last && value === '−') : [];
    const invalid = entries.some(({ c, value }) =>
      !digit(value) && value !== ',' && value !== '.' &&
      !((c < first || c > last || first === undefined) &&
      (value === marker || value === '=' || (negative && c === sign.c) ||
      (allowDashes && c > last && value === '−'))));
    if (invalid) return null;
    if (!parts.length) continue;
    if (last - first + 1 !== parts.length) return null;
    const source = parts.map(({ value }) => value).join('').replace('.', ',');
    if (!/^\d+(,\d*)?$/.test(source)) return null;
    const [integer, decimals = ''] = source.split(',');
    const units = first + integer.length - 1;
    const lastDigit = decimals.length ? last : units;
    rows.push({ r, last: lastDigit, digits: integer.length + decimals.length, units, scale: decimals.length, dashes,
      value: BigInt(integer + decimals) * (negative ? -1n : 1n) });
  }
  return rows;
}

function checkCarries(block, operands, units, boundary, scale) {
  const carries = new Map();
  let carry = 0;
  for (let c = units + (scale ? scale + 1 : 0); c > 0; c--) {
    if (scale && c === units + 1) continue;
    const total = operands.reduce((sum, { r }) => {
      const value = block.cells[gridKey(r, c)]?.main ?? '';
      return digit(value) ? sum + Number(value) : sum;
    }, carry);
    carry = Math.floor(total / 10);
    const next = scale && c === units + 2 ? units : c - 1;
    if (carry) carries.set(next, carry);
  }
  const entered = new Map();
  const strip = hasRightColumnLayout(block);
  for (const [key, { top }] of Object.entries(block.cells)) {
    const [r, c] = key.split(',').map(Number);
    if (r >= boundary || (strip && r !== 0) || !top) continue;
    if (!entered.has(c)) entered.set(c, []);
    entered.get(c).push(top);
  }
  if (!entered.size) return;

  const wrong = [...entered].filter(([c, notes]) =>
    notes.length !== 1 || notes[0] !== String(carries.get(c) ?? '')).map(([c]) => c + 1);
  if (wrong.length) return { status: 'incorrect', detail: wrong.length === 1
    ? `Ricontrolla il riporto nella colonna ${wrong[0]} (contando da sinistra).`
    : `Ricontrolla i riporti nelle colonne ${wrong.sort((a, b) => a - b).join(', ')} (contando da sinistra).` };
  if ([...carries.keys()].some(c => !entered.has(c))) {
    return review('I riporti scritti sono corretti. Ne manca qualcuno.');
  }
  return { status: 'correct', detail: 'I riporti scritti sono corretti.' };
}

function checkBorrows(block, [first, second], negative) {
  const strip = hasRightColumnLayout(block);
  const entered = Object.entries(block.cells).flatMap(([key, { top }]) => {
    const [r, c] = key.split(',').map(Number);
    return top && (r === first.r || (strip && r === 0)) ? [[c, top]] : [];
  });
  if (!entered.length) return;
  if (negative) return review('Controlla a mano i prestiti di questa sottrazione con risultato negativo.');

  const expected = new Map();
  const { units } = first;
  let given = 0;
  for (let c = Math.max(first.last, second.last); c >= 0; c--) {
    if (c === units + 1) continue;
    const minuend = block.cells[gridKey(first.r, c)]?.main ?? '';
    const subtrahend = block.cells[gridKey(second.r, c)]?.main ?? '';
    const original = digit(minuend) ? Number(minuend) : 0;
    const afterGiving = original - given;
    given = afterGiving < (digit(subtrahend) ? Number(subtrahend) : 0) ? 1 : 0;
    const replacement = afterGiving + given * 10;
    if (replacement !== original) expected.set(c, String(replacement));
  }
  const wrong = [...new Set(entered.filter(([c, value]) => value !== expected.get(c)).map(([c]) => c + 1))]
    .sort((a, b) => a - b);
  if (wrong.length) return { status: 'incorrect', detail: wrong.length === 1
    ? `Ricontrolla il prestito nella colonna ${wrong[0]} (contando da sinistra).`
    : `Ricontrolla i prestiti nelle colonne ${wrong.join(', ')} (contando da sinistra).` };
  const written = new Set(entered.map(([c]) => c));
  if ([...expected.keys()].some(c => !written.has(c))) {
    return review('I prestiti scritti sono corretti. Ne manca qualcuno.');
  }
  return { status: 'correct', detail: 'I prestiti scritti sono corretti.' };
}

function partialProducts(first, second, rows, start) {
  const digits = [...String(second.value).padStart(second.digits, '0')].reverse();
  const expected = digits.map((digit, place) => ({ digit: Number(digit), place,
    value: first.value * BigInt(digit) * pow10(place) }));
  const matches = [];
  if (!rows.length) return { matches };
  if (rows.some(row => row.scale)) {
    return { matches, feedback: review('Per controllare i prodotti parziali, scrivili come interi prima di mettere la virgola nel totale.') };
  }
  let index = 0;
  let nextRow = start;
  let missing = false;
  const wrong = [];
  for (const row of rows) {
    const gaps = row.r - nextRow;
    if (gaps) {
      missing ||= expected.slice(index, index + gaps).some(product => product.value !== 0n);
      index += gaps;
    }
    nextRow = row.r + 1;
    const shift = first.last - row.units;
    const value = shift < 0 ? null : row.value * pow10(shift);
    while (value !== 0n && expected[index]?.value === 0n) index++;
    const product = expected[index++];
    if (!product || product.value !== value || row.dashes.some(({ c }) => c > first.last)) wrong.push(row.r + 1);
    if (product && shift >= 0) matches.push({ ...product, row: row.r, anchor: first.last - product.place });
  }
  if (wrong.length) {
    const detail = wrong.length === 1 ? `Ricontrolla il prodotto parziale alla riga ${wrong[0]} e il suo allineamento.`
      : `Ricontrolla i prodotti parziali alle righe ${wrong.join(', ')} e il loro allineamento.`;
    return { matches, feedback: { status: 'incorrect', detail } };
  }
  const feedback = missing || expected.slice(index).some(product => product.value !== 0n)
    ? review('Completa i prodotti parziali.')
    : { status: 'correct', detail: 'I prodotti parziali sono corretti.' };
  return { matches, feedback };
}

function multiplicationCarries(block, first, second, result, matches) {
  const expected = new Map();
  const numeral = [...String(first.value).padStart(first.digits, '0')].reverse();
  function carryValues(anchor, factor, comma = -1) {
    let c = anchor;
    let carry = 0;
    const notes = new Map();
    for (const digit of numeral) {
      carry = Math.floor((Number(digit) * factor + carry) / 10);
      c--;
      if (c === comma) c--;
      if (carry && c >= 0) notes.set(c, carry);
    }
    return notes;
  }
  const sharedRow = hasRightColumnLayout(block) ? 0 : first.r;
  const entries = Object.entries(block.cells).flatMap(([key, { top }]) =>
    top ? [[...key.split(',').map(Number), top]] : []);
  const sharedNotes = entries.filter(([r]) => r === sharedRow);
  const factors = [...new Set(String(second.value).padStart(second.digits, '0'))].map(Number);
  const shared = factors.map(factor => carryValues(first.last, factor, first.scale ? first.units + 1 : -1));
  const agrees = (notes, c, value) => /^\d+$/.test(value) && Number(value) === (notes.get(c) ?? 0);
  const compatible = second.digits === 1 ? shared[0]
    : shared.find(notes => sharedNotes.every(([, c, top]) => agrees(notes, c, top)));
  if (compatible) expected.set(sharedRow, compatible);
  if (second.digits === 1 && result && !result.scale) {
    expected.set(result.r, carryValues(result.last, Number(second.value)));
  }
  for (const { row, anchor, digit } of matches) expected.set(row, carryValues(anchor, digit));

  const wrong = [];
  let checked = false;
  let ambiguous = false;
  for (const [r, c, top] of entries) {
    if (!expected.has(r) || !/^\d+$/.test(top)) {
      ambiguous = true;
      continue;
    }
    checked = true;
    if (!agrees(expected.get(r), c, top)) wrong.push(`riga ${r + 1}, colonna ${c + 1}`);
  }
  if (wrong.length) return { status: 'incorrect', detail: `Ricontrolla i riporti: ${wrong.join(' · ')}.` };
  if (ambiguous) return review('Alcuni riporti non sono associati a una riga di calcolo. Con più cifre nel secondo fattore puoi scriverli sopra ogni prodotto parziale.');
  if (checked) return { status: 'correct', detail: 'I riporti scritti sono corretti.' };
}

function checkDivision(block) {
  const layout = block.lines.find(line => line.axis === 'v' && line.r === 0 && line.c > 0 && line.c < block.cols);
  const bar = layout && block.lines.find(line => line.axis === 'h' && line.c === layout.c && line.r > 0);
  if (!bar) return review('Usa la linea a squadra del modello per separare i termini della divisione.');
  const left = readRows(block, 0, block.rows, 0, layout.c, ':');
  const right = readRows(block, 0, bar.r, layout.c, block.cols, ':');
  const quotients = readRows(block, bar.r, block.rows, layout.c, block.cols, ':');
  if (!left?.length || right?.length !== 1 || quotients?.length !== 1) {
    return review('Scrivi il dividendo a sinistra, il divisore in alto a destra e il quoziente sotto il divisore.');
  }
  const dividend = left[0];
  const divisor = right[0];
  const quotient = quotients[0];
  const remainder = left.length > 1 ? left.at(-1) : { value: 0n, scale: 0 };
  const scale = Math.max(dividend.scale, divisor.scale + quotient.scale, remainder.scale);
  const divisorValue = divisor.value * pow10(scale - divisor.scale);
  const remainderValue = remainder.value * pow10(scale - remainder.scale);
  if (divisorValue === 0n) return { status: 'incorrect', detail: 'Il divisore deve essere diverso da zero.' };
  const product = divisor.value * quotient.value * pow10(scale - divisor.scale - quotient.scale);
  const correct = dividend.value * pow10(scale - dividend.scale) === product + remainderValue &&
    remainderValue < divisorValue;
  return correct
    ? { status: 'correct', detail: 'Quoziente e resto sono coerenti con il dividendo e il divisore.' }
    : { status: 'incorrect', detail: 'Ricontrolla il quoziente e l’eventuale resto.' };
}

export function inspectColumn(block) {
  const { template } = block;
  if (template === 'divide') return checkDivision(block);
  const line = columnSeparator(block);
  if (!line || !Object.hasOwn(templates, template)) {
    return review('Separa i numeri iniziali dal risultato con una linea orizzontale.');
  }
  const [, marker] = templates[template];
  const operands = readRows(block, hasRightColumnLayout(block) ? 1 : 0, line.r, 0, block.cols, marker);
  const addition = template === 'add';
  const multiplication = template === 'multiply';
  const below = readRows(block, line.r, block.rows, 0, block.cols, multiplication ? '+' : '',
    { signed: template === 'subtract', allowDashes: multiplication });
  if (!operands || !below) return review('Scrivi ogni numero su una riga, con una cifra per casella.');
  if (operands.length < 2 || (!addition && operands.length !== 2) ||
      operands.at(-1).r - operands[0].r + 1 !== operands.length || !below.length ||
      (addition && operands.at(-1).r !== line.r - 1) || (!multiplication && below.length !== 1)) {
    return review('Completa i numeri sopra la linea e scrivi il risultato sotto.');
  }

  const totalLine = multiplication ? columnSeparator(block, line.r) : undefined;
  const totals = totalLine ? below.filter(row => row.r >= totalLine.r) : below.slice(-1);
  const result = totals.length === 1 ? totals[0] : undefined;
  const partials = totalLine ? below.filter(row => row.r < totalLine.r) : below.slice(0, -1);
  const products = multiplication ? partialProducts(operands[0], operands[1], partials, line.r) : undefined;
  const extra = multiplication
    ? [products.feedback, multiplicationCarries(block, operands[0], operands[1], result, products.matches)].filter(Boolean)
    : [];
  if (!result) return { ...review('Scrivi il totale su una sola riga sotto l’ultima linea.'), checks: extra };
  if (result.dashes.length) return { ...review('Scrivi il totale con le cifre, lasciando i trattini nei prodotti parziali.'), checks: extra };
  if (!multiplication && [...operands, result].some(row => row.units !== operands[0].units)) {
    return { status: 'incorrect', detail: 'Allinea le unità dei numeri e del risultato nella stessa colonna.' };
  }
  const scale = Math.max(result.scale, ...operands.map(row => row.scale),
    multiplication ? operands[0].scale + operands[1].scale : 0);
  const scaled = row => row.value * pow10(scale - row.scale);
  const expected = addition ? operands.reduce((sum, row) => sum + scaled(row), 0n) :
    multiplication ? operands[0].value * operands[1].value * pow10(scale - operands[0].scale - operands[1].scale) :
      scaled(operands[0]) - scaled(operands[1]);
  const correct = expected === scaled(result);
  const outcome = correct
    ? { status: 'correct', detail: 'Il risultato è corretto.' }
    : { status: 'incorrect', detail: 'Ricontrolla il risultato dell’operazione.' };
  if (extra.length) outcome.checks = extra;
  if (addition) {
    const comparison = checkCarries(block, operands, result.units, line.r, Math.max(...operands.map(row => row.scale)));
    if (comparison) outcome.comparison = comparison;
  } else if (template === 'subtract') {
    const comparison = checkBorrows(block, operands, expected < 0n);
    if (comparison) outcome.comparison = comparison;
  }
  return outcome;
}
