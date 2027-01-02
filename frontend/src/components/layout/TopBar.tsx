import { useCallback, useId, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Link2, ListTree, PanelLeft, PanelLeftClose, PanelLeftOpen, Pencil, Search, Trash2 } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import { SpaceIcon } from '../spaces/SpaceIcon';
import { EditChatTitleDialog } from '../chat/EditChatTitleDialog';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { ListRow } from '../ui/ListRow';
import { MenuPopover } from '../ui/Menu';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { useDeleteSession } from '../../hooks/useSessions';
import { deleteWithUndo } from '../../lib/deleteWithUndo';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { shortcut } from '../../lib/keys';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import type { WorkspaceRoute } from './Sidebar';

const SidebarPanelIcon = ({ open }: { open: boolean }) => {
  const HoverIcon = open ? PanelLeftClose : PanelLeftOpen;
  return (
    <>
      <PanelLeft className="sidebar-panel-icon-default" aria-hidden="true" />
      <HoverIcon className="sidebar-panel-icon-hover" aria-hidden="true" />
    </>
  );
};

interface ChatTitleMenuProps {
  sessionId?: string | null;
  title: string;
  authenticated: boolean;
  spaceId?: string | null;
  spaceName?: string | null;
  spaceIcon?: string | null;
  loading: boolean;
}

