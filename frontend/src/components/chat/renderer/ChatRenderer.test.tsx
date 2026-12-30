import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ChatRenderer } from './ChatRenderer';
import { useUIStore } from '../../../store/useUIStore';

vi.mock('../../genui/Chart', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../genui/Chart')>(),
  default: () => <div role="img" aria-label="Test chart" />
}));

const OPERATOR_TABLE = `
| Operator | Meaning | C++ Analogy |
| :--- | :--- | :--- |
| \`a == b\` | Do the objects have the same value? | \`a.value == b.value\` |
| \`a is b\` | Do the names point to the **same object** in memory? | \`&a == &b\` |
`;

const LARGE_NUMERIC_TABLE = `
| Model | Latency (ms) | Cost |
| :--- | ---: | ---: |
| Alpha | 120 | $0.05 |
| Beta | 25 | $0.12 |
| Gamma | 450 | $0.02 |
| Delta | 80 | $0.08 |
| Epsilon | 15 | $0.20 |
| Zeta | 310 | $0.04 |
`;

afterEach(() => {
  vi.restoreAllMocks();
  useUIStore.setState({ activeSource: null, lightboxUrl: null });
});

it('renders standalone visuals on the conversation canvas and keeps controls grouped', async () => {
  const reply = [
    '```openui',
    'root = Panel("Request counts", [plot, Text("Synthetic data")])',
    'plot = Chart("bar", ["A", "B"], ["Requests"], [[3, 7]])',
    '```',
    '',
    '```svg',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 50"><title>Flat diagram</title><rect width="60" height="40" /></svg>',
    '```',
    '',
    '```widget',
    'const state = {};',
    'function render(s, ui) { return ui.card("Diagram widget", [ui.svg(200, 50, \'<rect width="60" height="40" />\'), ui.caption("Flow")]); }',
    '```',
    '',
    '```openui',
    'root = Panel("Controlled chart", [plot, control])',
    'plot = Chart("bar", ["A", "B"], ["Requests"], [[3, 7]])',
    '$limit = 3',
    'control = Slider("Limit", 1, 10, 1, $limit)',
    '```'
  ].join('\n');
  render(<ChatRenderer>{reply}</ChatRenderer>);

  for (const name of ['Request counts', 'Flat diagram']) {
    expect(await screen.findByRole('region', { name }, { timeout: 5000 })).toHaveClass('genui-inline');
  }
  const widget = await screen.findByRole('region', { name: 'Diagram widget' });
  await within(widget).findByText('Flow');
  expect(widget).toHaveClass('genui-inline');
  const controlled = await screen.findByRole('region', { name: 'Controlled chart' });
  expect(controlled).toHaveClass('genui-surface');
  expect(within(controlled).getByRole('slider')).toBeInTheDocument();
});

it('anchors each architecture handoff at the source and destination borders', async () => {
  const reply = [
    '```openui',
    'root = Panel("Video architecture", [flow])',
    'flow = ArchitectureFlow([["Upload", ["Creator", ["Video storage", "logos:aws-s3"]]], ["Processing", ["Redis Cache", ["Worker", "https://example.com/icon.svg"], ["Primary storage", "logos:postgresql"]]], ["Playback", [["SQL Database", "database"], ["Event queue", "devicon:apachekafka"]]]], [["Upload bytes", "data"], ["Upload complete", "event"], ["Transcode job", "event"], ["Encoded segments", "data"], ["Origin response", "data"], ["Serve segments", "data"]])',
    '```'
  ].join('\n');
  render(<ChatRenderer>{reply}</ChatRenderer>);

  const graphic = await screen.findByRole('img', { name: 'Upload → Processing → Playback' }, { timeout: 5000 });
  const boxes = [...graphic.querySelectorAll('rect')];
  const links = [...graphic.querySelectorAll('line')];
  expect(graphic.closest('section')).toHaveClass('genui-inline');
  expect(boxes).toHaveLength(7);
  expect(links).toHaveLength(6);
  const images = [...graphic.querySelectorAll('img')];
  expect(images.map((image) => image.getAttribute('src'))).toEqual([
    'https://api.iconify.design/logos/aws-s3.svg',
    'https://api.iconify.design/logos/postgresql.svg',
    'https://api.iconify.design/devicon/apachekafka.svg'
  ]);
  expect(images.map((image) => image.nextElementSibling?.textContent)).toEqual(['Video storage', 'Primary storage', 'Event queue']);
  expect(images.every((image) => image.getAttribute('alt') === '')).toBe(true);
  expect(within(graphic).getByText('Redis Cache').parentElement?.querySelector('img')).toBeNull();
  expect(within(graphic).getByText('Worker').parentElement?.querySelector('img, svg')).toBeNull();
  expect(within(graphic).getByText('SQL Database').parentElement?.querySelector('svg.lucide-database')).toHaveAttribute('aria-hidden', 'true');

  const touchesBorder = (box: Element, x: number, y: number) => {
    const left = Number(box.getAttribute('x'));
    const top = Number(box.getAttribute('y'));
    const right = left + Number(box.getAttribute('width'));
    const bottom = top + Number(box.getAttribute('height'));
    return ((x === left || x === right) && y > top && y < bottom) ||
      ((y === top || y === bottom) && x > left && x < right);
  };
  links.forEach((link, i) => {
    expect(touchesBorder(boxes[i], Number(link.getAttribute('x1')), Number(link.getAttribute('y1')))).toBe(true);
    expect(touchesBorder(boxes[i + 1], Number(link.getAttribute('x2')), Number(link.getAttribute('y2')))).toBe(true);
    expect(link).toHaveAttribute('marker-end');
  });
  expect(links.filter((link) => link.hasAttribute('stroke-dasharray'))).toHaveLength(2);
});

