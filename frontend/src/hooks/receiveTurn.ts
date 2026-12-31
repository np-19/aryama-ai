import { isAbortError, normalizeError } from '../lib/errors';
import { streamChatResponse, type StreamChatResponseOptions } from '../lib/stream';
import type { ChatSseEvent } from '../types/api';
import type { TurnErrorDetails } from './chatTurnTypes';

interface StreamHandlers {
  active: () => boolean;
  event: (event: ChatSseEvent) => void;
  error: (message: string, details: TurnErrorDetails) => void;
}

// Keep wire-level completion and transport errors separate from UI recovery.
export async function receiveTurn(
  request: Omit<StreamChatResponseOptions, 'onEvent'>,
  handlers: StreamHandlers
) {
  let model = request.model ?? null;
  let done: ChatSseEvent | undefined;
  let completed = false;
  try {
    const result = await streamChatResponse({
      ...request,
      onEvent(event) {
        if (!handlers.active()) return;
        switch (event.type) {
          case 'init':
          case 'done':
            if (typeof event.model === 'string' && event.model) model = event.model;
            if (event.type === 'done') {
              done = event;
              if (event.usage) handlers.event({ type: 'usage', usage: event.usage });
            }
            break;
          case 'error':
            handlers.error(event.message || 'The agent encountered an error.', {
              retryable: event.retryable ?? true, requestId: event.request_id || null
            });
            break;
          default:
            handlers.event(event);
        }
      }
    });
    completed = result.completed;
    if (!completed && !done && !result.error && !request.signal?.aborted && handlers.active()) {
      handlers.error('The connection was interrupted before the response completed.', {
        retryable: true, requestId: null
      });
    }
  } catch (error) {
    if (!isAbortError(error) && handlers.active()) {
      const { message, retryable, requestId } = normalizeError(error, 'The request failed.');
      handlers.error(message, { retryable, requestId });
    }
  }
  return {
    completed: completed || Boolean(done),
    effectiveModel: model,
    resolvedModelMsgId: done?.message_id || null,
    generatedTitle: done?.title || null,
    duration: typeof done?.duration_ms === 'number' ? done.duration_ms : null,
    stopReason: done?.stop_reason || null
  };
}
