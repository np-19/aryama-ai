import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ArrowRight, LogIn, MessageCircle, Plus } from 'lucide-react';
import { useSpaces } from '../../hooks/useSpaces';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { RECENT_SPACE_LIMIT, orderSpacesByActivity, type SpaceWithActivity } from '../../lib/recentSpaces';
import { formatRelative, pluralize } from '../../lib/format';
import { Button } from '../ui/Button';
import { SearchField } from '../ui/Field';
import { LoadingState } from '../ui/LoadingState';
import { Workbench, WorkbenchHeader } from '../layout/Workbench';
import { SpaceIcon } from './SpaceIcon';
import { CreateSpaceModal } from './CreateSpaceModal';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import type { ChatSession, Space } from '../../types/api';
import './space-study.css';

interface SpaceWithLatest extends Space, SpaceWithActivity {
  latest_chat?: ChatSession | null;
}

export const GuestSpaces = () => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const signInState = { from: pathname + search, forSpaces: true };

  return (
    <Workbench className="study-directory study-directory--guest motion-content">
        <WorkbenchHeader title="Spaces" hideTitle description="Keep each project’s chats, files, and instructions together." />
        <section className="study-guest-entry" aria-labelledby="guest-spaces-title">
          <span className="study-directory-glyph"><SpaceIcon /></span>
          <div>
            <h2 id="guest-spaces-title">Open your Spaces</h2>
            <p>Sign in to open an existing Space or create one for your next project.</p>
          </div>
          <div className="study-collection-actions">
            <Button variant="primary" onClick={() => navigate('/login', { state: signInState })}>
              <LogIn aria-hidden="true" /> Sign in to Spaces
            </Button>
            <Button variant="quiet" onClick={() => navigate(QUICK_CHAT_PATH)}>
              Try Quick Chat instead <ArrowRight aria-hidden="true" />
            </Button>
          </div>
        </section>
    </Workbench>
  );
};

interface SpaceRowProps {
  space: SpaceWithLatest;
}

const SpaceCard = ({ space }: SpaceRowProps) => {
  const latest = space.latest_chat;
  const activity = space.activity_at || latest?.updated_at || space.updated_at;

  return (
    <li className="study-space-card">
      <Link to={`/s/${space.id}`} className="study-space-card-link">
        <div className="study-space-card-head">
          <span className="study-space-card-glyph"><SpaceIcon name={space.icon} /></span>
          {activity && (
            <time className="study-space-card-time" dateTime={activity}>
              {formatRelative(activity)}
            </time>
          )}
        </div>
        <h3 className="study-space-card-title">{space.name}</h3>
        {space.description && (
          <p className="study-space-card-description" title={space.description}>
            {space.description}
          </p>
        )}
      </Link>
      <div className="study-space-card-footer">
        {latest ? (
          <Link
            to={`/c/${latest.id}`}
            state={{ spaceId: space.id, spaceName: space.name, spaceIcon: space.icon }}
            className="study-directory-link"
            aria-label={`Resume ${latest.title || 'Untitled chat'} in ${space.name}`}
          >
            <MessageCircle aria-hidden="true" />
            <span title={latest.title}>{latest.title || 'Untitled chat'}</span>
          </Link>
        ) : (
          <span className="study-space-card-empty">No chats yet</span>
        )}
      </div>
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
    <Workbench className="study-directory motion-content">
        <WorkbenchHeader title="Spaces" hideTitle description="Keep each project’s chats, files, and instructions together." />

        <section aria-labelledby="space-list-title">
          <div className="study-directory-toolbar">
            <div className="study-directory-toolbar-label">
              <h2 id="space-list-title">{term ? 'Search results' : showAll ? 'All Spaces' : 'Recent Spaces'}</h2>
              {!spaces.isPending && allSpaces.length > 0 && (
                <p role="status">
                  {term ? pluralize(matches.length, 'match', 'matches') : pluralize(allSpaces.length, 'Space')}
                </p>
              )}
            </div>
            <div className="study-directory-tools">
              {allSpaces.length > 0 && (
                <SearchField
                  aria-label="Filter Spaces"
                  placeholder="Find a Space"
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
              )}
              <Button className="study-action" variant="primary" onClick={() => setCreateOpen(true)}>
                <Plus aria-hidden="true" /> New Space
              </Button>
            </div>
          </div>

          {spaces.isPending ? (
            <LoadingState variant="cards">Loading Spaces…</LoadingState>
          ) : spaces.isError && !spaces.data ? (
            <div className="study-directory-state" role="alert">
              <p>Could not load your Spaces.</p>
              <Button variant="outline" onClick={() => spaces.refetch()}>Retry</Button>
            </div>
          ) : allSpaces.length === 0 ? (
            <div className="study-directory-state">
              <h3>Create your first Space</h3>
              <p>Give your project a name. You can add files and instructions as you go.</p>
            </div>
          ) : visibleSpaces.length > 0 ? (
            <>
              <ul className="study-space-grid" aria-labelledby="space-list-title">
                {visibleSpaces.map((space) => <SpaceCard key={space.id} space={space} />)}
              </ul>
              {!term && allSpaces.length > RECENT_SPACE_LIMIT && (
                <div className="study-directory-footer study-space-grid-footer">
                  <span>{visibleSpaces.length} of {allSpaces.length} Spaces</span>
                  <Button variant="outline" size="sm" onClick={() => setShowAll(!showAll)}>
                    {showAll ? 'Show recent Spaces' : `View all ${allSpaces.length} Spaces`}
                  </Button>
                </div>
              )}
            </>
          ) : (
            <div className="study-directory-state">
              <h3>No matching Spaces</h3>
              <p>Try a different name or clear the filter.</p>
              <Button variant="outline" onClick={() => setFilter('')}>Clear filter</Button>
            </div>
          )}
        </section>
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
