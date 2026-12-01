import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../hooks/useModels', () => ({
  useModels: () => ({ data: [{ id: 'm1', context_window: 1000000 }] })
}));
vi.mock('../../store/useChatStore', () => ({
  useChatStore: (selector) => selector({ selectedModel: 'm1' })
}));

import { ContextUsage } from './ContextUsage';
import { useContextUsage } from '../../hooks/useContextUsage';

const Harness = ({ messages }) => <ContextUsage usage={useContextUsage(messages)} />;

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
    expect(screen.getByText(/25k \/ 1\.00M · 3% context/i)).toBeInTheDocument();
  });

  it('renders nothing before the first reply', () => {
    const { container } = render(<Harness messages={[{ role: 'user', content: 'hi' }]} />);
    expect(container).toBeEmptyDOMElement();
  });
});
