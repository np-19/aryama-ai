import { Gauge } from 'lucide-react';
import { formatDuration, formatTokens, modelDisplayName } from '../../lib/format';
import type { ModelSpec } from '../../types/api';
import { Tag } from '../ui/Tag';
import type { InspectorTurn, UsageSummary } from './TurnTimeline';

interface ProportionalBarProps {
  label: string;
  value: number;
  max: number;
  toneClass: string;
}

const ProportionalBar = ({ label, value, max, toneClass }: ProportionalBarProps) => {
  const pct = max > 0 ? Math.min(100, Math.max(value > 0 ? 2 : 0, (value / max) * 100)) : 0;

  return (
    <div className="inspector-prop-row">
      <div className="inspector-prop-head">
        <span className="text-muted">{label}</span>
        <span className="font-mono font-semibold tabular-nums text-ink">
          {Number(value || 0).toLocaleString()}
        </span>
      </div>
      <div className="inspector-prop-track">
        <div className={`inspector-prop-fill ${toneClass}`} style={{ width: `${pct.toFixed(1)}%` }} />
      </div>
    </div>
  );
};

export interface UsagePanelProps {
  turn?: InspectorTurn | null;
  usageSummary?: UsageSummary | null;
  totalTurns?: number;
  models?: ModelSpec[];
}

export const UsagePanel = ({ turn, usageSummary, totalTurns = 0, models }: UsagePanelProps) => {
  const usage = turn?.usage;

  if (!usage) {
    return (
      <div className="inspector-empty">
        <Gauge aria-hidden="true" className="size-5 text-muted" />
        <h3 className="mt-3 text-body font-semibold">No usage data yet</h3>
        <p className="mt-1 text-small text-muted">
          Context capacity and token breakdown appear here as you chat.
        </p>
      </div>
    );
  }

  const contextWindow = Math.max(1, Number(usage.contextWindow || 131072));
  const contextTokens = Math.max(0, Number(usage.contextTokens ?? usage.totalTokens ?? 0));
  const cachedTokens = Math.max(0, Number(usage.cachedTokens || 0));
  const inputTokens = Math.max(0, Number(usage.inputTokens || 0));
  const outputTokens = Math.max(0, Number(usage.outputTokens || 0));
  const totalTokens = Math.max(0, Number(usage.totalTokens || inputTokens + outputTokens));
  const freshInput = Math.max(0, inputTokens - cachedTokens);
  const llmCalls = Math.max(1, Number(usage.llmCalls || 1));

  const fillPct = Math.min(100, (contextTokens / contextWindow) * 100);
  const totalFrac = Math.min(1, contextTokens / contextWindow);
  const cachedFrac = Math.min(totalFrac, cachedTokens / contextWindow);
  const headroom = Math.max(0, contextWindow - contextTokens);

  const toolLatencyMs = (turn?.tools || []).reduce((sum, tool) => sum + (Number(tool.duration_ms) || 0), 0);
  const avgPerCall = Math.round(totalTokens / llmCalls);
  const modelLabel = modelDisplayName(usage.model, models) || usage.model || 'Active model';
  const turnLabel = String(turn?.turnNumber || 1).padStart(2, '0');

  return (
    <div className="inspector-usage-stack">
      <div className="inspector-section-heading">
        <h3>Turn {turnLabel} usage</h3>
        <p title={usage.model || modelLabel}>{modelLabel}</p>
      </div>
      <section className="inspector-usage-card inspector-capacity" aria-label="Context window capacity">
        <div className="inspector-capacity-heading">
          <h4>Context window</h4>
          {usage.contextEstimated && <Tag tone="subtle">Est.</Tag>}
        </div>
        <p className="inspector-capacity-reading">
          <strong>{formatTokens(contextTokens)}</strong> / {formatTokens(contextWindow)} tokens
        </p>
        <div className="inspector-capacity-track" aria-hidden="true">
          <span className="inspector-capacity-cached" style={{ width: `${cachedFrac * 100}%` }} />
          <span className="inspector-capacity-used" style={{ width: `${(totalFrac - cachedFrac) * 100}%` }} />
        </div>
        <p className="inspector-capacity-notes">
          <span><strong>{fillPct.toFixed(1)}%</strong> used</span>
          <span><strong>{formatTokens(headroom)}</strong> remaining</span>
        </p>
      </section>

      {/* Proportional Token Split */}
      <section className="inspector-usage-card" aria-label={`Turn ${turnLabel} token split`}>
        <div className="flex items-center justify-between gap-2">
          <span className="label">Turn {turnLabel} Token Split</span>
          {cachedTokens > 0 && inputTokens > 0 && (
            <Tag>{Math.round((cachedTokens / inputTokens) * 100)}% cached</Tag>
          )}
        </div>
        <ProportionalBar label="Cached input" value={cachedTokens} max={totalTokens} toneClass="is-cached" />
        <ProportionalBar label="Fresh input" value={freshInput} max={totalTokens} toneClass="is-fresh" />
        <ProportionalBar label="Output" value={outputTokens} max={totalTokens} toneClass="is-output" />
      </section>

      {/* Efficiency Metrics */}
      <div className="inspector-usage-grid">
        <div className="inspector-usage-stat">
          <span className="label">Avg / Call</span>
          <span className="inspector-usage-stat-val">{formatTokens(avgPerCall)}</span>
          <span className="inspector-usage-stat-sub">
            {llmCalls} {llmCalls === 1 ? 'LLM call' : 'LLM calls'}
          </span>
        </div>

        <div className="inspector-usage-stat">
          <span className="label">{toolLatencyMs > 0 ? 'Tool Time' : 'Turn Total'}</span>
          <span className="inspector-usage-stat-val">
            {toolLatencyMs > 0 ? formatDuration(toolLatencyMs) : formatTokens(totalTokens)}
          </span>
        </div>
      </div>

      {/* Session Totals */}
      {usageSummary && usageSummary.totalTokens > 0 && totalTurns > 1 && (
        <section className="inspector-usage-card" aria-label="Session totals">
          <div className="flex items-center justify-between gap-2">
            <span className="label">Session Totals ({totalTurns} turns)</span>
            <span className="font-mono text-caption font-semibold tabular-nums text-ink">
              {formatTokens(usageSummary.totalTokens)}
            </span>
          </div>
          <div className="inspector-usage-summary-row">
            <span>In <strong className="text-ink">{formatTokens(usageSummary.inputTokens)}</strong></span>
            <span>Out <strong className="text-ink">{formatTokens(usageSummary.outputTokens)}</strong></span>
            <span>Cached <strong className="text-success">{formatTokens(usageSummary.cachedTokens)}</strong></span>
          </div>
        </section>
      )}
    </div>
  );
};
