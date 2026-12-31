import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ChatSseEvent } from '../types/api';
import type { MemoryUsedLike } from '../lib/inspector';
import { useChatStore } from '../store/useChatStore';

export function applyStreamEvent(event: ChatSseEvent, queryClient: QueryClient, targetSpaceId: string | null) {
  const store = useChatStore.getState();
  if (event.type === 'memory_context') {
    store.setCurrentMemoriesUsed((event.memories as MemoryUsedLike[] | undefined) || []);
  } else if (event.type === 'memory_updated') {
    const eventResult = event.result as { status?: string; error?: string } | undefined;
    const isRemoved =
      event.tool === 'forget_fact' ||
      (eventResult?.status ? ['ERASED', 'DEACTIVATED'].includes(eventResult.status) : false);
    if (eventResult?.status === 'PENDING') toast.info('Checking memory before saving.');
    else if (eventResult?.error) toast.error(eventResult.error);
    else if (isRemoved) toast.success('Memory removed.');
    else if (eventResult?.status === 'SAVED') toast.success('Memory updated.');
    void queryClient.invalidateQueries({ queryKey: ['memories'] });
  } else if (event.type === 'space_progress_updated') {
    const eventSpaceId = typeof event.space_id === 'string' && event.space_id ? event.space_id : targetSpaceId;
    const eventResult = event.result as { count?: number } | undefined;
    if (eventResult?.count && eventResult.count > 0) {
      toast.success('Space progress updated.');
    }
    if (eventSpaceId) {
      void queryClient.invalidateQueries({ queryKey: ['space-progress', eventSpaceId] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory', eventSpaceId] });
    }
  } else if (event.type === 'tool_start') {
    store.addToolStart({
      tool: String(event.tool || ''),
      args: (event.args as Record<string, unknown> | undefined) || {}
    });
  } else if (event.type === 'ui_stream' && typeof event.code === 'string' && event.code) {
    store.updateStreamingUI({
      id: String(event.id || ''),
      tier: typeof event.tier === 'string' ? event.tier : 'svg',
      title: typeof event.title === 'string' ? event.title : 'Visual diagram',
      code: event.code
    });
  } else if (event.type === 'tool_end') {
    store.addToolEnd({
      tool: String(event.tool || ''),
      args:
        event.args && typeof event.args === 'object' && !Array.isArray(event.args)
          ? (event.args as Record<string, unknown>)
          : undefined,
      engine: typeof event.engine === 'string' ? event.engine : null,
      result: event.result,
      duration_ms: typeof event.duration_ms === 'number' ? event.duration_ms : null,
      error: event.error
    });
    if (event.tool === 'remember_fact' || event.tool === 'forget_fact') {
      void queryClient.invalidateQueries({ queryKey: ['memories'] });
    } else if (event.tool === 'update_space_progress') {
      void queryClient.invalidateQueries({ queryKey: ['space-progress'] });
      void queryClient.invalidateQueries({ queryKey: ['space-memory'] });
    }
  } else if (event.type === 'token') {
    store.appendToken(event.text || '');
  } else if (event.type === 'reasoning') {
    store.appendReasoning(event.text || '');
  } else if (event.type === 'replace_text') {
    store.replaceStreamingContent(event.text || '');
  } else if (
    event.type === 'artifact' &&
    event.artifact_type === 'image' &&
    typeof event.url === 'string' &&
    event.url
  ) {
    store.addImage(event.url);
  } else if (event.type === 'usage' && event.usage) {
    store.setCurrentUsage(event.usage);
  }
}
