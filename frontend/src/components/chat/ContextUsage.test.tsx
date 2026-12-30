import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { ContextUsage } from './ContextUsage';
import { useContextUsage } from '../../hooks/useContextUsage';
import { normalizeTurnUsage } from '../../lib/inspector';

interface HarnessProps {
  messages: Array<{ role: string; content?: string; usage?: Record<string, unknown> | null }>;
}

const Harness = ({ messages }: HarnessProps) => (
  <ContextUsage usage={useContextUsage(messages as never, { context_window: 1000000 })} />
);
const formatNumber = (value: number): string => value.toLocaleString();

describe('ContextUsage', () => {
  it('shows tokens and percent from the latest reply on screen', () => {
    render(
      <Harness
        messages={[
          { role: 'user', content: 'hi' },
          { role: 'model', usage: { contextTokens: 5000, estimated: false } },
          { role: 'user', content: 'more' },
          { role: 'model', usage: { contextTokens: 25000, estimated: false } }
        ]}
      />
    );
    expect(screen.getByText(`${formatNumber(25000)} / ${formatNumber(1000000)} · 3% context`)).toBeInTheDocument();
  });

  it('renders nothing before the first reply', () => {
    const { container } = render(<Harness messages={[{ role: 'user', content: 'hi' }]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('uses the window and context of the last call even if the selected model differs', () => {
    render(<Harness messages={[{
      role: 'model',
      usage: { totalTokens: 90866, contextTokens: 14187, contextWindow: 131072, estimated: false }
    }]} />);
    const context = screen.getByText(`${formatNumber(14187)} / ${formatNumber(131072)} · 11% context`);
    expect(context).toHaveAttribute('title', expect.stringContaining('Context used by the last model call'));
  });

  it('keeps an exact last-call context count when earlier calls were estimated', () => {
    const usage = normalizeTurnUsage({ rawUsage: {
      total_tokens: 90866, context_tokens: 14187, context_window: 1048576,
      llm_calls: 6, estimated: true, context_estimated: false
    } });
    render(<Harness messages={[{ role: 'model', usage: usage as unknown as Record<string, unknown> }]} />);
    expect(screen.getByText(`${formatNumber(14187)} / ${formatNumber(1048576)} · 1% context`)).toBeInTheDocument();
  });

  it.each([6, undefined])('keeps context hidden when a turn total cannot identify the last call (%s)', (calls) => {
    const usage = normalizeTurnUsage({ rawUsage: {
      input_tokens: 90134, output_tokens: 732, total_tokens: 90866, llm_calls: calls
    } });
    const { container } = render(<Harness messages={[
      { role: 'model', usage: { contextTokens: 5000 } },
      { role: 'model', usage: usage as unknown as Record<string, unknown> }
    ]} />);
    expect(usage?.contextTokens).toBeNull();
    expect(container).toBeEmptyDOMElement();
  });

  it('preserves a reported zero model calls for a lookup that ended before generation', () => {
    const usage = normalizeTurnUsage({ rawUsage: { total_tokens: 0, context_tokens: null, llm_calls: 0 } });
    expect(usage?.llmCalls).toBe(0);
    expect(usage?.contextTokens).toBeNull();
  });
});
