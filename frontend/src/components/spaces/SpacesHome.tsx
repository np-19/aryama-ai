import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ArrowRight, ArrowUpRight, LogIn, MessageCircle, Plus } from 'lucide-react';
import { useSpaces } from '../../hooks/useSpaces';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { RECENT_SPACE_LIMIT, orderSpacesByActivity, type SpaceWithActivity } from '../../lib/recentSpaces';
import { formatRelative, pluralize } from '../../lib/format';
import { Button } from '../ui/Button';
import { SearchField } from '../ui/Field';
import { Skeleton } from '../ui/Skeleton';
import { SpaceIcon } from './SpaceIcon';
import { CreateSpaceModal } from './CreateSpaceModal';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import type { ChatSession, Space } from '../../types/api';

interface SpaceWithLatest extends Space, SpaceWithActivity {
  latest_chat?: ChatSession | null;
}

export const GuestSpaces = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const signInState = { from: pathname + search, forSpaces: true };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="workspace-page spaces-home motion-content guest-spaces-home">
        <header className="spaces-directory-header">
          <h1 className="workspace-title">Spaces</h1>
          <p>Keep each project’s chats, files, and instructions together.</p>
        </header>
        <section className="workspace-card guest-spaces-panel p-5 sm:p-6" aria-labelledby="guest-spaces-title">
          <div className="flex min-w-0 items-start gap-3">
            <span className="space-row-icon shrink-0"><SpaceIcon /></span>
            <div>
              <h2 id="guest-spaces-title" className="text-title font-semibold">Open your Spaces</h2>
              <p className="mt-1 text-small leading-6 text-muted">
                Sign in to open an existing Space or create one for your next project.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" size="lg" onClick={() => navigate('/login', { state: signInState })}>
              <LogIn aria-hidden="true" /> Sign in to Spaces
            </Button>
            <Button variant="ghost" size="lg" onClick={() => navigate(QUICK_CHAT_PATH)}>
              Back to Quick Chat
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
};

interface SpaceRowProps {
  space: SpaceWithLatest;
}

const SpaceRow = ({ space }: SpaceRowProps) => {
  const latest = space.latest_chat;

  return (
    <li className="space-card">
      <Link to={`/s/${space.id}`} className="space-card-link">
        <span className="space-row-icon"><SpaceIcon name={space.icon} /></span>
        <div className="min-w-0">
          <h3 className="min-w-0 line-clamp-2 break-words" title={space.name}>{space.name}</h3>
          {space.description && (
            <p className="line-clamp-2 break-words text-small text-muted">{space.description}</p>
          )}
        </div>
        <ArrowRight aria-hidden="true" className="space-open-arrow" />
      </Link>
      {latest ? (
        <Link
          to={`/c/${latest.id}`}
          state={{ spaceId: space.id, spaceName: space.name, spaceIcon: space.icon }}
          className="space-card-footer"
          aria-label={`Resume ${latest.title || 'Untitled chat'} in ${space.name}`}
        >
          <MessageCircle aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 line-clamp-2 break-words" title={latest.title}>{latest.title || 'Untitled chat'}</span>
          <span className="space-card-time shrink-0 text-caption tabular-nums text-muted">{formatRelative(latest.updated_at || latest.created_at)}</span>
          <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
        </Link>
      ) : (
        <p className="space-card-footer space-card-empty">No chats yet</p>
      )}
    </li>
  );
};

export const SpacesHome = () => {
  const [createOpen, setCreateOpen] = useState(false);
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const navigate = useNavigate();
  const spaces = useSpaces();
  const pendingDeletes = usePendingDeletes((state) => state.ids);
  const allSpaces = orderSpacesByActivity(
    (spaces.data as SpaceWithLatest[] | undefined) || [],
    pendingDeletes
  );
  const term = filter.trim().toLowerCase();
  const matches = allSpaces.filter((space) =>
    space.name.toLowerCase().includes(term) || space.description?.toLowerCase().includes(term)
  );
  const visibleSpaces = term || showAll ? matches : matches.slice(0, RECENT_SPACE_LIMIT);

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="workspace-page spaces-home motion-content">
        <div className="spaces-directory">
          <header className="spaces-directory-header">
            <h1 className="workspace-title">Spaces</h1>
            <p>Keep each project’s chats, files, and instructions together.</p>
            <Button variant="primary" size="lg" onClick={() => setCreateOpen(true)}>
              <Plus aria-hidden="true" /> New Space
            </Button>
          </header>

          <section className="spaces-directory-content" aria-labelledby="space-list-title">
            <div className="spaces-directory-toolbar">
              <h2 id="space-list-title" className="text-title font-semibold">
                {term ? 'Search results' : showAll ? 'All Spaces' : 'Recent Spaces'}
              </h2>
              {allSpaces.length > 0 && (
                <SearchField
                  aria-label="Filter Spaces"
                  placeholder="Find a Space"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                  className="spaces-directory-search"
                />
              )}
            </div>

            {spaces.isPending ? (
              <div className="spaces-directory-loading" role="status" aria-label="Loading Spaces">
                {[1, 2, 3].map((item) => <Skeleton key={item} className="h-20" />)}
              </div>
            ) : spaces.isError && !spaces.data ? (
              <div className="workspace-empty spaces-directory-empty" role="alert">
                <p className="text-small text-muted">Could not load your Spaces.</p>
                <Button variant="outline" className="mt-3" onClick={() => spaces.refetch()}>Retry</Button>
              </div>
            ) : allSpaces.length === 0 ? (
              <div className="workspace-empty spaces-directory-empty">
                <span className="space-row-icon"><SpaceIcon /></span>
                <h3 className="mt-3 text-title font-semibold">Create your first Space</h3>
                <p className="mt-1 max-w-md text-small text-muted">Give your project a name. You can add files and instructions as you go.</p>
              </div>
            ) : (
              <>
                {term && (
                  <p className="spaces-directory-results text-small text-muted" role="status">
                    {pluralize(matches.length, 'match', 'matches')}
                  </p>
                )}
                {visibleSpaces.length > 0 ? (
                  <ul className="space-index-list" aria-labelledby="space-list-title">
                    {visibleSpaces.map((space) => <SpaceRow key={space.id} space={space} />)}
                  </ul>
                ) : (
                  <div className="workspace-empty spaces-directory-empty">
                    <h3 className="text-title font-semibold">No matching Spaces</h3>
                    <Button variant="outline" className="mt-3" onClick={() => setFilter('')}>Clear filter</Button>
                  </div>
                )}
                {!term && allSpaces.length > RECENT_SPACE_LIMIT && (
                  <Button variant="outline" className="spaces-directory-more" onClick={() => setShowAll(!showAll)}>
                    {showAll ? 'Show recent Spaces' : `View all ${allSpaces.length} Spaces`}
                  </Button>
                )}
              </>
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
    </div>
  );
};
