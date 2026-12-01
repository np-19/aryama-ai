import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { AnimatePresence, motion as Motion } from 'framer-motion';
import {
  Check,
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
import { Kbd } from '../ui/Kbd';
import { Skeleton } from '../ui/Skeleton';
import { ThemeSwitch } from '../ui/ThemeSwitch';
import { useSessions, useDeleteSession, useRenameSession } from '../../hooks/useSessions';
import { useSpaces } from '../../hooks/useSpaces';
import { useAuthStore } from '../../store/useAuthStore';
import { useUIStore } from '../../store/useUIStore';
import { useIsMobile } from '../../hooks/useIsMobile';
import { CreateSpaceModal } from '../spaces/CreateSpaceModal';
import { cn } from '../../lib/cn';
import { formatRelative, groupSessions, initialsFor } from '../../lib/format';
import { MOTION_TRANSITION, useMotionSafe } from '../../lib/motion';

const EMPTY_SESSIONS = [];
const EMPTY_SPACES = [];

export const Sidebar = () => {
  const navigate = useNavigate();
  const { sessionId, spaceId: activeSpaceParam } = useParams();
  const isMobile = useIsMobile();
  const reducedMotion = useMotionSafe();
  const [createSpaceOpen, setCreateSpaceOpen] = useState(false);
  const [expandedSpaces, setExpandedSpaces] = useState({});
  const [renamingId, setRenamingId] = useState(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);

  useEffect(() => {
    if (!confirmDeleteId) return undefined;
    const timer = window.setTimeout(() => setConfirmDeleteId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmDeleteId]);
  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const setUnsavedChatModalOpen = useUIStore((state) => state.setUnsavedChatModalOpen);
  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);
  const openSettings = useUIStore((state) => state.openSettings);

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
    () => sessions.filter((s) => !s.space_id),
    [sessions]
  );
  const groups = useMemo(() => groupSessions(standaloneSessions), [standaloneSessions]);

  const toggleSpaceExpand = (id) => {
    setExpandedSpaces((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const startRename = (e, targetSession) => {
    e.stopPropagation();
    setRenamingId(targetSession.id);
    setRenameDraft(targetSession.title || '');
  };

  const commitRename = (targetSessionId, originalTitle) => {
    const trimmed = renameDraft.trim();
    setRenamingId(null);
    if (!trimmed || trimmed === (originalTitle || '').trim()) return;
    renameSession.mutate(
      { sessionId: targetSessionId, title: trimmed },
      {
        onError: (err) => {
          toast.error(err?.message || 'Failed to rename session');
        }
      }
    );
  };

  const requestDeleteSession = (e, targetSessionId) => {
    e.stopPropagation();
    setConfirmDeleteId(targetSessionId);
  };

  const confirmDeleteSession = (e, targetSessionId) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
    deleteSession.mutate(targetSessionId, {
      onSuccess: () => {
        toast.success('Chat deleted and unshared session memories cleared');
        if (sessionId === targetSessionId) {
          navigate('/');
        }
      },
      onError: (err) => {
        toast.error(err?.message || 'Failed to delete session');
      }
    });
  };

  const closeOnMobile = () => {
    if (isMobile) setSidebarOpen(false);
  };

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

  const openSession = (id) => {
    if (id === sessionId) {
      closeOnMobile();
      return;
    }
    navigate(`/c/${id}`);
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
            initial={
              isMobile ? (reducedMotion ? { opacity: 0 } : { x: '-100%' }) : false
            }
            animate={isMobile && !reducedMotion ? { x: 0 } : { opacity: 1 }}
            exit={
              isMobile
                ? reducedMotion
                  ? { opacity: 0 }
                  : { x: '-100%' }
                : { opacity: 0 }
            }
            transition={MOTION_TRANSITION}
            className="fixed inset-y-0 left-0 z-50 flex h-full w-[276px] shrink-0 flex-col border-r border-line bg-panel md:static md:z-auto"
          >
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line px-3">
          <Brand />
          <button
            type="button"
            className="flex size-8 items-center justify-center text-muted hover:bg-hover hover:text-ink md:hidden"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="shrink-0 space-y-1.5 border-b border-line p-2.5">
          <Button
            variant="primary"
            className="w-full justify-between"
            onClick={startSession}
          >
            <span className="flex items-center gap-2">
              <Plus className="size-3.5" />
              New session
            </span>
            <Kbd className="border-inverse-ink/30 bg-transparent text-inverse-ink/60">
              ⌘⇧O
            </Kbd>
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
            <Kbd>⌘K</Kbd>
          </Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          {authenticated && (
            <div className="shrink-0 border-b border-line px-2 py-2.5">
              <div className="flex items-center justify-between px-1.5 pb-1.5">
                <span className="label">Spaces</span>
                <button
                  type="button"
                  onClick={() => setCreateSpaceOpen(true)}
                  title="New Space"
                  aria-label="New Space"
                  className="flex size-5 items-center justify-center text-muted hover:bg-hover hover:text-ink"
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
                <div className="max-h-48 space-y-0.5 overflow-y-auto">
                  {spaces.map((sp) => {
                    const isExpanded = Boolean(
                      expandedSpaces[sp.id] ||
                      activeSpaceParam === sp.id ||
                      sp.sessions?.some((s) => s.id === sessionId)
                    );
                    const isActiveSpace = activeSpaceParam === sp.id;
                    return (
                      <div key={sp.id}>
                        <div
                          className={cn(
                            'group flex items-center justify-between border-l-2 px-1.5 py-1 transition-colors',
                            isActiveSpace
                              ? 'border-accent bg-raised text-ink'
                              : 'border-transparent text-muted hover:bg-hover hover:text-ink'
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => toggleSpaceExpand(sp.id)}
                            aria-expanded={isExpanded}
                            className="flex size-5 shrink-0 items-center justify-center text-note hover:text-ink"
                            title={isExpanded ? 'Collapse Space' : 'Expand Space'}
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
                              navigate(`/s/${sp.id}`);
                              closeOnMobile();
                            }}
                            className="flex min-w-0 flex-1 items-center gap-1.5 px-1 text-left"
                            title={sp.name}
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
                            className="flex size-5 shrink-0 items-center justify-center text-muted opacity-100 transition-opacity hover:bg-hover hover:text-ink md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100"
                          >
                            <Plus className="size-3.5" />
                          </button>
                        </div>

                        {isExpanded && sp.sessions?.length > 0 && (
                          <div className="ml-4 space-y-px border-l border-line pl-1.5 pt-0.5">
                            {sp.sessions.map((s) => {
                              const active = sessionId === s.id;
                              const isRenaming = renamingId === s.id;
                              return (
                                <div
                                  key={s.id}
                                  className={cn(
                                    'group flex items-center justify-between px-1.5 py-1 text-left transition-colors',
                                    active ? 'bg-accent-tint text-ink' : 'text-muted hover:bg-hover hover:text-ink'
                                  )}
                                >
                                  {isRenaming ? (
                                    <input
                                      type="text"
                                      autoFocus
                                      value={renameDraft}
                                      onChange={(e) => setRenameDraft(e.target.value)}
                                      onBlur={() => commitRename(s.id, s.title)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                          e.preventDefault();
                                          commitRename(s.id, s.title);
                                        } else if (e.key === 'Escape') {
                                          setRenamingId(null);
                                        }
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      className="min-w-0 flex-1 border border-ink bg-panel px-1.5 py-0.5 text-small text-ink outline-none"
                                    />
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => openSession(s.id)}
                                        onDoubleClick={(e) => startRename(e, s)}
                                        className="min-w-0 flex-1 truncate text-left text-small"
                                        title={s.title}
                                      >
                                        {s.title || 'Untitled session'}
                                      </button>
                                      {confirmDeleteId === s.id ? (
                                        <div className="ml-1 flex shrink-0 items-center gap-0.5">
                                          <button
                                            type="button"
                                            onClick={(e) => confirmDeleteSession(e, s.id)}
                                            title="Confirm delete"
                                            aria-label="Confirm delete session"
                                            className="flex size-5 items-center justify-center border border-danger/40 bg-danger/10 text-danger hover:bg-danger hover:text-white transition-colors"
                                          >
                                            <Check className="size-2.5" />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              setConfirmDeleteId(null);
                                            }}
                                            title="Cancel delete"
                                            aria-label="Cancel delete"
                                            className="flex size-5 items-center justify-center border border-line text-muted hover:text-ink transition-colors"
                                          >
                                            <X className="size-2.5" />
                                          </button>
                                        </div>
                                      ) : (
                                        <div className="ml-1 flex shrink-0 items-center opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                          <button
                                            type="button"
                                            onClick={(e) => startRename(e, s)}
                                            title="Rename session"
                                            aria-label="Rename session"
                                            className="p-0.5 text-note hover:text-ink"
                                          >
                                            <Pencil className="size-2.5" />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={(e) => requestDeleteSession(e, s.id)}
                                            title="Delete session"
                                            aria-label="Delete session"
                                            className="p-0.5 text-note hover:text-danger"
                                          >
                                            <Trash2 className="size-3" />
                                          </button>
                                        </div>
                                      )}
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex shrink-0 items-center justify-between px-3 pb-2 pt-3">
            <span className="label">Sessions</span>
          </div>

          <nav className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Sessions">
            {!authenticated ? (
              <div className="mx-1 px-2 py-6">
                <p className="label">Guest mode</p>
                <p className="mt-2 text-small leading-5 text-muted">
                  Sessions are not saved. Sign in to keep chats, files, and memory.
                </p>
              </div>
            ) : sessionsQuery.isLoading ? (
              <div className="space-y-2 px-1 pt-1">
                {[0, 1, 2, 3, 4].map((item) => (
                  <div key={item} className="space-y-1.5 px-2 py-1.5">
                    <Skeleton className="h-3 w-4/5" />
                    <Skeleton className="h-2 w-1/3" />
                  </div>
                ))}
              </div>
            ) : sessionsQuery.isError ? (
              <div className="mx-1 border border-line bg-raised p-3">
                <p className="label">Connection error</p>
                <p className="mt-2 text-small leading-5 text-muted">
                  {sessionsQuery.error?.message || 'Could not load sessions.'}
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
                <p className="label">No sessions yet</p>
                <p className="mt-2 text-small leading-5 text-muted">
                  Start a task and it will appear here.
                </p>
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.label} className="mb-4">
                  <p className="label px-2 pb-1.5 pt-2">{group.label}</p>
                  <div className="space-y-px">
                    {group.sessions.map((session) => {
                      const active = sessionId === session.id;
                      const isRenaming = renamingId === session.id;
                      return (
                        <div
                          key={session.id}
                          className={cn(
                            'group flex w-full items-center justify-between border-l-2 px-2 py-1.5 text-left transition-colors',
                            active
                              ? 'border-accent bg-raised text-ink'
                              : 'border-transparent text-muted hover:bg-hover hover:text-ink'
                          )}
                        >
                          {isRenaming ? (
                            <input
                              type="text"
                              autoFocus
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => commitRename(session.id, session.title)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  commitRename(session.id, session.title);
                                } else if (e.key === 'Escape') {
                                  setRenamingId(null);
                                }
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="min-w-0 flex-1 border border-ink bg-panel px-2 py-1 text-small text-ink outline-none"
                            />
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => openSession(session.id)}
                                onDoubleClick={(e) => startRename(e, session)}
                                title={session.title}
                                className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                              >
                                <span
                                  className={cn(
                                    'mt-[7px] size-1.5 shrink-0',
                                    active ? 'bg-accent' : 'bg-line-strong group-hover:bg-muted'
                                  )}
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block truncate text-small leading-5">
                                    {session.title || 'Untitled session'}
                                  </span>
                                  <span className="meta block text-caption text-note">
                                    {formatRelative(session.updated_at || session.created_at)}
                                  </span>
                                </span>
                              </button>
                              {confirmDeleteId === session.id ? (
                                <div className="ml-1 flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={(e) => confirmDeleteSession(e, session.id)}
                                    title="Confirm delete"
                                    aria-label="Confirm delete session"
                                    className="flex size-6 items-center justify-center border border-danger/40 bg-danger/10 text-danger hover:bg-danger hover:text-white transition-colors"
                                  >
                                    <Check className="size-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setConfirmDeleteId(null);
                                    }}
                                    title="Cancel delete"
                                    aria-label="Cancel delete"
                                    className="flex size-6 items-center justify-center border border-line text-muted hover:text-ink transition-colors"
                                  >
                                    <X className="size-3" />
                                  </button>
                                </div>
                              ) : (
                                <div className="ml-1 flex shrink-0 items-center opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                                  <button
                                    type="button"
                                    onClick={(e) => startRename(e, session)}
                                    title="Rename session"
                                    aria-label="Rename session"
                                    className="p-1 text-note hover:text-ink"
                                  >
                                    <Pencil className="size-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => requestDeleteSession(e, session.id)}
                                    title="Delete session"
                                    aria-label="Delete session"
                                    className="p-1 text-note hover:text-danger"
                                  >
                                    <Trash2 className="size-3.5" />
                                  </button>
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </nav>
        </div>

        <div className="shrink-0 space-y-3 border-t border-line p-3">
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <span className="label">Appearance</span>
              <span className="meta text-caption">LIGHT / AUTO / DARK</span>
            </div>
            <ThemeSwitch />
          </div>

          {authenticated ? (
            <div className="flex items-center gap-2 border border-line bg-raised p-2">
              <button
                type="button"
                onClick={() => {
                  openSettings('account');
                  closeOnMobile();
                }}
                className="flex min-w-0 flex-1 items-center gap-2 text-left transition-opacity hover:opacity-80"
                title="Account Settings"
              >
                <span className="flex size-7 shrink-0 items-center justify-center border border-line-strong bg-panel font-mono text-small font-medium">
                  {initialsFor(user?.email)}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-small leading-4" title={user?.email}>
                    {user?.email || 'Signed in'}
                  </p>
                  {user?.plan ? (
                    <p className="meta text-caption uppercase tracking-[0.14em] text-note">
                      {user.plan}
                    </p>
                  ) : null}
                </div>
              </button>
              <button
                type="button"
                onClick={() => {
                  openSettings('general');
                  closeOnMobile();
                }}
                title="Settings (⌘,)"
                aria-label="Settings"
                className="flex size-7 shrink-0 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-ink"
              >
                <SettingsIcon className="size-3.5" />
              </button>
            </div>
          ) : (
            <div className="border border-line bg-raised p-2.5">
              <p className="meta text-caption uppercase tracking-[0.14em] text-note">
                Not signed in
              </p>
              <p className="mt-0.5 text-small text-muted">
                Guest workspace · chats are not saved
              </p>
              <Button
                variant="primary"
                size="sm"
                className="mt-2.5 w-full"
                onClick={() => {
                  if (sessionId) {
                    try {
                      sessionStorage.setItem('bench.claimSessionId', sessionId);
                    } catch {
                      /* ignore */
                    }
                  }
                  navigate('/login', {
                    state: {
                      from: sessionId ? `/c/${sessionId}` : '/',
                      claimSessionId: sessionId || null
                    }
                  });
                  closeOnMobile();
                }}
              >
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
