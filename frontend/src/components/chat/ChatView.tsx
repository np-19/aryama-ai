import { useEffect, useMemo } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { ChatColumn } from '../layout/ChatColumn';
import { MessageList } from './MessageList';
import { ChatTurnError } from './ChatTurnError';
import { ChatComposer, type ComposerAttachment, type SendOptions } from './ChatComposer';
import type { ChatMessageItem } from './MessageItem';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { normalizeTurnUsage, type NormalizedTool } from '../../lib/inspector';
import { clearGuestSessionId, getGuestSessionId } from '../../lib/api';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { SEND_PROMPT_EVENT, type SendPromptEventDetail } from '../genui/bridge';
import type { ChatSession, Space, TurnUsage } from '../../types/api';

interface ChatViewOutletContext {
  sessionId?: string | null;
  authenticated: boolean;
  isPrivateRoute: boolean;
  sessionQuery: {
    isLoading: boolean;
    isError: boolean;
    error?: { status?: number } | null;
    data?: { session?: ChatSession } | null;
    refetch: () => void;
  };
  chatTurn: {
    messages: ChatMessageItem[];
    turnError: string | null;
    turnErrorDetails?: { requestId: string | null; retryable: boolean } | null;
    setTurnError: (error: string | null) => void;
    handleSend: (
      text: string,
      attachments?: ComposerAttachment[],
      options?: SendOptions
    ) => boolean | void;
    handleEditPrompt: (messageId: string, content: string) => void;
    handleRegenerate: () => void;
    handleRetry: () => void;
    handleShowVersion: (messageId: string) => void;
    switchingVersion: boolean;
  };
  spaceId?: string | null;
  space?: Space | null;
}

