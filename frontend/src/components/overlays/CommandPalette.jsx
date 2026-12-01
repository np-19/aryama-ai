import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  Bookmark,
  Layers,
  LogIn,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings as SettingsIcon,
  Sun,
  User as UserIcon
} from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '../ui/Modal';
import { Kbd } from '../ui/Kbd';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';
import { useSessions, useSearchSessions } from '../../hooks/useSessions';
import { useModels } from '../../hooks/useModels';
import { formatRelative, getSessionGroup } from '../../lib/format';
import { cn } from '../../lib/cn';
import { shortcut } from '../../lib/keys';
import { usePendingDeletes } from '../../lib/deleteWithUndo';

export const CommandPalette = () => {
  const navigate = useNavigate();
  const location = useLocation();

  const open = useUIStore((state) => state.commandOpen);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const openSettings = useUIStore((state) => state.openSettings);
  const setThemeMode = useUIStore((state) => state.setThemeMode);
  const pendingDeletes = usePendingDeletes((state) => state.ids);
  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);

  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  const selectedModel = useChatStore((state) => state.selectedModel);
  const setSelectedModel = useChatStore((state) => state.setSelectedModel);
  const { data: models = [] } = useModels();
  const sessionsQuery = useSessions();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const setUnsavedChatModalOpen = useUIStore((state) => state.setUnsavedChatModalOpen);

  const from = location.pathname;

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const searchSessionsQuery = useSearchSessions(debouncedQuery);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setDebouncedQuery('');
    setActiveIndex(0);
  }, [open]);

  const actions = useMemo(() => {
    const closeThen = (run) => () => {
      setCommandOpen(false);
      run();
    };

    const items = [
      {
        id: 'new-session',
        label: 'New chat',
        hint: shortcut('mod', 'shift', 'O'),
        detail: 'Start a fresh chat',
        icon: Plus,
        keywords: 'new create start chat session workspace',
        run: closeThen(() => {
          const isGuestOnChat = !authenticated && location.pathname.startsWith('/uc/');
          if (isGuestOnChat) {
            setUnsavedChatModalOpen(true);
            return;
          }
          navigate('/');
          requestComposerFocus();
        })
      },
      {
        id: 'toggle-sidebar',
        label: 'Toggle sidebar',
        hint: shortcut('mod', 'B'),
        detail: 'Show or hide your chats',
        icon: PanelLeft,
        keywords: 'sidebar panel layout navigation sessions',
        run: closeThen(toggleSidebar)
      },
      {
        id: 'toggle-inspector',
        label: 'Toggle inspector',
        hint: shortcut('mod', 'J'),
        detail: 'Live tools, artifacts, and sources',
        icon: PanelRight,
        keywords: 'inspector tools activity artifacts sources trace audit',
        run: closeThen(() => toggleInspector())
      },
      ...[
        { mode: 'light', label: 'Light', icon: Sun },
        { mode: 'dark', label: 'Dark', icon: Moon },
        { mode: 'system', label: 'System', icon: Monitor }
      ].map((theme) => ({
        id: `theme-${theme.mode}`,
        label: `Theme: ${theme.label}`,
        detail: theme.mode === 'system' ? 'Follow your device' : `Use the ${theme.mode} theme`,
        icon: theme.icon,
        keywords: `theme appearance mode ${theme.mode}`,
        run: closeThen(() => setThemeMode(theme.mode))
      }))
    ];

    if (authenticated) {
      items.push(
        {
          id: 'settings',
          label: 'Settings',
          hint: shortcut('mod', ','),
          detail: 'Appearance, usage, account and memory',
          icon: SettingsIcon,
          keywords: 'settings preferences general config options appearance model',
          run: closeThen(() => openSettings('general'))
        },
        {
          id: 'manage-memory',
          label: 'Manage memory',
          detail: 'View and edit what Aryama remembers',
          icon: Bookmark,
          keywords: 'memory facts remember personalization vault preferences durable',
          run: closeThen(() => openSettings('memory'))
        },
        {
          id: 'account-settings',
          label: 'Account and sign out',
          detail: 'Your profile, and signing out',
          icon: UserIcon,
          keywords: 'account profile email sign out logout user exit',
          run: closeThen(() => openSettings('account'))
        }
      );
    } else {
      items.push({
        id: 'sign-in',
        label: 'Sign in',
        detail: 'Save chats, files and memory',
        icon: LogIn,
        keywords: 'sign in login account auth',
        run: closeThen(() => navigate('/login', { state: { from } }))
      });
    }

    models.forEach((m) => {
      const isCurrent = m.id === selectedModel;
      items.push({
        id: `model-${m.id}`,
        label: `Use model: ${m.name}`,
        detail: isCurrent ? 'In use' : m.provider || 'Model',
        icon: Layers,
        keywords: `model switch ${m.name} ${m.id} ${m.provider || ''}`,
        run: closeThen(() => {
          setSelectedModel(m.id);
          toast.success(`Now using ${m.name}.`);
        })
      });
    });

    return items;
  }, [
    authenticated,
    from,
    location.pathname,
    models,
    navigate,
    openSettings,
    requestComposerFocus,
    selectedModel,
    setCommandOpen,
    setSelectedModel,
    setThemeMode,
    setUnsavedChatModalOpen,
    toggleInspector,
    toggleSidebar
  ]);

  const normalizedQuery = query.trim().toLowerCase();

  const isDeepSearching =
    authenticated &&
    normalizedQuery.length >= 2 &&
    (searchSessionsQuery.isLoading || searchSessionsQuery.isFetching);

  const hasDeepSearchResults =
    authenticated &&
    normalizedQuery.length >= 2 &&
    Array.isArray(searchSessionsQuery.data) &&
    searchSessionsQuery.data.length > 0;

  const formatConversationTime = (dateValue) => {
    if (!dateValue) return '';
    const group = getSessionGroup(dateValue);
    const rel = formatRelative(dateValue);
    if (!group || group === 'Older') return rel;
    return `${group} · ${rel}`;
  };

  const visibleActions = useMemo(() => {
    if (!normalizedQuery) return actions;
    return actions.filter((action) =>
      `${action.label} ${action.detail} ${action.keywords}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [actions, normalizedQuery]);

  const visibleSessions = useMemo(() => {
    if (hasDeepSearchResults) {
      return searchSessionsQuery.data.map((res) => {
        const isSemantic = res.match_type === 'semantic';
        const isHybrid = res.match_type === 'hybrid';
        const isKeyword = res.match_type === 'keyword';
        const badge = isHybrid
          ? 'Hybrid'
          : isSemantic
          ? 'Topic'
          : isKeyword
          ? 'Message'
          : 'Title';
        return {
          id: `search-session-${res.session_id}`,
          label: res.title || 'Untitled chat',
          detail: res.snippet || '',
          time: formatConversationTime(res.updated_at),
          badge,
          icon: MessageSquare,
          run: () => {
            setCommandOpen(false);
            navigate(`/c/${res.session_id}`);
          }
        };
      });
    }

    const sessions = (sessionsQuery.data || []).filter((s) => !pendingDeletes.has(s.id));
    const matching = normalizedQuery
      ? sessions.filter((session) =>
          `${session.title || ''} ${session.id}`
            .toLowerCase()
            .includes(normalizedQuery)
        )
      : sessions;
    return matching.slice(0, 8).map((session) => ({
      id: `session-${session.id}`,
      label: session.title || 'Untitled chat',
      detail: '',
      time: formatConversationTime(session.updated_at || session.created_at),
      badge: null,
      icon: MessageSquare,
      run: () => {
        setCommandOpen(false);
        navigate(`/c/${session.id}`);
      }
    }));
  }, [
    hasDeepSearchResults,
    searchSessionsQuery.data,
    sessionsQuery.data,
    pendingDeletes,
    normalizedQuery,
    navigate,
    setCommandOpen
  ]);

  const items = useMemo(
    () => [...visibleActions, ...visibleSessions],
    [visibleActions, visibleSessions]
  );

  useEffect(() => {
    setActiveIndex((index) =>
      items.length === 0 ? 0 : Math.min(index, items.length - 1)
    );
  }, [items.length]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open, query]);

  const choose = (item) => {
    if (!item) return;
    setCommandOpen(false);
    item.run();
  };

  const handleInputKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((index) => (items.length ? (index + 1) % items.length : 0));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((index) =>
        items.length ? (index - 1 + items.length) % items.length : 0
      );
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(Math.max(items.length - 1, 0));
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      choose(items[activeIndex]);
    }
  };

  const sessionGroupLabel = hasDeepSearchResults
    ? 'Matching chats'
    : normalizedQuery
    ? 'Chats'
    : 'Recent chats';

  const groups = [];
  if (visibleActions.length > 0) {
    groups.push({
      label: 'Actions',
      items: visibleActions,
      offset: 0
    });
  }
  if (visibleSessions.length > 0) {
    groups.push({
      label: sessionGroupLabel,
      items: visibleSessions,
      offset: visibleActions.length
    });
  }

  return (
    <Modal
      open={open}
      onClose={() => setCommandOpen(false)}
      ariaLabel="Command palette"
      align="top"
      initialFocusRef={inputRef}
      className="max-w-[600px]"
    >
      <div className="flex items-center gap-2.5 border-b border-line px-3 py-2.5">
        <Search className="size-4 shrink-0 text-muted" />
        <input
          ref={inputRef}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="command-list"
          aria-activedescendant={
            items.length > 0 ? `command-item-${activeIndex}` : undefined
          }
          aria-label="Search chats or commands"
          placeholder="Search chats or run a command…"
          autoComplete="off"
          spellCheck={false}
          className="h-6 min-w-0 flex-1 bg-transparent text-body text-ink outline-none placeholder:text-note"
        />
        <Kbd>ESC</Kbd>
      </div>

      {isDeepSearching && (
        <div className="relative h-[2px] w-full overflow-hidden bg-line">
          <div className="absolute inset-y-0 h-full w-1/3 animate-pulse bg-ink" />
        </div>
      )}

      <div
        ref={listRef}
        id="command-list"
        role="listbox"
        aria-label="Commands and chats"
        className="max-h-[52vh] min-h-[80px] overflow-y-auto"
      >
        {items.length === 0 ? (
          isDeepSearching ? (
            <div className="flex flex-col items-center px-4 py-10 text-center">
              <span className="size-2 animate-pulse bg-ink" />
              <p className="mt-3 font-mono text-caption uppercase tracking-[0.12em] text-muted">
                Searching history…
              </p>
            </div>
          ) : (
            <div className="flex flex-col items-center px-4 py-10 text-center">
              <Search className="size-4 text-note" />
              <p className="mt-3 font-mono text-caption uppercase tracking-[0.12em] text-muted">
                No matches
              </p>
              <p className="mt-1 text-small text-note">
                Try a different search term or command.
              </p>
            </div>
          )
        ) : (
          groups.map((group) => (
            <div key={group.label}>
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-panel px-3 py-1.5">
                <span className="label">{group.label}</span>
                <span className="meta text-caption text-note">
                  {String(group.items.length).padStart(2, '0')}
                </span>
              </div>
              {group.items.map((item, itemIndex) => {
                const index = group.offset + itemIndex;
                const isActive = index === activeIndex;
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    id={`command-item-${index}`}
                    data-index={index}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => choose(items[index])}
                    className={cn(
                      'flex w-full items-center gap-2.5 border-b border-line px-3 py-2.5 text-left transition-colors last:border-b-0',
                      isActive
                        ? 'bg-accent text-accent-ink'
                        : 'text-ink hover:bg-hover'
                    )}
                  >
                    <span
                      className={cn(
                        'flex size-6 shrink-0 items-center justify-center border',
                        isActive
                          ? 'border-accent-ink/40'
                          : 'border-line bg-raised'
                      )}
                    >
                      <Icon className="size-3.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="block truncate text-small font-medium">
                            {item.label}
                          </span>
                          {item.badge && (
                            <span
                              className={cn(
                                'shrink-0 rounded-bench px-1.5 py-0.2 text-caption font-mono uppercase tracking-wider border',
                                isActive
                                  ? 'border-accent-ink/50 text-accent-ink font-semibold'
                                  : 'border-line bg-raised text-note'
                              )}
                            >
                              {item.badge}
                            </span>
                          )}
                        </span>
                        {item.time && (
                          <span
                            className={cn(
                              'shrink-0 text-caption font-mono',
                              isActive ? 'text-accent-ink' : 'text-note'
                            )}
                          >
                            {item.time}
                          </span>
                        )}
                      </div>
                      {item.detail && (
                        <span
                          className={cn(
                            'mt-0.5 block truncate text-small',
                            isActive ? 'text-accent-ink' : 'text-muted'
                          )}
                        >
                          {item.detail}
                        </span>
                      )}
                    </span>
                    {item.hint && (
                      <Kbd tone={isActive ? 'accent' : 'default'} className="shrink-0">
                        {item.hint}
                      </Kbd>
                    )}
                  </button>
                );
              })}
            </div>
          ))
        )}

        {authenticated &&
          sessionsQuery.isLoading &&
          visibleSessions.length === 0 && (
            <div className="flex items-center gap-2 px-3 py-3">
              <span className="size-1.5 animate-pulse bg-ink" />
              <span className="meta text-caption uppercase tracking-[0.12em]">
                Loading chats
              </span>
            </div>
          )}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2">
        <span className="flex items-center gap-3 font-mono text-caption uppercase tracking-[0.1em] text-note">
          <span className="flex items-center gap-1">
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            Navigate
          </span>
          <span className="flex items-center gap-1">
            <Kbd>↵</Kbd>
            Open
          </span>
        </span>
        <span className="flex items-center gap-1 font-mono text-caption uppercase tracking-[0.1em] text-note">
          <Kbd>Esc</Kbd>
          Close
        </span>
      </footer>
    </Modal>
  );
};
