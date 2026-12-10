import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { AlertTriangle, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { ChatColumn } from '../layout/ChatColumn';
import { MessageList } from './MessageList';
import { EmptySession } from './EmptySession';
import { ChatComposer } from './ChatComposer';
import { useSessionDetail, useShowVersion } from '../../hooks/useSessions';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useSpaceDetail } from '../../hooks/useSpaces';
import { useChatTurn } from '../../hooks/useChatTurn';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { normalizeHistory, createId } from '../../lib/messages';
import { normalizeTurnUsage } from '../../lib/inspector';
import { IconButton } from '../ui/IconButton';

export const ChatView = () => {
  const { spaceId: routeSpaceId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();

  const { sessionId, authenticated, isPrivateRoute, enabled } = useActiveSession();
  const sessionQuery = useSessionDetail(sessionId, { enabled });
  const activeSpaceId =
    routeSpaceId ||
    sessionQuery.data?.session?.space_id ||
    location.state?.spaceId ||
    null;
  const spaceDetailQuery = useSpaceDetail(activeSpaceId);
  const activeSpace = spaceDetailQuery.data?.space || null;

  const setPrompt = useChatStore((state) => state.setPrompt);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const streamingContent = useChatStore((state) => state.streamingContent);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const currentUsage = useChatStore((state) => state.currentUsage);
  const selectedModel = useChatStore((state) => state.selectedModel);
  const isTemporaryChat = useChatStore((state) => state.isTemporaryChat);
  const temporaryPersonalized = useChatStore((state) => state.temporaryPersonalized);

  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);

  const {
    messages,
    setMessages,
    turnError,
    setTurnError,
    runTurn,
    handleSend,
    handleEditPrompt,
    handleRegenerate,
    handleRetry
  } = useChatTurn({ sessionId, activeSpaceId, authenticated });

  // Guest chats keep only the latest version.
  const { mutate: showVersion, isPending: switchingVersion } = useShowVersion();
  const handleShowVersion = useCallback(
    (messageId) => {
      if (!useChatStore.getState().isStreaming) showVersion({ sessionId, messageId });
    },
    [sessionId, showVersion]
  );


  const consumedLocationPromptRef = useRef(false);

  useEffect(() => {
    const state = location.state;
    if (!state?.initialPrompt || consumedLocationPromptRef.current) return undefined;

    let cancelled = false;
    // Defer past React StrictMode's synchronous mount/cleanup/remount cycle so the
    // unmount cleanup does not abort the newly started stream before remount.
    const timer = window.setTimeout(() => {
      if (cancelled || consumedLocationPromptRef.current) return;
      consumedLocationPromptRef.current = true;
      const { initialPrompt, initialAttachments, initialFile, initialIsImage } = state;
      navigate(location.pathname + location.search, {
        replace: true,
        state: { spaceId: state.spaceId || routeSpaceId, spaceName: state.spaceName }
      });
      const initAtts =
        Array.isArray(initialAttachments) && initialAttachments.length > 0
          ? initialAttachments
          : initialFile
            ? [
                {
                  file: initialFile,
                  name: initialFile.name,
                  size: initialFile.size,
                  isImage: Boolean(initialIsImage)
                }
              ]
            : [];
      const displayAtts = initAtts.map((att) => ({
        filename: att.name || att.file?.name || 'file',
        size: att.size ?? att.file?.size ?? null,
        is_image: Boolean(att.isImage ?? att.is_image ?? att.file?.type?.startsWith('image/')),
        url: att.url || null,
        previewFile: att.file || null
      }));
      // Trigger initial chat turn started from SpaceView
      const userMsgId = createId();
      setMessages([
        {
          id: userMsgId,
          role: 'user',
          content: initialPrompt,
          attachments: displayAtts,
          tools: [],
          images: [],
          createdAt: new Date().toISOString()
        }
      ]);
      const turnId = createId();
      void runTurn(
        initialPrompt,
        initAtts,
        turnId,
        userMsgId,
        state.spaceId || routeSpaceId
      );
    }, 0);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  useEffect(() => {
    if (!sessionQuery.data?.messages) return;
    if (useChatStore.getState().isStreaming) return;
    const normalized = normalizeHistory(sessionQuery.data.messages);
    if (normalized.length > 0) {
      setMessages(normalized);
      setTurnError(null);
    } else {
      setMessages((prev) => (prev.length === 0 ? [] : prev));
    }
  }, [sessionQuery.data, setMessages, setTurnError]);

  useEffect(() => {
    const pendingPrompt = sessionStorage.getItem('bench.pendingPrompt');
    if (!pendingPrompt) return;
    sessionStorage.removeItem('bench.pendingPrompt');
    setPrompt(pendingPrompt);
    requestComposerFocus();
  }, [setPrompt, requestComposerFocus]);

  const displayMessages = useMemo(() => {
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
        <div className="w-full max-w-md border border-line bg-panel p-6">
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
          <Button variant="ghost" className="mt-1 w-full" onClick={() => navigate('/')}>
            Start a new chat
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
          placeholder={
            activeSpace
              ? `Ask about ${activeSpace.name} or its files…`
              : undefined
          }
        />
      </div>
    );
  }

  if (sessionId && sessionQuery.isError) {
    const notFound = sessionQuery.error?.status === 404;
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md border border-line bg-panel p-6">
          <p className="label">{notFound ? 'Chat not found' : 'Connection error'}</p>
          <h2 className="mt-2 text-title font-semibold tracking-[-0.02em]">
            {notFound ? 'This chat is no longer available.' : 'Could not load the chat.'}
          </h2>
          <p className="mt-2 text-small leading-6 text-muted">
            {notFound
              ? 'It may have been removed, or the link is incorrect.'
              : sessionQuery.error?.message || 'Check the backend connection and retry.'}
          </p>
          <Button
            variant="primary"
            className="mt-5 w-full"
            onClick={() => (notFound ? navigate('/') : sessionQuery.refetch())}
          >
            {notFound ? 'Start a new chat' : 'Retry'}
          </Button>
        </div>
      </div>
    );
  }

  const empty = displayMessages.length === 0;
  const composerPlaceholder = activeSpace ? `Ask about ${activeSpace.name} or its files…` : undefined;

  // Empty temporary chat: heading and composer in the middle of the screen.
  if (empty && authenticated && isTemporaryChat) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-y-auto">
        <div className="flex flex-1 flex-col justify-center py-10 pb-[12vh]">
          <ChatColumn className="text-center">
            <h1 className="text-heading font-semibold tracking-[-0.02em] text-ink">
              Temporary chat{activeSpace ? ` in ${activeSpace.name}` : ''}
            </h1>
            <p className="mx-auto mt-2 max-w-lg text-body leading-6 text-muted">
              {temporaryPersonalized
                ? `This chat can use your saved memory${activeSpace ? ` and this Space's` : ''}, but not your earlier chats. It won't appear in your history unless you save it.`
                : `This chat won't use your memory${activeSpace ? `, only this Space's instructions` : ''}. It won't appear in your history unless you save it.`}
            </p>
          </ChatColumn>
          <div className="mt-6">
            <ChatComposer
              onSend={handleSend}
              isEmpty
              variant="centered"
              placeholder={composerPlaceholder}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {empty ? (
        <EmptySession
          onPickPrompt={(prompt) => {
            setPrompt(prompt);
            requestComposerFocus();
          }}
          space={activeSpace}
        />
      ) : (
        <MessageList
          messages={displayMessages}
          isStreaming={isStreaming}
          onEditPrompt={handleEditPrompt}
          onRegenerate={handleRegenerate}
          onShowVersion={authenticated ? handleShowVersion : null}
          versionsLocked={switchingVersion}
        />
      )}

      {turnError && (
        <div className="shrink-0 border-t border-line bg-raised py-2">
          <ChatColumn className="flex items-center gap-2.5">
            <AlertTriangle className="size-3.5 shrink-0 text-ink" />
            <p className="min-w-0 flex-1 text-small leading-5 text-ink-soft">{turnError}</p>
            <Button variant="outline" size="sm" onClick={handleRetry}>
              Retry
            </Button>
            <IconButton
              // Hides the notice only: a later send still replaces the unanswered message.
              onClick={() => setTurnError(null)}
              label="Dismiss error"
            >
              <X />
            </IconButton>
          </ChatColumn>
        </div>
      )}

      <ChatComposer
        onSend={handleSend}
        messages={displayMessages}
        isEmpty={empty}
        placeholder={composerPlaceholder}
      />
    </div>
  );
};