it('moves pointers in saved widget rows that used HTML as text', async () => {
  const code = `
    const state = { step: 0 };
    function onAction(action, s) {
      return action === "first" ? { ...s, step: 0 } : s;
    }
    function render(s, ui) {
      const cells = [..."ms"].map((char, index) =>
        '<div style="display:inline-block"><div style="width:28px">' + char +
        '</div><div style="font-size:11px">' + (index === s.step ? "▲ i" : index) +
        '</div></div>'
      );
      return ui.card("Dry run", [
        ui.title("String s (Pointer i)"),
        ui.text('<div style="overflow-x:auto; white-space:nowrap">' + cells.join("") + '</div>'),
        ui.sequence("Pattern p (Pointer j)", ["m", "*"], s.step, 1),
        ui.button("First", "first", "default", "reset"),
        ui.button("Next", () => { s.step = 1; }),
        ui.slider("step", "Timeline", 0, 2, 1)
      ]);
    }
  `;
  const reply = ['```widget', code, '```'].join('\n');
  render(<ChatRenderer>{reply}</ChatRenderer>);

  const next = await screen.findByRole('button', { name: 'Next' });
  expect(screen.getByRole('button', { name: /^First$/ }).querySelector('svg.lucide-rotate-ccw')).toBeInTheDocument();
  const string = within(screen.getByRole('list', { name: 'Indexed sequence' }));
  const pattern = within(screen.getByRole('list', { name: 'Pattern p (Pointer j)' }));
  expect(string.getAllByRole('listitem')[0]).toHaveAttribute('aria-current', 'true');
  expect(pattern.getAllByRole('listitem')[0]).toHaveAttribute('aria-current', 'true');

  const user = userEvent.setup();
  await user.click(next);
  await screen.findByText('s', { selector: '[aria-current="true"] span' });
  expect(pattern.getAllByRole('listitem')[1]).toHaveAttribute('aria-current', 'true');

  const timeline = screen.getByRole('slider', { name: 'Timeline' });
  fireEvent.change(timeline, { target: { value: '2' } });
  expect(await pattern.findByText('End')).toBeInTheDocument();
  expect(pattern.getAllByRole('listitem')[2]).toHaveAttribute('aria-current', 'true');
  await user.click(screen.getByRole('button', { name: 'First' }));
  await screen.findAllByText('m', { selector: '[aria-current="true"] span' });
});

it('formats bold labels and preserves line breaks in saved OpenUI callouts', async () => {
  const code = String.raw`root = Panel("Switching comparison", [Callout("info", "Circuit Switching", "<b>Advantages:</b> • Reserved bandwidth • Steady speed\n<strong>Disadvantages:</strong> • Idle capacity\n<img src='/example.png'>")])`;
  const reply = ['```openui', code, '```'].join('\n');

  render(<ChatRenderer>{reply}</ChatRenderer>);

  const panel = await screen.findByRole('region', { name: 'Switching comparison' });
  const heading = within(panel).getByText('Advantages:');
  expect(heading.tagName).toBe('STRONG');
  expect(within(panel).getByText('Disadvantages:').tagName).toBe('STRONG');
  expect(heading.parentElement?.textContent).toContain(
    'Advantages:\n• Reserved bandwidth\n• Steady speed\nDisadvantages:\n• Idle capacity'
  );
  expect(panel.querySelector('img')).toBeNull();
  expect(panel.textContent).toContain("<img src='/example.png'>");
});

