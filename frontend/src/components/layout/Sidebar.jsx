import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AnimatePresence, motion as Motion } from 'framer-motion';
import {
  ChevronDown,
  ChevronRight,
  FolderOpen,
  FolderPlus,
  LogIn,
  Pencil,
  Plus,
  Search,
  Settings as SettingsIcon,
  Trash2,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { Brand } from '../ui/Brand';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { useSessions, useDeleteSession, useRenameSession } from '../../hooks/useSessions';
import { useSpaces } from '../../hooks/useSpaces';
import { useAuthStore } from '../../store/useAuthStore';
import { useUIStore } from '../../store/useUIStore';
import { useIsMobile } from '../../hooks/useIsMobile';
import { CreateSpaceModal } from '../spaces/CreateSpaceModal';
import { Kbd } from '../ui/Kbd';
import { cn } from '../../lib/cn';
import { formatRelative, groupSessions, initialsFor } from '../../lib/format';
import { shortcut } from '../../lib/keys';
import { deleteWithUndo, usePendingDeletes } from '../../lib/deleteWithUndo';
import { MOTION_TRANSITION, useMotionSafe } from '../../lib/motion';

const EMPTY_SESSIONS = [];
const EMPTY_SPACES = [];

// Row buttons: 28px on touch screens, 24px with a mouse.
const ROW_ICON_BUTTON =
  'flex size-7 shrink-0 items-center justify-center text-note transition-colors hover:bg-hover hover:text-ink md:size-6';

/** One chat in the sidebar, used both at the top level and inside a Space. */
const SessionRow = ({ session, active, renaming, renameDraft, onRenameDraft, onOpen, onStartRename, onCommitRename, onCancelRename, onDelete }) => {
  const title = session.title || 'Untitled chat';
  const time = formatRelative(session.updated_at || session.created_at);
  return (
    <div
      className={cn(
        'group flex items-center gap-1 border-l-2 py-0.5 pl-2 pr-0.5 transition-colors',
        active
          ? 'border-accent bg-accent-tint text-ink'
          : 'border-transparent text-muted hover:bg-hover hover:text-ink'
      )}
    >
      {renaming ? (
        <input
          type="text"
          autoFocus
          aria-label="Chat title"
          value={renameDraft}
          onChange={(e) => onRenameDraft(e.target.value)}
          onBlur={onCommitRename}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onCommitRename();
            } else if (e.key === 'Escape') {
              onCancelRename();
            }
          }}
          className="my-0.5 h-7 min-w-0 flex-1 border border-accent bg-raised px-2 text-small text-ink outline-none"
        />
      ) : (
        <>
          <button
            type="button"
            onClick={onOpen}
            onDoubleClick={onStartRename}
            title={time ? `${title} · ${time}` : title}
            aria-current={active ? 'page' : undefined}
            className="min-w-0 flex-1 truncate py-1 text-left text-small leading-5"
          >
            {title}
          </button>
          <div className="flex shrink-0 items-center opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
            <button
              type="button"
              onClick={onStartRename}
              title="Rename chat"
              aria-label={`Rename ${title}`}
              className={ROW_ICON_BUTTON}
            >
              <Pencil className="size-3" />
            </button>
            <button
              type="button"
              onClick={onDelete}
              title="Delete chat"
              aria-label={`Delete ${title}`}
              className={cn(ROW_ICON_BUTTON, 'hover:text-danger')}
            >
              <Trash2 className="size-3" />
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export const Sidebar = () => {
  const navigate = useNavigate();
  const { sessionId, spaceId: activeSpaceParam } = useParams();
  const isMobile = useIsMobile();
  const reducedMotion = useMotionSafe();
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [expandedSpaces, setExpandedSpaces] = useState({});
  const [renamingId, setRenamingId] = useState(null);
  const [renameDraft, setRenameDraft] = useState('');

  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const setUnsavedChatModalOpen = useUIStore((state) => state.setUnsavedChatModalOpen);
  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);
  const openSettings = useUIStore((state) => state.openSettings);
  const pendingDeletes = usePendingDeletes((state) => state.ids);

  const status = useAuthStore((state) => state.status);
  const user = useAuthStore((state) => state.user);
  const deleteSession = useDeleteSession();
  const renameSession = useRenameSession();

  const authenticated = status === 'authenticated';
  const sessionsQuery = useSessions();
  const spacesQuery = useSpaces();
  const sessions = sessionsQuery.data || EMPTY_SESSIONS;
  const spaces = spacesQuery.data || EMPTY_SPACES;
  const standaloneSessions = useMemo(
    () => sessions.filter((s) => !s.space_id && !pendingDeletes.has(s.id)),
    [sessions, pendingDeletes]
  );
  const groups = useMemo(() => groupSessions(standaloneSessions), [standaloneSessions]);

  const closeOnMobile = () => {
    if (isMobile) setSidebarOpen(false);
  };

  const commitRename = (target) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed || trimmed === (target.title || '').trim()) return;
    renameSession.mutate(
      { sessionId: target.id, title: trimmed },
      { onError: (err) => toast.error(err?.message || 'Could not rename the chat.') }
    );
  };

  const removeSession = (target) => {
    if (sessionId === target.id) navigate('/');
    deleteWithUndo({
      id: target.id,
      message: 'Chat deleted.',
      commit: () => deleteSession.mutateAsync(target.id),
      errorMessage: 'Could not delete the chat.'
    });
  };

  const rowProps = (session) => ({
    session,
    active: sessionId === session.id,
    renaming: renamingId === session.id,
    renameDraft,
    onRenameDraft: setRenameDraft,
    onOpen: () => {
      if (session.id !== sessionId) navigate(`/c/${session.id}`);
      closeOnMobile();
    },
    onStartRename: (e) => {
      e.stopPropagation();
      setRenamingId(session.id);
      setRenameDraft(session.title || '');
    },
    onCommitRename: () => commitRename(session),
    onCancelRename: () => setRenamingId(null),
    onDelete: (e) => {
      e.stopPropagation();
      removeSession(session);
    }
  });

  const startSession = () => {
    if (!authenticated && sessionId) {
      setUnsavedChatModalOpen(true);
      closeOnMobile();
      return;
    }
    navigate('/');
    requestComposerFocus();
    closeOnMobile();
  };

  const signIn = () => {
    if (sessionId) {
      try {
        sessionStorage.setItem('bench.claimSessionId', sessionId);
      } catch {
        /* ignore */
      }
    }
    navigate('/login', {
      state: { from: sessionId ? `/c/${sessionId}` : '/', claimSessionId: sessionId || null }
    });
    closeOnMobile();
  };

  return (
    <>
      <AnimatePresence>
        {sidebarOpen && (
          <Motion.div
            key="sidebar-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={MOTION_TRANSITION}
            className="fixed inset-0 z-40 bg-scrim md:hidden"
            aria-hidden="true"
            onClick={() => setSidebarOpen(false)}
          />
        )}
      </AnimatePresence>

      <AnimatePresence>
        {sidebarOpen && (
          <Motion.aside
            key="sidebar-panel"
            initial={isMobile ? (reducedMotion ? { opacity: 0 } : { x: '-100%' }) : false}
            animate={isMobile && !reducedMotion ? { x: 0 } : { opacity: 1 }}
            exit={isMobile ? (reducedMotion ? { opacity: 0 } : { x: '-100%' }) : { opacity: 0 }}
            transition={MOTION_TRANSITION}
            className="fixed inset-y-0 left-0 z-50 flex h-full w-[276px] shrink-0 flex-col border-r border-line bg-panel md:static md:z-auto"
          >
            <div className="flex h-10 shrink-0 items-center justify-between border-b border-line px-3">
              <Brand />
              <button
                type="button"
                className="flex size-7 items-center justify-center text-muted hover:bg-hover hover:text-ink md:hidden"
                onClick={() => setSidebarOpen(false)}
                aria-label="Close sidebar"
              >
                <X className="size-3.5" />
              </button>
            </div>

            <div className="shrink-0 space-y-1.5 border-b border-line p-2.5">
              <Button variant="primary" className="w-full justify-between" onClick={startSession}>
                <span className="flex items-center gap-2">
                  <Plus className="size-3.5" />
                  New chat
                </span>
                <Kbd tone="accent">{shortcut('mod', 'shift', 'O')}</Kbd>
              </Button>

              <Button
                variant="ghost"
                className="w-full justify-between"
                onClick={() => setCommandOpen(true)}
              >
                <span className="flex items-center gap-2">
                  <Search className="size-3.5" />
                  Search
                </span>
                <Kbd>{shortcut('mod', 'K')}</Kbd>
              </Button>
            </div>

            {/* One scroll area for Spaces and chats. */}
            <nav className="min-h-0 flex-1 overflow-y-auto" aria-label="Spaces and chats">
              {authenticated && (
                <div className="border-b border-line px-2 py-2.5">
                  <div className="flex items-center justify-between px-1.5 pb-1.5">
                    <span className="label">Spaces</span>
                    <button
                      type="button"
                      onClick={() => setCreateSpaceOpen(true)}
                      title="New Space"
                      aria-label="New Space"
                      className={ROW_ICON_BUTTON}
                    >
                      <FolderPlus className="size-3.5" />
                    </button>
                  </div>

                  {spaces.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => setCreateSpaceOpen(true)}
                      className="flex w-full items-center gap-2 border border-dashed border-line px-2.5 py-1.5 text-left text-small text-muted transition-colors hover:border-line-strong hover:text-ink"
                    >
                      <Plus className="size-3" />
                      Create a Space
                    </button>
                  ) : (
                    <div className="space-y-px">
                      {spaces.map((sp) => {
                        const spaceSessions = (sp.sessions || []).filter(
                          (s) => !pendingDeletes.has(s.id)
                        );
                        const isExpanded = Boolean(
                          expandedSpaces[sp.id] ??
                            (activeSpaceParam === sp.id || spaceSessions.some((s) => s.id === sessionId))
                        );
                        const isActiveSpace = activeSpaceParam === sp.id;
                        return (
                          <div key={sp.id}>
                            <div
                              className={cn(
                                'group flex items-center gap-0.5 border-l-2 pr-0.5 transition-colors',
                                isActiveSpace
                                  ? 'border-accent bg-accent-tint text-ink'
                                  : 'border-transparent text-muted hover:bg-hover hover:text-ink'
                              )}
                            >
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedSpaces((prev) => ({ ...prev, [sp.id]: !isExpanded }))
                                }
                                aria-expanded={isExpanded}
                                aria-label={`${isExpanded ? 'Collapse' : 'Expand'} ${sp.name}`}
                                title={isExpanded ? 'Hide chats' : 'Show chats'}
                                className={ROW_ICON_BUTTON}
                              >
                                {isExpanded ? (
                                  <ChevronDown className="size-3" />
                                ) : (
                                  <ChevronRight className="size-3" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setExpandedSpaces((prev) => ({ ...prev, [sp.id]: true }));
                                  navigate(`/s/${sp.id}`);
                                  closeOnMobile();
                                }}
                                aria-current={isActiveSpace ? 'page' : undefined}
                                className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left"
                                title={`Open ${sp.name}`}
                              >
                                <FolderOpen className="size-3.5 shrink-0 text-muted" />
                                <span className="truncate text-small font-medium">{sp.name}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  navigate(`/s/${sp.id}/chat`);
                                  requestComposerFocus();
                                  closeOnMobile();
                                }}
                                title={`New chat in ${sp.name}`}
                                aria-label={`New chat in ${sp.name}`}
                                className={cn(
                                  ROW_ICON_BUTTON,
                                  'opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100'
                                )}
                              >
                                <Plus className="size-3.5" />
                              </button>
                            </div>

                            {isExpanded && spaceSessions.length > 0 && (
                              <div className="ml-4 space-y-px border-l border-line pl-1 pt-px">
                                {spaceSessions.map((s) => (
                                  <SessionRow key={s.id} {...rowProps(s)} />
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {authenticated && (
                <div className="px-2 pb-3">
                  {sessionsQuery.isLoading ? (
                    <div className="space-y-2 px-1 pt-3">
                      {[0, 1, 2, 3, 4].map((item) => (
                        <Skeleton key={item} className="mx-2 block h-3 w-4/5" />
                      ))}
                    </div>
                  ) : sessionsQuery.isError ? (
                    <div className="mx-1 mt-3 border border-line bg-raised p-3">
                      <p className="label">Connection error</p>
                      <p className="mt-2 text-small leading-5 text-muted">
                        {sessionsQuery.error?.message || 'Could not load chats.'}
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        className="mt-3 w-full"
                        onClick={() => sessionsQuery.refetch()}
                      >
                        Retry
                      </Button>
                    </div>
                  ) : groups.length === 0 ? (
                    <div className="px-2 py-6">
                      <p className="label">No chats yet</p>
                      <p className="mt-2 text-small leading-5 text-muted">
                        Start a chat and it will appear here.
                      </p>
                    </div>
                  ) : (
                    groups.map((group) => (
                      <div key={group.label} className="mt-3">
                        <p className="label px-2 pb-1.5">{group.label}</p>
                        <div className="space-y-px">
                          {group.sessions.map((session) => (
                            <SessionRow key={session.id} {...rowProps(session)} />
                          ))}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </nav>

            <div className="shrink-0 border-t border-line p-3">
              {authenticated ? (
                <div className="flex items-center gap-2 border border-line bg-raised p-2">
                  <button
                    type="button"
                    onClick={() => {
                      openSettings('account');
                      closeOnMobile();
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left transition-opacity hover:opacity-80"
                    title="Account settings"
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center border border-line-strong bg-panel font-mono text-small font-medium">
                      {initialsFor(user?.email)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-small leading-4" title={user?.email}>
                        {user?.email || 'Signed in'}
                      </p>
                      {user?.plan ? (
                        <p className="meta uppercase tracking-[0.14em] text-note">{user.plan}</p>
                      ) : null}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      openSettings('general');
                      closeOnMobile();
                    }}
                    title={`Settings (${shortcut('mod', ',')})`}
                    aria-label="Settings"
                    className="flex size-7 shrink-0 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-ink"
                  >
                    <SettingsIcon className="size-3.5" />
                  </button>
                </div>
              ) : (
                <div className="border border-line bg-raised p-2.5">
                  <p className="text-small text-ink">Chats aren't saved as a guest.</p>
                  <p className="mt-0.5 text-small text-muted">
                    Sign in to keep chats, files and memory.
                  </p>
                  <Button variant="primary" size="sm" className="mt-2.5 w-full" onClick={signIn}>
                    <LogIn className="size-3.5" />
                    Sign in
                  </Button>
                </div>
              )}
            </div>
          </Motion.aside>
        )}
      </AnimatePresence>

      <CreateSpaceModal
        open={createSpaceOpen}
        onClose={() => setCreateSpaceOpen(false)}
        onCreated={(created) => {
          navigate(`/s/${created.id}`);
          closeOnMobile();
        }}
      />
    </>
  );
};
