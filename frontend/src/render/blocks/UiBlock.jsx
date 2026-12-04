import { createContext, useContext, useId, useState } from 'react';
import { ArrowRight, ArrowUpRight, Check, ChevronDown } from 'lucide-react';
import { evalExpr } from '../formats/expr';
import { BlockFrame, BlockSegmentedSwitch } from '../BlockFrame';
import { hasBlockContent } from '../formats';
import { num } from '../formats/common';
import {
  formatInvalidFields,
  formReplyText,
  initialFormValues,
  missingFields,
  parseFormReply,
  readDraft,
  writeDraft
} from '../replies';
import { Tabs } from '../../components/ui/Tabs';
import { Button } from '../../components/ui/Button';
import { useUIStore } from '../../store/useUIStore';
import { cn } from '../../lib/cn';
import { ChartView } from './ChartBlock';
import { DataTable } from './DataTable';
import { Field } from './FormBlock';
import { InlineText } from './InlineText';
import { fmt, formatCalc } from './format';

// ```ui — a layout the model builds from small elements (render/formats/ui.js).
// Every element is drawn here in the Ledger style, so any combination looks like
// part of the app. Tabs and details work locally; buttons, clickable items and
// submit send the user's next turn through the same reply path as choices/form,
// and only in the latest reply (interaction.mode).

const Ctx = createContext(null);

const LABEL = 'font-mono text-caption tracking-[0.08em] text-muted uppercase';
const TONE_ALIASES = {
  ok: 'ok', done: 'ok', yes: 'ok', complete: 'ok', completed: 'ok', success: 'ok', good: 'ok', tip: 'ok',
  now: 'now', active: 'now', current: 'now', 'in progress': 'now', doing: 'now', next: 'now', info: 'now',
  warn: 'warn', warning: 'warn', blocked: 'warn', late: 'warn', risk: 'warn', bad: 'warn', no: 'warn',
};
const toneOf = (word) => TONE_ALIASES[String(word || '').trim().toLowerCase()] || null;

const TAG_TONE = {
  ok: 'border-ok text-ok',
  now: 'border-now text-now',
  warn: 'border-warning text-warning',
  default: 'border-line-strong text-muted',
};
const RULE_TONE = { ok: 'border-ok', now: 'border-c1', warn: 'border-warning', default: 'border-line-strong' };

const GRID = {
  1: 'grid-cols-1',
  2: 'grid-cols-1 @[400px]:grid-cols-2',
  3: 'grid-cols-1 @[360px]:grid-cols-2 @[560px]:grid-cols-3',
  4: 'grid-cols-2 @[560px]:grid-cols-4',
  5: 'grid-cols-2 @[480px]:grid-cols-3 @[680px]:grid-cols-5',
  6: 'grid-cols-2 @[480px]:grid-cols-3 @[680px]:grid-cols-6',
};

// Elements that keep their own width inside a row.
const INLINE = ['button', 'link', 'tag', 'tags', 'submit'];

// Consecutive loose items become a list, pairs a kv list, inputs a field grid,
// tags one wrapping row, task lines a checklist.
function group(nodes = []) {
  const out = [];
  for (const node of nodes) {
    const wrap = { item: 'list', pair: 'kv', input: 'fields', tag: 'tags', check: 'checklist' }[node.type];
    const last = out.at(-1);
    if (wrap && last?.synthetic === wrap) {
      if (wrap === 'kv') last.pairs.push(node.args);
      else last.children.push(node);
    } else if (wrap) {
      out.push(
        wrap === 'kv'
          ? { type: 'kv', synthetic: 'kv', args: [], pairs: [node.args], children: [] }
          : { type: wrap, synthetic: wrap, args: [], children: [node] }
      );
    } else {
      out.push(node);
    }
  }
  return out;
}

const Nodes = ({ nodes, path = 'r', className = 'flex min-w-0 flex-col gap-3' }) => (
  <div className={className}>
    {group(nodes).map((node, i) => (
      <Node key={i} node={node} path={`${path}.${i}`} />
    ))}
  </div>
);

const Caption = ({ title, note }) =>
  title || note ? (
    <div className="mb-2 flex items-baseline justify-between gap-3 border-b border-line pb-1">
      {title ? <span className={LABEL}>{title}</span> : <span />}
      {note ? <span className="text-block text-note">{note}</span> : null}
    </div>
  ) : null;

const TagChip = ({ text, tone }) => (
  <span
    className={cn(
      'inline-flex h-4 shrink-0 items-center rounded-bench border px-1 font-mono text-caption leading-none tracking-[0.08em] uppercase',
      TAG_TONE[tone || toneOf(text) || 'default']
    )}
  >
    {text}
  </span>
);

