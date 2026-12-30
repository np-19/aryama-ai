import { render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { ColoursSection, SettingsModal, TextSizeSection } from './SettingsModal';
import { usePalette } from '../../hooks/usePalette';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { usePreferencesStore } from '../../store/usePreferencesStore';
import { DEFAULT_PALETTE } from '../../lib/palette';

describe('Settings appearance', () => {
  beforeEach(() => {
    localStorage.clear();
    useUIStore.setState({ appPalette: DEFAULT_PALETTE, accent: 'blue', textSize: 'default' });
  });

  it('allows choosing a hue in Soft and disables hues in B&W and Mono', async () => {
    const user = userEvent.setup();
    render(<ColoursSection />);
    const styles = within(screen.getByRole('group', { name: 'App accent' }));
    const hues = within(screen.getByRole('group', { name: 'Accent hue' }));
    const green = hues.getByRole('button', { name: 'green' });
    expect(green).toBeDisabled();

    await user.click(styles.getByRole('button', { name: 'Mono' }));
    expect(green).toBeDisabled();
    expect(screen.getByText(/Mono has no hue/)).toBeInTheDocument();

    await user.click(styles.getByRole('button', { name: 'Soft' }));
    expect(hues.getAllByRole('button')).toHaveLength(7);
    expect(hues.getByRole('button', { name: 'blue' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(green);
    expect(useUIStore.getState().accent).toBe('green');
    expect(localStorage.getItem('bench.accent')).toBe('green');

    await user.click(styles.getByRole('button', { name: 'B&W' }));
    expect(green).toBeDisabled();
    expect(green).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/B&W has no hue/)).toBeInTheDocument();
  });

  it('sets and persists the text size', async () => {
    const user = userEvent.setup();
    render(<TextSizeSection />);
    const sizes = within(screen.getByRole('group', { name: 'Text size' }));
    expect(sizes.getByRole('button', { name: 'Default' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(sizes.getByRole('button', { name: 'Large' }));
    expect(useUIStore.getState().textSize).toBe('large');
    expect(localStorage.getItem('bench.textSize')).toBe('large');
  });

  it('shows B&W selected by default', () => {
    render(<ColoursSection />);
    const styles = within(screen.getByRole('group', { name: 'App accent' }));
    expect(styles.getByRole('button', { name: 'B&W' })).toHaveAttribute('aria-pressed', 'true');
    expect(styles.getByRole('button', { name: 'Mono' })).toHaveAttribute('aria-pressed', 'false');
    expect(styles.getByRole('button', { name: 'Soft' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('updates the workspace accent when Rich is selected', async () => {
    const user = userEvent.setup();
    renderHook(() => usePalette());
    render(<ColoursSection />);
    await user.click(within(screen.getByRole('group', { name: 'App accent' })).getByRole('button', { name: 'Rich' }));
    expect(useUIStore.getState().appPalette).toBe('rich');
    expect(localStorage.getItem('bench.appPalette')).toBe('rich');
    expect(document.documentElement.dataset.appPalette).toBe('rich');
  });

  it('prompts for confirmation when closing Settings with unapplied changes', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ status: 'authenticated', token: 'tok', user: { id: 'u1', email: 'a@b.c' } });
    usePreferencesStore.setState({
      accountId: 'u1',
      status: 'ready',
      data: { theme_mode: 'system', app_palette: 'bw', accent: 'blue', text_size: 'default' },
      save
    });
    useUIStore.setState({
      settingsOpen: true,
      settingsTab: 'general',
      themeMode: 'system',
      appPalette: 'bw',
      accent: 'blue',
      textSize: 'default'
    });

    render(
      <MemoryRouter>
        <SettingsModal />
      </MemoryRouter>
    );

    // Preview a change without clicking Apply
    await user.click(within(screen.getByRole('group', { name: 'App accent' })).getByRole('button', { name: 'Mono' }));
    expect(useUIStore.getState().appPalette).toBe('mono');

    // Attempt to close Settings -> opens confirmation modal instead of closing
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Unsaved settings' });
    expect(confirmDialog).toBeInTheDocument();
    expect(useUIStore.getState().settingsOpen).toBe(true);

    // Keep editing closes only the confirmation dialog
    await user.click(within(confirmDialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Unsaved settings' })).toBeNull());
    expect(useUIStore.getState().settingsOpen).toBe(true);
    expect(useUIStore.getState().appPalette).toBe('mono');

    // Discard reverts the preview and closes Settings
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    const confirmAgain = await screen.findByRole('dialog', { name: 'Unsaved settings' });
    await user.click(within(confirmAgain).getByRole('button', { name: 'Discard' }));
    expect(useUIStore.getState().settingsOpen).toBe(false);
    expect(useUIStore.getState().appPalette).toBe('bw');
    expect(save).not.toHaveBeenCalled();

    // Reopen, preview again, and Apply & close
    useUIStore.setState({ settingsOpen: true });
    await user.click(within(screen.getByRole('group', { name: 'App accent' })).getByRole('button', { name: 'Rich' }));
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    const confirmApply = await screen.findByRole('dialog', { name: 'Unsaved settings' });
    await user.click(within(confirmApply).getByRole('button', { name: 'Apply & close' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ app_palette: 'rich' }));
    expect(useUIStore.getState().settingsOpen).toBe(false);
  });
});
