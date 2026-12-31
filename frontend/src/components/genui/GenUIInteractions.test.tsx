import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { GenUIRenderer } from './GenUIRenderer';
import { buildZipBlob } from './filePrimitives';
import { SEND_PROMPT_EVENT, type SendPromptEventDetail } from './bridge';
import { useUIStore } from '../../store/useUIStore';

afterEach(() => {
  vi.restoreAllMocks();
  useUIStore.setState({ activeArtifact: null, inspectorTab: null });
});

describe('GenUI interactions and components', () => {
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
