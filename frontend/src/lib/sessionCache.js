/**
 * Write a completed turn into the TanStack Query cache immediately so the
 * transcript does not flash or get stomped by an in-flight refetch.
 */
export const writeTurnToCache = ({
  queryClient,
  sessionId,
  newMsg,
  text,
  attachmentMetas = [],
  userMsgId,
  snapshot = {},
  truncateFromMessageId = null,
  skipSaveUserMessage = false,
  title: generatedTitle = null
}) => {
  if (!queryClient || !sessionId) return;

  queryClient.setQueryData(['session', sessionId], (old) => {
    const prev = old?.messages || [];
    const title = generatedTitle || old?.session?.title || text.slice(0, 30) || 'Chat';
    const baseMsgs = truncateFromMessageId
      ? (() => {
          const cut = prev.findIndex((m) => m.id === truncateFromMessageId);
          return cut >= 0 ? prev.slice(0, cut) : prev;
        })()
      : prev;

    const modelEntry = {
      id: newMsg.id,
      role: 'model',
      content: newMsg.content,
      ...(newMsg.versions && { versions: newMsg.versions }),
      metadata: {
        tools: newMsg.tools,
        images: newMsg.images,
        model: newMsg.model,
        usage: snapshot.usage || null,
        memories_used: snapshot.memoriesUsed || [],
        interrupted: Boolean(newMsg.interrupted),
        stop_reason: newMsg.stopReason || null,
        ...(newMsg.reasoning
          ? {
              reasoning: newMsg.reasoning,
              ...(newMsg.reasoningDurationMs != null
                ? { reasoning_duration_ms: newMsg.reasoningDurationMs }
                : {})
            }
          : {})
      },
      created_at: newMsg.createdAt
    };

    const appendedMsgs = skipSaveUserMessage
      ? [...baseMsgs, modelEntry]
      : [
          ...baseMsgs,
          {
            id: userMsgId,
            role: 'user',
            content: text,
            metadata: {
              ...(attachmentMetas.length > 0
                ? { attachment: attachmentMetas[0], attachments: attachmentMetas }
                : {})
            },
            created_at: new Date().toISOString()
          },
          modelEntry
        ];

    return {
      session: old?.session
        ? { ...old.session, ...(generatedTitle ? { title: generatedTitle } : {}) }
        : { id: sessionId, title },
      messages: appendedMsgs
    };
  });
};
