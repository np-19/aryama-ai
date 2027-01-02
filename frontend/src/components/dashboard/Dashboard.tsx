import { useMemo, useState } from 'react';
import { Link, useNavigate, useOutletContext } from 'react-router';
import { ArrowRight, ChevronRight, FileText, MessageSquare, Plus } from 'lucide-react';
import { useSessionsPreview } from '../../hooks/useSessions';
import { useUserFiles } from '../../hooks/useFiles';
import { useMemories } from '../../hooks/useMemories';
import { useSpaceDetail, type SpaceListItem } from '../../hooks/useSpaces';
import { useUIStore } from '../../store/useUIStore';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { orderSpacesByActivity } from '../../lib/recentSpaces';
import { formatBytes, formatRelative, pluralize } from '../../lib/format';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { CreateSpaceModal } from '../spaces/CreateSpaceModal';
import { SpaceIcon } from '../spaces/SpaceIcon';
import { SpaceSourceList } from '../spaces/SpaceSourceList';
import { Button } from '../ui/Button';
import { ErrorState } from '../ui/ErrorState';
import { PlainButton } from '../ui/ListRow';
import { LoadingState } from '../ui/LoadingState';
import type { WorkspaceRoute } from '../layout/Sidebar';
import { Workbench, WorkbenchHeader } from '../layout/Workbench';
import type { UserFileItem } from '../../types/api';

const OVERVIEW_LIMIT = 4;
const FILE_ORIGINS: Record<UserFileItem['origin'], string> = {
  space_file: 'Space file',
  chat_document: 'Chat document',
  chat_image: 'Chat image',
  generated_output: 'Generated output'
};

const OverviewLoading = ({ label }: { label: string }) => (
  <LoadingState>Loading {label}…</LoadingState>
);

const SpacePreview = ({ space, pendingDeletes }: { space: SpaceListItem; pendingDeletes: Set<string> }) => {
  const detail = useSpaceDetail(space.id);
  const conversation = detail.data?.sessions?.find((chat) => !pendingDeletes.has(chat.id));
  const path = `/s/${space.id}`;
  const state = { spaceId: space.id, spaceName: space.name, spaceIcon: space.icon };

  return (
    <section className="overview-space-preview" id="overview-space-preview" aria-labelledby="overview-preview-heading">
      <h2 id="overview-preview-heading" aria-live="polite">{space.name}</h2>
      {space.description && <p className="overview-space-description">{space.description}</p>}
      {detail.isPending ? (
        <OverviewLoading label="Space preview" />
      ) : detail.isError && !detail.data ? (
        <ErrorState
          className="overview-empty"
          message="Could not load this Space preview."
          size="sm"
          onRetry={() => detail.refetch()}
        />
      ) : (
        <>
          <h3>Last conversation</h3>
          {conversation ? (
            <Link className="overview-line" to={`/c/${conversation.id}`} state={state}>
              <span>{conversation.title || 'Untitled chat'}</span>
              <time dateTime={conversation.updated_at}>{formatRelative(conversation.updated_at)}</time>
            </Link>
          ) : (
            <p>No conversations yet.</p>
          )}
          <h3>Recent sources</h3>
          <SpaceSourceList detail={detail.data} limit={2} />
        </>
      )}
      <div className="overview-preview-actions">
        {conversation && (
          <Link className="study-action" to={`/c/${conversation.id}`} state={state}>Resume conversation</Link>
        )}
        <Link className={conversation ? 'overview-link' : 'study-action'} to={path} state={state}>
          Open Space <ArrowRight aria-hidden="true" />
        </Link>
      </div>
    </section>
  );
};