function TabsNode({ node, path }) {
  const ctx = useContext(Ctx);
  const uid = useId();
  const tabs = node.children.filter((c) => c.type === 'tab');
  const rest = node.children.filter((c) => c.type !== 'tab');
  const active = ctx.tabsState[path] ?? 0;
  const current = Math.min(active, Math.max(0, tabs.length - 1));
  if (!tabs.length) return <Nodes nodes={rest} path={`${path}.rest`} />;
  return (
    <div className="min-w-0">
      <div className="mb-3 flex h-8 overflow-x-auto border-b border-line">
        <Tabs
          items={tabs.map((t, i) => ({ id: String(i), label: t.args[0] || `Tab ${i + 1}` }))}
          value={String(current)}
          onChange={(id) => ctx.setTab(path, Number(id))}
          idPrefix={uid}
          panelId={`${uid}-panel`}
          ariaLabel="Views"
        />
      </div>
      <div id={`${uid}-panel`} role="tabpanel" aria-labelledby={`${uid}-${current}`}>
        <Nodes nodes={tabs[current].children} path={`${path}.t${current}`} />
      </div>
      {rest.length ? (
        <Nodes nodes={rest} path={`${path}.rest`} className="mt-3 flex min-w-0 flex-col gap-3" />
      ) : null}
    </div>
  );
}

function DetailsNode({ node, path }) {
  const ctx = useContext(Ctx);
  const open = Boolean(ctx.detailsState[path]);
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => ctx.toggleDetails(path)}
        className="-ml-1 inline-flex items-center gap-1 rounded-bench px-1 py-0.5 font-mono text-caption tracking-[0.1em] text-muted uppercase transition-colors hover:bg-hover hover:text-ink"
      >
        <ChevronDown className={cn('size-3 transition-transform', open ? '' : '-rotate-90')} aria-hidden="true" />
        {node.args[0] || 'Details'}
      </button>
      {open ? (
        <Nodes nodes={node.children} path={`${path}.d`} className="mt-2 flex min-w-0 flex-col gap-3 pl-4" />
      ) : null}
    </div>
  );
}

function ItemNode({ node }) {
  const ctx = useContext(Ctx);
  const [title, detail, status] = node.args;
  const clickable = !!node.reply;
  const picked = clickable && ctx.answered && ctx.reply.trim() === node.reply.trim();
  const body = (
    <>
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-body leading-snug font-medium break-words text-ink">
          <InlineText text={title || ''} />
        </span>
        {detail ? (
          <span className="text-aside leading-snug break-words text-muted">
            <InlineText text={detail} />
          </span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {status ? <TagChip text={status} /> : null}
        {picked ? (
          <span className="font-mono text-caption tracking-[0.1em] text-accent uppercase">Picked</span>
        ) : clickable && ctx.enabled ? (
          <ArrowRight
            aria-hidden="true"
            className="size-3.5 text-note opacity-0 transition-all group-hover/it:translate-x-0.5 group-hover/it:text-accent group-hover/it:opacity-100"
          />
        ) : null}
      </span>
    </>
  );
  return (
    <li className="min-w-0 py-2 first:pt-1 last:pb-1">
      {clickable ? (
        <button
          type="button"
          disabled={!ctx.enabled}
          onClick={() => ctx.press(node.reply)}
          aria-pressed={ctx.answered ? picked : undefined}
          className={cn(
            'group/it -mx-2 flex w-[calc(100%+1rem)] items-center justify-between gap-3 rounded-bench px-2 py-1 text-left transition-colors',
            picked ? 'bg-pick-tint' : 'enabled:hover:bg-hover disabled:opacity-60'
          )}
        >
          {body}
        </button>
      ) : (
        <div className="flex items-center justify-between gap-3">{body}</div>
      )}
      {node.children.length ? (
        <Nodes nodes={node.children} className="mt-2 flex min-w-0 flex-col gap-2 border-l border-line pl-3" />
      ) : null}
    </li>
  );
}

function ImageNode({ node }) {
  const [failed, setFailed] = useState(false);
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);
  const [src, caption] = node.args;
  let host = '';
  try {
    host = new URL(src).hostname;
  } catch {
    host = '';
  }
  return (
    <figure className="m-0 min-w-0">
      {failed ? (
        <div className="flex min-h-[72px] items-center justify-center border border-dashed border-line-strong px-3 py-4 text-center font-mono text-caption text-note">
          Image could not load{host ? ` · ${host}` : ''}
        </div>
      ) : (
        <img
          src={src}
          alt={caption || ''}
          loading="lazy"
          referrerPolicy="no-referrer"
          onClick={() => setLightboxUrl(src)}
          onError={() => setFailed(true)}
          className="block max-h-[360px] w-auto max-w-full cursor-zoom-in rounded-bench border border-line object-contain"
        />
      )}
      {caption ? (
        <figcaption className="mt-1.5 text-block text-muted">
          <InlineText text={caption} />
        </figcaption>
      ) : null}
    </figure>
  );
}

function ButtonNode({ node }) {
  const ctx = useContext(Ctx);
  const primary = /^primary$/i.test(node.args[1] || '');
  const picked = ctx.answered && ctx.reply.trim() === node.reply.trim();
  if (ctx.mode === 'expired' && !ctx.answered) {
    return <ActionButtonView label={node.args[0]} primary={primary} disabled />;
  }
  return (
    <ActionButtonView
      label={node.args[0]}
      primary={primary && !ctx.answered}
      picked={picked}
      disabled={!ctx.enabled}
      onClick={() => ctx.press(node.reply)}
    />
  );
}

const ActionButtonView = ({ label, primary, picked, disabled, onClick, type = 'button' }) => (
  <button
    type={type}
    disabled={disabled}
    onClick={onClick}
    aria-pressed={picked || undefined}
    className={cn(
      'inline-flex items-center gap-1.5 rounded-bench border px-3 py-[7px] font-mono text-caption tracking-[0.1em] uppercase transition-colors disabled:cursor-not-allowed',
      picked
        ? 'border-accent bg-pick-tint text-ink'
        : primary
          ? 'border-accent bg-accent text-accent-ink enabled:hover:opacity-90 disabled:opacity-45'
          : 'border-line-strong bg-raised text-ink enabled:hover:border-accent disabled:opacity-45'
    )}
  >
    {picked ? <Check className="size-3" aria-hidden="true" /> : null}
    {label || 'OK'}
  </button>
);

function InputNode({ node }) {
  const ctx = useContext(Ctx);
  const id = useId();
  const f = node.field;
  return (
    <Field
      field={f}
      id={id}
      value={ctx.values[f.name]}
      disabled={!ctx.enabled}
      invalid={ctx.missing.includes(f.name)}
      onChange={(v) => ctx.setValue(f.name, v)}
    />
  );
}

function SubmitNode({ node }) {
  const ctx = useContext(Ctx);
  if (ctx.sentForm) {
    return <p className="m-0 font-mono text-caption tracking-[0.1em] text-muted uppercase">Sent to Aryama</p>;
  }
  if (ctx.mode === 'expired' && !ctx.answered) return null;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <ActionButtonView
        label={node.args[0] || 'Submit'}
        primary
        disabled={!ctx.enabled}
        onClick={(e) => ctx.submit(e.currentTarget)}
      />
      {ctx.missing.length ? (
        <span role="alert" className="font-mono text-caption text-warning">
          {ctx.errorText || 'Fill in the required fields'}
        </span>
      ) : null}
    </div>
  );
}

