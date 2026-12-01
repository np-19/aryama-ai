import { formatTokens } from '../../lib/format';

/** How full the active chat's context window is, shown under the composer. */
export const ContextUsage = ({ usage }) => {
  if (!usage) return null;
  const { pct, hasEstimated, contextTokens, contextWindow } = usage;
  const pctLabel = pct > 0 && pct < 1 ? '<1' : pct.toFixed(0);
  return (
    <span
      className="shrink-0 uppercase"
      title={`Context used: ${hasEstimated ? 'about ' : ''}${contextTokens.toLocaleString()} of ${contextWindow.toLocaleString()} tokens (${pct.toFixed(1)}%)`}
    >
      {hasEstimated ? '~' : ''}
      {formatTokens(contextTokens)} / {formatTokens(contextWindow)} · {pctLabel}% context
    </span>
  );
};
