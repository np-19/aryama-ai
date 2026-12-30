import { useState } from 'react';
import { useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router';
import { Pencil } from 'lucide-react';
import { Button } from '../ui/Button';
import { SPACE_SECTIONS } from '../../lib/spaceSections';
import { SpaceIcon } from './SpaceIcon';
import { SpaceTabs } from './SpaceTabs';
import { SpaceChatSearch } from './SpaceChatSearch';
import { Skeleton } from '../ui/Skeleton';
import { ChatLandingStart, type ChatTurnState } from '../chat/ChatLandingStart';
import { useSpaceDetail } from '../../hooks/useSpaces';
import { SpaceManagementDialogs, type SpaceDialogMode } from './SpaceManagementDialogs';
import { SpaceProgress } from './SpaceProgress';
import { SpaceSources } from './SpaceSources';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import type { ChatSession, Space, SpaceDocument, SpaceSource } from '../../types/api';

interface SpaceDetailResponse {
  space: Space;
  files?: Array<SpaceDocument & { total_pages?: number }>;
  sources?: SpaceSource[];
  sessions?: ChatSession[];
  sessions_has_more?: boolean;
}

interface WorkspaceOutletContext {
  chatTurn: ChatTurnState;
}

export const SpaceView = () => {
  const { spaceId } = useParams<{ spaceId: string }>();
  const navigate = useNavigate();
  const { chatTurn } = useOutletContext<WorkspaceOutletContext>();
  const spaceQuery = useSpaceDetail(spaceId);

  const [searchParams, setSearchParams] = useSearchParams();
  const [spaceMode, setSpaceMode] = useState<SpaceDialogMode>(null);
  const pendingDeletes = usePendingDeletes((state) => state.ids);

  const data = spaceQuery.data as SpaceDetailResponse | undefined;
  const space = data?.space;
  const files = data?.files || [];
  const sources = data?.sources;
  const sessions = (data?.sessions || []).filter((chat) => !pendingDeletes.has(chat.id));
  const latestChat = sessions[0];
  const rawTab = searchParams.get('tab');
  const requestedSection = rawTab === 'files' ? 'sources' : rawTab;
  const section = SPACE_SECTIONS.some(({ id }) => id === requestedSection) ? requestedSection! : 'start';

  const selectSection = (next: string) => {
    if (next === section) return;
    setSearchParams((prev) => {
      const params = new URLSearchParams(prev);
      if (next === 'start') params.delete('tab');
      else params.set('tab', next);
      return params;
    }, { preventScrollReset: true });
  };
  const showChats = () => {
    selectSection('chats');
    document.getElementById('space-section-chats')?.focus();
  };

  const legacyInstructions = requestedSection === 'instructions';
  const changeSpaceMode = (mode: SpaceDialogMode) => {
    setSpaceMode(mode);
    if (legacyInstructions && mode !== 'edit') {
      setSearchParams((prev) => {
        const params = new URLSearchParams(prev);
        params.delete('tab');
        return params;
      }, { replace: true, preventScrollReset: true });
    }
  };

  if (spaceQuery.isLoading) {
    return (
      <div className="workspace-page flex-1 space-y-6">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-44 w-full" />
      </div>
    );
  }

  if (!space) {
    const errorStatus = (spaceQuery.error as { status?: number } | null)?.status;
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <div className="workspace-card w-full max-w-md p-6">
          <h1 className="text-title font-semibold">Space unavailable</h1>
          <p className="mt-1 text-body text-muted">Could not load this Space.</p>
          {spaceQuery.isError && errorStatus !== 404 && (
            <Button variant="outline" size="sm" className="mr-2 mt-4" onClick={() => spaceQuery.refetch()}>
              Retry
            </Button>
          )}
          <Button variant="primary" size="sm" className="mt-4" onClick={() => navigate('/')}>
            Back to Spaces
          </Button>
        </div>
      </div>
    );
  }

  const resolvedSpaceId = spaceId ?? space.id;

  return (
    <div className="quick-chat-page">
      <div className="quick-chat-scroll">
        <div className="quick-chat-upper motion-content">
          <header className="quick-chat-head">
            <div className="space-project-heading w-full">
              <div className="flex min-w-0 items-start gap-2.5">
                <span className="space-row-icon shrink-0"><SpaceIcon name={space.icon} /></span>
                <div className="min-w-0">
                  <h1 className="workspace-title [overflow-wrap:anywhere]">{space.name}</h1>
                  {space.description && (
                    <p className="mt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere] text-body text-muted">{space.description}</p>
                  )}
                </div>
              </div>
              <Button
                className="space-project-edit"
                variant="outline"
                size="md"
                aria-haspopup="dialog"
                onClick={() => changeSpaceMode('edit')}
              >
                <Pencil aria-hidden="true" />
                Edit Space
              </Button>
            </div>
          </header>

          <SpaceTabs value={section} onChange={selectSection} />
          <div id="space-section-panel" role="tabpanel" aria-labelledby={`space-section-${section}`}
            tabIndex={0} className="chat-landing-panel">
            {section === 'start' && (
              <ChatLandingStart
                chatTurn={chatTurn}
                latestChat={latestChat}
                onShowChats={showChats}
                spaceId={resolvedSpaceId}
                spaceName={space.name}
                spaceModelId={space.default_model_id}
              />
            )}
            {section === 'chats' && (
              sessions.length > 0 ? (
                <SpaceChatSearch
                  spaceIcon={space.icon}
                  spaceId={resolvedSpaceId}
                  spaceName={space.name}
                  sessions={sessions}
                  hasMore={Boolean(data?.sessions_has_more)}
                />
              ) : (
                <p className="text-small text-muted">No chats yet. Start a new chat to begin.</p>
              )
            )}
            <SpaceSources space={space} files={files} sources={sources} hidden={section !== 'sources'} />
            <SpaceProgress space={space} hidden={section !== 'progress'} />
          </div>
        </div>
      </div>

      <SpaceManagementDialogs
        space={space}
        detail={space}
        activeSpaceId={resolvedSpaceId}
        mode={spaceMode || (legacyInstructions ? 'edit' : null)}
        onModeChange={changeSpaceMode}
        initialTab={legacyInstructions ? 'instructions' : 'general'}
      />
    </div>
  );
};
