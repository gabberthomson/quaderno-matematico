import { MathfieldElement, convertLatexToMarkup } from './vendor/mathlive/mathlive.min.mjs';
import { button, el, input, select, tool } from './ui.js';
import { colors, newStep } from './model.js';
import { checkGroups, paintFeedback, pendingFeedback, unavailableFeedback } from './step-feedback.js';
import { insertCompoundFraction, prepareSimplification, startSimplification, wrapPreviousFraction } from './fraction-tools.js';
import { formulaLayout } from './formula-layout.js';

MathfieldElement.fontsDirectory = new URL('./vendor/mathlive/fonts', import.meta.url).href;
MathfieldElement.soundsDirectory = null;
MathfieldElement.computeEngine = null;
MathfieldElement.decimalSeparator = ',';
MathfieldElement.locale = 'it';

const multiplication = String.raw`\times`;
const touchInput = matchMedia('(pointer: coarse)');
if (touchInput.matches) {
  const keyboard = window.mathVirtualKeyboard;
  keyboard.setKeycap('[/]', { ...keyboard.getKeycap('[/]'), label: '/', tooltip: 'Frazione' });
  keyboard.setKeycap('[*]', { ...keyboard.getKeycap('[*]'), latex: multiplication, tooltip: 'Moltiplicazione' });
  const arithmetic = {
    label: '123',
    tooltip: 'Numeri e operazioni',
    rows: [
      ['[+]', '[-]', '[*]', '[/]', { label: ':', insert: ':', tooltip: 'Divisione', class: 'big-op' },
        '[=]', '[.]', '[(]', '[)]', String.raw`\sqrt{#0}`],
      ['[1]', '[2]', '[3]', '[4]', '[5]', '[6]', '[7]', '[8]', '[9]', '[0]'],
      ['[hr]'],
      ['[undo]', '[redo]', '[separator]', '#@^{#?}', '[separator]', '[left]', '[right]',
        { label: '[backspace]', class: 'action hide-shift' }, '[hide-keyboard]']
    ]
  };
  keyboard.layouts = [arithmetic, 'symbols', 'alphabetic'];
  keyboard.addEventListener('geometrychange', () => {
    const app = document.getElementById('app');
    const height = keyboard.visible ? keyboard.boundingRect.height : 0;
    app.style.setProperty('--math-keyboard-height', `${height}px`);
    app.classList.toggle('math-keyboard-open', height > 0);
    if (height) requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active?.matches('math-field.math-entry')) active.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  });
}

export const safeLatex = value => value.replace(
  /\\(?:href|url|includegraphics|htmlData|htmlId|htmlClass|htmlStyle|cssId|class|style|data)(?![a-z])/gi,
  ''
);