function ChatTitleMenu({ sessionId, title, authenticated, spaceId, spaceName, spaceIcon, loading }: ChatTitleMenuProps) {
  const navigate = useNavigate();
  const remove = useDeleteSession();
  const [open, setOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const backPath = spaceId ? `/s/${spaceId}?tab=chats` : QUICK_CHAT_PATH;

  const close = useCallback(() => {
    setOpen(false);
    if (wrapper.current?.contains(document.activeElement)) trigger.current?.focus();
  }, []);
  useFloatingDismiss([wrapper], open, close);

  const copyLink = async () => {
    close();
    try {
      await navigator.clipboard.writeText(window.location.href);
      toast.success('Link copied');
    } catch {
      toast.error('Could not copy link');
    }
  };

  const handleDelete = () => {
    if (!sessionId) return;
    close();
    navigate(backPath, { replace: true });
    deleteWithUndo({
      id: sessionId,
      message: `Deleted “${title}”`,
      commit: () => remove.mutateAsync(sessionId),
      errorMessage: 'Could not delete the chat.'
    });
  };

  return (
    <div
      ref={wrapper}
      className="workspace-topbar-chat"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Button
        ref={trigger}
        variant="ghost"
        className="workspace-topbar-chat-trigger"
        title={title}
        disabled={loading}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="workspace-topbar-label">{title}</span>
        <ChevronDown aria-hidden="true" />
      </Button>
      <MenuPopover open={open} placement="start" id={panelId} role="menu" aria-label={`Options for ${title}`} className="w-56">
        <ListRow
          as={Link}
          to={backPath}
          role="menuitem"
          density="compact"
          onClick={close}
          className="min-h-10 text-ink"
        >
          {spaceId ? <SpaceIcon name={spaceIcon} className="workspace-topbar-space-icon" /> : <ArrowLeft aria-hidden="true" className="workspace-topbar-space-icon" />}
          <span className="min-w-0">
            <span className="block truncate text-small font-medium">
              {spaceId ? spaceName || 'Space chats' : 'Back to Quick Chat'}
            </span>
          </span>
        </ListRow>
        <ListRow
          role="menuitem"
          density="compact"
          className="min-h-10 text-ink"
          onClick={() => void copyLink()}
        >
          <Link2 aria-hidden="true" className="workspace-topbar-space-icon" />
          <span className="text-small font-medium">Copy link</span>
        </ListRow>
        {authenticated && sessionId && (
          <>
            <div className="my-1 border-t border-line" role="separator" />
            <ListRow
              role="menuitem"
              density="compact"
              className="min-h-10 text-ink"
              onClick={() => {
                close();
                setRenameOpen(true);
              }}
            >
              <Pencil aria-hidden="true" className="workspace-topbar-space-icon" />
              <span className="text-small font-medium">Rename</span>
            </ListRow>
            <ListRow
              role="menuitem"
              density="compact"
              className="chat-delete-action min-h-10 text-danger hover:text-danger"
              onClick={handleDelete}
            >
              <Trash2 aria-hidden="true" className="size-4 shrink-0" />
              <span className="text-small font-medium">Delete</span>
            </ListRow>
          </>
        )}
      </MenuPopover>
      {authenticated && sessionId && (
        <EditChatTitleDialog
          chat={{ id: sessionId, title }}
          open={renameOpen}
          onClose={() => setRenameOpen(false)}
        />
      )}
    </div>
  );
}

export const TopBar = ({ route }: { route: WorkspaceRoute }) => {
  const { kind, authenticated, sessionId, sessionQuery, spaceId, spaceName, spaceIcon } = route;
  const inChat = kind === 'saved-chat';
  const chatTitle = sessionQuery.data?.session?.title ||
    (sessionQuery.isLoading ? 'Loading chat…' : 'Untitled chat');
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const toggleSidebarCollapsed = useUIStore((state) => state.toggleSidebarCollapsed);
  const inspectorTab = useUIStore((state) => state.inspectorTab);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const isStreaming = useChatStore((state) => state.isStreaming);

  return (
    <header className={`workspace-topbar workspace-topbar-route${inChat ? ' workspace-topbar--conversation' : ''}`}>
      <div className="workspace-topbar-inner">
        <div className="workspace-topbar-context">
          <IconButton
            id="open-workspace-sidebar"
            label="Show sidebar"
            title={`Show sidebar (${shortcut('mod', 'B')})`}
            size="md"
            className="workspace-sidebar-expand md:hidden"
            aria-expanded={sidebarOpen}
            aria-controls={sidebarOpen ? 'workspace-navigation' : undefined}
            onClick={toggleSidebar}
          >
            <SidebarPanelIcon open={sidebarOpen} />
          </IconButton>
          {sidebarCollapsed && (
            <IconButton
              id="toggle-workspace-sidebar"
              label="Show sidebar"
              title="Show sidebar"
              size="md"
              className="workspace-sidebar-expand hidden md:inline-flex"
              aria-expanded="false"
              onClick={toggleSidebarCollapsed}
            >
              <SidebarPanelIcon open={false} />
            </IconButton>
          )}
          {inChat && (
            <ChatTitleMenu
              key={sessionId}
              sessionId={sessionId}
              authenticated={authenticated}
              title={chatTitle}
              spaceId={spaceId}
              spaceName={spaceName}
              spaceIcon={spaceIcon}
              loading={!spaceId && Boolean(sessionQuery.isLoading)}
            />
          )}
        </div>

        <div className="workspace-topbar-actions">
          {sidebarCollapsed && (
            <IconButton
              size="md"
              label="Search"
              title={`Search (${shortcut('mod', 'K')})`}
              className="workspace-sidebar-expand hidden md:inline-flex"
              onClick={() => setCommandOpen(true)}
            >
              <Search aria-hidden="true" />
            </IconButton>
          )}
          {(inChat || inspectorTab) && (
            <IconButton
              label="Inspector"
              size="md"
              aria-expanded={Boolean(inspectorTab)}
              aria-controls={inspectorTab ? 'chat-inspector' : undefined}
              aria-describedby={isStreaming ? 'workspace-topbar-stream-status' : undefined}
              title={`Toggle inspector (${shortcut('mod', 'J')})`}
              onClick={() => toggleInspector()}
              className="workspace-topbar-control"
            >
              <ListTree aria-hidden="true" />
              {isStreaming && <span className="workspace-topbar-live-dot" aria-hidden="true" />}
            </IconButton>
          )}
          {(inChat || inspectorTab) && isStreaming && (
            <span id="workspace-topbar-stream-status" className="sr-only">Response in progress</span>
          )}
        </div>
      </div>
    </header>
  );
};
