import { toast } from 'sonner';
import { usePreferencesStore } from '../../store/usePreferencesStore';
import { type ComponentType, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import {
  Bookmark,
  Layers,
  LogIn,
  MessageCircle,
  Monitor,
  Moon,
  PanelLeft,
  ListTree,
  Cog as SettingsIcon,
  SquarePen,
  Sun,
  User as UserIcon
} from 'lucide-react';
import { getSpaceIcon } from '../../lib/spaceIcons';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useSessions, useSearchSessions, useShowVersion } from '../../hooks/useSessions';
import { useSpaces } from '../../hooks/useSpaces';
import { useStartQuickChat } from '../../hooks/useStartQuickChat';
import { formatRelative, getSessionGroup } from '../../lib/format';
import { shortcut, OPEN_MODEL_SELECTOR_EVENT } from '../../lib/keys';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import type { ChatSession, Space } from '../../types/api';
import {
  SearchModalEmpty,
  SearchModalShell,
  SearchResultItem
} from './SearchModalShell';

type IconComponent = ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;

interface PaletteItem {
  id: string;
  label: string;
  detail?: string;
  hint?: string;
  time?: string;
  context?: string;
  contextIcon?: IconComponent;
  icon: IconComponent;
  keywords?: string;
  run: () => void | Promise<void>;
}

interface PaletteGroup {
  label: string;
  items: PaletteItem[];
  offset: number;
}

interface SearchSessionHit {
  session_id: string;
  title?: string;
  snippet?: string;
  space_id?: string | null;
  space_name?: string | null;
  updated_at?: string;
  version_id?: string;
}

interface PaletteSession extends ChatSession {
  space_name?: string | null;
}

const formatConversationTime = (dateValue?: string | null): string => {
  if (!dateValue) return '';
  const group = getSessionGroup(dateValue);
  const rel = formatRelative(dateValue);
  return !group || group === 'Older' ? rel : `${group} · ${rel}`;
};

