import { ComputeEngine } from './vendor/compute-engine/compute-engine.js';

const engine = new ComputeEngine();
const zero = { n: 0n, d: 1n };
const one = { n: 1n, d: 1n };
const maxDegree = 32;
const maxTerms = 160;
const relations = {
  Equal: 'equal', Less: 'less', Greater: 'less', LessEqual: 'atMost', GreaterEqual: 'atMost'
};
const knownConstants = new Set(['Pi', 'ExponentialE']);

class StepIssue extends Error {
  constructor(message, status = 'review') {
    super(message);
    this.status = status;
  }
}

function rational(n, d = 1n) {
  if (!d) throw new StepIssue('C’è una divisione per zero.', 'incorrect');
  if (n.toString(2).length > 4096 || d.toString(2).length > 4096) {
    throw new StepIssue('I numeri sono troppo grandi per il controllo automatico.');
  }
  if (d < 0n) { n = -n; d = -d; }
  let a = n < 0n ? -n : n;
  let b = d;
  while (b) { [a, b] = [b, a % b]; }
  return { n: n / a, d: d / a };
}

const add = (a, b) => rational(a.n * b.d + b.n * a.d, a.d * b.d);
const multiply = (a, b) => rational(a.n * b.n, a.d * b.d);
const divide = (a, b) => rational(a.n * b.d, a.d * b.n);
const negate = a => ({ n: -a.n, d: a.d });
const sign = a => a.n > 0n ? 1 : a.n < 0n ? -1 : 0;

function numericLiteral(node) {
  const value = typeof node === 'number' ? String(node) : node?.num;
  if (typeof value !== 'string') return null;
  const match = /^([+-]?\d+)(?:\.(\d{1,100}))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!match) throw new StepIssue('Questo numero richiede un controllo a mano.');
  const decimals = match[2] ?? '';
  const exponent = Number(match[3] ?? 0) - decimals.length;
  if (Math.abs(exponent) > 160 || match[1].length > 160) {
    throw new StepIssue('I numeri sono troppo grandi per il controllo automatico.');
  }
  const n = BigInt(match[1] + decimals);
  return exponent >= 0 ? rational(n * 10n ** BigInt(exponent)) : rational(n, 10n ** BigInt(-exponent));
}

const constant = value => new Map(value.n ? [['', value]] : []);
const scalar = poly => poly.size === 0 ? zero : poly.size === 1 ? poly.get('') ?? null : null;
const scale = (poly, factor) => factor.n
  ? new Map([...poly].map(([key, value]) => [key, multiply(value, factor)]))
  : constant(zero);

function accumulate(poly, key, value) {
  const next = add(poly.get(key) ?? zero, value);
  if (next.n) poly.set(key, next);
  else poly.delete(key);
  if (poly.size > maxTerms) throw new StepIssue('Lo sviluppo è troppo lungo per il controllo automatico.');
}

function addPolynomials(a, b) {
  const result = new Map(a);
  for (const [key, value] of b) accumulate(result, key, value);
  return result;
}

function multiplyPolynomials(a, b) {
  const result = new Map();
  for (const [left, x] of a) {
    for (const [right, y] of b) {
      const variables = [left, right].filter(Boolean).join(',').split(',').sort();
      if (variables.length > maxDegree) throw new StepIssue('Il grado è troppo alto per il controllo automatico.');
      accumulate(result, variables.join(','), multiply(x, y));
    }
  }
  return result;
}

function powerPolynomial(poly, exponent) {
  let result = constant(one);
  while (exponent > 0) {
    if (exponent % 2) result = multiplyPolynomials(result, poly);
    exponent = Math.floor(exponent / 2);
    if (exponent) poly = multiplyPolynomials(poly, poly);
  }
  return result;
}

function isVariable(node) {
  return typeof node === 'string' && !knownConstants.has(node) &&
    /^(?:[a-zA-Z]|alpha|beta|gamma|theta|lambda|mu|rho|sigma|phi|omega)(?:_[a-zA-Z0-9]+)?$/.test(node);
}

function hasVariable(node) {
  if (isVariable(node)) return true;
  return Array.isArray(node) && (node[0] === 'Annotated' || node[0] === 'Delimiter'
    ? hasVariable(node[1]) : node.slice(1).some(hasVariable));
}

function grouped(node) {
  const [op] = node;
  return op === 'Annotated' || op === 'Delimiter' || (node.length === 2 && (op === 'List' || op === 'Set'));
}

