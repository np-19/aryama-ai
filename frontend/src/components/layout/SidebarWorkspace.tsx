import { toast } from 'sonner';
import { selectFavorites, usePreferencesStore } from '../../store/usePreferencesStore';
import {
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
  createElement,
  useCallback,
  useId,
  useRef,
  useState
} from 'react';
import { AnimatePresence, type Variants } from 'framer-motion';
import { Link, useLocation } from 'react-router';
import { ChevronRight, FolderOpen, Grid2X2, MessageCircle, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { usePinnedSessions, useSessionsPreview } from '../../hooks/useSessions';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { orderSpacesByActivity } from '../../lib/recentSpaces';
import { getSpaceIcon } from '../../lib/spaceIcons';
import { cn } from '../../lib/cn';
import { disclosureMotion, usePrefersReducedMotion } from '../../lib/motion';
import type { ChatSession, Space } from '../../types/api';
import { Button } from '../ui/Button';
import { FloatingPanel } from '../ui/Floating';
import { IconButton } from '../ui/IconButton';
import { ListRow } from '../ui/ListRow';
import { MotionSurface } from '../ui/MotionSurface';
import { Skeleton } from '../ui/Skeleton';
import type { WorkspaceRoute } from './Sidebar';

const CHAT_PREVIEW_LIMIT = 5;

type IconComponent = ComponentType<{ 'aria-hidden'?: boolean; className?: string }>;

interface SidebarChat extends ChatSession {
  space_name?: string | null;
}

export interface ExpansionState {
  accountId?: string;
  pathname: string;
  entry: string | null;
}

interface SidebarListStatusProps {
  query: {
    isPending: boolean;
    isError: boolean;
    refetch: () => void;
  };
  label: string;
  empty?: string;
}

function SidebarListStatus({ query, label, empty }: SidebarListStatusProps) {
  if (query.isPending) {
    return (
      <div className="space-y-2 px-2 py-2" role="status" aria-label={`Loading ${label}`}>
        <Skeleton className="block h-3 w-4/5" />
        <Skeleton className="block h-3 w-3/5" />
      </div>
    );
  }

  if (query.isError) {
    return (
      <div className="space-y-1 px-2">
        <p className="text-small text-muted">Could not load {label}.</p>
        <Button size="sm" variant="outline" onClick={() => query.refetch()}>Retry</Button>
      </div>
    );
  }

  return empty ? <p className="px-2 py-1 text-small text-muted">{empty}</p> : null;
}

interface SidebarMenuAction {
  label: string;
  icon: IconComponent;
  run: () => void;
  danger?: boolean;
}

interface SidebarEntryMenuProps {
  title: string;
  entryId: string;
  actions: SidebarMenuAction[];
}

function SidebarEntryMenu({ title, entryId, actions }: SidebarEntryMenuProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const panel = useRef<HTMLDivElement | null>(null);
  const menuId = useId();

  const close = useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);
  useFloatingDismiss([trigger, panel], open, close);

  const setFirstItem = useCallback((node: HTMLElement | null) => {
    node?.focus();
  }, []);

  function handleMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Tab') {
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const items = Array.from(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') || []);
    const current = document.activeElement instanceof HTMLElement ? items.indexOf(document.activeElement) : -1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  const label = `Actions for ${title}`;
  return (
    <>
      <IconButton
        ref={trigger}
        size="lg"
        label={label}
        className="sidebar-tree-more"
        data-sidebar-action={entryId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => open ? close() : setOpen(true)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' || open) return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        <MoreHorizontal />
      </IconButton>
      <FloatingPanel
        open={open}
        anchorRef={trigger}
        panelRef={panel}
        width={208}
        height={actions.length * 36 + 8}
        id={menuId}
        role="menu"
        aria-label={label}
        className="w-52 overflow-auto p-1"
        onKeyDown={handleMenuKey}
      >
        {actions.map(({ label: actionLabel, icon, run, danger }, index) => (
          <ListRow
            key={actionLabel}
            ref={index === 0 ? setFirstItem : undefined}
            role="menuitem"
            tabIndex={-1}
            density="compact"
            className={danger ? 'text-danger' : 'text-ink'}
            onClick={() => {
              close();
              run();
            }}
          >
            {createElement(icon, { 'aria-hidden': true, className: cn('size-3.5 shrink-0', !danger && 'text-muted') })}
            <span className="text-small font-medium">{actionLabel}</span>
          </ListRow>
        ))}
      </FloatingPanel>
    </>
  );
}

interface BranchControl {
  expanded: boolean;
  label: string;
  motion: ReturnType<typeof disclosureMotion>;
  expand: () => void;
  toggle: () => void;
}

interface SidebarEntryProps {
  entryId: string;
  title: string;
  icon: IconComponent;
  to: string;
  state?: Record<string, unknown>;
  selected: boolean;
  branch?: BranchControl;
  itemActions?: SidebarMenuAction[];
  onNavigate: () => void;
  favorite?: boolean;
  onFavorite?: () => void;
  children?: ReactNode;
}

function SidebarEntry({
  entryId, title, icon, to, state, selected, branch, itemActions = [], onNavigate, favorite, onFavorite, children
}: SidebarEntryProps) {
  const childId = useId();
  const actions = [...itemActions];
  if (branch) {
    actions.push({ label: branch.label, icon: ChevronRight, run: branch.toggle });
  }
  if (onFavorite) {
    actions.push({
      label: favorite ? 'Remove from Favorites' : 'Add to Favorites',
      icon: favorite ? PinOff : Pin,
      run: onFavorite
    });
  }

  return (
    <li>
      <div className={cn('sidebar-tree-row', branch && 'sidebar-tree-branch')}>
        {branch && (
          <IconButton
            size="lg"
            label={`${branch.expanded ? 'Collapse' : 'Expand'} ${title}`}
            aria-expanded={branch.expanded}
            aria-controls={childId}
            className="sidebar-tree-toggle"
            onClick={branch.toggle}
          >
            <ChevronRight />
          </IconButton>
        )}
        <Link
          to={to}
          state={state}
          onClick={(event) => {
            if (event.currentTarget.pathname === window.location.pathname &&
              !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) branch?.expand();
            onNavigate();
          }}
          aria-current={selected ? 'page' : undefined}
          className="sidebar-tree-link"
          title={title}
        >
          {createElement(icon, { 'aria-hidden': true })}
          <span className="ui-control-label min-w-0 truncate">{title}</span>
        </Link>
        <SidebarEntryMenu entryId={entryId} title={title} actions={actions} />
      </div>
      {branch && (
        <div id={childId}>
          <AnimatePresence initial={false}>
            {branch.expanded && (
              <MotionSurface
                className="flow-root overflow-clip"
                variants={branch.motion as unknown as Variants}
                initial="initial"
                animate="animate"
                exit="exit"
              >
                <div className="sidebar-tree-children">{children}</div>
              </MotionSurface>
            )}
          </AnimatePresence>
        </div>
      )}
    </li>
  );
}

interface SidebarChatListProps {
  space?: Space;
  pendingDeletes: Set<string>;
  renderChat: (chat: SidebarChat, space?: Space) => ReactNode;
  onNavigate: () => void;
}

function SidebarChatList({ space, pendingDeletes, renderChat, onNavigate }: SidebarChatListProps) {
  const preview = useSessionsPreview({ limit: CHAT_PREVIEW_LIMIT, spaceId: space?.id, quickOnly: !space });
  const page = preview.data as SidebarChat[] | { items?: SidebarChat[]; has_more?: boolean } | undefined;
  if (!page) return <SidebarListStatus query={preview} label="chats" />;

  const chats = (Array.isArray(page) ? page : page.items || [])
    .filter((chat) => !pendingDeletes.has(chat.id))
    .slice(0, CHAT_PREVIEW_LIMIT);
  const hasMore = Array.isArray(page) ? page.length > CHAT_PREVIEW_LIMIT : Boolean(page.has_more);
  const historyLink = `${space ? `/s/${space.id}` : QUICK_CHAT_PATH}?tab=chats`;

  return (
    <>
      {chats.length ? <ul>{chats.map((chat) => renderChat(chat, space))}</ul>
        : <p className="px-2 py-1 text-small text-muted">No saved chats yet.</p>}
      {hasMore && <Link to={historyLink} onClick={onNavigate} className="sidebar-tree-more-results">View all chats</Link>}
    </>
  );
}

export interface SidebarWorkspaceProps {
  accountId?: string;
  route: WorkspaceRoute;
  expansion: ExpansionState | null;
  setExpansion: (expansion: ExpansionState) => void;
  onNavigate: () => void;
  onSpaceAction: (space: Space, mode: 'edit' | 'delete') => void;
  onEditChat: (chat: ChatSession) => void;
  onDeleteChat: (chat: ChatSession, spaceId?: string | null) => void;
}

export function SidebarWorkspace({
  accountId, route, expansion, setExpansion, onNavigate, onSpaceAction, onEditChat, onDeleteChat
}: SidebarWorkspaceProps) {
  const rawFavorites = usePreferencesStore(selectFavorites);
  const favorites = rawFavorites.map((entry) => `${entry.kind}:${entry.id}`);
  const { pathname, state } = useLocation();
  const locationState = state as { spaceId?: string | null } | null;
  const motion = disclosureMotion(usePrefersReducedMotion());
  const tree = useRef<HTMLDivElement | null>(null);
  const pendingDeletes = usePendingDeletes((s) => s.ids) as Set<string>;
  const { kind, sessionId, spaceId, spacesQuery, sessionQuery } = route;

  const spaces = orderSpacesByActivity(spacesQuery.data || [], pendingDeletes);
  const spacesById = new Map(spaces.map((space) => [space.id, space]));
  const pinnedIds = favorites.filter((entry) => entry.startsWith('chat:')).map((entry) => entry.slice(5));
  const pinsQuery = usePinnedSessions(accountId, pinnedIds);
  const pinnedChats = new Map(((pinsQuery.data || []) as SidebarChat[]).map((chat) => [chat.id, chat]));
  const inQuick = kind === 'quick-history' || (kind === 'saved-chat' && !spaceId &&
    (Boolean(sessionQuery.data?.session) || locationState?.spaceId === null));
  const activeBranch = spaceId ? `space:${spaceId}` : inQuick ? 'quick' : 'workspace';
  const openBranch = expansion?.accountId === accountId && expansion?.pathname === pathname
    ? expansion.entry
    : activeBranch;
  const workspaceOpen = openBranch === 'workspace' ||
    Boolean(openBranch?.startsWith('space:') && !favorites.includes(openBranch));

  function setOpenBranch(entry: string | null) {
    // A click can land while the next route is suspended. Scope it to the
    // address the browser has already navigated to.
    setExpansion({ accountId, pathname: window.location.pathname, entry });
  }

  async function toggleFavorite(entry: string) {
    const preferences = usePreferencesStore.getState();
    if (preferences.status !== 'ready' || preferences.pendingFavorite) {
      if (preferences.status !== 'ready') toast.error('Account favorites are unavailable.');
      return;
    }
    const isFavorite = favorites.includes(entry);
    try {
      await preferences.setFavorite(entry, !isFavorite);
    } catch (error) {
      const message = error instanceof Error ? error.message : undefined;
      toast.error(message || 'Could not update Favorites.');
      return;
    }
    if (isFavorite && entry === activeBranch && openBranch === null) {
      setOpenBranch('workspace');
    }
    requestAnimationFrame(() => {
      const actions = Array.from(tree.current?.querySelectorAll<HTMLElement>('[data-sidebar-action]') || []);
      const matching = actions.find((button) => button.dataset.sidebarAction === entry);
      (matching || actions.find((button) => button.dataset.sidebarAction === 'workspace'))?.focus();
    });
  }

  function branch(entry: string, label: string): BranchControl {
    const isOpen = entry === 'workspace' ? workspaceOpen : openBranch === entry;
    const parent = entry.startsWith('space:') && !favorites.includes(entry) ? 'workspace' : null;
    return {
      expanded: isOpen,
      label: `${isOpen ? 'Hide' : 'Show'} ${label}`,
      motion,
      expand: () => setOpenBranch(entry),
      toggle: () => setOpenBranch(isOpen ? parent : entry)
    };
  }

  function renderChat(chat: SidebarChat, space?: Space) {
    const entryId = `chat:${chat.id}`;
    return (
      <SidebarEntry
        key={entryId}
        entryId={entryId}
        title={chat.title || 'Untitled chat'}
        icon={MessageCircle}
        to={`/c/${chat.id}`}
        state={{ spaceId: chat.space_id ?? space?.id ?? null, spaceName: chat.space_name || space?.name }}
        selected={sessionId === chat.id}
        itemActions={[
          { label: 'Edit chat title', icon: Pencil, run: () => onEditChat(chat) },
          { label: 'Delete chat', icon: Trash2, danger: true, run: () => onDeleteChat(chat, chat.space_id ?? space?.id) }
        ]}
        favorite={favorites.includes(entryId)}
        onFavorite={() => toggleFavorite(entryId)}
        onNavigate={onNavigate}
      />
    );
  }

  function renderSpace(space: Space) {
    const entryId = `space:${space.id}`;
    return (
      <SidebarEntry
        key={entryId}
        entryId={entryId}
        title={space.name}
        icon={getSpaceIcon(space.icon).Icon as IconComponent}
        to={`/s/${space.id}`}
        selected={kind === 'space' && spaceId === space.id}
        branch={branch(entryId, 'chats')}
        itemActions={[
          { label: 'Edit Space', icon: Pencil, run: () => onSpaceAction(space, 'edit') },
          { label: 'Delete Space', icon: Trash2, danger: true, run: () => onSpaceAction(space, 'delete') }
        ]}
        favorite={favorites.includes(entryId)}
        onFavorite={() => toggleFavorite(entryId)}
        onNavigate={onNavigate}
      >
        <SidebarChatList space={space} pendingDeletes={pendingDeletes}
          renderChat={renderChat} onNavigate={onNavigate} />
      </SidebarEntry>
    );
  }

  const favoriteRows = favorites.flatMap((entry) => {
    const [type, id] = entry.split(':');
    if (type === 'space') {
      const space = spacesById.get(id);
      return space ? [renderSpace(space)] : [];
    }
    const pinnedChat = pinnedChats.get(id);
    return pinnedChat && !pendingDeletes.has(id) ? [renderChat(pinnedChat)] : [];
  });
  const unpinnedSpaces = spaces.filter((space) => !favorites.includes(`space:${space.id}`));
  const showPinnedStatus = pinnedIds.length > 0 && (pinsQuery.isPending || pinsQuery.isError);
  const loadingSpaces = favorites.some((entry) => entry.startsWith('space:')) && !spacesQuery.data;

  return (
    <div className="sidebar-workspace" ref={tree}>
      <nav aria-label="Workspace tree">
        <h2 className="sidebar-tree-heading">Workspace</h2>
        <ul>
          <SidebarEntry
            entryId="workspace" title="Spaces" icon={Grid2X2} to="/"
            selected={kind === 'spaces'} branch={branch('workspace', 'Spaces')}
            onNavigate={onNavigate}
          >
            {unpinnedSpaces.length ? <ul>{unpinnedSpaces.map(renderSpace)}</ul>
              : <SidebarListStatus query={spacesQuery} label="Spaces"
                  empty={spaces.length ? 'All Spaces are in Favorites.' : 'No Spaces yet.'} />}
          </SidebarEntry>
          <SidebarEntry
            entryId="quick" title="Quick Chat" icon={MessageCircle} to={QUICK_CHAT_PATH}
            selected={kind === 'quick-history'} branch={branch('quick', 'chats')}
            onNavigate={onNavigate}
          >
            <SidebarChatList pendingDeletes={pendingDeletes}
              renderChat={renderChat} onNavigate={onNavigate} />
          </SidebarEntry>
          <SidebarEntry
            entryId="files" title="Files" icon={FolderOpen} to="/files"
            selected={kind === 'files'} onNavigate={onNavigate}
          />
        </ul>
      </nav>
      <nav aria-label="Favorites" className="sidebar-tree-favorites">
        <h2 className="sidebar-tree-heading"><Pin aria-hidden="true" /> Favorites</h2>
        {favoriteRows.length > 0 && <ul>{favoriteRows}</ul>}
        {showPinnedStatus && <SidebarListStatus query={pinsQuery} label="pinned chats" />}
        {loadingSpaces && <SidebarListStatus query={spacesQuery} label="pinned Spaces" />}
        {!favoriteRows.length && !showPinnedStatus && !loadingSpaces && (
          <p className="px-2 py-1 text-small text-muted">Pin a Space or chat from its menu.</p>
        )}
      </nav>
    </div>
  );
}
