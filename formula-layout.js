const fraction = /^\\[dtc]?frac$/;
const legacyReduction = /^\\(?:over|under)set\{([+-]?\d+|\\placeholder\{\})\}\{\\cancel\{([+-]?\d+)\}\}$/;

export const strikeNumber = value => `\\enclose{updiagonalstrike}[padding="0em"]{${value}}`;

function getArgument(tokens, ends, index) {
  const token = tokens[index];
  if (!token || token[0] === '}') return null;
  if (token[0] !== '{') return { next: index + 1 };
  const last = ends.get(index);
  if (last === undefined) return null;
  return { start: token.index + 1, end: tokens[last].index, next: last + 1 };
}

export function formulaLayout(latex) {
  const count = latex.match(/\\[dtc]?frac(?![A-Za-z])/g)?.length ?? 0;
  if (!count || (count < 2 && !latex.includes('\\cancel'))) return latex;

  const tokens = [...latex.matchAll(/\\[A-Za-z]+|\\[\s\S]|[^\s]/g)];
  const ends = new Map();
  const open = [];
  tokens.forEach(([token], index) => {
    if (token === '{') open.push(index);
    else if (token === '}' && open.length) ends.set(open.pop(), index);
  });

  const fractions = [];
  for (let index = 0; index < tokens.length; index++) {
    const [token] = tokens[index];
    if (/^\\(?:text|textrm|texttt|textit|textbf|operatorname)$/.test(token) && ends.has(index + 1)) {
      index = ends.get(index + 1);
    } else if (fraction.test(token)) {
      fractions.push(index);
    }
  }

  const edits = [];
  const alignReduction = (arg, command) => {
    if (arg.start === undefined) return;
    const match = legacyReduction.exec(latex.slice(arg.start, arg.end).trim());
    if (!match) return;
    edits.push({ start: arg.start, end: arg.end, text: `\\${command}{${match[1]}}{${strikeNumber(match[2])}}` });
  };
  fractions.forEach((index, ordinal) => {
    const token = tokens[index];
    let argument = index + 1;
    if (token[0] === '\\cfrac' && tokens[argument]?.[0] === '[') {
      argument++;
      while (tokens[argument] && tokens[argument][0] !== ']') argument++;
      argument++;
    }
    const above = getArgument(tokens, ends, argument);
    const below = above && getArgument(tokens, ends, above.next);
    if (!above || !below) return;
    const nextFraction = fractions[ordinal + 1];
    if (nextFraction < below.next && (token[0] === '\\frac' || token[0] === '\\dfrac')) {
      edits.push({ start: token.index, end: token.index + token[0].length, text: '\\cfrac' });
    }
    alignReduction(above, 'overset');
    alignReduction(below, 'underset');
  });

  let result = latex;
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start)) {
    result = result.slice(0, start) + text + result.slice(end);
  }
  return result;
}
