import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadStore = async () => {
  vi.resetModules();
  return (await import('./useUIStore')).useUIStore;
};

describe('useUIStore text size', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults to default text size and persists changes', async () => {
    let store = await loadStore();
    expect(store.getState().textSize).toBe('default');

    store.getState().setTextSize('small');
    store.getState().setTextSize('huge'); // unknown values are ignored
    expect(localStorage.getItem('bench.textSize')).toBe('small');

    store = await loadStore();
    expect(store.getState().textSize).toBe('small');
  });

  it('ignores unknown stored values', async () => {
    localStorage.setItem('bench.textSize', 'huge');
    const store = await loadStore();
    expect(store.getState().textSize).toBe('default');
  });

  it('falls back to default when storage throws', async () => {
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const store = await loadStore();
    expect(store.getState().textSize).toBe('default');
    spy.mockRestore();
  });
});
