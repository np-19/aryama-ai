import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown } from 'lucide-react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { MessageItem } from './MessageItem';
import { ChatColumn } from '../layout/ChatColumn';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { blockMode, collectBlockReplies, latestModelIndex } from '../../render/replies';

// Below this many turns the DOM cost is negligible and native scrolling is
// smoother. Above it, windowing keeps long transcripts responsive.
const VIRTUALIZE_THRESHOLD = 25;

// Reply indexes whose model differs from the previous reply's: the model name is
// shown there only, so a chat on one model doesn't repeat it on every turn.
const modelChangeIndexes = (messages) => {
  const changed = new Set();
  let previous = null;
  messages.forEach((message, index) => {
    if (message.role !== 'model') return;
    if (message.model && message.model !== previous) changed.add(index);
    if (message.model) previous = message.model;
  });
  return changed;
};

const renderMessage = (message, index, messages, isStreaming, onEditPrompt, onRegenerate, blocks) => (
  <MessageItem
    key={message.id || index}
    message={message}
    onEditPrompt={message.role === 'user' && !isStreaming ? onEditPrompt : undefined}
    onRegenerate={
      message.role === 'model' && index === messages.length - 1 && !isStreaming
        ? onRegenerate
        : undefined
    }
    blockReplies={message.role === 'model' ? blocks.replies.get(message.id) || null : null}
    blockMode={blockMode({ isLatest: index === blocks.latest, isStreaming })}
    onBlockReply={blocks.onBlockReply}
    showModel={message.role === 'model' && blocks.modelChanged.has(index)}
  />
);

export const MessageList = ({
  messages,
  isStreaming,
  onEditPrompt,
  onRegenerate,
  onBlockReply = null
}) => {
  const scrollerRef = useRef(null);
  const autoScrollRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const shouldVirtualize = messages.length > VIRTUALIZE_THRESHOLD;

  // Choices/forms: answered state comes from later user turns' replyTo; only the
  // latest assistant reply can still be answered.
  const blocks = useMemo(
    () => ({
      replies: collectBlockReplies(messages),
      latest: latestModelIndex(messages),
      modelChanged: modelChangeIndexes(messages),
      onBlockReply
    }),
    [messages, onBlockReply]
  );

  const virtualizer = useVirtualizer({
    count: messages.length,
    getScrollElement: () => scrollerRef.current,
    estimateSize: () => 180,
    overscan: 6,
    getItemKey: (index) => messages[index]?.id || index
  });

  const totalSize = virtualizer.getTotalSize();

  const scrollToLatest = useCallback(
    (behavior = 'auto') => {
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

  const handleScroll = (event) => {
    const scroller = event.currentTarget;
    const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    autoScrollRef.current = nearBottom;
    setShowJump(!nearBottom);
  };

  const jumpToLatest = () => {
    autoScrollRef.current = true;
    setShowJump(false);
    scrollToLatest('smooth');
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
          className="min-h-0 flex-1 overflow-y-auto"
        >
          {shouldVirtualize ? (
            <div className="relative w-full" style={{ height: totalSize }}>
              {virtualItems.map((virtualRow) => {
                const message = messages[virtualRow.index];
                if (!message) return null;
                return (
                  <div
                    key={virtualRow.key}
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    className="absolute inset-x-0 top-0"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <ChatColumn className="py-1">
                      {renderMessage(
                        message,
                        virtualRow.index,
                        messages,
                        isStreaming,
                        onEditPrompt,
                        onRegenerate,
                        blocks
                      )}
                    </ChatColumn>
                  </div>
                );
              })}
            </div>
          ) : (
            <ChatColumn className="pb-6 pt-2">
              {messages.map((message, index) =>
                renderMessage(
                  message,
                  index,
                  messages,
                  isStreaming,
                  onEditPrompt,
                  onRegenerate,
                  blocks
                )
              )}
            </ChatColumn>
          )}
        </div>

        {showJump && (
          <button
            type="button"
            onClick={jumpToLatest}
            className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 border border-line-strong bg-panel px-2.5 py-1.5 font-mono text-caption uppercase tracking-[0.1em] text-muted transition-colors hover:border-ink hover:text-ink"
          >
            <ArrowDown className="size-3" />
            Jump to latest
          </button>
        )}
      </div>
    </ErrorBoundary>
  );
};