export function staticFormula(value) {
  const box = el('div', { class: 'static-formula', 'aria-label': value });
  const clean = formulaLayout(safeLatex(value));
  try {
    const template = el('template');
    template.innerHTML = convertLatexToMarkup(clean);
    template.content.querySelectorAll('a, img, iframe, script, style, link, object, embed').forEach(node => node.remove());
    for (const node of template.content.querySelectorAll('*')) {
      for (const attribute of [...node.attributes]) {
        if (/^on/i.test(attribute.name) || /^(?:src|href|xlink:href)$/i.test(attribute.name) ||
            (/^style$/i.test(attribute.name) && /url\s*\(/i.test(attribute.value))) {
          node.removeAttribute(attribute.name);
        }
      }
    }
    box.append(template.content);
  } catch {
    box.textContent = clean;
  }
  return box;
}

export function renderExpression(block, ctx) {
  const stack = el('div', { class: 'steps' });
  const checkboxes = [];
  let generation = 0;

  async function updateFeedback() {
    const request = ++generation;
    const canCheck = ctx.canCheckSteps();
    checkboxes.forEach(({ check, feedback, step }) => {
      check.checked = step.done;
      if (canCheck && step.done) paintFeedback(feedback, pendingFeedback);
      else { feedback.hidden = true; feedback.replaceChildren(); }
    });
    if (!canCheck || !block.steps.some(step => step.done)) return;
    let results;
    try { [results] = await checkGroups([block.steps]); } catch {}
    if (request !== generation || !stack.isConnected || !ctx.canCheckSteps()) return;
    checkboxes.forEach(({ feedback, step }, index) => {
      if (step.done) paintFeedback(feedback, results?.[index] ?? unavailableFeedback);
    });
  }

  block.steps.forEach((step, index) => {
    const field = el('math-field', {
      class: 'math-entry', 'aria-label': `Passaggio ${index + 1}`, 'data-step': step.id
    });
    const simplification = prepareSimplification(field, () => syncFormula(true), ctx.message);
    const row = el('div', { class: 'step', 'data-row-step': step.id });
    const equal = button(step.equal ? '=' : '·', () => {
      ctx.change(() => { step.equal = !step.equal; }, { blockId: block.id, stepId: step.id });
    }, { class: 'equal', 'aria-label': `Uguale grafico, passaggio ${index + 1}`,
      'aria-pressed': String(step.equal), title: 'Mostra o nascondi l’uguale grafico' });
    const note = input(`Annotazione passaggio ${index + 1}`, step.note,
      value => ctx.edit(`nota:${step.id}`, () => { step.note = value; }),
      { class: 'step-note', placeholder: 'Annotazione', maxlength: 4000 });
    note.addEventListener('focus', () => ctx.activate(block.id, { stepId: step.id }));
    const feedback = el('div', { class: 'step-feedback', role: 'status', hidden: true });
    const check = el('input', { type: 'checkbox', 'aria-label': `Fatto, passaggio ${index + 1}` });
    check.checked = step.done;
    check.addEventListener('focus', () => ctx.activate(block.id, { stepId: step.id }));
    check.addEventListener('change', () => {
      const completed = check.checked;
      syncFormula();
      ctx.change(() => { step.done = completed; }, null, false);
      void updateFeedback();
    });
    checkboxes.push({ check, feedback, step });
    const actions = el('div', { class: 'step-actions' },
      tool('plus', 'Inserisci un passaggio vuoto sotto', () => addStep(block, step, ctx, false)),
      tool('trash', 'Elimina passaggio', () => {
        if (block.steps.length === 1 && !step.latex && !step.note) return;
        ctx.change(() => {
          block.steps.splice(index, 1);
          if (!block.steps.length) block.steps.push(newStep());
        }, () => ({ blockId: block.id, stepId: block.steps[Math.max(0, index - 1)].id }));
      }),
      el('label', { class: 'step-done' }, check, 'Fatto')
    );
    row.append(equal, simplification.editor, actions, simplification.bar, note, feedback);
    stack.append(row);

    field.mathVirtualKeyboardPolicy = touchInput.matches ? 'auto' : 'manual';
    field.popoverPolicy = 'off';
    field.addEventListener('mount', () => {
      field.menuItems = [];
      field.inlineShortcuts = { ...field.inlineShortcuts, '*': multiplication };
    }, { once: true });
    field.smartFence = false;
    field.smartMode = false;
    field.defaultMode = 'math';
    field.value = formulaLayout(safeLatex(step.latex));
    field.addEventListener('contextmenu', event => event.preventDefault());
    field.addEventListener('focus', () => ctx.activate(block.id, { stepId: step.id }));
    function syncFormula(separate = false) {
      if (!field.isConnected) return;
      const current = safeLatex(field.value);
      const latex = field.mode === 'math' ? formulaLayout(current) : current;
      if (current !== latex) {
        const selection = field.selection;
        field.setValue(latex, { silenceNotifications: true });
        field.selection = selection;
      }
      if (formulaLayout(safeLatex(step.latex)) === latex) return;
      const invalidated = block.steps.slice(index).some(item => item.done);
      const update = () => {
        step.latex = latex;
        if (invalidated) block.steps.slice(index).forEach(item => { item.done = false; });
      };
      if (separate === true) ctx.change(update, null, false);
      else ctx.edit(`formula:${step.id}`, update);
      if (invalidated) void updateFeedback();
    }
    field.addEventListener('input', syncFormula);
    field.addEventListener('keyup', syncFormula);
    field.addEventListener('keydown', event => {
      if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (field.mode === 'math' && event.key.toLowerCase() === 's' && simplification.toggle()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (field.mode === 'math' && event.key === '/' && wrapPreviousFraction(field)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        syncFormula();
        return;
      }
      if (event.key !== 'Enter') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      ctx.activate(block.id, { stepId: step.id });
      syncFormula();
      addStep(block, step, ctx, event.shiftKey);
    }, { capture: true });
  });
  if (block.steps.some(step => step.done)) queueMicrotask(updateFeedback);
  return stack;
}

function addStep(block, step, ctx, copy) {
  const next = newStep(copy ? step.latex : '', copy && step.equal);
  ctx.change(() => block.steps.splice(block.steps.indexOf(step) + 1, 0, next),
    { blockId: block.id, stepId: next.id });
}

const symbols = [
  ['a⁄b', 'Frazione', String.raw`\frac{#0}{#?}`],
  ['x²', 'Potenza', String.raw`#0^{#?}`],
  ['√', 'Radice quadrata', String.raw`\sqrt{#0}`],
  ['ⁿ√', 'Radice con indice', String.raw`\sqrt[#?]{#0}`],
  ['( )', 'Parentesi tonde', String.raw`\left(#0\right)`],
  ['[ ]', 'Parentesi quadre', String.raw`\left[#0\right]`],
  ['{ }', 'Parentesi graffe', String.raw`\left\{#0\right\}`],
  ['×', 'Moltiplicazione', multiplication],
  [':', 'Divisione', ':'],
  ['≤', 'Minore o uguale', String.raw`\le`],
  ['≥', 'Maggiore o uguale', String.raw`\ge`],
  ['%', 'Percentuale', String.raw`\%`],
];

export function expressionTools(ctx) {
  if (!ctx.getMath()) {
    return [button('Aggiungi espressione', () => ctx.addBlock('math'), { class: 'small-button' }, 'plus')];
  }
  const buttons = symbols.map(([glyph, label, latex]) =>
    expressionButton(glyph, label, () => {
      const field = ctx.getMath();
      field?.focus();
      field?.insert(latex, { format: 'latex', selectionMode: 'placeholder' });
    })
  );
  buttons.splice(1, 0, expressionButton('a⁄b⁄c', 'Frazione composta', () => {
    const field = ctx.getMath();
    if (!field) return;
    field.focus();
    insertCompoundFraction(field);
  }));
  const highlighter = select('Evidenzia selezione',
    [['', 'Evidenzia'], ...Object.entries(colors).map(([key, [, label]]) => [key, label]),
      ['none', 'Rimuovi colore']], '', value => {
      const field = ctx.getMath();
      if (field && value) {
        field.focus();
        const selected = field.getValue(field.selection, 'latex');
        if (value === 'none') {
          const match = selected.match(/^\\colorbox\{[^{}]+\}\{([\s\S]*)\}$/);
          if (match) field.insert(match[1], { format: 'latex', selectionMode: 'item' });
        } else if (selected) {
          field.insert(`\\colorbox{${colors[value][0]}}{${selected}}`, { format: 'latex', selectionMode: 'item' });
        }
      }
      highlighter.value = '';
    }, { class: 'color-menu' });
  return [
    ...buttons,
    el('span', { class: 'tool-divider' }),
    expressionButton('=', 'Uguale grafico', () => ctx.toggleEqual()),
    expressionButton('S', 'Semplifica (S)', () => startSimplification(ctx.getMath())),
    expressionButton('╱', 'Barra la selezione', () => decorateMath(ctx, false)),
    expressionButton('ⁿ╱', 'Barra e annota la selezione', () => decorateMath(ctx, true)),
    highlighter
  ];
}

function expressionButton(glyph, label, action) {
  return button(glyph, action, { class: 'symbol-button', title: label, 'aria-label': label,
    onmousedown: event => event.preventDefault() });
}

export function decorateMath(ctx, annotated) {
  const field = ctx.getMath();
  if (!field) return;
  field.focus();
  if (field.selectionIsCollapsed) {
    ctx.message('Seleziona prima il termine da barrare.');
    return;
  }
  const value = field.getValue(field.selection, 'latex');
  const latex = annotated ? `\\overset{#?}{\\cancel{${value}}}` : `\\cancel{${value}}`;
  field.insert(latex, { format: 'latex', selectionMode: annotated ? 'placeholder' : 'item' });
}
