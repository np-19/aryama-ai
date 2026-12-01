import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadStore = async () => {
  vi.resetModules();
  return (await import('./useUIStore')).useUIStore;
};

describe('useUIStore palettes', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults both palettes to soft', async () => {
    const store = await loadStore();
    expect(store.getState().blockPalette).toBe('soft');
    expect(store.getState().appPalette).toBe('soft');
  });

  it('defaults to the blue accent and default text size, and persists both', async () => {
    let store = await loadStore();
    expect(store.getState().accent).toBe('blue');
    expect(store.getState().textSize).toBe('default');

    store.getState().setAccent('rose');
    store.getState().setTextSize('small');
    store.getState().setAccent('neon'); // unknown values are ignored
    store.getState().setTextSize('huge');
    expect(localStorage.getItem('bench.accent')).toBe('rose');
    expect(localStorage.getItem('bench.textSize')).toBe('small');

    store = await loadStore();
    expect(store.getState().accent).toBe('rose');
    expect(store.getState().textSize).toBe('small');
  });

  it('persists palette changes and reads them back on load', async () => {
    let store = await loadStore();
    store.getState().setBlockPalette('rich');
    store.getState().setAppPalette('mono');
    expect(localStorage.getItem('bench.blockPalette')).toBe('rich');
    expect(localStorage.getItem('bench.appPalette')).toBe('mono');

    store = await loadStore();
    expect(store.getState().blockPalette).toBe('rich');
    expect(store.getState().appPalette).toBe('mono');
  });

  it('ignores unknown values, stored or set', async () => {
    localStorage.setItem('bench.blockPalette', 'neon');
    const store = await loadStore();
    expect(store.getState().blockPalette).toBe('soft');
    store.getState().setAppPalette('neon');
    expect(store.getState().appPalette).toBe('soft');
    expect(localStorage.getItem('bench.appPalette')).toBeNull();
  });

  it('falls back to soft when storage throws', async () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const store = await loadStore();
    expect(store.getState().blockPalette).toBe('soft');
    expect(store.getState().appPalette).toBe('soft');
    spy.mockRestore();
  });
});
