import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { SettingsModal, TextSizeSection } from './SettingsModal';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { usePreferencesStore } from '../../store/usePreferencesStore';

describe('Settings appearance', () => {
  beforeEach(() => {
    localStorage.clear();
    useUIStore.setState({ textSize: 'default' });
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

  it('prompts for confirmation when closing Settings with unapplied changes', async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ status: 'authenticated', token: 'tok', user: { id: 'u1', email: 'a@b.c' } });
    usePreferencesStore.setState({
      accountId: 'u1',
      status: 'ready',
      data: { theme_mode: 'system', text_size: 'default' },
      save
    });
    useUIStore.setState({
      settingsOpen: true,
      settingsTab: 'general',
      themeMode: 'system',
      textSize: 'default'
    });

    render(
      <MemoryRouter>
        <SettingsModal />
      </MemoryRouter>
    );

    // Preview a change without clicking Apply
    await user.click(within(screen.getByRole('group', { name: 'Text size' })).getByRole('button', { name: 'Large' }));
    expect(useUIStore.getState().textSize).toBe('large');

    // Attempt to close Settings -> opens confirmation modal instead of closing
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Unsaved settings' });
    expect(confirmDialog).toBeInTheDocument();
    expect(useUIStore.getState().settingsOpen).toBe(true);

    // Keep editing closes only the confirmation dialog
    await user.click(within(confirmDialog).getByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Unsaved settings' })).toBeNull());
    expect(useUIStore.getState().settingsOpen).toBe(true);
    expect(useUIStore.getState().textSize).toBe('large');

    // Discard reverts the preview and closes Settings
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    const confirmAgain = await screen.findByRole('dialog', { name: 'Unsaved settings' });
    await user.click(within(confirmAgain).getByRole('button', { name: 'Discard' }));
    expect(useUIStore.getState().settingsOpen).toBe(false);
    expect(useUIStore.getState().textSize).toBe('default');
    expect(save).not.toHaveBeenCalled();

    // Reopen, preview again, and Apply & close
    useUIStore.setState({ settingsOpen: true });
    await user.click(within(screen.getByRole('group', { name: 'Text size' })).getByRole('button', { name: 'Small' }));
    await user.click(screen.getByRole('button', { name: 'Close settings' }));
    const confirmApply = await screen.findByRole('dialog', { name: 'Unsaved settings' });
    await user.click(within(confirmApply).getByRole('button', { name: 'Apply & close' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ text_size: 'small' }));
    expect(useUIStore.getState().settingsOpen).toBe(false);
  });
});