function exactAst(node) {
  if (Array.isArray(node)) {
    if (grouped(node)) return exactAst(node[1]);
    return [node[0], ...node.slice(1).map(exactAst)];
  }
  const value = numericLiteral(node);
  if (!value) return node;
  const numerator = { num: String(value.n) };
  return value.d === 1n ? numerator : ['Rational', numerator, { num: String(value.d) }];
}

function asNumber(node) {
  const literal = numericLiteral(node);
  if (literal) return literal;
  if (Array.isArray(node) && node[0] === 'Rational') {
    const n = numericLiteral(node[1]);
    const d = numericLiteral(node[2]);
    if (n && d) return divide(n, d);
  }
  return null;
}

function closedForm(node) {
  const result = engine.expr(exactAst(node)).simplify();
  const finite = result.N();
  if (finite.isNaN || finite.isInfinity || (finite.im ?? 0) !== 0 ||
      ['NaN', 'ComplexInfinity', 'PositiveInfinity', 'NegativeInfinity'].includes(finite.json)) {
    throw new StepIssue('Questo calcolo non è definito nei numeri reali.', 'incorrect');
  }
  return result;
}

function polynomial(node) {
  const number = numericLiteral(node);
  if (number) return constant(number);
  if (isVariable(node)) return new Map([[node, one]]);
  if (knownConstants.has(node)) return null;
  if (!Array.isArray(node)) throw new StepIssue('C’è un simbolo che il controllo non riconosce.');

  const [op, ...operands] = node;
  if (grouped(node)) return polynomial(operands[0]);
  if (!['Add', 'Subtract', 'Negate', 'Multiply', 'InvisibleOperator', 'Divide', 'Rational',
    'Power', 'Square', 'Sqrt', 'Root', 'Abs'].includes(op)) {
    throw new StepIssue('Questa scrittura richiede un controllo a mano.');
  }

  const parts = operands.map(polynomial);
  const symbolic = hasVariable(node);
  if (op === 'Divide' || op === 'Rational') {
    const denominator = parts[1] && scalar(parts[1]);
    if (denominator?.n === 0n) throw new StepIssue('C’è una divisione per zero.', 'incorrect');
    if (symbolic && hasVariable(operands[1])) {
      throw new StepIssue('Controlla a mano le condizioni sul denominatore.');
    }
    if (denominator && parts[0]) return scale(parts[0], divide(one, denominator));
  } else if (op === 'Power' || op === 'Square') {
    const exponent = op === 'Square' ? rational(2n) : parts[1] && scalar(parts[1]);
    if (symbolic && (!exponent || exponent.d !== 1n || exponent.n <= 0n)) {
      throw new StepIssue('Controlla a mano le condizioni sulla potenza.');
    }
    if (exponent?.d === 1n && parts[0]) {
      if (exponent.n > BigInt(maxDegree) || exponent.n < -BigInt(maxDegree)) {
        throw new StepIssue('L’esponente è troppo grande per il controllo automatico.');
      }
      if (exponent.n === 0n && scalar(parts[0])?.n === 0n) {
        throw new StepIssue('Zero elevato a zero richiede una verifica.', 'review');
      }
      const base = exponent.n < 0n ? constant(divide(one, scalar(parts[0]))) : parts[0];
      return powerPolynomial(base, Math.abs(Number(exponent.n)));
    }
  } else if (['Sqrt', 'Root', 'Abs'].includes(op)) {
    if (symbolic) throw new StepIssue('Controlla a mano le condizioni sul dominio.');
  } else if (parts.every(Boolean)) {
    if (op === 'Negate') return scale(parts[0], negate(one));
    if (op === 'Subtract') return addPolynomials(parts[0], scale(parts[1], negate(one)));
    const product = op === 'Multiply' || op === 'InvisibleOperator';
    return parts.reduce(product ? multiplyPolynomials : addPolynomials,
      constant(product ? one : zero));
  }
  if (symbolic) throw new StepIssue('Questa espressione letterale richiede un controllo a mano.');
  const result = asNumber(closedForm(node).json);
  return result ? constant(result) : null;
}

