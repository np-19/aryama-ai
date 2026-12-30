import { afterEach, describe, expect, it, vi } from 'vitest';
import { INSPECTOR_OVERLAY_QUERY, MOBILE_QUERY } from '../lib/constants';
import { useUIStore } from './useUIStore';

const initial = useUIStore.getInitialState();
const setViewport = (matches: string[]) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: matches.includes(query) }));

afterEach(() => {
  useUIStore.setState(initial);
  vi.unstubAllGlobals();
});

describe('workspace overlays', () => {
  it('uses the same exclusive transition for button and keyboard search', () => {
    setViewport([MOBILE_QUERY, INSPECTOR_OVERLAY_QUERY]);
    for (const openSearch of [
      () => useUIStore.getState().setCommandOpen(true),
      () => useUIStore.getState().toggleCommand()
    ]) {
      useUIStore.setState({ sidebarOpen: true, inspectorTab: 'activity', commandOpen: false });
      openSearch();
      expect(useUIStore.getState()).toMatchObject({
        sidebarOpen: false,
        inspectorTab: null,
        commandOpen: true
      });
    }
  });

  it('keeps desktop panels open behind Search', () => {
    setViewport([]);
    useUIStore.setState({ sidebarOpen: true, inspectorTab: 'sources' });
    useUIStore.getState().setCommandOpen(true);
    expect(useUIStore.getState()).toMatchObject({
      sidebarOpen: true,
      inspectorTab: 'sources',
      commandOpen: true
    });
  });
});