function Progress({ node }) {
  const [label, valueText, maxText] = node.args;
  const value = num(valueText);
  const max = num(maxText) ?? 100;
  const pct = value === null || max <= 0 ? 0 : Math.max(0, Math.min(100, (value / max) * 100));
  const shown = maxText ? `${valueText} / ${maxText}` : valueText;
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-aside text-ink">
          <InlineText text={label || ''} />
        </span>
        {shown ? <span className="shrink-0 font-mono text-caption text-muted tabular-nums">{shown}</span> : null}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(pct)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-1 w-full bg-line"
      >
        <div className="h-full bg-c1" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function EmbeddedChartNode({ node, path }) {
  const ctx = useContext(Ctx);
  const isTable = Boolean(ctx.chartTableState[path]);
  if (!hasBlockContent(node.chart)) return null;
  return (
    <div className="min-w-0">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        {node.chart.title ? <p className={cn(LABEL, 'm-0')}>{node.chart.title}</p> : <span />}
        <BlockSegmentedSwitch
          value={isTable ? 'table' : 'chart'}
          onChange={(next) => {
            if ((next === 'table') !== isTable) ctx.toggleChartTable(path);
          }}
          ariaLabel="Chart view"
          options={[
            { value: 'chart', label: 'Chart' },
            { value: 'table', label: 'Table' }
          ]}
        />
      </div>
      {isTable ? (
        <DataTable columns={node.chart.columns || []} rows={node.chart.rows || []} />
      ) : (
        <ChartView model={node.chart} />
      )}
    </div>
  );
}

// Ticks, board moves and slider positions are the user's own state, not an
// answer: they stay in localStorage (per message and block) and work in older
// replies too.
const localKey = (storageKey) => (storageKey ? storageKey.replace(/^bench\.draft\./, 'bench.ui.') : null);
function readLocal(key) {
  if (!key || typeof localStorage === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(key) || '{}') || {};
  } catch {
    return {};
  }
}
function writeLocal(key, value) {
  if (!key || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: state lives for this view only */
  }
}

// "12%" and "12°" sit on the number; other units follow a space ("200 USD").
const withUnit = (v, unit) => (unit ? (/^[%°′″]/.test(unit) ? `${fmt(v)}${unit}` : `${fmt(v)} ${unit}`) : fmt(v));

const PickedLabel = () => (
  <span className="font-mono text-caption tracking-[0.1em] text-accent uppercase">Picked</span>
);

