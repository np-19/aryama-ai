import { slug } from './common';

// Safe arithmetic for ```ui calculators (slider / output). A small Pratt parser:
// no eval, no Function, no property access. The model writes expressions such as
//   Loan * (Rate/1200) / (1 - (1 + Rate/1200)^(-Years*12))
//   [Down payment] / Price * 100
//   round(Total * 18%, 2)
// Grammar: numbers, names (words, words in a row, or [any label]), + - * / ^, a postfix % (= /100),
// parentheses, unary minus, and the functions in FUNCS. Names are matched by
// slug, so "Rate %", "rate" and [Rate] are the same variable.
//
// compileExpr(src) → {ast, names: [slug], error?}
// evalExpr(ast, scope) → number, or null when a name is unknown / the result is
// not a finite number. Never throws.

const FUNCS = {
  min: (...a) => Math.min(...a),
  max: (...a) => Math.max(...a),
  abs: Math.abs,
  sqrt: Math.sqrt,
  floor: Math.floor,
  ceil: Math.ceil,
  exp: Math.exp,
  ln: Math.log,
  log: Math.log10,
  log10: Math.log10,
  pow: Math.pow,
  round: (x, d = 0) => {
    const f = 10 ** Math.max(0, Math.min(10, Math.round(d)));
    return Math.round(x * f) / f;
  }
};

const MAX_LENGTH = 500;
const MAX_DEPTH = 40;

function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const numMatch = src.slice(i).match(/^(\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
    if (numMatch) {
      tokens.push({ t: 'num', v: Number(numMatch[0]) });
      i += numMatch[0].length;
      continue;
    }
    const word = src.slice(i).match(/^[A-Za-z_][A-Za-z0-9_]*/);
    if (word) {
      tokens.push({ t: 'name', v: word[0] });
      i += word[0].length;
      continue;
    }
    if (ch === '[') {
      const end = src.indexOf(']', i);
      if (end < 0) throw new Error('missing ]');
      tokens.push({ t: 'name', v: src.slice(i + 1, end) });
      i = end + 1;
      continue;
    }
    const op = { '×': '*', '·': '*', '÷': '/', '−': '-', '**': '^' }[src.slice(i, i + 2)] ||
      { '×': '*', '·': '*', '÷': '/', '−': '-' }[ch] || ch;
    if ('+-*/^%(),'.includes(op)) {
      tokens.push({ t: 'op', v: op });
      i += src.slice(i, i + 2) === '**' ? 2 : 1;
      continue;
    }
    throw new Error(`unexpected "${ch}"`);
  }
  return tokens;
}

const INFIX = { '+': [1, 2], '-': [1, 2], '*': [3, 4], '/': [3, 4], '^': [8, 7] };
const UNARY_BP = 5;
const POSTFIX_BP = 9;

function parse(tokens) {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const expectOp = (v) => {
    const tok = next();
    if (!tok || tok.t !== 'op' || tok.v !== v) throw new Error(`expected "${v}"`);
  };

  const expr = (minBp, depth) => {
    if (depth > MAX_DEPTH) throw new Error('too deeply nested');
    const tok = next();
    if (!tok) throw new Error('unexpected end');
    let left;
    if (tok.t === 'num') {
      left = ['num', tok.v];
    } else if (tok.t === 'name') {
      const fn = FUNCS[tok.v.toLowerCase()];
      if (fn && peek()?.t === 'op' && peek().v === '(') {
        next();
        const args = [];
        if (!(peek()?.t === 'op' && peek().v === ')')) {
          args.push(expr(0, depth + 1));
          while (peek()?.t === 'op' && peek().v === ',') {
            next();
            args.push(expr(0, depth + 1));
          }
        }
        expectOp(')');
        left = ['call', tok.v.toLowerCase(), args];
      } else {
        // `Loan Amount * Rate`: words in a row are one multi-word name (there is no
        // implicit multiplication), so a label with spaces works without brackets.
        let name = tok.v;
        while (peek()?.t === 'name' && !(FUNCS[peek().v.toLowerCase()] && tokens[pos + 1]?.v === '(')) {
          name += ` ${next().v}`;
        }
        left = ['var', slug(name)];
      }
    } else if (tok.v === '(') {
      left = expr(0, depth + 1);
      expectOp(')');
    } else if (tok.v === '-' || tok.v === '+') {
      const operand = expr(UNARY_BP, depth + 1);
      left = tok.v === '-' ? ['neg', operand] : operand;
    } else {
      throw new Error(`unexpected "${tok.v}"`);
    }

    for (;;) {
      const op = peek();
      if (!op || op.t !== 'op') {
        if (op) throw new Error('missing operator');
        break;
      }
      if (op.v === '%') {
        if (POSTFIX_BP < minBp) break;
        next();
        left = ['pct', left];
        continue;
      }
      const bp = INFIX[op.v];
      if (!bp || bp[0] < minBp) break;
      next();
      left = ['bin', op.v, left, expr(bp[1], depth + 1)];
    }
    return left;
  };

  const ast = expr(0, 0);
  if (pos < tokens.length) throw new Error(`unexpected "${tokens[pos].v}"`);
  return ast;
}

function collectNames(ast, out = new Set()) {
  if (!Array.isArray(ast)) return out;
  if (ast[0] === 'var') out.add(ast[1]);
  else if (ast[0] === 'call') ast[2].forEach((a) => collectNames(a, out));
  else ast.slice(1).forEach((a) => collectNames(a, out));
  return out;
}

export function compileExpr(src) {
  const text = String(src ?? '').trim();
  if (!text) return { ast: null, names: [], error: 'empty expression' };
  if (text.length > MAX_LENGTH) return { ast: null, names: [], error: 'expression too long' };
  try {
    const ast = parse(tokenize(text));
    return { ast, names: [...collectNames(ast)] };
  } catch (err) {
    return { ast: null, names: [], error: err.message };
  }
}

class Missing extends Error {}

function run(ast, scope) {
  switch (ast[0]) {
    case 'num':
      return ast[1];
    case 'var': {
      const v = scope[ast[1]];
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Missing(ast[1]);
      return v;
    }
    case 'neg':
      return -run(ast[1], scope);
    case 'pct':
      return run(ast[1], scope) / 100;
    case 'call':
      return FUNCS[ast[1]](...ast[2].map((a) => run(a, scope)));
    case 'bin': {
      const a = run(ast[2], scope);
      const b = run(ast[3], scope);
      if (ast[1] === '+') return a + b;
      if (ast[1] === '-') return a - b;
      if (ast[1] === '*') return a * b;
      if (ast[1] === '/') return a / b;
      return a ** b;
    }
    default:
      return NaN;
  }
}

export function evalExpr(ast, scope = {}) {
  if (!ast) return null;
  try {
    const v = run(ast, scope);
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}