describe('ChatRenderer DataTable (TanStack Table)', () => {
  it('renders a markdown table with preserved inline formatting and no filter for small tables', () => {
    render(<ChatRenderer>{OPERATOR_TABLE}</ChatRenderer>);

    const container = screen.getByTestId('chat-data-table');
    expect(within(container).getByText('2 rows')).toBeInTheDocument();
    expect(within(container).queryByLabelText('Filter table rows')).toBeNull();

    expect(within(container).getByText('a == b').tagName).toBe('CODE');
    expect(within(container).getByText('same object').tagName).toBe('STRONG');
    expect(within(container).getByText('&a == &b').tagName).toBe('CODE');
  });

  it('sorts numeric columns numerically and filters rows on larger tables', async () => {
    const user = userEvent.setup();
    render(<ChatRenderer>{LARGE_NUMERIC_TABLE}</ChatRenderer>);

    const container = screen.getByTestId('chat-data-table');
    expect(within(container).getByText('6 rows')).toBeInTheDocument();

    const latencyButton = within(container).getByRole('button', { name: /Latency/i });
    await user.click(latencyButton);

    const rowsAsc = within(container).getAllByRole('row').slice(1);
    expect(rowsAsc[0]).toHaveTextContent('Epsilon');
    expect(rowsAsc[rowsAsc.length - 1]).toHaveTextContent('Gamma');

    await user.click(latencyButton);
    const rowsDesc = within(container).getAllByRole('row').slice(1);
    expect(rowsDesc[0]).toHaveTextContent('Gamma');

    const filterInput = within(container).getByLabelText('Filter table rows');
    await user.type(filterInput, 'beta');
    expect(within(container).getByText('1 of 6 rows')).toBeInTheDocument();
    expect(within(container).getByText('Beta')).toBeInTheDocument();
    expect(within(container).queryByText('Alpha')).toBeNull();

    await user.clear(filterInput);
    await user.type(filterInput, 'nonexistent');
    expect(within(container).getByText('No matching rows.')).toBeInTheDocument();
  });

  it('copies table data as CSV and Markdown', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });

    render(<ChatRenderer>{OPERATOR_TABLE}</ChatRenderer>);
    const container = screen.getByTestId('chat-data-table');

    await user.click(within(container).getByRole('button', { name: 'CSV' }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('Operator,Meaning,C++ Analogy')
    );

    await user.click(within(container).getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining('| Operator | Meaning | C++ Analogy |')
    );
  });

  it('keeps sorting and filtering disabled while streaming', () => {
    render(<ChatRenderer streaming>{LARGE_NUMERIC_TABLE}</ChatRenderer>);
    const container = screen.getByTestId('chat-data-table');
    expect(within(container).queryByLabelText('Filter table rows')).toBeNull();
    expect(within(container).queryByRole('button', { name: /Latency/i })).toBeNull();
  });
});

describe('ChatRenderer CodeBlock and ProseBlocks', () => {
  it('supports toggling line wrapping and copying in code blocks', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText }
    });

    const { container } = render(
      <ChatRenderer>{'```python\nprint("hello world")\n```'}</ChatRenderer>
    );

    const wrapBtn = screen.getByRole('button', { name: 'Wrap' });
    expect(wrapBtn).toHaveAttribute('aria-pressed', 'false');
    expect(container.querySelector('pre')).toHaveClass('whitespace-pre');

    await user.click(wrapBtn);
    expect(screen.getByRole('button', { name: 'Wrapped' })).toHaveAttribute('aria-pressed', 'true');
    expect(container.querySelector('pre')).toHaveClass('whitespace-pre-wrap');

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(writeText).toHaveBeenCalledWith('print("hello world")');
  });

  it('opens RAG citations in the inspector and neutralizes unsafe link protocols', async () => {
    const user = userEvent.setup();
    const tools = [
      {
        name: 'search_knowledge_base',
        result: [{ document: 'Spec.pdf', page: 4, content: 'Grounded fact.' }]
      }
    ];

    render(
      <ChatRenderer tools={tools}>
        {'See [Document: Spec.pdf, Page: 4] and [bad](javascript:alert(1)).'}
      </ChatRenderer>
    );

    await user.click(screen.getByRole('button', { name: /Spec\.pdf · p\.4/ }));
    expect(useUIStore.getState().activeSource).toMatchObject({
      title: 'Spec.pdf',
      page: 4,
      content: 'Grounded fact.'
    });

    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
    expect(screen.getByText('bad')).toHaveAttribute('title', 'Untrusted or unsafe link protocol');
  });

  it('opens read_space_source citations in the inspector', async () => {
    const user = userEvent.setup();
    const tools = [
      {
        name: 'read_space_source',
        result: {
          document: 'Notes.pdf',
          passages: [{ document: 'Notes.pdf', page: 2, content: 'Sequential page text.' }]
        }
      }
    ];

    render(
      <ChatRenderer tools={tools}>
        {'See [Document: Notes.pdf, Page: 2].'}
      </ChatRenderer>
    );

    await user.click(screen.getByRole('button', { name: /Notes\.pdf · p\.2/ }));
    expect(useUIStore.getState().activeSource).toMatchObject({
      title: 'Notes.pdf',
      page: 2,
      content: 'Sequential page text.'
    });
  });
});
