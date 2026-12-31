import type { TurnSnapshot } from '../store/useChatStore';
import type { NormalizedHistoryMessage } from '../lib/messages';
import type { ChatTurnOptions } from './chatTurnTypes';

type TurnOutcome =
  | { kind: 'completed' }
  | { kind: 'restore'; messages: NormalizedHistoryMessage[]; saveFailed: boolean }
  | { kind: 'stopped' }
  | { kind: 'cancelled' }
  | { kind: 'failed' }
  | { kind: 'unanswered' };

interface FinalState {
  snapshot: TurnSnapshot;
  options: ChatTurnOptions;
  completed: boolean;
  aborted: boolean;
  messageId: string | null;
}

export function resolveTurnOutcome({ snapshot, options, completed, aborted, messageId }: FinalState): TurnOutcome {
  const { earlier, skipSaveUserMessage } = options;
  const replacingReply = skipSaveUserMessage && earlier?.length;
  const hasText = Boolean(snapshot.content.trim());
  const hasContent = hasText || snapshot.images.length > 0 || (!replacingReply && snapshot.tools.length > 0);

  if (completed && hasContent && (!replacingReply || messageId)) return { kind: 'completed' };
  // A regeneration only supersedes the saved reply after persistence succeeds.
  if (earlier && (!hasContent || (replacingReply && !aborted))) {
    return { kind: 'restore', messages: earlier, saveFailed: completed && hasContent };
  }
  if (aborted) return { kind: hasText || skipSaveUserMessage ? 'stopped' : 'cancelled' };
  return { kind: skipSaveUserMessage ? 'unanswered' : 'failed' };
}
