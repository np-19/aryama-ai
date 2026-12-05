import ELK from 'elkjs/lib/elk.bundled.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CHAT_ARCHITECTURE, SIGN_IN } from '../__fixtures__/nativeDiagrams';
import { extractTurnArtifacts } from '../../lib/inspector';
import { layoutDiagram } from '../diagramLayout';
import { MessageContent } from '../MessageContent';
import { parseBlock } from '../formats';
import { splitFences } from '../parseFences';

const parse = (text) => parseBlock(splitFences(text)[0]);
const engine = new ELK();

afterEach(() => vi.unstubAllGlobals());

describe('native diagram validation', () => {
  it('reads grouped nodes, branch labels and optional descriptions', () => {
    expect(parse(CHAT_ARCHITECTURE)).toMatchObject({
      type: 'architecture', groups: [{ id: 'backend', label: 'Aryama backend' }], warnings: []
    });
    expect(parse(SIGN_IN).edges.find((edge) => edge.to === 'signin')).toMatchObject({ from: 'session', label: 'No' });
  });

  it('reports duplicate IDs, undefined groups, unknown roles and dangling connections', () => {
    const bad = `~~~diagram flow\nnode | a | First | step | missing\nnode | a | Same ID\nnode | b | Second | banana\nedge | a | nowhere\n~~~`;
    expect(parse(bad).warnings.join(' ')).toMatch(/repeats.*unknown role.*undefined.*undefined node/);
    expect(extractTurnArtifacts({ modelContent: bad })).toEqual([]);
  });

  it('does not index an unconfirmed closing line in an interrupted message', () => {
    expect(extractTurnArtifacts({ modelContent: CHAT_ARCHITECTURE, isInterrupted: true })).toEqual([]);
    expect(extractTurnArtifacts({ modelContent: CHAT_ARCHITECTURE + '\n', isInterrupted: true })).toMatchObject([
      { kind: 'rich_block', blockKind: 'diagram', title: 'Chat architecture' }
    ]);
  });
});

describe('ELK layout', () => {
  it.each(['RIGHT', 'DOWN'])('anchors nested and cross-group edges facing %s', async (direction) => {
    const model = parse(CHAT_ARCHITECTURE);
    const graph = await layoutDiagram(engine, model, direction);
    expect(graph.edges).toHaveLength(model.edges.length);
    const group = graph.groups[0];
    const api = graph.nodes.find((node) => node.id === 'api');
    const router = graph.nodes.find((node) => node.id === 'router');
    expect(api.x).toBeGreaterThan(group.x);
    expect(router.y).toBeGreaterThan(group.y);
    const segment = graph.edges.find((edge) => edge.from === 'api').paths[0];
    const [start, end] = segment.points.split(' ').map((point) => point.split(',').map(Number));
    const axis = direction === 'RIGHT' ? 0 : 1;
    expect(start[axis]).toBeCloseTo(axis === 0 ? api.x + api.width : api.y + api.height);
    expect(end[axis]).toBeCloseTo(axis === 0 ? router.x : router.y);
  });

  it('wraps long labels and keeps labeled branches', async () => {
    const source = SIGN_IN.replace('Has session?', 'Has a valid existing session with the identity provider?');
    const graph = await layoutDiagram(engine, parse(source), 'DOWN');
    const decision = graph.nodes.find((node) => node.id === 'session');
    expect(decision.lines.length).toBeGreaterThan(1);
    expect(decision.lines.join(' ').replace(/\s/g, '')).toBe(decision.label.replace(/\s/g, ''));
    expect(graph.edges.filter((edge) => edge.labelPosition).map((edge) => edge.label)).toEqual(['Yes', 'No']);
  });
});

describe('native diagrams in chat', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
    });
  });

  it('shows a drawing placeholder and leaves interrupted source inactive', async () => {
    const { rerender } = render(<MessageContent content={SIGN_IN} isStreaming />);
    expect(await screen.findByText('Drawing when the diagram is complete…')).toBeVisible();
    rerender(<MessageContent content={SIGN_IN} isInterrupted />);
    expect(screen.getByTestId('block-source')).toHaveTextContent('Incomplete diagram');
    expect(screen.queryByTestId('native-diagram')).toBeNull();
  });

  it('keeps layout controls in the expanded view and preserves node selection', async () => {
    vi.stubGlobal('Worker', class {
      async postMessage(model) {
        const wide = await layoutDiagram(engine, model, 'RIGHT');
        const stacked = await layoutDiagram(engine, model, 'DOWN');
        this.onmessage({ data: { wide, stacked } });
      }
      terminate() {}
    });
    render(<MessageContent content={SIGN_IN} />);
    const svg = await screen.findByTestId('native-diagram');
    expect(screen.queryByRole('button', { name: 'Wide' })).not.toBeInTheDocument();
    const dialog = svg.closest('dialog');
    dialog.showModal = vi.fn(() => { dialog.open = true; });
    dialog.close = vi.fn(() => { dialog.open = false; });
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));

    const expanded = within(screen.getByRole('dialog', { name: 'diagram: Sign-in flow' }));
    expect(await expanded.findByRole('button', { name: 'Zoom In' })).toBeVisible();
    fireEvent.click(expanded.getByRole('button', { name: 'Stacked' }));
    const before = expanded.getByTestId('native-diagram').getAttribute('viewBox');
    fireEvent.click(expanded.getByRole('button', { name: 'Wide' }));
    expect(expanded.getByTestId('native-diagram').getAttribute('viewBox')).not.toBe(before);
    const dashboard = expanded.getByRole('button', { name: 'Dashboard' });
    expect(dashboard).toHaveAttribute('aria-pressed', 'false');
    fireEvent.keyDown(dashboard, { key: 'Enter' });
    expect(dashboard).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(expanded.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('button', { name: 'Dashboard' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows a readable summary when neither layout fits inline', async () => {
    vi.stubGlobal('Worker', class {
      async postMessage(model) {
        const wide = await layoutDiagram(engine, model, 'RIGHT');
        const stacked = await layoutDiagram(engine, model, 'DOWN');
        this.onmessage({ data: { wide: { ...wide, width: 1500 }, stacked: { ...stacked, height: 820 } } });
      }
      terminate() {}
    });
    render(<MessageContent content={CHAT_ARCHITECTURE} />);
    const overview = await screen.findByTestId('diagram-overview');
    expect(overview).toHaveTextContent('Aryama backend');
    expect(overview).toHaveTextContent('Chat API');
    expect(overview).toHaveTextContent('Expand to view the 4 connections.');

    const svg = screen.getByTestId('native-diagram');
    expect(svg).not.toBeVisible();
    const dialog = svg.closest('dialog');
    dialog.showModal = vi.fn(() => { dialog.open = true; });
    fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(overview).not.toBeInTheDocument();
    expect(await within(dialog).findByTestId('native-diagram')).toBeVisible();
  });

  it('keeps the connections readable if the worker cannot start', async () => {
    vi.stubGlobal('Worker', class { constructor() { throw new Error('worker unavailable'); } });
    render(<MessageContent content={SIGN_IN} />);
    const fallback = await screen.findByTestId('diagram-fallback');
    expect(fallback).toHaveTextContent('Has session? → Dashboard · Yes');
    expect(fallback).toHaveTextContent('Has session? → Sign in · No');
    expect(screen.queryByTestId('native-diagram')).toBeNull();
  });
});