function numericOrder(left, right) {
  const a = left.poly && scalar(left.poly);
  const b = right.poly && scalar(right.poly);
  if (a && b) return sign(add(a, negate(b)));
  const difference = closedForm(['Subtract', left.node, right.node]);
  const exact = asNumber(difference.json);
  if (exact?.n === 0n) return 0;
  const x = closedForm(left.node).N().re;
  const y = closedForm(right.node).N().re;
  const delta = x - y;
  if (Number.isFinite(delta) && Math.abs(delta) > 1e-12 * Math.max(1, Math.abs(x), Math.abs(y))) {
    return Math.sign(delta);
  }
  return null;
}

function accepts(relation, order) {
  if (order === null) return null;
  if (relation === 'equal') return order === 0;
  if (relation === 'less') return order < 0;
  return order <= 0;
}

function sameValue(left, right) {
  if (left.poly && right.poly) return addPolynomials(left.poly, scale(right.poly, negate(one))).size === 0;
  if (hasVariable(left.node) || hasVariable(right.node)) return null;
  return accepts('equal', numericOrder(left, right));
}

function sameRelation(a, b) {
  const left = a.poly;
  const right = b.poly;
  const leftConstant = scalar(left);
  const rightConstant = scalar(right);
  if (leftConstant && rightConstant) {
    return accepts(a.relation, sign(leftConstant)) === accepts(b.relation, sign(rightConstant));
  }
  const pivot = [...left.keys()].find(Boolean);
  if (pivot && right.has(pivot)) {
    const factor = divide(right.get(pivot), left.get(pivot));
    const proportional = addPolynomials(right, scale(left, negate(factor))).size === 0;
    if (proportional && a.relation === b.relation && (a.relation === 'equal' || sign(factor) > 0)) return true;
  }

  const variableKeys = [...left.keys(), ...right.keys()].filter(Boolean);
  if (variableKeys.every(key => !key.includes(','))) return false;
  const variables = [...new Set(variableKeys.flatMap(key => key.split(',')))];
  if (variables.length !== 1) return null;
  const variable = variables[0];
  const points = [0n, 1n, -1n, 2n, -2n, 3n, -3n, 4n, -4n].map(n => rational(n));
  for (const poly of [left, right]) {
    if (poly.has(variable) && [...poly.keys()].every(key => !key || key === variable)) {
      points.push(divide(negate(poly.get('') ?? zero), poly.get(variable)));
    }
  }
  const orderAt = (poly, x) => sign([...poly].reduce((sum, [key, coefficient]) => {
    const degree = key ? BigInt(key.split(',').length) : 0n;
    return add(sum, multiply(coefficient, rational(x.n ** degree, x.d ** degree)));
  }, zero));
  if (points.some(x => accepts(a.relation, orderAt(left, x)) !== accepts(b.relation, orderAt(right, x)))) {
    return false;
  }
  return null;
}

const reducedTerm = /\{\\(?:over|under)set\{([+-]?\d+)\}\{\\(?:cancel|enclose\{updiagonalstrike\}(?:\[[^\]]*\])?)\{([+-]?\d+)\}\}\}/g;

function readReduction(latex) {
  const marks = [...latex.matchAll(reducedTerm)];
  if (!marks.length || marks.length % 2 !== 0) return null;
  const before = readStep(latex.replace(reducedTerm, '{$2}'));
  const after = readStep(latex.replace(reducedTerm, '{$1}'));
  const result = { value: after.value, origin: before.origin ?? before.value };
  if (before.verdict || after.verdict) return { ...result, verdict: before.verdict ?? after.verdict };
  if (!before.value || !after.value || before.value.relation || after.value.relation ||
      hasVariable(before.value.node) || hasVariable(after.value.node)) {
    throw new StepIssue('Controlla a mano la semplificazione letterale.');
  }
  const same = sameValue(before.value, after.value);
  if (same === false) {
    return { ...result, verdict: { status: 'incorrect', detail: 'La semplificazione cambia il valore del prodotto.' } };
  }
  if (same === null) throw new StepIssue('Controlla a mano il valore dopo la semplificazione.');
  return { ...result, confirmed: 'La semplificazione conserva il valore.' };
}

