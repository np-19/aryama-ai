import { useEffect, useRef, useState } from 'react';
import { Toaster } from 'sonner';
import { MessageContent } from '../MessageContent';
import { TURNS } from './turns';
import { StepsBlock } from '../blocks/StepsBlock';
import { SourcesButton } from '../blocks/SourcesBlock';
import { normalizeTool } from '../../lib/messages';
import { REAL_WEB_RUN } from '../__fixtures__/toolRun';

// App-built blocks from a recorded run: finished, and mid-run (last tool running).
const TOOLS = REAL_WEB_RUN.map(normalizeTool);
const RUNNING = [...TOOLS.slice(0, 3), { ...TOOLS[3], status: 'running', duration_ms: null }];

// Dev-only preview of rich blocks: `npm run dev`, then open /render-preview.html.
// Not part of the production build (vite builds index.html only).
// URL params set the initial state, e.g. ?theme=dark&blocks=rich&width=400.

const params = new URLSearchParams(window.location.search);
const pick = (key, allowed, fallback) =>
  allowed.includes(params.get(key)) ? params.get(key) : fallback;

// A user turn as MessageItem shows it: a YOU label and plain text, no rail
// (a rail would read as a block).
const UserTurn = ({ text, className = '' }) => (
  <div className={`min-w-0 ${className}`}>
    <span className="font-mono text-caption font-medium tracking-[0.14em] text-ink uppercase">You</span>
    <p className="m-0 mt-1.5 text-body text-ink-soft">{text}</p>
  </div>
);

const Segmented = ({ label, value, options, onChange }) => (
  <div className="flex items-center gap-2">
    <span className="font-mono text-caption tracking-[0.08em] text-muted uppercase">{label}</span>
    <div className="flex border border-line">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={value === o}
          onClick={() => onChange(o)}
          className="h-6 px-2 font-mono text-caption tracking-[0.08em] text-muted uppercase hover:text-ink aria-pressed:bg-accent aria-pressed:text-accent-ink"
        >
          {o}
        </button>
      ))}
    </div>
  </div>
);

export function Preview() {
  const [theme, setTheme] = useState(pick('theme', ['light', 'dark'], 'light'));
  const [blocks, setBlocks] = useState(pick('blocks', ['mono', 'soft', 'rich'], 'soft'));
  const [accent, setAccent] = useState(pick('accent', ['mono', 'soft', 'rich'], 'soft'));
  const [width, setWidth] = useState(pick('width', ['full', '400'], 'full'));
  const [stream, setStream] = useState(null); // {turn, length}
  // Answers to choices/forms: {[turn]: {[fence index]: reply text}}. Every turn
  // counts as the latest reply here, so each block can be tried; RESET clears it.
  const [answers, setAnswers] = useState({});
  const timer = useRef(null);

  useEffect(() => {
    const el = document.documentElement;
    el.dataset.theme = theme;
    el.style.colorScheme = theme;
    el.dataset.blockPalette = blocks;
    el.dataset.appPalette = accent;
  }, [theme, blocks, accent]);

  useEffect(() => () => clearInterval(timer.current), []);

  const replay = (turn) => {
    clearInterval(timer.current);
    const full = TURNS[turn].reply;
    setStream({ turn, length: 0 });
    timer.current = setInterval(() => {
      setStream((s) => {
        if (!s) return s;
        const length = s.length + 6;
        if (length >= full.length) {
          clearInterval(timer.current);
          return null;
        }
        return { turn, length };
      });
    }, 30);
  };

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-5 gap-y-2 border-b border-line bg-canvas px-4 py-2">
        <span className="font-mono text-caption tracking-[0.14em] text-ink uppercase">Render preview</span>
        <Segmented label="Theme" value={theme} options={['light', 'dark']} onChange={setTheme} />
        <Segmented label="Blocks" value={blocks} options={['mono', 'soft', 'rich']} onChange={setBlocks} />
        <Segmented label="Accent" value={accent} options={['mono', 'soft', 'rich']} onChange={setAccent} />
        <Segmented label="Width" value={width} options={['full', '400']} onChange={setWidth} />
        <button
          type="button"
          onClick={() => setAnswers({})}
          className="h-6 px-1.5 font-mono text-caption tracking-[0.08em] text-muted uppercase hover:bg-hover hover:text-ink"
        >
          Reset answers
        </button>
      </div>
      <main
        className="mx-auto px-4 py-6"
        style={{ maxWidth: width === '400' ? 400 : 760 }}
      >
        <section className="mb-10">
          <UserTurn text="Tool-built blocks (recorded web run)" className="mb-4" />
          <div className="text-body">
            <StepsBlock tools={RUNNING} isStreaming />
            <StepsBlock tools={TOOLS} />
            <MessageContent content="The SDK lets you assign the planner and executor models explicitly." />
            <SourcesButton tools={TOOLS} />
          </div>
        </section>
        {TURNS.map((t, i) => {
          const streaming = stream?.turn === i;
          const content = streaming ? t.reply.slice(0, stream.length) : t.reply;
          return (
            <section key={i} className="mb-10">
              <div className="mb-4 flex items-start justify-between gap-3">
                <UserTurn text={t.user} />
                <button
                  type="button"
                  onClick={() => replay(i)}
                  className="h-6 shrink-0 px-1.5 font-mono text-caption tracking-[0.08em] text-muted uppercase hover:bg-hover hover:text-ink"
                >
                  Replay
                </button>
              </div>
              <div className="text-body">
                <MessageContent
                  content={content}
                  isStreaming={streaming}
                  messageId={`preview-${i}`}
                  blockReplies={answers[i] || null}
                  blockMode={stream ? 'locked' : 'open'}
                  onBlockReply={(text, _atts, { replyTo }) =>
                    setAnswers((a) => ({
                      ...a,
                      [i]: { ...a[i], [replyTo.block_index]: text }
                    }))
                  }
                />
              </div>
              {Object.entries(answers[i] || {}).map(([k, text]) => (
                <div key={k} className="mt-3">
                  <p className="m-0 mb-1 font-mono text-caption tracking-[0.14em] text-muted uppercase">
                    You | reply to block {k}
                  </p>
                  <p className="m-0 border border-line bg-raised px-3 py-2 font-mono text-small leading-6 whitespace-pre-wrap">
                    {text}
                  </p>
                </div>
              ))}
            </section>
          );
        })}
      </main>
      <Toaster position="bottom-center" />
    </div>
  );
}
