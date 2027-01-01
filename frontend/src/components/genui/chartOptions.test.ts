import { expect, it } from 'vitest';
import { formatCompactNumber } from './chartOptions';

it.each([
  [1.2e-10, '1.2e-10'],
  [-1.2e-10, '-1.2e-10'],
  [1e-10, '1e-10'],
  [0.2, '0.2'],
  [0, '0'],
  [1250, '1.3k'],
])('formats %s as %s', (value, expected) => {
  expect(formatCompactNumber(value)).toBe(expected);
});
