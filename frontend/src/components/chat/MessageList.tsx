import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import { ArrowDown, MessageCircle } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { MessageItem, type ChatMessageItem } from './MessageItem';
import type { ModelSpec } from '../../types/api';
import { modelDisplayName } from '../../lib/format';
import { usePrefersReducedMotion } from '../../lib/motion';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { Button } from '../ui/Button';

// Below this many turns the DOM cost is negligible and native scrolling is
// smoother. Above it, windowing keeps long transcripts responsive.
const VIRTUALIZE_THRESHOLD = 25;

interface RenderOptions {
  models?: ModelSpec[];
  versionsLocked: boolean;
  onShowVersion: ((id: string) => void) | null;
}

const renderMessage = (
  message: ChatMessageItem,
  index: number,
  messages: ChatMessageItem[],
  isStreaming: boolean,
  onEditPrompt: ((messageId: string, content: string) => void) | undefined,
  onRegenerate: (() => void) | undefined,
  options: RenderOptions
) => (
  <MessageItem
    key={message.id || index}
    message={message}
    onEditPrompt={message.role === 'user' && !isStreaming ? onEditPrompt : undefined}
    onRegenerate={
      message.role === 'model' && index === messages.length - 1 && !isStreaming
        ? onRegenerate
        : undefined
    }
    onShowVersion={options.onShowVersion}
    versionsLocked={isStreaming || options.versionsLocked}
    modelLabel={message.role === 'model' ? modelDisplayName(message.model, options.models) : undefined}
  />
);

export interface MessageListProps {
  messages: ChatMessageItem[];
  isStreaming: boolean;
  onEditPrompt?: (messageId: string, content: string) => void;
  onRegenerate?: () => void;
  onShowVersion?: ((messageId: string) => void) | null;
  versionsLocked?: boolean;
  models?: ModelSpec[];
}

export const MessageList = ({
  messages,
  isStreaming,
  onEditPrompt,
  onRegenerate,
  onShowVersion = null,
  versionsLocked = false,
  models
}: MessageListProps) => {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const shouldVirtualize = messages.length > VIRTUALIZE_THRESHOLD;

  const options = useMemo<RenderOptions>(
    () => ({
      models,
      versionsLocked,
      onShowVersion: onShowVersion
        ? (id: string) => {
            // Stay at the message being compared instead of following the end of the chat.
            autoScrollRef.current = false;
            onShowVersion(id);
          }
        : null
    }),
    [models, onShowVersion, versionsLocked]
  );

  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => 180,
    overscan: 6,
    getItemKey: (index) => messages[index]?.id || index
  });

  const totalSize = virtualizer.getTotalSize();

  const reducedMotion = usePrefersReducedMotion();
  const scrollToLatest = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      if (shouldVirtualize) {
        virtualizer.scrollToIndex(messages.length - 1, { align: 'end', behavior });
      } else {
        scroller.scrollTo({ top: scroller.scrollHeight, behavior });
      }
    },
    [messages.length, shouldVirtualize, virtualizer]
  );

  // Follow new tokens only while the reader is pinned to the bottom.
  useLayoutEffect(() => {
    if (!autoScrollRef.current) return;
    scrollToLatest();
    setShowJump(false);
  }, [messages, totalSize, scrollToLatest]);

  useEffect(() => {
    if (shouldVirtualize) virtualizer.measure();
  }, [shouldVirtualize, virtualizer]);

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const scroller = event.currentTarget;
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    autoScrollRef.current = nearBottom;
    setShowJump(!nearBottom);
  };

  const jumpToLatest = () => {
    autoScrollRef.current = true;
    setShowJump(false);
    scrollToLatest(reducedMotion ? 'instant' : 'smooth');
  };

  const virtualItems = shouldVirtualize ? virtualizer.getVirtualItems() : [];

  return (
    <ErrorBoundary compact>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollerRef}
          onScroll={handleScroll}
          role="log"
          aria-live="polite"
          aria-relevant="additions text"
          aria-busy={isStreaming}
          aria-label="Conversation"
          className="motion-content min-h-0 flex-1 overflow-y-auto"
        >
          {messages.length === 0 && !isStreaming ? (
            <div className="chat-air-column chat-transcript-empty">
              <MessageCircle aria-hidden="true" />
              <h2 className="chat-context-heading">No messages yet</h2>
              <p className="chat-context-copy">Write a message below to begin.</p>
            </div>
          ) : shouldVirtualize ? (
            <div className="relative w-full" style={{ height: totalSize }}>
              {virtualItems.map((virtualRow) => {
                const message = messages[virtualRow.index];
                if (!message) return null;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    className="absolute inset-x-0 top-0 flow-root"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <div className="chat-air-column">
                      {renderMessage(
                        message,
                        virtualRow.index,
                        messages,
                        isStreaming,
                        onEditPrompt,
                        onRegenerate,
                        options
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="chat-air-column pb-14 pt-6">
              {messages.map((message, index) =>
                renderMessage(
                  message,
                  index,
                  messages,
                  isStreaming,
                  onEditPrompt,
                  onRegenerate,
                  options
                )
              )}
            </div>
          )}
        </div>

        {showJump && (
          <Button
            variant="outline"
            size="xs"
            onClick={jumpToLatest}
            className="chat-jump"
          >
            <ArrowDown />
            Jump to latest
          </Button>
        )}
      </div>
    </ErrorBoundary>
  );
};
