import { describe, expect, it } from 'vitest';
import { collapse, fadeScale, MOTION_DURATION, slideX } from './motion';

describe('motion presets', () => {
  it('keeps the shared duration inside the 150–180ms budget', () => {
    expect(MOTION_DURATION).toBeGreaterThanOrEqual(0.15);
    expect(MOTION_DURATION).toBeLessThanOrEqual(0.18);
  });

  it('drops movement and scale when reduced motion is requested', () => {
    const variants = fadeScale(true, { scale: 0.9, y: 8 });
    expect(variants.initial).toEqual({ opacity: 0, scale: 1, y: 0 });
    expect(variants.exit).toEqual({ opacity: 0, scale: 1, y: 0 });
  });

  it('applies the requested scale and offset otherwise', () => {
    const variants = fadeScale(false, { scale: 0.9, y: 8 });
    expect(variants.initial).toEqual({ opacity: 0, scale: 0.9, y: 8 });
  });

  it('collapses height instantly under reduced motion', () => {
    expect(collapse(true).transition).toEqual({ duration: 0 });
    expect(slideX(true, '100%').initial).toEqual({ x: 0 });
  });
});
