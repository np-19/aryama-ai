import { useMemo } from 'react';
import {
  buildInspectorHistory,
  buildInspectorTimeline,
  type BuildInspectorTimelineInput,
  type InspectorTimeline
} from '../lib/inspector';

const EMPTY: never[] = [];

/**
 * One memoized derivation of the inspector timeline shared by the top bar,
 * the inspector drawer, and the activity panel.
 */
export const useInspectorTimeline = ({
  messages = EMPTY,
  isStreaming = false,
  activePrompt = '',
  streamingContent = '',
  currentTools = EMPTY,
  currentImages = EMPTY,
  currentMemoriesUsed = EMPTY,
  currentUsage = null,
  activeAttachments = EMPTY,
  attachments = EMPTY,
  activeAttachment = null,
  imageAttachment = null,
  selectedModel = null,
  activeContextWindow = 1048576
}: BuildInspectorTimelineInput = {}): InspectorTimeline => {
  const history = useMemo(() => buildInspectorHistory(messages, activeContextWindow), [messages, activeContextWindow]);

  return useMemo(
    () =>
      buildInspectorTimeline({
        isStreaming,
        activePrompt,
        streamingContent,
        currentTools,
        currentImages,
        currentMemoriesUsed,
        currentUsage,
        activeAttachments,
        attachments,
        activeAttachment,
        imageAttachment,
        selectedModel,
        activeContextWindow
      }, history),
    [
      history,
      isStreaming,
      activePrompt,
      streamingContent,
      currentTools,
      currentImages,
      currentMemoriesUsed,
      currentUsage,
      activeAttachments,
      attachments,
      activeAttachment,
      imageAttachment,
      selectedModel,
      activeContextWindow
    ]
  );
};
