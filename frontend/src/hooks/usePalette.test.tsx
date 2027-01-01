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
    useUIStore.setState({ textSize: 'default' });
    delete document.documentElement.dataset.textSize;
  });

  it('applies the text size to <html> and follows changes', () => {
    render(<Probe />);
    const root = document.documentElement;
    expect(root.getAttribute('data-text-size')).toBe('default');

    act(() => {
      useUIStore.getState().setTextSize('large');
    });
    expect(root.getAttribute('data-text-size')).toBe('large');
  });
});
