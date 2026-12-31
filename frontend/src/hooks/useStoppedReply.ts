import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { NormalizedHistoryMessage } from '../lib/messages';

// A stream can close before the server commits the partial reply. Keep the
// provisional message visible through stale reads, but never block history forever.
const delays = [500, 1000, 2000, 4000];

interface PendingReply { promptId: string; timer?: ReturnType<typeof setTimeout> }

export function useStoppedReply() {
  const client = useQueryClient();
  const pending = useRef<PendingReply | null>(null);

  const cancel = useCallback(() => {
    clearTimeout(pending.current?.timer);
    pending.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const reconcile = useCallback((sessionId: string | null, promptId: string) => {
    cancel();
    if (!sessionId) return;
    const entry: PendingReply = { promptId };
    pending.current = entry;
    const schedule = (attempt: number) => {
      entry.timer = setTimeout(() => {
        if (pending.current !== entry) return;
        // The final read accepts authoritative history even if the save failed.
        if (attempt === delays.length - 1) cancel();
        void client.invalidateQueries(
          { queryKey: ['session', sessionId], exact: true },
          { cancelRefetch: false }
        );
        if (pending.current === entry) schedule(attempt + 1);
      }, delays[attempt]);
    };
    schedule(0);
  }, [cancel, client]);

  const accepts = useCallback((messages: NormalizedHistoryMessage[]) => {
    const entry = pending.current;
    if (!entry) return true;
    const index = messages.findIndex(message => message.id === entry.promptId);
    if (index < 0 || messages[index + 1]?.stopReason !== 'stopped') return false;
    cancel();
    return true;
  }, [cancel]);

  return { cancel, reconcile, accepts };
}
