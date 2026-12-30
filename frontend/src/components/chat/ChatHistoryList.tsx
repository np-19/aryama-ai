import { useState } from 'react';
import { Link } from 'react-router';
import { Check, MessageCircle, X } from 'lucide-react';
import { toast } from 'sonner';
import { useDeleteSession, useRenameSession } from '../../hooks/useSessions';
import { deleteWithUndo } from '../../lib/deleteWithUndo';
import { formatDateTime, formatRelative } from '../../lib/format';
import { Input } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { ChatActionsMenu } from './ChatActionsMenu';

export interface ChatHistorySession {
  id: string;
  title?: string | null;
  space_id?: string | null;
  space_name?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

export interface ChatHistoryListProps {
  sessions: ChatHistorySession[];
  spaceId?: string | null;
  spaceName?: string | null;
}

interface EditingState {
  id: string;
  title: string;
}

export const ChatHistoryList = ({
  sessions,
  spaceId = null,
  spaceName
}: ChatHistoryListProps) => {
  const [editing, setEditing] = useState<EditingState | null>(null);
  const rename = useRenameSession();
  const remove = useDeleteSession();

  return (
    <ul>
      {sessions.map((chat) => {
        const title = chat.title || 'Untitled chat';
        const timestamp = chat.updated_at || chat.created_at;
        return (
          <li key={chat.id} className="workspace-list-row group">
            {editing?.id === chat.id ? (
              <form
                className="flex min-w-0 flex-1 items-center gap-2 p-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  const value = editing.title.trim();
                  if (!value || rename.isPending) return;
                  if (value === chat.title) {
                    setEditing(null);
                    return;
                  }
                  rename.mutate(
                    { sessionId: chat.id, title: value },
                    {
                      onSuccess: () => setEditing((current) => (current?.id === chat.id ? null : current)),
                      onError: (error: Error) => toast.error(error.message || 'Could not rename the chat.')
                    }
                  );
                }}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') return;
                  event.stopPropagation();
                  setEditing(null);
                }}
              >
                <Input
                  aria-label="Chat title"
                  size="lg"
                  autoFocus
                  maxLength={255}
                  value={editing.title}
                  readOnly={rename.isPending}
                  onChange={(event) => setEditing({ id: chat.id, title: event.target.value })}
                />
                <IconButton
                  type="submit"
                  label="Save title"
                  disabled={!editing.title.trim() || rename.isPending}
                >
                  <Check />
                </IconButton>
                <IconButton label="Cancel rename" onClick={() => setEditing(null)}>
                  <X />
                </IconButton>
              </form>
            ) : (
              <>
                <Link
                  to={`/c/${chat.id}`}
                  className="workspace-list-link"
                  state={{ spaceId: chat.space_id || spaceId, spaceName: chat.space_name || spaceName }}
                >
                  <span className="workspace-row-glyph">
                    <MessageCircle aria-hidden="true" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-small font-medium">{title}</span>
                  </span>
                  {timestamp && (
                    <time
                      dateTime={timestamp}
                      title={formatDateTime(timestamp)}
                      className="shrink-0 font-mono text-caption tabular-nums text-muted"
                    >
                      {formatRelative(timestamp)}
                    </time>
                  )}
                </Link>
                <div className="shrink-0 pr-1.5 transition-opacity sm:pr-2 sm:opacity-60 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                  <ChatActionsMenu
                    size="sm"
                    title={title}
                    onRename={() => setEditing({ id: chat.id, title: chat.title || '' })}
                    onDelete={() => {
                      deleteWithUndo({
                        id: chat.id,
                        message: 'Chat deleted.',
                        commit: () => remove.mutateAsync(chat.id),
                        errorMessage: 'Could not delete the chat.'
                      });
                    }}
                  />
                </div>
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
};
