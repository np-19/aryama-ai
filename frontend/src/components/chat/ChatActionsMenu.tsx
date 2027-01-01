import { useCallback, useRef, useState } from 'react';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { cn } from '../../lib/cn';
import { FloatingPanel } from '../ui/Floating';
import { IconButton } from '../ui/IconButton';
import { ListRow } from '../ui/ListRow';

export interface ChatActionsMenuProps {
  title: string;
  onRename: () => void;
  onDelete: () => void;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

/**
 * Overflow menu grouping Rename and Delete actions under a single menu icon.
 */
export const ChatActionsMenu = ({
  title,
  onRename,
  onDelete,
  size = 'sm',
  className
}: ChatActionsMenuProps) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);
  useFloatingDismiss([triggerRef, panelRef], open, close);

  return (
    <>
      <IconButton
        ref={triggerRef}
        size={size}
        label={`Actions for ${title}`}
        title="Chat actions"
        aria-haspopup="menu"
        aria-expanded={open}
        className={cn('chat-more-trigger', className)}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((current) => !current);
        }}
      >
        <MoreHorizontal />
      </IconButton>

      <FloatingPanel
        open={open}
        anchorRef={triggerRef}
        panelRef={panelRef}
        width={156}
        height={142}
        role="menu"
        aria-label={`Actions for ${title}`}
        className="chat-popover w-[9.75rem]"
      >
        <p className="chat-popover-heading">Chat actions</p>
        <ListRow
          role="menuitem"
          density="compact"
          className="text-ink"
          onClick={() => {
            close();
            onRename();
          }}
        >
          <Pencil aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
          <span className="text-small font-medium">Rename</span>
        </ListRow>
        <ListRow
          role="menuitem"
          density="compact"
          className="chat-delete-action text-danger hover:text-danger"
          onClick={() => {
            close();
            onDelete();
          }}
        >
          <Trash2 aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="text-small font-medium">Delete</span>
        </ListRow>
      </FloatingPanel>
    </>
  );
};
