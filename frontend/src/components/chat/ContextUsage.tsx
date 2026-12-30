export interface ContextUsageData {
  pct: number;
  hasEstimated: boolean;
  contextTokens: number;
  contextWindow: number;
}

export interface ContextUsageProps {
  usage: ContextUsageData | null | undefined;
}

/** How full the active chat's context window is, shown under the composer. */
export const ContextUsage = ({ usage }: ContextUsageProps) => {
  if (!usage) return null;
  const { pct, hasEstimated, contextTokens, contextWindow } = usage;
  const pctLabel = pct > 0 && pct < 1 ? '<1' : pct.toFixed(0);
  return (
    <span
      className="shrink-0 uppercase"
      title={`Context used by the last model call: ${hasEstimated ? 'about ' : ''}${contextTokens.toLocaleString()} of ${contextWindow.toLocaleString()} tokens (${pct.toFixed(1)}%)`}
    >
      {hasEstimated ? '~' : ''}
      {contextTokens.toLocaleString()} / {contextWindow.toLocaleString()} · {pctLabel}% context
    </span>
  );
};
