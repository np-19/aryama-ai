import { describe, expect, it } from 'vitest';
import { compileExpr, evalExpr } from './expr';

const calc = (src, scope) => evalExpr(compileExpr(src).ast, scope);

describe('expr', () => {
  it('follows precedence, unary minus and right-associative powers', () => {
    expect(calc('1 + 2 * 3')).toBe(7);
    expect(calc('(1 + 2) * 3')).toBe(9);
    expect(calc('-2 ^ 2')).toBe(-4);
    expect(calc('2 ^ 3 ^ 2')).toBe(512);
    expect(calc('10 - 4 - 3')).toBe(3);
    expect(calc('2 × 3 ÷ 4')).toBe(1.5);
  });

  it('reads a postfix percent as /100', () => {
    expect(calc('200 * 18%')).toBeCloseTo(36);
    expect(calc('50%')).toBe(0.5);
  });

  it('matches names by slug, including bracketed labels', () => {
    const scope = { loan: 200000, rate: 6, down_payment: 40000 };
    expect(calc('Loan * Rate%', scope)).toBe(12000);
    expect(calc('[Down payment] / loan', scope)).toBe(0.2);
    expect(compileExpr('Loan * [Rate %]').names).toEqual(['loan', 'rate']);
  });

  it('reads words in a row as one multi-word name', () => {
    expect(calc('Loan Amount * Interest Rate%', { loan_amount: 1000, interest_rate: 5 })).toBe(50);
    expect(compileExpr('Loan Amount / max(Years, 1)').names).toEqual(['loan_amount', 'years']);
  });

  it('computes a loan payment', () => {
    const p = calc('Loan * (Rate/1200) / (1 - (1 + Rate/1200)^(-Years*12))', {
      loan: 200000,
      rate: 6,
      years: 30
    });
    expect(p).toBeCloseTo(1199.1, 1);
  });

  it('supports the whitelisted functions only', () => {
    expect(calc('round(2.345, 2)')).toBe(2.35);
    expect(calc('max(1, 5, 3) + min(4, 2)')).toBe(7);
    expect(calc('sqrt(16) + abs(-1)')).toBe(5);
    expect(compileExpr('alert(1)').error).toBeTruthy();
    expect(compileExpr('constructor.constructor("x")').error).toBeTruthy();
  });

  it('returns null for unknown names, division by zero and syntax errors', () => {
    expect(calc('missing + 1', {})).toBeNull();
    expect(calc('1 / 0')).toBeNull();
    expect(compileExpr('1 +').error).toBeTruthy();
    expect(compileExpr('(1 + 2').error).toBeTruthy();
    expect(compileExpr('2 3').error).toBeTruthy();
    expect(evalExpr(null)).toBeNull();
  });
});
