import { describe, expect, it } from 'vitest';
import { dialogMotion, disclosureMotion, drawerMotion, popoverMotion, scrimMotion } from './motion';

describe('motion presets', () => {
  it('keeps exit faster than entrance for each surface', () => {
    const variants = [
      dialogMotion(false),
      drawerMotion(false, '-100%'),
      popoverMotion(false, -4),
      scrimMotion(false)
    ];
    for (const { animate, exit } of variants) {
      expect(exit.transition.duration).toBeLessThan(animate.transition.duration);
    }
  });

  it('drops movement while preserving short fades under reduced motion', () => {
    expect(dialogMotion(true).initial).toEqual({ opacity: 0, transform: 'none' });
    expect(popoverMotion(true, 4).initial).toEqual({ opacity: 0, transform: 'none' });
    expect(drawerMotion(true, '100%').initial).toEqual({ opacity: 0, transform: 'none' });
    expect(drawerMotion(true, '100%').animate.transition.duration).toBeLessThan(0.1);
  });

  it('keeps fullscreen dialogs and reduced-motion disclosures still', () => {
    expect(dialogMotion(false, true).initial).toEqual({ opacity: 0, transform: 'none' });
    expect(disclosureMotion(true).animate.transition.duration).toBe(0);
    expect(disclosureMotion(true).exit.transition.duration).toBe(0);
  });

  it('keeps popovers anchored to their opening direction', () => {
    expect(popoverMotion(false, -4).initial.transform).toBe('translateY(-4px)');
    expect(popoverMotion(false, 4).exit.transform).toBe('translateY(4px)');
    expect(drawerMotion(false, '-100%').initial.transform).toBe('translateX(-100%)');
  });
});
