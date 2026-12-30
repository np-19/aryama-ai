import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadStore = async () => {
  vi.resetModules();
  return (await import('./useUIStore')).useUIStore;
};

describe('useUIStore palettes', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults the app palette to B&W', async () => {
    const store = await loadStore();
    expect(store.getState().appPalette).toBe('bw');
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
    store.getState().setAppPalette('rich');
    expect(localStorage.getItem('bench.appPalette')).toBe('rich');

    store = await loadStore();
    expect(store.getState().appPalette).toBe('rich');
  });

  it('ignores unknown values, stored or set', async () => {
    localStorage.setItem('bench.appPalette', 'neon');
    const store = await loadStore();
    expect(store.getState().appPalette).toBe('bw');
    localStorage.removeItem('bench.appPalette');
    store.getState().setAppPalette('neon');
    expect(store.getState().appPalette).toBe('bw');
    expect(localStorage.getItem('bench.appPalette')).toBeNull();
  });

  it('falls back to B&W when storage throws', async () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const store = await loadStore();
    expect(store.getState().appPalette).toBe('bw');
    spy.mockRestore();
  });
});
