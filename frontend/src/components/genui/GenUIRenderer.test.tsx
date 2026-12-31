import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { GenUIRenderer } from './GenUIRenderer';
import { SEND_PROMPT_EVENT, type SendPromptEventDetail } from './bridge';
import { useUIStore } from '../../store/useUIStore';
import SvgBlock, { sanitizeSvg } from './SvgBlock';
import { fitSvgNodeLabels } from './svgNodeLabels';

afterEach(() => {
  vi.restoreAllMocks();
  useUIStore.setState({ activeArtifact: null, inspectorTab: null });
});

describe('3-tier GenUIRenderer', () => {
  it('tints neutral SVG nodes by their title and fits only centered labels inside them', () => {
    const code = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100">
      <rect x="10" y="10" width="160" height="70" fill="var(--viz-surface)" stroke="var(--viz-line)" />
      <text x="90" y="40" text-anchor="middle" fill="var(--viz-coral-ink, var(--viz-accent-ink))">ID Generation Service</text>
      <text x="90" y="62" text-anchor="middle">Distributed Counters (ZooKeeper)</text>
      <text x="210" y="45" text-anchor="middle">A separate edge label</text>
    </svg>`;
    const parsed = sanitizeSvg(code)!;
    const svg = new DOMParser().parseFromString(parsed.markup, 'image/svg+xml').documentElement as unknown as SVGSVGElement;
    const [title, subtitle, edge] = svg.querySelectorAll('text');
    Object.assign(title, { getComputedTextLength: () => 126 });
    Object.assign(subtitle, { getComputedTextLength: () => 175 });
    Object.assign(edge, { getComputedTextLength: () => 160 });

    expect(svg.querySelector('rect')?.getAttribute('fill')).toBe('var(--viz-coral-fill)');
    expect(svg.querySelector('rect')?.getAttribute('stroke')).toBe('var(--viz-coral-stroke)');
    expect(fitSvgNodeLabels(svg)).toBe(true);
    expect(subtitle.getAttribute('textLength')).toBe('140');
    expect(title.hasAttribute('textLength')).toBe(false);
    expect(edge.hasAttribute('textLength')).toBe(false);
  });

  it('keeps the last SVG frame visible when streaming pauses inside a label', () => {
    const open = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 680 460">';
    const first = `${open}<text x="50" y="40">Client</text>`;
    const incomplete = `${first}<text x="200" y="40">Serve`;
    const last = `${incomplete}r</text>`;
    const { rerender } = render(<SvgBlock code={first} title="Request flow" streaming />);
    const image = screen.getByRole('img', { name: 'Request flow' });
    expect(image).toHaveTextContent('Client');

    rerender(<SvgBlock code={incomplete} title="Request flow" streaming />);
    expect(screen.getByRole('img', { name: 'Request flow' })).toBe(image);
    expect(image).toHaveTextContent('Client');
    expect(image.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 680 460');

    rerender(<SvgBlock code={last} title="Request flow" streaming />);
    expect(image).toHaveTextContent('Server');

    rerender(<SvgBlock code={incomplete} title="Request flow" />);
    expect(screen.queryByRole('img', { name: 'Request flow' })).not.toBeInTheDocument();
    expect(screen.getByText(/Invalid SVG source/)).toBeInTheDocument();
  });

  it('loads artwork only for explicit Iconify IDs on SVG node titles', () => {
    const code = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 100">
      <rect x="10" y="10" width="160" height="70" />
      <text x="90" y="45" text-anchor="middle" data-iconify="logos:aws-s3">Video storage</text>
      <rect x="190" y="10" width="160" height="70" />
      <text x="270" y="45" text-anchor="middle">Redis Cache</text>
      <rect x="370" y="10" width="160" height="70" />
      <text x="450" y="45" text-anchor="middle" data-iconify="logos:../../escape">Database</text>
      <rect x="550" y="10" width="160" height="70" />
      <text x="630" y="45" text-anchor="middle" data-iconify="devicon:kubernetes">Cluster</text>
      <rect x="730" y="10" width="160" height="70" />
      <text x="810" y="45" text-anchor="middle" data-iconify="mdi:database">Archive</text>
      <text x="180" y="94" text-anchor="middle" data-iconify="logos:redis">Read from Redis</text>
      <image href="https://example.com/raw-image.svg" />
    </svg>`;
    render(<SvgBlock code={code} />);
    const svg = screen.getByRole('img', { name: 'Visual diagram' });
    const images = [...svg.querySelectorAll('image[href]')];
    expect(images.map((image) => image.getAttribute('href'))).toEqual([
      'https://api.iconify.design/logos/aws-s3.svg',
      'https://api.iconify.design/devicon/kubernetes.svg'
    ]);
    expect(images.map((image) => image.nextElementSibling?.textContent)).toEqual(['Video storage', 'Cluster']);
    expect(svg).toHaveTextContent('Redis Cache');
    expect(svg).toHaveTextContent('Database');
    expect(svg).toHaveTextContent('Archive');
  });

  it('renders a reactive OpenUI calculator with live slider updates and @ToAssistant actions', async () => {
    const sent = vi.fn();
    const handler = (e: Event) => sent((e as CustomEvent<SendPromptEventDetail>).detail.prompt);
    window.addEventListener(SEND_PROMPT_EVENT, handler);

    const code = [
      'root = Panel("Team Cost", [stats, ctrl, actions, Text("Estimate only", "info")])',
      '$seats = 5',
      'stats = Grid(2, [Metric("Monthly Total", @Currency($seats * 20, "$")), Metric("Seats", $seats)])',
      'ctrl = Slider("Team Size", 1, 50, 1, $seats, "seats")',
      'actions = ActionBar([ActionButton("Recommend plan", @ToAssistant("Recommend plan for " + $seats + " seats"), "check")])'
    ].join('\n');

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: {
              ok: true,
              ui_block: { id: 'ui-calc', tier: 'openui', title: 'Team Cost', code }
            }
          }
        ]}
      />
    );

    expect(await screen.findByText('$100', {}, { timeout: 5000 })).toBeInTheDocument();

    const slider = screen.getByRole('slider');
    fireEvent.change(slider, { target: { value: '12' } });
    expect(await screen.findByText('$240')).toBeInTheDocument();

    expect(screen.getByText('Estimate only').parentElement?.querySelector('svg.lucide-info')).toHaveAttribute('aria-hidden', 'true');
    const recommend = screen.getByRole('button', { name: 'Recommend plan' });
    expect(recommend.querySelector('svg.lucide-circle-check')).toHaveAttribute('aria-hidden', 'true');
    fireEvent.click(recommend);
    expect(sent).toHaveBeenCalledWith('Recommend plan for 12 seats');

    window.removeEventListener(SEND_PROMPT_EVENT, handler);
  });

  it('renders a sanitized theme-native SVG block and strips unsafe script tags', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><script>window.__xss=1</script><rect x="10" y="10" width="80" height="40" onclick="alert(1)"/><text x="50" y="35">Gateway</text></svg>';

    const { container } = render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: {
              ok: true,
              ui_block: { id: 'ui-svg', tier: 'svg', title: 'Architecture', code: svg }
            }
          }
        ]}
      />
    );

    expect(await screen.findByText('Architecture')).toBeInTheDocument();
    expect(container.querySelector('svg')).not.toBeNull();
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('rect')?.getAttribute('onclick')).toBeNull();
  });

  it('renders an Artifact Card that opens the split-pane Artifact workspace', async () => {
    const artifact = {
      id: 'sim-1',
      title: 'Pendulum Simulator',
      tier: 'html',
      version: 2,
      content: '<div class="card">Hello</div>'
    };

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'manage_artifact',
            status: 'success',
            result: { ok: true, artifact }
          }
        ]}
      />
    );

    const card = await screen.findByRole('button', { name: /Pendulum Simulator/i });
    fireEvent.click(card);
    expect(useUIStore.getState().activeArtifact).toEqual(artifact);
  });

  it('shows live Drawing status while a validated SVG frame is streaming', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><rect x="10" y="10" width="80" height="40"/></svg>';
    render(
      <GenUIRenderer
        isStreaming
        tools={[
          {
            name: 'render_inline_ui',
            status: 'running',
            result: {
              ok: true,
              streaming: true,
              ui_block: { id: 'ui-svg-live', tier: 'svg', title: 'Live Flow', code: svg }
            }
          }
        ]}
      />
    );

    expect(await screen.findByText('Drawing…')).toBeInTheDocument();
    expect(screen.getByText('Live Flow')).toBeInTheDocument();
  });

  it('rescues hardcoded white SVG boxes in dark mode and uses the SVG title', async () => {
    document.documentElement.dataset.theme = 'dark';
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><title>Memory Model</title><rect x="10" y="10" width="80" height="40" fill="white"/><text x="20" y="30" fill="#111111">obj</text></svg>';

    const { container } = render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'ui-svg-dark', tier: 'svg', title: '', code: svg } }
          }
        ]}
      />
    );

    expect(await screen.findByRole('region', { name: 'Memory Model' })).toBeInTheDocument();
    expect(container.querySelector('[role="img"] rect')?.getAttribute('fill')).toBe('var(--viz-surface)');
    expect(container.querySelector('[role="img"] text')?.getAttribute('fill')).toBe('var(--viz-ink)');
    delete document.documentElement.dataset.theme;
  });

  it('executes interactive widget compute + reactive SVG and updates live on slider drag', async () => {
    const widgetCode = `
      const state = { v: 12, r: 300 };
      function render(s, ui) {
        const ma = ((s.v / s.r) * 1000).toFixed(2);
        return ui.card("Series Resistor Circuit", [
          ui.svg(400, 100, \`<script>alert(1)</script><rect x="10" y="10" width="120" height="40"/><text x="20" y="35">\${ma} mA</text>\`),
          ui.metric("Current", \`\${ma} mA\`),
          ui.text("High voltage", "warning"),
          ui.slider("v", "Voltage", 6, 24, 6, "V")
        ]);
      }
    `;

    const { container } = render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'w-1', tier: 'widget', title: 'Series Resistor Circuit', code: widgetCode } }
          }
        ]}
      />
    );

    const initialMatches = await screen.findAllByText('40.00 mA', {}, { timeout: 5000 });
    expect(initialMatches.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('High voltage').parentElement?.querySelector('svg.lucide-circle-alert')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelector('script')).toBeNull();

    const slider = screen.getByLabelText('Voltage');
    fireEvent.change(slider, { target: { value: '24' } });
    const updatedMatches = await screen.findAllByText('80.00 mA');
    expect(updatedMatches.length).toBeGreaterThanOrEqual(2);
  });

  it('shows progressive streaming preview while a widget is still being typed', async () => {
    const partialCode = `
      const state = { eps: 35 };
      function render(s, ui) {
        return ui.card("DBSCAN Clustering", [
          ui.svg(400, 160,
          ui.metric("Clusters",
          ui.slider("eps", "Epsilon", 10, 80, 5
    `;

    render(
      <GenUIRenderer
        isStreaming
        tools={[
          {
            name: 'render_inline_ui',
            status: 'running',
            result: {
              ok: true,
              streaming: true,
              ui_block: { id: 'w-stream', tier: 'widget', title: '', code: partialCode }
            }
          }
        ]}
      />
    );

    expect(await screen.findByText('DBSCAN Clustering', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText('Building…')).toBeInTheDocument();
    expect(screen.getByText('Clusters')).toBeInTheDocument();
    expect(screen.getByText('Epsilon')).toBeInTheDocument();
  });

  it('renders inline HTML artifacts inside the chat without auto-opening the drawer and allows expanding', async () => {
    const artifact = {
      id: 'proj-1',
      title: 'Projectile Motion',
      tier: 'html',
      display: 'inline',
      version: 1,
      content: '<canvas id="sim"></canvas>'
    };

    render(
      <GenUIRenderer
        isStreaming
        tools={[
          {
            name: 'manage_artifact',
            status: 'success',
            result: { ok: true, artifact }
          }
        ]}
      />
    );

    expect(await screen.findByTitle('Projectile Motion', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(useUIStore.getState().activeArtifact).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Open in side panel/i }));
    expect(useUIStore.getState().activeArtifact).toEqual(artifact);
  });

  it('scopes inline SVG <style> rules so they never leak onto page icons', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 100"><style>rect, path { stroke-dasharray: 4 3; }</style><rect x="10" y="10" width="80" height="40"/></svg>';

    const { container } = render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'ui-svg-style', tier: 'svg', title: 'Scoped SVG', code: svg } }
          }
        ]}
      />
    );

    expect(await screen.findByRole('region', { name: 'Scoped SVG' })).toBeInTheDocument();
    const renderedSvg = container.querySelector('[role="img"] svg');
    const scopeId = renderedSvg?.getAttribute('data-svg-scope');
    expect(scopeId).toBeTruthy();
    const styleText = renderedSvg?.querySelector('style')?.textContent || '';
    expect(styleText).toContain(`[data-svg-scope="${scopeId}"] rect`);
    expect(styleText).toContain(`[data-svg-scope="${scopeId}"] path`);
    expect(styleText).not.toMatch(/^\s*rect\b/);
  });

});
