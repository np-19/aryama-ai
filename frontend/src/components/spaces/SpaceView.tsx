import { useState } from 'react';
import { useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router';
import { Pencil } from 'lucide-react';
import { Button } from '../ui/Button';
import { SPACE_SECTIONS } from '../../lib/spaceSections';
import { SpaceIcon } from './SpaceIcon';
import { SpaceTabs } from './SpaceTabs';
import { SpaceChatSearch } from './SpaceChatSearch';
import { LoadingState } from '../ui/LoadingState';
import { ChatLandingStart, type ChatTurnState } from '../chat/ChatLandingStart';
import { Workbench, WorkbenchHeader } from '../layout/Workbench';
import { useSpaceDetail } from '../../hooks/useSpaces';
import { SpaceManagementDialogs, type SpaceDialogMode } from './SpaceManagementDialogs';
import { SpaceProgress } from './SpaceProgress';
import { SpaceSources } from './SpaceSources';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import type { ChatSession, Space, SpaceDocument, SpaceSource } from '../../types/api';
import './space-study.css';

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
      <Workbench className="study-directory">
        <LoadingState variant="list">Loading Space…</LoadingState>
      </Workbench>
    );
  }

  if (!space) {
    const errorStatus = (spaceQuery.error as { status?: number } | null)?.status;
    return (
      <Workbench className="study-directory">
          <WorkbenchHeader title="Space unavailable" />
          <div className="study-directory-state">
            <p>Could not load this Space.</p>
            <div className="study-collection-actions">
              <Button variant="outline" onClick={() => navigate('/spaces')}>Back to Spaces</Button>
              {spaceQuery.isError && errorStatus !== 404 && (
                <Button variant="primary" onClick={() => spaceQuery.refetch()}>Retry</Button>
              )}
            </div>
          </div>
      </Workbench>
    );
  }

  const resolvedSpaceId = spaceId ?? space.id;
  return (
    <Workbench className="study-directory motion-content">
      <WorkbenchHeader
        title={space.name}
        hideTitle
        description={space.description}
        icon={<SpaceIcon name={space.icon} />}
        actions={
              <Button variant="outline" aria-haspopup="dialog" onClick={() => changeSpaceMode('edit')}>
                <Pencil aria-hidden="true" /> Edit Space
              </Button>
        }
      >
        <SpaceTabs value={section} onChange={selectSection} />
      </WorkbenchHeader>

            <div
              id="space-section-panel"
              role="tabpanel"
              aria-labelledby={`space-section-${section}`}
              tabIndex={0}
              className="study-project-panel"
            >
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
                  <div className="study-directory-state">
                    <h2 className="study-row-title">No chats yet</h2>
                    <p>Start a new chat to begin.</p>
                  </div>
                )
              )}
              <SpaceSources space={space} files={files} sources={sources} hidden={section !== 'sources'} />
              <SpaceProgress space={space} hidden={section !== 'progress'} />
            </div>
      <SpaceManagementDialogs
        space={space}
        detail={space}
        activeSpaceId={resolvedSpaceId}
        mode={spaceMode || (legacyInstructions ? 'edit' : null)}
        onModeChange={changeSpaceMode}
        initialTab={legacyInstructions ? 'instructions' : 'general'}
      />
    </Workbench>
  );
};