export const Dashboard = () => {
  const route = useOutletContext<WorkspaceRoute>();
  const navigate = useNavigate();
  const openSettings = useUIStore((state) => state.openSettings);
  const pendingDeletes = usePendingDeletes((state) => state.ids);
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const spaces = useMemo(
    () => orderSpacesByActivity(route.spacesQuery.data || [], pendingDeletes).slice(0, OVERVIEW_LIMIT),
    [route.spacesQuery.data, pendingDeletes]
  );
  const selectedSpace = spaces.find((space) => space.id === selectedId) ?? spaces[0];
  const sessionsQuery = useSessionsPreview({ quickOnly: true, limit: 5 });
  const quickChats = (sessionsQuery.data?.items ?? []).filter((chat) => !chat.space_id && !pendingDeletes.has(chat.id)).slice(0, 3);
  const filesQuery = useUserFiles({ limit: 4, sort: 'newest' });
  const files = filesQuery.data?.items ?? [];
  const memoriesQuery = useMemories({ scope: 'all' });
  const memories = memoriesQuery.data?.slice(0, 3) ?? [];

  return (
    <Workbench className="motion-content">
      <div>
        <WorkbenchHeader title="Overview" description="Pick up a Space or ask a quick question." />

        <div className="overview-desk">
          <section className="overview-spaces" aria-labelledby="overview-spaces-heading">
            <div className="overview-section-head">
              <h2 id="overview-spaces-heading">Your Spaces</h2>
              <PlainButton className="overview-link" onClick={() => setCreateOpen(true)}>
                <Plus aria-hidden="true" /> New Space
              </PlainButton>
            </div>
            {route.spacesQuery.isPending ? (
              <OverviewLoading label="Spaces" />
            ) : route.spacesQuery.isError && !route.spacesQuery.data ? (
              <ErrorState
                className="overview-empty"
                message="Could not load your Spaces."
                size="sm"
                onRetry={() => route.spacesQuery.refetch()}
              />
            ) : spaces.length === 0 ? (
              <p className="overview-empty">Create a Space to keep a topic’s conversations, sources, and instructions together.</p>
            ) : (
              <>
                <div className="overview-space-columns overview-column-labels" aria-hidden="true">
                  <span>Space</span><span>Files</span><span>Sources</span>
                </div>
                <ul className="overview-space-list">
                  {spaces.map((space) => (
                    <li key={space.id}>
                      <PlainButton
                        className="overview-space-columns overview-space-choice"
                        aria-label={`${space.name}, ${pluralize(space.file_count ?? 0, 'file')}, ${pluralize(space.source_count ?? 0, 'source')}`}
                        aria-pressed={selectedSpace?.id === space.id}
                        aria-controls="overview-space-preview"
                        onClick={() => setSelectedId(space.id)}
                      >
                        <span className="overview-space-name"><SpaceIcon name={space.icon} /> <span>{space.name}</span></span>
                        <span>{space.file_count ?? 0}</span><span>{space.source_count ?? 0}</span>
                      </PlainButton>
                    </li>
                  ))}
                </ul>
                <Link className="overview-link overview-all-spaces" to="/spaces">All Spaces <ChevronRight aria-hidden="true" /></Link>
              </>
            )}
          </section>
          {selectedSpace && <SpacePreview space={selectedSpace} pendingDeletes={pendingDeletes} />}
        </div>

        <section className="overview-quick">
          <div className="overview-section-head">
            <h2>Recent Quick Chats</h2>
            <Link className="overview-link" to={`${QUICK_CHAT_PATH}?tab=chats`}>View all <ChevronRight aria-hidden="true" /></Link>
          </div>
          {sessionsQuery.isPending ? (
            <OverviewLoading label="Quick Chats" />
          ) : sessionsQuery.isError && !sessionsQuery.data ? (
            <ErrorState
              className="overview-empty"
              message="Could not load your Quick Chats."
              size="sm"
              onRetry={() => sessionsQuery.refetch()}
            />
          ) : quickChats.length ? (
            <ul>
              {quickChats.map((chat) => (
                <li key={chat.id}>
                  <Link className="overview-line" to={`/c/${chat.id}`} state={{ spaceId: null }}>
                    <MessageSquare aria-hidden="true" />
                    <span>{chat.title || 'Untitled chat'}</span>
                    <time dateTime={chat.updated_at}>{formatRelative(chat.updated_at)}</time>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="overview-empty">No saved Quick Chats yet. New conversations will appear here.</p>
          )}
        </section>

        <div className="overview-reference">
          <section>
            <div className="overview-section-head">
              <h2>Recent files</h2>
              <Link className="overview-link" to="/files">View files <ChevronRight aria-hidden="true" /></Link>
            </div>
            {filesQuery.isPending ? <OverviewLoading label="files" /> : files.length ? (
              <ul>{files.map((file) => (
                <li key={file.id}>
                  <Link to="/files" className="overview-line">
                    <FileText aria-hidden="true" />
                    <span>{file.filename}<span className="overview-file-origin">{file.space_name || FILE_ORIGINS[file.origin]}</span></span>
                    <small>{formatBytes(file.size_bytes)}</small>
                  </Link>
                </li>
              ))}</ul>
            ) : (
              <p className="overview-empty">{filesQuery.isError ? 'Could not load your files.' : 'Uploads and generated files will appear here.'}</p>
            )}
          </section>
          <section>
            <div className="overview-section-head">
              <h2>Memory</h2>
              <PlainButton className="overview-link" onClick={() => openSettings('memory')}>Manage <ChevronRight aria-hidden="true" /></PlainButton>
            </div>
            {memoriesQuery.isPending ? <OverviewLoading label="memory" /> : memories.length ? (
              <ul>{memories.map((memory) => (
                <li key={memory.id} className="overview-memory">
                  <p>{memory.fact}</p><small>{memory.space_name || 'Global'} · {memory.category}</small>
                </li>
              ))}</ul>
            ) : (
              <p className="overview-empty">{memoriesQuery.isError ? 'Could not load saved memory.' : 'Saved facts will appear here as you work.'}</p>
            )}
          </section>
        </div>
      </div>
      <CreateSpaceModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(space) => navigate(`/s/${space.id}`, {
          state: { spaceId: space.id, spaceName: space.name, spaceIcon: space.icon }
        })}
      />
    </Workbench>
  );
};

export default Dashboard;
