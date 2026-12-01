import { act, render } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePalette } from './usePalette';
import { useUIStore } from '../store/useUIStore';

const Probe = () => {
  usePalette();
  return null;
};

describe('usePalette', () => {
  beforeEach(() => {
    useUIStore.setState({ blockPalette: 'soft', appPalette: 'soft' });
    delete document.documentElement.dataset.blockPalette;
    delete document.documentElement.dataset.appPalette;
  });

  it('applies both palettes to <html> and follows changes', () => {
    render(<Probe />);
    const root = document.documentElement;
    expect(root.getAttribute('data-block-palette')).toBe('soft');
    expect(root.getAttribute('data-app-palette')).toBe('soft');

    act(() => {
      useUIStore.getState().setBlockPalette('mono');
      useUIStore.getState().setAppPalette('rich');
    });
    expect(root.getAttribute('data-block-palette')).toBe('mono');
    expect(root.getAttribute('data-app-palette')).toBe('rich');
  });
});
