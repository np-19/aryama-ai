import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { ColoursSection, TextSizeSection } from './SettingsModal';
import { useUIStore } from '../../store/useUIStore';

describe('Settings → Colours', () => {
  beforeEach(() => {
    localStorage.clear();
    useUIStore.setState({ blockPalette: 'soft', appPalette: 'soft', accent: 'blue', textSize: 'default' });
  });

  it('picks an accent hue; the hue row is disabled for mono', async () => {
    const user = userEvent.setup();
    render(<ColoursSection />);
    const hues = screen.getByRole('group', { name: 'Accent hue' });
    expect(within(hues).getAllByRole('button')).toHaveLength(7);
    expect(within(hues).getByRole('button', { name: 'blue' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(within(hues).getByRole('button', { name: 'green' }));
    expect(useUIStore.getState().accent).toBe('green');
    expect(localStorage.getItem('bench.accent')).toBe('green');
    // Each swatch previews its hue in the current style.
    expect(within(hues).getByRole('button', { name: 'green' })).toHaveAttribute('data-app-palette', 'soft');

    await user.click(within(screen.getByRole('group', { name: 'App accent' })).getByRole('button', { name: 'mono' }));
    expect(within(hues).getByRole('button', { name: 'teal' })).toBeDisabled();
    expect(screen.getByText(/Mono uses ink/)).toBeInTheDocument();
  });

  it('sets the text size', async () => {
    const user = userEvent.setup();
    render(<TextSizeSection />);
    const group = screen.getByRole('group', { name: 'Text size' });
    expect(within(group).getByRole('button', { name: 'default' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(within(group).getByRole('button', { name: 'large' }));
    expect(useUIStore.getState().textSize).toBe('large');
    expect(localStorage.getItem('bench.textSize')).toBe('large');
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