export const ChatView = () => {
  const navigate = useNavigate();
  const {
    sessionId,
    authenticated,
    isPrivateRoute,
    sessionQuery,
    chatTurn,
    spaceId,
    space
  } = useOutletContext<ChatViewOutletContext>();
  const composerPlaceholder = spaceId ? 'Ask about this Space…' : undefined;

  const setPrompt = useChatStore((state) => state.setPrompt);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const streamingContent = useChatStore((state) => state.streamingContent);
  const currentTools = useChatStore((state) => state.currentTools) as NormalizedTool[];
  const currentImages = useChatStore((state) => state.currentImages) as string[];
  const currentUsage = useChatStore((state) => state.currentUsage) as TurnUsage | null;
  const selectedModel = useChatStore((state) => state.selectedModel) as string | null;

  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);

  const {
    messages,
    turnError,
    turnErrorDetails,
    setTurnError,
    handleSend,
    handleEditPrompt,
    handleRegenerate,
    handleRetry,
    handleShowVersion,
    switchingVersion
  } = chatTurn;

  useEffect(() => {
    const pendingPrompt = sessionStorage.getItem('bench.pendingPrompt');
    if (!pendingPrompt) return;
    sessionStorage.removeItem('bench.pendingPrompt');
    setPrompt(pendingPrompt);
    requestComposerFocus();
  }, [setPrompt, requestComposerFocus]);

  useEffect(() => {
    const onGenUIPrompt = (event: Event) => {
      const detail = (event as CustomEvent<SendPromptEventDetail>).detail;
      if (detail?.prompt && !useChatStore.getState().isStreaming) {
        detail.accepted = handleSend(detail.prompt) !== false;
      }
    };
    window.addEventListener(SEND_PROMPT_EVENT, onGenUIPrompt);
    return () => window.removeEventListener(SEND_PROMPT_EVENT, onGenUIPrompt);
  }, [handleSend]);

  const displayMessages = useMemo<ChatMessageItem[]>(() => {
    if (
      !isStreaming &&
      !streamingContent &&
      currentTools.length === 0 &&
      currentImages.length === 0
    ) {
      return messages;
    }

    return [
      ...messages,
      {
        id: 'streaming-turn',
        role: 'model',
        content: streamingContent,
        tools: currentTools,
        images: currentImages,
        usage: currentUsage
          ? normalizeTurnUsage({ rawUsage: currentUsage, modelId: selectedModel, isLive: true })
          : null,
        createdAt: null,
        isStreaming,
        model: selectedModel
      }
    ];
  }, [
    messages,
    isStreaming,
    streamingContent,
    currentTools,
    currentImages,
    currentUsage,
    selectedModel
  ]);

  if (isPrivateRoute) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="workspace-card w-full max-w-md p-6">
          <p className="label">Private chat</p>
          <h2 className="mt-2 text-title font-semibold tracking-[-0.02em]">
            Sign in to open this chat.
          </h2>
          <p className="mt-2 text-small leading-6 text-muted">
            Chats, files and memory belong to your account. After you sign in, you'll
            come back to this chat if it's yours.
          </p>
          <Button
            variant="primary"
            className="mt-5 w-full"
            onClick={() => navigate('/login', { state: { from: `/c/${sessionId}` } })}
          >
            Sign in
          </Button>
          <Button variant="ghost" className="mt-1 w-full" onClick={() => navigate(QUICK_CHAT_PATH)}>
            Back to Quick Chat
          </Button>
        </div>
      </div>
    );
  }

  // A new chat navigates here mid-reply: keep showing its messages (and the same composer,
  // so its Stop button stays clickable) instead of swapping in the loading skeleton.
  if (sessionId && sessionQuery.isLoading && messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ChatColumn className="space-y-8 py-8">
            {[0, 1, 2].map((item) => (
              <div key={item} className="space-y-3">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ))}
          </ChatColumn>
        </div>
        <ChatComposer
          onSend={handleSend}
          spaceId={spaceId}
          spaceModelId={space?.default_model_id}
          placeholder={composerPlaceholder}
        />
      </div>
    );
  }

  if (sessionId && sessionQuery.isError) {
    const notFound = sessionQuery.error?.status === 404;
    const returnToSpace = authenticated && Boolean(spaceId);
    const recover = () => {
      if (!notFound) {
        sessionQuery.refetch();
        return;
      }
      if (!authenticated && getGuestSessionId() === sessionId) clearGuestSessionId();
      navigate(returnToSpace ? `/s/${spaceId}` : QUICK_CHAT_PATH, { replace: true });
    };
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="workspace-card w-full max-w-md p-6">
          <p className="label">{notFound ? 'Chat not found' : 'Connection error'}</p>
          <h2 className="mt-2 text-title font-semibold tracking-[-0.02em]">
            {notFound ? 'Chat unavailable' : 'Could not load the chat.'}
          </h2>
          <p className="mt-2 text-small leading-6 text-muted">
            {notFound && (authenticated
              ? 'This chat may have been removed, or the link may be incorrect.'
              : 'This guest chat may have expired. You can start another in Quick Chat.')}
            {!notFound && 'Check your connection and try again.'}
          </p>
          <Button
            variant="primary"
            className="mt-5 w-full"
            onClick={recover}
          >
            {!notFound ? 'Retry' : returnToSpace ? 'Back to Space' : 'Back to Quick Chat'}
          </Button>
        </div>
      </div>
    );
  }

  const empty = displayMessages.length === 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <MessageList
        messages={displayMessages}
        isStreaming={isStreaming}
        onEditPrompt={handleEditPrompt}
        onRegenerate={handleRegenerate}
        onShowVersion={authenticated ? handleShowVersion : null}
        versionsLocked={switchingVersion}
      />

      {turnError && (
        <div className="shrink-0 border-t border-line bg-raised py-2">
          <ChatColumn>
            <ChatTurnError
              message={turnError}
              requestId={turnErrorDetails?.requestId}
              retryable={turnErrorDetails?.retryable ?? true}
              onRetry={handleRetry}
              onDismiss={() => setTurnError(null)}
            />
          </ChatColumn>
        </div>
      )}

      {!authenticated && sessionId && (
        <ChatColumn className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 px-1 text-small text-muted">
          <p>Guest chats expire after 48 hours of inactivity.</p>
          <Link
            to="/login"
            state={{ claimSessionId: sessionId, from: `/c/${sessionId}` }}
            onClick={() => {
              try {
                sessionStorage.setItem('bench.claimSessionId', sessionId);
              } catch {
                // The sign-in route also receives the chat ID.
              }
            }}
            className="inline-flex min-h-9 items-center font-medium text-accent underline underline-offset-4"
          >
            Save this chat
          </Link>
        </ChatColumn>
      )}

      <div className="chat-air-composer-fade">
        {sessionQuery.data?.session?.temporary_until && (
          <p className="mb-1 text-center text-caption text-muted">
            Temporary chat · Memory off · Expires {new Date(sessionQuery.data.session.temporary_until).toLocaleString()}
          </p>
        )}
        <ChatComposer
          onSend={handleSend}
          spaceId={spaceId}
          spaceModelId={space?.default_model_id}
          messages={displayMessages}
          isEmpty={empty}
          placeholder={composerPlaceholder}
        />
      </div>
    </div>
  );
};
