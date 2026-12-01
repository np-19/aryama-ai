import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { ColoursSection } from './SettingsModal';
import { useUIStore } from '../../store/useUIStore';

describe('Settings → Colours', () => {
  beforeEach(() => {
    localStorage.clear();
    useUIStore.setState({ blockPalette: 'soft', appPalette: 'soft' });
  });

  it('shows Soft selected in both rows by default', () => {
    render(<ColoursSection />);
    for (const name of ['Block colours', 'App accent']) {
      const group = screen.getByRole('group', { name });
      expect(within(group).getByRole('button', { name: 'soft' })).toHaveAttribute('aria-pressed', 'true');
      expect(within(group).getByRole('button', { name: 'mono' })).toHaveAttribute('aria-pressed', 'false');
    }
  });

  it('switches each palette independently and persists it', async () => {
    const user = userEvent.setup();
    const { container } = render(<ColoursSection />);

    await user.click(within(screen.getByRole('group', { name: 'Block colours' })).getByRole('button', { name: 'rich' }));
    expect(useUIStore.getState().blockPalette).toBe('rich');
    expect(useUIStore.getState().appPalette).toBe('soft');
    expect(localStorage.getItem('bench.blockPalette')).toBe('rich');

    await user.click(within(screen.getByRole('group', { name: 'App accent' })).getByRole('button', { name: 'mono' }));
    expect(useUIStore.getState().appPalette).toBe('mono');
    expect(localStorage.getItem('bench.appPalette')).toBe('mono');

    // Swatch strips preview the selected palette via their own data attribute.
    expect(container.querySelector('[data-block-palette="rich"]')).not.toBeNull();
    expect(container.querySelector('[data-app-palette="mono"]')).not.toBeNull();
    expect(container.querySelector('[data-block-palette="rich"]').children).toHaveLength(5);
    expect(container.querySelector('[data-app-palette="mono"]').children).toHaveLength(5);
  });
});