function readStep(latex) {
  if (latex.length > 1200) throw new StepIssue('La formula è troppo lunga per il controllo automatico.');
  if (/\\(?:cancel|bcancel|xcancel|cancelto|overset|underset)(?![a-z])/.test(latex)) {
    const reduction = readReduction(latex);
    if (reduction) return reduction;
    throw new StepIssue('Controlla a mano le barrature e le annotazioni della formula.');
  }
  const source = latex
    .replace(/(\d)(?:\{,\}|,)(?=\d)/g, '$1.')
    .replace(/\\colon(?![a-z])|:/g, '\\div ');
  const parsed = engine.parse(source, { canonical: false });
  if (!parsed.isValid) throw new StepIssue('Controlla che la formula sia completa.');

  let node = parsed.json;
  while (Array.isArray(node) && grouped(node)) node = node[1];
  if (!Array.isArray(node) || !Object.hasOwn(relations, node[0])) {
    return { value: { node, poly: polynomial(node) } };
  }
  const [op, ...args] = node;
  const relation = relations[op];
  const operands = args.map(node => ({ node, poly: polynomial(node) }));
  if (op === 'Greater' || op === 'GreaterEqual') operands.reverse();
  if (operands.some(term => hasVariable(term.node))) {
    if (operands.length < 2 || operands.some(term => !term.poly)) {
      throw new StepIssue('Controlla a mano questa relazione tra più termini.');
    }
    const differences = operands.slice(1).map(term =>
      addPolynomials(operands[0].poly, scale(term.poly, negate(one))));
    const value = { relation, poly: differences[0] };
    if (relation === 'equal' && differences.every(poly => poly.size === 0)) {
      return {
        value,
        expression: operands.at(-1),
        confirmed: 'Questa uguaglianza vale per ogni valore delle lettere.'
      };
    }
    if (differences.length !== 1) throw new StepIssue('Controlla a mano questa relazione tra più termini.');
    return { value };
  }
  const comparisons = operands.slice(1).map((right, index) =>
    accepts(relation, numericOrder(operands[index], right)));
  const equality = relation === 'equal';
  const result = { value: equality ? operands.at(-1) : null, origin: equality ? operands[0] : null };
  if (comparisons.includes(false)) {
    return { ...result, verdict: { status: 'incorrect', detail: 'Il confronto scritto in questa riga è falso.' } };
  }
  if (comparisons.includes(null)) {
    return { ...result, verdict: { status: 'review', detail: 'Controlla a mano il confronto scritto in questa riga.' } };
  }
  return { ...result, confirmed: 'Il confronto scritto in questa riga è vero.' };
}

function compareSteps(from, to, withInitial = false) {
  const bothRelations = from.value?.relation && to.value?.relation;
  const a = bothRelations ? from.value : from.expression ?? from.value;
  const b = bothRelations ? to.value : to.expression ?? to.value;
  const reference = withInitial ? 'all’espressione iniziale' : `al passaggio ${from.index + 1}`;
  let equal;
  if (a && b && !!a.relation === !!b.relation) {
    try { equal = a.relation ? sameRelation(a, b) : sameValue(a, b); } catch {}
  }
  if (equal === true) return { status: 'correct', detail: `Equivalente ${reference}.` };
  if (equal === false) {
    const change = a.relation ? 'Cambia l’insieme delle soluzioni' : 'Cambia il valore o l’espressione';
    return { status: 'incorrect', detail: `${change} rispetto ${reference}.` };
  }
  return { status: 'review', detail: `Il confronto con ${withInitial ? 'l’espressione iniziale' : `il passaggio ${from.index + 1}`} richiede una verifica a mano.` };
}

export function inspectSteps(steps) {
  let initial;
  let previous;
  return steps.map((step, index) => {
    const latex = step.latex.trim().replace(/^=(?!=)\s*/, '').replace(/(?<![=<>!:])=\s*$/, '').trim();
    if (!latex) return { status: 'empty', detail: 'Questa riga è vuota.' };
    let current;
    try {
      current = { ...readStep(latex), index };
    } catch (error) {
      const verdict = error instanceof StepIssue ? { status: error.status, detail: error.message } :
        { status: 'review', detail: 'Questa scrittura richiede un controllo a mano.' };
      current = { index, verdict };
    }
    if (!initial) {
      initial = { ...current, value: current.origin ?? current.value };
      previous = current;
      return current.verdict ?? (current.confirmed ? { status: 'correct', detail: current.confirmed } :
        { status: 'initial', detail: 'Riga di partenza. Confrontala con la consegna.' });
    }

    const result = compareSteps(initial, current, true);
    const transition = previous.index === initial.index && previous.value === initial.value
      ? result : compareSteps(previous, current);
    previous = current;
    if (current.verdict) {
      return result.status === 'correct' ? { ...current.verdict, comparison: result } : current.verdict;
    }
    return transition.status === result.status ? result : { ...result, comparison: transition };
  });
}