export const CommandPalette = () => {
  const navigate = useNavigate();
  const location = useLocation();

  const open = useUIStore((state) => state.commandOpen);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const closeSearch = useCallback(() => setCommandOpen(false), [setCommandOpen]);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const openSettings = useUIStore((state) => state.openSettings);
  const setThemeMode = useUIStore((state) => state.setThemeMode);
  const pendingDeletes = usePendingDeletes((state) => state.ids) as Set<string>;
  const startQuickChat = useStartQuickChat();

  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  const sessionsQuery = useSessions({ limit: 20, enabled: open });
  const spacesQuery = useSpaces();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const from = location.pathname;

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(query.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [query]);

  const searchSessionsQuery = useSearchSessions(debouncedQuery, { limit: 12 });
  const { mutateAsync: showVersion } = useShowVersion();

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setDebouncedQuery('');
    setActiveIndex(0);
  }, [open]);

  const actions = useMemo<PaletteItem[]>(() => {
    const closeThen = (run: () => void) => () => {
      setCommandOpen(false);
      run();
    };

    const items: PaletteItem[] = [
      {
        id: 'new-session',
        label: 'Quick Chat',
        hint: shortcut('mod', 'shift', 'O'),
        detail: 'Start a chat outside Spaces',
        icon: SquarePen,
        keywords: 'new create start chat session workspace',
        run: closeThen(startQuickChat)
      },
      {
        id: 'switch-model',
        label: 'Switch model',
        hint: shortcut('mod', 'shift', 'M'),
        detail: 'Open the model picker',
        icon: Layers,
        keywords: 'model switch change choose llm provider',
        run: closeThen(() => window.dispatchEvent(new Event(OPEN_MODEL_SELECTOR_EVENT)))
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
        detail: 'Live tools and sources',
        icon: ListTree,
        keywords: 'inspector tools activity sources trace audit',
        run: closeThen(() => toggleInspector())
      },
      ...[
        { mode: 'light' as const, label: 'Light', icon: Sun },
        { mode: 'dark' as const, label: 'Dark', icon: Moon },
        { mode: 'system' as const, label: 'System', icon: Monitor }
      ].map((theme) => ({
        id: `theme-${theme.mode}`,
        label: `Theme: ${theme.label}`,
        detail: theme.mode === 'system' ? 'Follow your device' : `Use the ${theme.mode} theme`,
        icon: theme.icon,
        keywords: `theme appearance mode ${theme.mode}`,
        run: closeThen(() => {
          if (!authenticated) return setThemeMode(theme.mode);
          usePreferencesStore.getState().save({ theme_mode: theme.mode })
            .catch(() => toast.error('Could not save theme.'));
        })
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

    return items;
  }, [
    authenticated,
    from,
    navigate,
    openSettings,
    setCommandOpen,
    setThemeMode,
    startQuickChat,
    toggleInspector,
    toggleSidebar
  ]);

  const normalizedQuery = query.trim().toLowerCase();
  const currentDeepQuery = debouncedQuery.toLowerCase() === normalizedQuery;

  const isDeepSearching =
    authenticated &&
    normalizedQuery.length >= 2 &&
    (!currentDeepQuery || searchSessionsQuery.isLoading || searchSessionsQuery.isFetching);

  const deepSearchData = searchSessionsQuery.data as SearchSessionHit[] | undefined;
  const hasDeepSearchResults =
    authenticated &&
    currentDeepQuery &&
    normalizedQuery.length >= 2 &&
    Array.isArray(deepSearchData) &&
    deepSearchData.length > 0;

  const spacesList = (spacesQuery.data || []) as Space[];
  const spacesById = useMemo(() => new Map(spacesList.map((space) => [space.id, space])), [spacesList]);

  const visibleSpaces = useMemo<PaletteItem[]>(() => {
    if (!authenticated) return [];
    return spacesList
      .filter((space) => space.name.toLowerCase().includes(normalizedQuery))
      .slice(0, normalizedQuery ? 8 : 4)
      .map((space) => ({
        id: `space-${space.id}`,
        label: space.name,
        detail: space.description,
        icon: getSpaceIcon(space.icon).Icon as IconComponent,
        run: () => navigate(`/s/${space.id}`)
      }));
  }, [authenticated, navigate, normalizedQuery, spacesList]);

  const visibleActions = useMemo(() => {
    if (!normalizedQuery) return actions;
    return actions.filter((action) =>
      `${action.label} ${action.detail || ''} ${action.keywords || ''}`
        .toLowerCase()
        .includes(normalizedQuery)
    );
  }, [actions, normalizedQuery]);

  const visibleSessions = useMemo<PaletteItem[]>(() => {
    if (hasDeepSearchResults && deepSearchData) {
      return deepSearchData
        .filter((res) => !pendingDeletes.has(res.session_id))
        .map((res) => ({
          id: `search-session-${res.session_id}`,
          label: res.title || 'Untitled chat',
          detail: res.snippet || '',
          context: res.space_id ? res.space_name || 'Space' : 'Quick Chat',
          contextIcon: res.space_id ? (getSpaceIcon(spacesById.get(res.space_id)?.icon).Icon as IconComponent) : undefined,
          time: formatConversationTime(res.updated_at),
          icon: MessageCircle,
          run: async () => {
            setCommandOpen(false);
            if (res.version_id) {
              await showVersion({ sessionId: res.session_id, messageId: res.version_id }).catch(() => {});
            }
            navigate(`/c/${res.session_id}`, { state: { spaceId: res.space_id, spaceName: res.space_name } });
          }
        }));
    }

    const sessions = ((sessionsQuery.data || []) as PaletteSession[]).filter((s) => !pendingDeletes.has(s.id));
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
      context: session.space_id ? session.space_name || 'Space' : 'Quick Chat',
      contextIcon: session.space_id ? (getSpaceIcon(spacesById.get(session.space_id)?.icon).Icon as IconComponent) : undefined,
      time: formatConversationTime(session.updated_at || session.created_at),
      icon: MessageCircle,
      run: () => {
        setCommandOpen(false);
        navigate(`/c/${session.id}`, { state: { spaceId: session.space_id, spaceName: session.space_name } });
      }
    }));
  }, [
    hasDeepSearchResults,
    deepSearchData,
    sessionsQuery.data,
    spacesById,
    pendingDeletes,
    normalizedQuery,
    navigate,
    setCommandOpen,
    showVersion
  ]);

  const items = useMemo(
    () => [...visibleSpaces, ...visibleActions, ...visibleSessions],
    [visibleSpaces, visibleActions, visibleSessions]
  );

  useEffect(() => {
    setActiveIndex((index) =>
      items.length === 0 ? 0 : Math.min(index, items.length - 1)
    );
  }, [items.length]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open, query]);

  const choose = (item?: PaletteItem) => {
    if (!item) return;
    setCommandOpen(false);
    item.run();
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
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

  const groups: PaletteGroup[] = [];
  if (visibleSpaces.length > 0) {
    groups.push({ label: 'Spaces', items: visibleSpaces, offset: 0 });
  }
  if (visibleActions.length > 0) {
    groups.push({ label: 'Actions', items: visibleActions, offset: visibleSpaces.length });
  }
  if (visibleSessions.length > 0) {
    groups.push({
      label: sessionGroupLabel,
      items: visibleSessions,
      offset: visibleSpaces.length + visibleActions.length
    });
  }

  return (
    <SearchModalShell
      open={open}
      onClose={closeSearch}
      ariaLabel="Search workspace"
      inputRef={inputRef}
      listRef={listRef}
      listId="command-list"
      query={query}
      onQueryChange={(val) => {
        setQuery(val);
        setActiveIndex(0);
      }}
      onInputKeyDown={handleInputKeyDown}
      inputAriaLabel="Search Spaces, chats, or commands"
      placeholder="Search Spaces, chats, or commands…"
      activeIndex={activeIndex}
      itemCount={items.length}
      statusText={isDeepSearching ? 'Searching chat history…' : ''}
    >
      {items.length === 0 ? (
        !isDeepSearching && (
          <SearchModalEmpty
            title={searchSessionsQuery.isError && normalizedQuery ? 'Could not search chat history' : 'No matches'}
            detail="Try a different search term or command."
          />
        )
      ) : (
        groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label} className="workspace-search-group">
            <div className="workspace-search-group-title" aria-hidden="true">{group.label}</div>
            {group.items.map((item, itemIndex) => {
              const index = group.offset + itemIndex;
              return (
                <SearchResultItem
                  key={item.id}
                  id={`command-list-item-${index}`}
                  index={index}
                  selected={index === activeIndex}
                  icon={item.icon}
                  label={item.label}
                  time={item.time}
                  context={item.context}
                  contextIcon={item.contextIcon}
                  detail={item.detail}
                  hint={item.hint}
                  onMouseMove={() => setActiveIndex(index)}
                  onClick={() => choose(items[index])}
                />
              );
            })}
          </div>
        ))
      )}

      {authenticated && sessionsQuery.isLoading && visibleSessions.length === 0 && (
        <p className="workspace-search-status" role="status">Loading chats…</p>
      )}
    </SearchModalShell>
  );
};
