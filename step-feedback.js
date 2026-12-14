import { el } from './ui.js';

const labels = {
  correct: 'Corretto',
  incorrect: 'Da ricontrollare',
  review: 'Da rivedere a mano',
  initial: 'Passaggio iniziale',
  empty: 'Riga vuota',
  pending: 'Controllo in corso…'
};
let worker;
let serial = 0;
const pending = new Map();

function stopWorker(error) {
  worker?.terminate();
  worker = undefined;
  for (const { reject, timer } of pending.values()) {
    clearTimeout(timer);
    reject(error);
  }
  pending.clear();
}

function checker() {
  if (worker) return worker;
  worker = new Worker(new URL('./step-check-worker.js', import.meta.url), { type: 'module' });
  worker.addEventListener('message', ({ data }) => {
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    clearTimeout(call.timer);
    call.resolve(data.results);
  });
  worker.addEventListener('error', () => stopWorker(Error('Controllo automatico non disponibile.')));
  return worker;
}

export async function checkExercises(blocks) {
  const exercises = blocks.map(block => block.type === 'math'
    ? { type: 'math', steps: block.steps.map(({ latex }) => ({ latex })) }
    : block);
  const service = checker();
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => stopWorker(Error('Il controllo ha impiegato troppo tempo.')), 8000);
    pending.set(id, { resolve, reject, timer });
    service.postMessage({ id, exercises });
  });
}

export const checkGroups = groups => checkExercises(groups.map(steps => ({ type: 'math', steps })));

export function paintFeedback(node, result) {
  node.hidden = false;
  node.className = `step-feedback feedback-${result.status}`;
  node.replaceChildren(el('strong', { text: labels[result.status] }), ' ', result.detail);
  for (const other of [result.comparison, ...(result.checks ?? [])].filter(Boolean)) {
    node.append(el('div', { class: `step-comparison feedback-${other.status}` },
      el('strong', { text: labels[other.status] }), ' ', other.detail));
  }
}

export const pendingFeedback = {
  status: 'pending', detail: ''
};

export const unavailableFeedback = {
  status: 'review', detail: 'Controllo automatico non disponibile. Riprova o rivedi la riga a mano.'
};
