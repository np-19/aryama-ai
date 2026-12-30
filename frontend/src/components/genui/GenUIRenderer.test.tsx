import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { GenUIRenderer } from './GenUIRenderer';
import { buildZipBlob } from './filePrimitives';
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

  it('renders bare Panel(...) OpenUI blocks that omit root = ', async () => {
    const { default: OpenUIBlock } = await import('./OpenUIBlock');
    const bareOpenUi = `Panel("Dynamic Programming Mastery Roadmap", [
  Tabs([
    Tab("1. 1D & Linear DP", [
      Text("Problems where state depends on 1 or 2 preceding elements."),
      Checklist([
        "Fibonacci / Climbing Stairs (Simple recurrence)",
        "House Robber I, II, III (Decision on inclusion)"
      ])
    ])
  ])
])`;

    render(<OpenUIBlock code={bareOpenUi} />);

    expect(await screen.findByText('Dynamic Programming Mastery Roadmap')).toBeInTheDocument();
    expect(screen.getByText('Fibonacci / Climbing Stairs (Simple recurrence)')).toBeInTheDocument();
    expect(screen.queryByText(/could not render/i)).toBeNull();
  });

  it('supports in-place onAction mutation, fallback reset, object config, and state-patch widget buttons', async () => {
    const widgetCode = `
      const state = { count: 1, mode: "normal" };
      function onAction(action, s) {
        if (action === "inc") { s.count += 1; }
      }
      function render(s, ui) {
        return ui.card("Counter", [
          ui.metric("Count", String(s.count), s.mode),
          ui.row([
            ui.button("Add", "inc"),
            ui.button({ label: "Double", onClick: (cur) => { cur.count *= 2; } }),
            ui.button("Turbo", { count: 10, mode: "turbo" }),
            ui.button("Reset", "reset")
          ])
        ]);
      }
    `;

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'w-btns', tier: 'widget', title: 'Counter', code: widgetCode } }
          }
        ]}
      />
    );

    expect(await screen.findByText('1', {}, { timeout: 5000 })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('3')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Double' }));
    expect(await screen.findByText('6')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Turbo' }));
    expect(await screen.findByText('10')).toBeInTheDocument();
    expect(screen.getByText('turbo')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(await screen.findByText('1')).toBeInTheDocument();
    expect(screen.getByText('normal')).toBeInTheDocument();
  });

  it('handles OpenUI ActionButton with plain string, @Set, and @Reset actions', async () => {
    const sent: string[] = [];
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<SendPromptEventDetail>).detail;
      sent.push(detail.prompt);
      detail.accepted = true;
    };
    window.addEventListener(SEND_PROMPT_EVENT, handler);

    const code = [
      'root = Panel("Seats", [stats, actions])',
      '$seats = 5',
      'stats = Grid(2, [Metric("Total", @Currency($seats * 10, "$")), Metric("Count", $seats)])',
      'actions = ActionBar([ActionButton("Set 25", @Set($seats, 25)), ActionButton("Reset", @Reset($seats)), ActionButton("Ask", "Tell me more")])'
    ].join('\n');

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'ui-openui-btns', tier: 'openui', title: 'Seats', code } }
          }
        ]}
      />
    );

    expect(await screen.findByText('$50', {}, { timeout: 5000 })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Set 25' }));
    expect(await screen.findByText('$250')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(await screen.findByText('$50')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(sent).toEqual(['Tell me more']);

    window.removeEventListener(SEND_PROMPT_EVENT, handler);
  });

  it('renders self-check Quiz without Send answers and Assessment with Send answers', async () => {
    const sent: string[] = [];
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<SendPromptEventDetail>).detail;
      sent.push(detail.prompt);
      detail.accepted = true;
    };
    window.addEventListener(SEND_PROMPT_EVENT, handler);

    const quizCode = [
      'root = Panel("Quick Check", [q])',
      'q = Quiz("2 + 2 = ?", ["3", "4"], "4", "Two plus two equals four.")'
    ].join('\n');

    const { unmount } = render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'ui-quiz', tier: 'openui', title: 'Quick Check', code: quizCode } }
          }
        ]}
      />
    );

    expect(await screen.findByText('2 + 2 = ?', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send answers/i })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: '4' }));
    expect(await screen.findByText(/Two plus two equals four\./)).toBeInTheDocument();
    unmount();

    const assessCode = [
      'root = Panel("Diagnostic", [a])',
      'a = Assessment([["Capital of France?", ["Paris", "Lyon"]]])'
    ].join('\n');

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'ui-assess', tier: 'openui', title: 'Diagnostic', code: assessCode } }
          }
        ]}
      />
    );

    expect(await screen.findByText('Capital of France?', {}, { timeout: 5000 })).toBeInTheDocument();
    const sendBtn = screen.getByRole('button', { name: /Send answers/i });
    expect(sendBtn).toBeDisabled();
    fireEvent.click(screen.getByRole('radio', { name: 'Paris' }));
    expect(sendBtn).toBeEnabled();
    fireEvent.click(sendBtn);
    expect(sent).toEqual(['My answers for "Diagnostic":\n\n1. Capital of France?\nAnswer: Paris']);

    window.removeEventListener(SEND_PROMPT_EVENT, handler);
  });

  it('renders new OpenUI components (Code, Diff, Formula, Table, Segmented, Stepper, Timeline, Progress, BarList, Accordion, TreeView)', async () => {
    const code = [
      'root = Panel("Ops Dashboard", [seg, stp, tbl, cd, df, fm, tl, prg, bars, acc, tr])',
      '$env = "prod"',
      '$rep = 2',
      'seg = Segmented("Environment", ["dev", "prod"], $env)',
      'stp = Stepper("Replicas", 1, 8, 1, $rep)',
      'tbl = Table(["Env", "Replicas"], [[$env, $rep]])',
      'cd = Code("bash", "echo $env", "Command")',
      'df = Diff("port = 80", "port = 443")',
      'fm = Formula("E = mc^2", "Energy")',
      'tl = Timeline([["Build", "Compiled bundle", "10:00", "done"], ["Deploy", "Rolling out", "10:02", "active"]])',
      'prg = Progress("Quota", 64, 100, "6.4 / 10 GB", "accent")',
      'bars = BarList([["Auth", 12], ["LLM", 180]], "ms")',
      'acc = Accordion([["FAQ 1", "Answer one", "Info"], ["FAQ 2", "Answer two"]])',
      'tr = TreeView({api: {port: 8080, tls: true}}, "Config Tree")'
    ].join('\n');

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'ui-new-all', tier: 'openui', title: 'Ops Dashboard', code } }
          }
        ]}
      />
    );

    expect(await screen.findByText('Ops Dashboard', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText('Compiled bundle')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Quota' })).toHaveAttribute('aria-valuenow', '64');
    expect(screen.getByText('180 ms')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Split' }));
    expect(screen.getByText('Before')).toBeInTheDocument();
    expect(screen.getByText('After')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /FAQ 1/i }));
    expect(screen.getByText('Answer one')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Increase Replicas' }));
    expect(screen.getAllByText('3').length).toBeGreaterThanOrEqual(2);

    expect(screen.getByText('8080')).toBeInTheDocument();
  });

  it('renders new Widget primitives (ui.input, ui.select, ui.tabs, ui.code, ui.diff, ui.math, ui.timeline, ui.progress, ui.bars, ui.accordion, ui.tree, ui.player)', async () => {
    const widgetCode = `
      const state = { step: 0, query: "hello", mode: "fast" };
      function render(s, ui) {
        return ui.card("Widget Showcase", [
          ui.tabs([
            {
              label: "Controls",
              children: [
                ui.input("query", "Search Query", "Type..."),
                ui.select("mode", "Mode", ["fast", "accurate"]),
                ui.player("step", 3, "Dry Run", 500),
                ui.sequence("Chars", [..."abc"], s.step),
                ui.text("Current: " + s.query + " / " + s.mode)
              ]
            },
            {
              label: "Data",
              children: [
                ui.code("sql", "SELECT 1;", "Query"),
                ui.diff("a = 1", "a = 2"),
                ui.math("a^2 + b^2 = c^2", "Pythagoras"),
                ui.timeline([["Init", "Ready", "0ms", "done"]]),
                ui.progress("Memory", 50, 100),
                ui.bars([["Cache", 40]], "ms"),
                ui.accordion([["Note", "Details"]]),
                ui.tree({ ok: true }, "Payload")
              ]
            }
          ])
        ]);
      }
    `;

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'w-new-all', tier: 'widget', title: 'Widget Showcase', code: widgetCode } }
          }
        ]}
      />
    );

    expect(await screen.findByText('Current: hello / fast', {}, { timeout: 5000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next step' }));
    expect(await screen.findByText('Step 2 / 4')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Search Query'), { target: { value: 'world' } });
    expect(await screen.findByText('Current: world / fast')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Data' }));
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('40 ms')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Memory' })).toBeInTheDocument();
  });

  it('renders FileWorkspace, FolderTree, and Patch in OpenUI and builds valid ZIP blobs', async () => {
    const code = `
root = Panel("File Tools", [ws, tree, patch])
ws = FileWorkspace([
  { path: "src/index.ts", content: "export const port = 3000;" },
  { path: "data/metrics.csv", content: "name,score\\nalpha,98\\nbeta,87" }
], "Starter Repo")
tree = FolderTree([
  { path: "src/index.ts", note: "entry", size: "120 B" },
  { path: "data/metrics.csv", note: "metrics" }
], "starter-repo")
patch = Patch([
  { path: "src/index.ts", before: "export const port = 3000;", after: "export const port = 8080;" },
  { path: "src/env.ts", before: "", after: "export const env = 'prod';", status: "A" }
], "Port Bump")
    `.trim();

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'openui-files', tier: 'openui', title: 'File Tools', code } }
          }
        ]}
      />
    );

    expect(await screen.findByText('Starter Repo')).toBeInTheDocument();
    expect(screen.getByText('2 files')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download .zip' })).toBeInTheDocument();

    // Switch to Search in Explorer and grep for 3000
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByLabelText('Search in files'), { target: { value: '3000' } });
    expect(screen.getByText(':1')).toBeInTheDocument();

    // Switch back to Files and open data/metrics.csv in Preview mode
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    fireEvent.click(screen.getByRole('button', { name: 'metrics.csv' }));
    expect(await screen.findByText('alpha')).toBeInTheDocument();
    expect(screen.getByText('98')).toBeInTheDocument();

    // FolderTree: toggle ASCII mode and check box-drawing characters
    fireEvent.click(screen.getByRole('button', { name: 'ASCII' }));
    expect(screen.getByText(/├── data\//)).toBeInTheDocument();

    // Patch: switch to added file src/env.ts
    expect(screen.getByText('Port Bump')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /src\/env\.ts/ }));
    expect(screen.getByText("export const env = 'prod';")).toBeInTheDocument();

    // Verify buildZipBlob produces valid PKZIP headers (PK\x03\x04 and EOCD PK\x05\x06)
    const blob = buildZipBlob([{ path: 'hello.txt', content: 'world' }]);
    const buf = await blob.arrayBuffer();
    const bytes = new Uint8Array(buf);
    expect(bytes[0]).toBe(0x50);
    expect(bytes[1]).toBe(0x4b);
    expect(bytes[2]).toBe(0x03);
    expect(bytes[3]).toBe(0x04);
    const eocdOffset = bytes.length - 22;
    expect(bytes[eocdOffset]).toBe(0x50);
    expect(bytes[eocdOffset + 1]).toBe(0x4b);
    expect(bytes[eocdOffset + 2]).toBe(0x05);
    expect(bytes[eocdOffset + 3]).toBe(0x06);
  });

  it('renders ui.files, ui.folderTree, and ui.patch in Widget', async () => {
    const widgetCode = `
      const state = {};
      function render(s, ui) {
        return ui.card("Files Widget", [
          ui.files([{ path: "README.md", content: "# Hello\\n\\nWorld" }], "Docs Repo"),
          ui.folderTree(["app/main.py", "app/routes.py"], "backend"),
          ui.patch([{ path: "app/main.py", before: "debug = True", after: "debug = False" }], "Prod Patch")
        ]);
      }
    `;

    render(
      <GenUIRenderer
        tools={[
          {
            name: 'render_inline_ui',
            status: 'success',
            result: { ok: true, ui_block: { id: 'w-files', tier: 'widget', title: 'Files Widget', code: widgetCode } }
          }
        ]}
      />
    );

    expect(await screen.findByText('Docs Repo', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText('backend/')).toBeInTheDocument();
    expect(screen.getByText('Prod Patch')).toBeInTheDocument();
  });

  it('renders flexible OpenUI Quiz and Assessment variants without failing on omitted/named/object args', async () => {
    const { default: OpenUIBlock } = await import('./OpenUIBlock');
    const code = `
root = Panel("Flexible Quizzes", [q3, q2, qidx, qobj, qarr, qnamed, a_quiz, a_single, a_obj])
q3 = Quiz("3-arg question?", ["Alpha", "Beta"], "Alpha")
q2 = Quiz("2-arg assessment question?", ["One", "Two"])
qidx = Quiz("Numeric index question?", ["Zero", "One"], 0, "Zero is index 0.")
qobj = Quiz({ question: "Object quiz?", choices: ["Yes", "No"], answer: "Yes", explanation: "Object works." })
qarr = Quiz([["Array quiz?", ["Left", "Right"], "Right", "Array works."]])
qnamed = Quiz(question="Named args quiz?", choices=["Red", "Blue"], answer="Red", explanation="Named works.")
a_quiz = Assessment([Quiz("Wrapped quiz?", ["Up", "Down"], "Up", "Wrapped.")])
a_single = Assessment(["Unwrapped tuple?", ["East", "West"]])
a_obj = Assessment([{ question: "Object assessment?", choices: ["North", "South"] }])
    `.trim();

    render(<OpenUIBlock code={code} />);

    expect(await screen.findByText('Flexible Quizzes')).toBeInTheDocument();
    expect(screen.getByText('3-arg question?')).toBeInTheDocument();
    expect(screen.getByText('2-arg assessment question?')).toBeInTheDocument();
    expect(screen.getByText('Numeric index question?')).toBeInTheDocument();
    expect(screen.getByText('Object quiz?')).toBeInTheDocument();
    expect(screen.getByText('Array quiz?')).toBeInTheDocument();
    expect(screen.getByText('Named args quiz?')).toBeInTheDocument();
    expect(screen.getByText('Wrapped quiz?')).toBeInTheDocument();
    expect(screen.getByText('Unwrapped tuple?')).toBeInTheDocument();
    expect(screen.getByText('Object assessment?')).toBeInTheDocument();
    expect(screen.queryByText(/Some parts could not render/i)).toBeNull();

    // Verify numeric index 0 resolves to "Zero" and shows feedback
    fireEvent.click(screen.getByLabelText('Zero'));
    expect(screen.getByText('Zero is index 0.')).toBeInTheDocument();
  });

  it('shows Fix with Aryama recovery card when a Panel has zero valid items due to parse errors', async () => {
    const { default: OpenUIBlock } = await import('./OpenUIBlock');
    const broken = `
root = Panel("Phase 1 - Lesson 1 Quiz", [bad])
bad = UnknownComp("oops")
    `.trim();

    render(<OpenUIBlock code={broken} />);

    expect(await screen.findByText('Phase 1 - Lesson 1 Quiz could not render')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fix with Aryama' })).toBeInTheDocument();
  });

  it('normalizes flattened ArchitectureFlow phase nodes without splitting icon tokens into nodes', async () => {
    const { ArchitectureFlow } = await import('./ArchitectureFlow');
    render(
      <ArchitectureFlow
        isDark={false}
        phases={[
          ['Source Code', ['main.cpp', 'file'] as unknown as string[]],
          ['Compilation & Link', ['Preprocessing', 'code'], ['Compilation', 'code']] as unknown as [string, string[]],
        ]}
        handoffs={[['expand', 'event'], ['compile', 'event']]}
      />
    );

    expect(screen.getByText('main.cpp')).toBeInTheDocument();
    expect(screen.getByText('Preprocessing')).toBeInTheDocument();
    expect(screen.getByText('Compilation')).toBeInTheDocument();
  });
});