function CardNode({ node, path }) {
  const ctx = useContext(Ctx);
  const [failed, setFailed] = useState(false);
  const [title, meta, value] = node.args;
  const cover = node.children.find((c) => c.type === 'image');
  const rest = node.children.filter((c) => c !== cover);
  const clickable = Boolean(node.reply);
  const picked = clickable && ctx.answered && ctx.reply.trim() === node.reply.trim();
  return (
    <article
      data-card=""
      data-pick={picked ? 'true' : undefined}
      className={cn(
        'flex h-full min-w-0 flex-col overflow-hidden rounded-bench border bg-raised transition-colors',
        picked ? 'border-accent bg-pick-tint' : 'border-line',
        clickable && ctx.enabled && 'hover:border-line-strong'
      )}
    >
      {cover && !failed ? (
        <img
          src={cover.args[0]}
          alt={cover.args[1] || title || ''}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="block aspect-[16/10] w-full border-b border-line bg-hover object-cover"
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        <div className="flex min-w-0 items-baseline justify-between gap-3">
          <h5 className="m-0 min-w-0 text-body leading-snug font-medium break-words text-ink">
            <InlineText text={title || ''} />
          </h5>
          {value ? (
            <span className="shrink-0 font-mono text-aside text-ink tabular-nums">{value}</span>
          ) : null}
        </div>
        {meta ? (
          <p className="m-0 -mt-1 text-block leading-snug text-muted">
            <InlineText text={meta} />
          </p>
        ) : null}
        {rest.length ? <Nodes nodes={rest} path={`${path}.c`} className="flex min-w-0 flex-col gap-2" /> : null}
        {clickable ? (
          <div className="mt-auto flex items-center justify-between gap-2 pt-1">
            {picked ? (
              <PickedLabel />
            ) : (
              <ActionButtonView
                label={node.args[3] || 'Choose'}
                disabled={!ctx.enabled}
                onClick={() => ctx.press(node.reply)}
              />
            )}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function GalleryNode({ node, path }) {
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);
  return (
    <div className="min-w-0">
      <Caption title={node.args[0]} note={node.args[1]} />
      <div className="-mb-1 flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2">
        {node.children.map((child, i) =>
          child.type === 'image' ? (
            <figure key={i} className="m-0 shrink-0 snap-start">
              <img
                src={child.args[0]}
                alt={child.args[1] || ''}
                loading="lazy"
                referrerPolicy="no-referrer"
                onClick={() => setLightboxUrl(child.args[0])}
                className="block h-40 w-60 cursor-zoom-in rounded-bench border border-line bg-hover object-cover"
              />
              {child.args[1] ? (
                <figcaption className="mt-1 w-60 truncate text-block text-muted">{child.args[1]}</figcaption>
              ) : null}
            </figure>
          ) : (
            <div key={i} className="w-[232px] shrink-0 snap-start">
              <Node node={child} path={`${path}.${i}`} />
            </div>
          )
        )}
      </div>
    </div>
  );
}

function RatingNode({ node }) {
  const numbers = node.args.map((a) => num(a));
  const vi = numbers.findIndex((n) => n !== null);
  const value = vi >= 0 ? numbers[vi] : null;
  const maxArg = numbers.slice(vi + 1).find((n) => n !== null && n >= (value ?? 0));
  const max = maxArg && maxArg <= 100 ? maxArg : 5;
  const note = node.args.find((a, i) => i !== vi && num(a) === null) ?? (maxArg ? null : node.args[vi + 1]);
  const share = value === null ? 0 : Math.max(0, Math.min(1, value / max));
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"
      aria-label={value === null ? undefined : `${value} out of ${max}`}
    >
      <span className="shrink-0 font-mono whitespace-nowrap tabular-nums">
        <span className="text-aside font-medium text-ink">{value ?? '—'}</span>
        <span className="text-caption text-muted"> / {max}</span>
      </span>
      <span aria-hidden="true" className="flex shrink-0 gap-0.5">
        {Array.from({ length: 5 }, (_, i) => {
          const fill = Math.max(0, Math.min(1, share * 5 - i));
          return (
            <span key={i} className="block h-1.5 w-3 bg-line">
              <span className="block h-full bg-c4" style={{ width: `${fill * 100}%` }} />
            </span>
          );
        })}
      </span>
      {note ? (
        <span className="min-w-0 text-block text-muted">
          <InlineText text={note} />
        </span>
      ) : null}
    </div>
  );
}

const CheckBox = ({ checked, disabled, onChange, label }) => (
  <span className="relative mt-[3px] inline-flex size-4 shrink-0 items-center justify-center">
    <input
      type="checkbox"
      aria-label={label}
      className="peer size-4 appearance-none rounded-bench border border-line-strong bg-raised transition-colors checked:border-ok checked:bg-ok focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed"
      checked={checked}
      disabled={disabled}
      onChange={onChange}
    />
    <Check
      aria-hidden="true"
      className="pointer-events-none absolute size-3 stroke-[2.5] text-canvas opacity-0 peer-checked:opacity-100"
    />
  </span>
);

function ChecklistNode({ node, path }) {
  const ctx = useContext(Ctx);
  const checks = node.children.filter((c) => c.type === 'check');
  const rest = node.children.filter((c) => c.type !== 'check');
  const done = checks.filter((c) => ctx.isChecked(c)).length;
  return (
    <div className="min-w-0" data-checklist="">
      <div className="mb-1.5 flex items-baseline justify-between gap-3 border-b border-line pb-1">
        {node.args[0] ? <span className={LABEL}>{node.args[0]}</span> : <span />}
        <span data-testid="checklist-count" className="font-mono text-caption text-note tabular-nums">
          {done} of {checks.length} done
        </span>
      </div>
      <div aria-hidden="true" className="mb-1 h-0.5 w-full bg-line">
        <div
          className="h-full bg-ok transition-[width] duration-300"
          style={{ width: `${checks.length ? (done / checks.length) * 100 : 0}%` }}
        />
      </div>
      <ul className="m-0 list-none divide-y divide-line p-0">
        {checks.map((c) => {
          const checked = ctx.isChecked(c);
          return (
            <li key={c.id}>
              <label className={cn('flex min-w-0 items-start gap-2.5 py-2', !ctx.streaming && 'cursor-pointer')}>
                <CheckBox
                  checked={checked}
                  disabled={ctx.streaming}
                  label={c.args[0]}
                  onChange={() => ctx.toggleCheck(c)}
                />
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span
                    className={cn(
                      'text-body leading-snug break-words transition-colors',
                      checked ? 'text-muted line-through decoration-line-strong' : 'text-ink'
                    )}
                  >
                    <InlineText text={c.args[0] || ''} />
                  </span>
                  {c.args[1] && !/^(done|ok|yes|x)$/i.test(c.args[1]) ? (
                    <span className="text-aside leading-snug text-muted">
                      <InlineText text={c.args[1]} />
                    </span>
                  ) : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {rest.length ? <Nodes nodes={rest} path={`${path}.x`} className="mt-2 flex min-w-0 flex-col gap-2" /> : null}
    </div>
  );
}

function BoardNode({ node }) {
  const ctx = useContext(Ctx);
  const columns = node.children;
  const placed = columns.map(() => []);
  columns.forEach((col, ci) =>
    col.children.forEach((item) => {
      const to = ctx.columnOf(item, ci, columns.length);
      placed[to].push(item);
    })
  );
  return (
    <div className="min-w-0">
      <Caption title={node.args[0]} note={node.args[1]} />
      <div
        className="grid auto-cols-[minmax(190px,1fr)] grid-flow-col gap-3 overflow-x-auto pb-1"
        data-board=""
      >
        {columns.map((col, ci) => (
          <section key={ci} className="flex min-w-0 flex-col" aria-label={col.args[0] || `Column ${ci + 1}`}>
            <div className="mb-2 flex items-baseline justify-between gap-2 border-b border-line-strong pb-1">
              <span className={LABEL}>{col.args[0] || `Column ${ci + 1}`}</span>
              <span className="font-mono text-caption text-note tabular-nums">{placed[ci].length}</span>
            </div>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {placed[ci].map((item) => {
                const [title, detail, tag] = item.args;
                return (
                  <li
                    key={item.id || title}
                    data-board-item=""
                    className="group/bi min-w-0 rounded-bench border border-line bg-raised px-2.5 py-2"
                  >
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <span className="min-w-0 text-aside leading-snug font-medium break-words text-ink">
                        <InlineText text={title || ''} />
                      </span>
                      {tag ? <TagChip text={tag} /> : null}
                    </div>
                    {detail ? (
                      <p className="m-0 mt-0.5 text-block leading-snug text-muted">
                        <InlineText text={detail} />
                      </p>
                    ) : null}
                    {item.type === 'item' && columns.length > 1 && !ctx.streaming ? (
                      <div className="mt-1.5 flex justify-end gap-0.5 opacity-0 transition-opacity group-hover/bi:opacity-100 group-focus-within/bi:opacity-100 [@media(hover:none)]:opacity-100">
                        {ci > 0 ? (
                          <Button
                            variant="ghost"
                            size="mini"
                            mono
                            aria-label={`Move to ${columns[ci - 1].args[0] || `column ${ci}`}`}
                            onClick={() => ctx.moveItem(item, ci - 1)}
                          >
                            ←
                          </Button>
                        ) : null}
                        {ci < columns.length - 1 ? (
                          <Button
                            variant="ghost"
                            size="mini"
                            mono
                            aria-label={`Move to ${columns[ci + 1].args[0] || `column ${ci + 2}`}`}
                            onClick={() => ctx.moveItem(item, ci + 1)}
                          >
                            →
                          </Button>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

function SliderNode({ node }) {
  const ctx = useContext(Ctx);
  const id = useId();
  const sl = node.slider;
  const value = ctx.sliderValue(sl);
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className={LABEL}>
          {sl.label}
        </label>
        <span className="font-mono text-aside text-ink tabular-nums">
          {withUnit(value, sl.unit)}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={sl.min}
        max={sl.max}
        step={sl.step}
        value={value}
        disabled={ctx.streaming}
        onChange={(e) => ctx.setSlider(sl, Number(e.target.value))}
        className="calc-range block w-full"
      />
      <div className="mt-0.5 flex justify-between font-mono text-tiny text-note tabular-nums">
        <span>{fmt(sl.min)}</span>
        <span>{fmt(sl.max)}</span>
      </div>
    </div>
  );
}

function OutputNode({ node }) {
  const ctx = useContext(Ctx);
  const o = node.output;
  return (
    <div className="min-w-0" data-output={o.name}>
      <div className={cn(LABEL, 'break-words')}>{o.label}</div>
      <output
        aria-live="polite"
        className="mt-1 block text-figure leading-[1.3] font-medium break-words text-ink tabular-nums"
      >
        {formatCalc(ctx.outputs[o.name], o.format)}
      </output>
    </div>
  );
}

function Node({ node, path = 'r' }) {
  const [a0, a1, a2] = node.args;
  switch (node.type) {
    case 'col':
      return <Nodes nodes={node.children} path={path} />;
    case 'row':
      return (
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          {group(node.children).map((child, i) =>
            INLINE.includes(child.type) ? (
              <Node key={i} node={child} path={`${path}.${i}`} />
            ) : (
              <div key={i} className="min-w-[140px] flex-1">
                <Node node={child} path={`${path}.${i}`} />
              </div>
            )
          )}
        </div>
      );
    case 'grid':
      return (
        <div className="@container min-w-0">
          <div className={cn('grid gap-x-4 gap-y-3', GRID[node.cols] || GRID[2])}>
            {group(node.children).map((child, i) => (
              <div key={i} className="min-w-0">
                <Node node={child} path={`${path}.${i}`} />
              </div>
            ))}
          </div>
        </div>
      );
    case 'section':
    case 'tab':
      return (
        <section className="min-w-0">
          <Caption title={a0} note={a1} />
          <Nodes nodes={node.children} path={path} />
        </section>
      );
    case 'tabs':
      return <TabsNode node={node} path={path} />;
    case 'card':
      return <CardNode node={node} path={path} />;
    case 'gallery':
      return <GalleryNode node={node} path={path} />;
    case 'rating':
      return <RatingNode node={node} />;
    case 'checklist':
      return <ChecklistNode node={node} path={path} />;
    case 'check':
      return <ChecklistNode node={{ type: 'checklist', args: [], children: [node] }} path={path} />;
    case 'board':
      return <BoardNode node={node} />;
    case 'column':
      return <BoardNode node={{ type: 'board', args: [], children: [node] }} />;
    case 'slider':
      return <SliderNode node={node} />;
    case 'output':
      return <OutputNode node={node} />;
    case 'tags':
      return (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {node.children.map((child, i) => (
            <TagChip key={i} text={child.args[0] || ''} tone={toneOf(child.args[1])} />
          ))}
        </div>
      );
    case 'details':
      return <DetailsNode node={node} path={path} />;
    case 'list':
      return (
        <div className="min-w-0">
          <Caption title={a0} />
          <ul className="m-0 list-none divide-y divide-line p-0">
            {node.children.map((child, i) =>
              child.type === 'item' ? (
                <ItemNode key={i} node={child} />
              ) : (
                <li key={i} className="py-2">
                  <Node node={child} path={`${path}.${i}`} />
                </li>
              )
            )}
          </ul>
        </div>
      );
    case 'item':
      return (
        <ul className="m-0 list-none p-0">
          <ItemNode node={node} />
        </ul>
      );
    case 'kv':
      return (
        <div className="min-w-0">
          <Caption title={a0} />
          <dl className="m-0 grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-5 gap-y-1.5">
            {(node.pairs || []).map(([k, v], i) => (
              <div key={i} className="contents">
                <dt className={cn(LABEL, 'pt-0.5 break-words')}>{k}</dt>
                <dd className="m-0 text-body leading-snug break-words text-ink">
                  <InlineText text={v || ''} />
                </dd>
              </div>
            ))}
          </dl>
        </div>
      );
    case 'fields':
      return (
        <div className="@container min-w-0">
          <div className="grid grid-cols-1 gap-x-3.5 gap-y-2.5 @[520px]:grid-cols-2">
            {node.children.map((child, i) => (
              <InputNode key={i} node={child} />
            ))}
          </div>
        </div>
      );
    case 'table':
      return node.columns?.length ? (
        <div className="min-w-0">
          <DataTable columns={node.columns} rows={node.rows || []} />
        </div>
      ) : null;
    case 'chart':
      return <EmbeddedChartNode node={node} path={path} />;
    case 'heading':
      return (
        <h4 className="m-0 text-field leading-snug font-medium break-words text-ink">
          <InlineText text={a0 || ''} />
        </h4>
      );
    case 'metric':
      return (
        <div className="min-w-0">
          <div className={cn(LABEL, 'break-words')}>{a0}</div>
          <div className="mt-1 text-figure leading-[1.3] font-medium break-words text-ink tabular-nums">{a1}</div>
          {a2 ? (
            <div className="text-block text-muted">
              <InlineText text={a2} />
            </div>
          ) : null}
        </div>
      );
    case 'tag':
      return <TagChip text={a0 || ''} tone={toneOf(a1)} />;
    case 'progress':
      return <Progress node={node} />;
    case 'callout':
      return (
        <div className={cn('border-l-2 py-1 pl-3 text-aside leading-relaxed text-ink', RULE_TONE[toneOf(a1) || 'default'])}>
          <InlineText text={a0 || ''} />
        </div>
      );
    case 'image':
      return <ImageNode node={node} />;
    case 'divider':
      return <hr className="m-0 border-0 border-t border-line" />;
    case 'button':
      return <ButtonNode node={node} />;
    case 'link':
      return (
        <a
          href={node.url}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex items-center gap-1 font-mono text-caption tracking-[0.1em] text-accent uppercase underline-offset-2 hover:underline"
        >
          {a0 || node.url}
          <ArrowUpRight className="size-3" aria-hidden="true" />
        </a>
      );
    case 'input':
      return (
        <div className="@container min-w-0">
          <InputNode node={node} />
        </div>
      );
    case 'submit':
      return <SubmitNode node={node} />;
    case 'pair':
      return <Node node={{ type: 'kv', args: [], pairs: [node.args], children: [] }} />;
    default:
      return (
        <p className="m-0 text-body leading-relaxed break-words text-ink">
          <InlineText text={a0 || ''} />
        </p>
      );
  }
}

const FORM_REPLY = /^Form(?: "[^\n]*")?:/;

// Slider values, numeric fields and outputs → {outputs, scope}. Outputs may use
// earlier or later outputs; a name nothing defines leaves the output empty (—).
function computeCalc(calc, sliderValues, fields, values) {
  const scope = {};
  for (const f of fields) {
    const n = num(values?.[f.name]);
    if (n !== null) scope[f.name] = n;
  }
  Object.assign(scope, sliderValues);
  const outputs = {};
  let pending = [...(calc?.outputs || [])];
  for (let pass = 0; pending.length && pass <= (calc?.outputs || []).length; pass++) {
    const still = [];
    for (const o of pending) {
      const v = evalExpr(o.ast, scope);
      if (v === null && o.names.some((n) => !(n in scope))) still.push(o);
      else {
        outputs[o.name] = v;
        if (v !== null) scope[o.name] = v;
      }
    }
    if (still.length === pending.length) break;
    pending = still;
  }
  return outputs;
}

// The user's own state, added to a submit so the model sees it: calculator
// values, checklist ticks and board columns.
function stateLines(nodes, { isChecked, columnOf, sliderValue, outputs }) {
  const lines = [];
  const loose = [];
  const walk = (list) => {
    for (const node of list) {
      if (node.type === 'slider') {
        const sl = node.slider;
        lines.push(`${sl.label}: ${withUnit(sliderValue(sl), sl.unit)}`);
      } else if (node.type === 'output') {
        lines.push(`${node.output.label}: ${formatCalc(outputs[node.output.name], node.output.format)}`);
      } else if (node.type === 'checklist') {
        const checks = node.children.filter((c) => c.type === 'check');
        const done = checks.filter(isChecked).map((c) => c.args[0]);
        const open = checks.filter((c) => !isChecked(c)).map((c) => c.args[0]);
        lines.push(
          `${node.args[0] || 'Checklist'}: ${done.length} of ${checks.length} done` +
            (done.length ? `; done: ${done.join(', ')}` : '') +
            (open.length ? `; open: ${open.join(', ')}` : '')
        );
        continue;
      } else if (node.type === 'check') {
        loose.push(node);
      } else if (node.type === 'board') {
        const cols = node.children.map((col) => ({ name: col.args[0] || 'Column', items: [] }));
        node.children.forEach((col, ci) =>
          col.children.forEach((it) => cols[columnOf(it, ci, cols.length)].items.push(it.args[0]))
        );
        for (const c of cols) lines.push(`${c.name}: ${c.items.join(', ') || '—'}`);
        continue;
      }
      if (node.children?.length) walk(node.children);
    }
  };
  walk(nodes);
  if (loose.length) {
    const done = loose.filter(isChecked).map((c) => c.args[0]);
    lines.push(`Checklist: ${done.length} of ${loose.length} done${done.length ? `; done: ${done.join(', ')}` : ''}`);
  }
  return lines;
}

export const UiBlock = ({ model, source, streaming, interaction }) => {
  const nodes = model.nodes || [];
  const fields = model.fields || [];
  const { mode = 'locked', reply = null, onReply, storageKey = null } = interaction || {};
  const answered = reply !== null;
  const sentForm = answered && fields.length > 0 && FORM_REPLY.test(reply);
  const enabled = !answered && mode === 'open' && !streaming;
  // Kept here so the inline copy and the EXPAND copy share what was typed and viewed.
  const [draft, setDraft] = useState(() => readDraft(storageKey));
  const [missing, setMissing] = useState([]);
  const [errorText, setErrorText] = useState('');
  const [tabsState, setTabsState] = useState({});
  const [detailsState, setDetailsState] = useState({});
  const [chartTableState, setChartTableState] = useState({});
  const keepKey = localKey(storageKey);
  const [kept, setKept] = useState(() => readLocal(keepKey));
  const values = sentForm ? parseFormReply(reply, fields) : draft || initialFormValues(fields);

  const updateKept = (part, key, value) => {
    setKept((prev) => {
      const next = { ...prev, [part]: { ...(prev[part] || {}), [key]: value } };
      writeLocal(keepKey, next);
      return next;
    });
  };
  const isChecked = (c) => kept.checks?.[c.id] ?? Boolean(c.checked);
  const columnOf = (item, home, count) => {
    const to = kept.moves?.[item.id];
    return Number.isInteger(to) && to >= 0 && to < count ? to : home;
  };
  const sliderValue = (sl) => {
    const v = kept.sliders?.[sl.name];
    return typeof v === 'number' && v >= sl.min && v <= sl.max ? v : sl.value;
  };
  const sliderValues = Object.fromEntries((model.calc?.sliders || []).map((sl) => [sl.name, sliderValue(sl)]));
  const outputs = model.calc ? computeCalc(model.calc, sliderValues, fields, values) : {};

  const ctx = {
    mode,
    enabled,
    answered,
    sentForm,
    reply: reply || '',
    values,
    missing,
    errorText,
    tabsState,
    detailsState,
    chartTableState,
    streaming: Boolean(streaming),
    outputs,
    isChecked,
    columnOf,
    sliderValue,
    toggleCheck: (c) => updateKept('checks', c.id, !isChecked(c)),
    moveItem: (item, to) => updateKept('moves', item.id, to),
    setSlider: (sl, v) => updateKept('sliders', sl.name, v),
    setTab: (p, idx) => setTabsState((prev) => ({ ...prev, [p]: idx })),
    toggleDetails: (p) => setDetailsState((prev) => ({ ...prev, [p]: !prev[p] })),
    toggleChartTable: (p) => setChartTableState((prev) => ({ ...prev, [p]: !prev[p] })),
    setValue: (name, value) => {
      const next = { ...values, [name]: value };
      setDraft(next);
      writeDraft(storageKey, next);
      setMissing((m) => m.filter((n) => n !== name));
    },
    press: (text) => {
      if (enabled && text) {
        writeDraft(storageKey, null);
        onReply?.(text);
      }
    },
    submit: (el) => {
      if (!enabled) return;
      const absent = missingFields(fields, values).map((f) => f.name);
      if (absent.length) {
        setMissing(absent);
        setErrorText('Fill in the required fields');
        el?.closest('section.ledger-block')?.querySelector(`[data-field="${absent[0]}"]`)?.focus();
        return;
      }
      const malformed = formatInvalidFields(fields, values).map((f) => f.name);
      if (malformed.length) {
        setMissing(malformed);
        setErrorText('Enter a valid email or URL');
        el?.closest('section.ledger-block')?.querySelector(`[data-field="${malformed[0]}"]`)?.focus();
        return;
      }
      setMissing([]);
      setErrorText('');
      writeDraft(storageKey, null);
      const extra = stateLines(nodes, { isChecked, columnOf, sliderValue, outputs });
      const text = fields.length || !extra.length
        ? formReplyText({ title: model.title, fields }, values)
        : model.title ? `"${model.title}":` : 'My choices:';
      onReply?.([text, ...extra].join('\n'));
    },
  };

  const status = !model.interactive
    ? undefined
    : answered
      ? sentForm ? 'sent' : 'answered'
      : mode === 'expired'
        ? 'expired'
        : mode === 'open'
          ? 'waiting for you'
          : undefined;

  return (
    <BlockFrame
      kind="ui"
      label={model.label}
      title={model.title}
      status={status}
      source={source}
      origin="model"
      streaming={streaming}
      expandable
      empty={nodes.length === 0}
    >
      <Ctx.Provider value={ctx}>
        <Nodes nodes={nodes} className="flex min-w-0 flex-col gap-3.5 pt-1 pb-0.5" />
      </Ctx.Provider>
    </BlockFrame>
  );
};
