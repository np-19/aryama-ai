import { afterEach, describe, expect, it, vi } from 'vitest';
import runner from './widget-runner.html?raw';

const protocol = 'aryama-widget-sandbox';

function startRunner(makeWorker: () => unknown) {
  const parent = { postMessage: vi.fn() };
  let receive!: (event: { source: unknown; data: unknown }) => void;
  const window = {
    parent,
    addEventListener: (_event: string, handler: typeof receive) => { receive = handler; },
  };
  const source = runner.split('<script>')[1].split('</script>')[0];
  const runtime = 'function executeRequest() { return { tree: { type: "text" } }; }';
  new Function('window', 'Worker', source.replace('__WIDGET_EXECUTOR__', JSON.stringify(runtime)))(
    window, makeWorker,
  );
  const send = (reqId: string) => receive({
    source: parent, data: { protocol, reqId, kind: 'run', source: 'fixture widget' },
  });
  return { parent, send };
}

afterEach(() => vi.useRealTimers());

describe('widget iframe worker boundary', () => {
  it('reports unavailable when worker creation fails', () => {
    const { parent, send } = startRunner(function unavailable() { throw new Error('Worker blocked'); });
    send('1');
    expect(parent.postMessage).toHaveBeenLastCalledWith({
      protocol, reqId: '1', ok: false, error: expect.stringContaining('unavailable'),
    }, '*');
  });

  it('stops the worker and fails active and queued work after a worker error', () => {
    const worker = { terminate: vi.fn(), postMessage: vi.fn(), onerror: () => {} };
    const { parent, send } = startRunner(function make() { return worker; });
    send('1');
    send('2');
    worker.onerror();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.postMessage).toHaveBeenCalledTimes(1);
    for (const id of ['1', '2']) {
      expect(parent.postMessage).toHaveBeenCalledWith({
        protocol, reqId: id, ok: false, error: expect.stringContaining('unavailable'),
      }, '*');
    }
  });

  it('terminates timed-out work and sends the next request to a new worker', () => {
    vi.useFakeTimers();
    const first = { terminate: vi.fn(), postMessage: vi.fn() };
    const second = { terminate: vi.fn(), postMessage: vi.fn() };
    const workers = [first, second];
    const { parent, send } = startRunner(function make() { return workers.shift(); });
    send('1');
    send('2');
    vi.advanceTimersByTime(160);
    expect(first.terminate).toHaveBeenCalledOnce();
    expect(second.postMessage).toHaveBeenCalledWith(expect.objectContaining({ reqId: '2' }));
    expect(parent.postMessage).toHaveBeenLastCalledWith({
      protocol, reqId: '1', ok: false, error: expect.stringContaining('timed out'),
    }, '*');
    vi.clearAllTimers();
  });
});
