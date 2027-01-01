import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Archive, Check, MessageCircle, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  useDeleteSession,
  useInfiniteSessions,
  useRenameSession,
  useSearchSessions,
  useShowVersion
} from '../../hooks/useSessions';
import { deleteWithUndo, usePendingDeletes } from '../../lib/deleteWithUndo';
import { getSpaceIcon } from '../../lib/spaceIcons';
import { formatRelative, getSessionGroup } from '../../lib/format';
import {
  SearchModalEmpty,
  SearchModalShell,
  SearchResultItem
} from '../overlays/SearchModalShell';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { ChatActionsMenu } from './ChatActionsMenu';

interface ArchiveSessionItem {
  id: string;
  title?: string | null;
  space_id?: string | null;
  space_name?: string | null;
  updated_at?: string | null;
  created_at?: string | null;
}

interface ArchiveSearchHit {
  session_id: string;
  version_id?: string | null;
  title?: string | null;
  snippet?: string | null;
  space_id?: string | null;
  space_name?: string | null;
  updated_at?: string | null;
}

interface EditingState {
  id: string;
  title: string;
}

export interface ChatArchiveModalProps {
  open: boolean;
  onClose: () => void;
  spaceId?: string | null;
  quickOnly?: boolean;
  title?: string;
  spaceIcon?: string;
  scopeLabel?: string;
}

const formatArchiveTime = (dateValue: string | null | undefined): string => {
  if (!dateValue) return '';
  const group = getSessionGroup(dateValue);
  const rel = formatRelative(dateValue);
  return !group || group === 'Older' ? rel : `${group} · ${rel}`;
};

/**
 * Virtualized, cursor-paginated archive & scoped hybrid search modal sharing the Global Search shell.
 */
export const ChatArchiveModal = ({
  open,
  onClose,
  spaceId = null,
  quickOnly = false,
  title = 'All chats',
  spaceIcon,
  scopeLabel = 'Quick Chats'
}: ChatArchiveModalProps) => {
  const navigate = useNavigate();
  const pendingDeletes = usePendingDeletes((state) => state.ids);
  const rename = useRenameSession();
  const remove = useDeleteSession();
  const { mutateAsync: showVersion } = useShowVersion();

  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setDebouncedQuery('');
    setActiveIndex(0);
    setEditing(null);
  }, [open]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  const trimmed = query.trim();
  const isSearching = trimmed.length >= 1;
  const searchQuery = useSearchSessions(debouncedQuery, {
    spaceId,
    quickOnly,
    limit: 40,
    minLength: 1
  });
  const infiniteQuery = useInfiniteSessions({
    spaceId,
    quickOnly,
    limit: 25,
    enabled: open && !isSearching
  });

  const allSessions = useMemo<ArchiveSessionItem[]>(() => {
    const seen = new Set<string>();
    const list: ArchiveSessionItem[] = [];
    const pages = (infiniteQuery.data?.pages || []) as Array<{ items?: ArchiveSessionItem[] }>;
    for (const page of pages) {
      for (const item of page.items || []) {
        if (pendingDeletes.has(item.id) || seen.has(item.id)) continue;
        seen.add(item.id);
        list.push(item);
      }
    }
    return list;
  }, [infiniteQuery.data, pendingDeletes]);

  const searchHits = useMemo<ArchiveSearchHit[]>(
    () => ((searchQuery.data || []) as ArchiveSearchHit[]).filter((hit) => !pendingDeletes.has(hit.session_id)),
    [searchQuery.data, pendingDeletes]
  );

  const visibleItems: Array<ArchiveSearchHit | ArchiveSessionItem> = isSearching ? searchHits : allSessions;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = infiniteQuery;

  const rowVirtualizer = useVirtualizer({
    count: isSearching ? 0 : allSessions.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => 48,
    overscan: 8,
    initialRect: { width: 640, height: 420 },
    measureElement: (el) => el.getBoundingClientRect().height || 48,
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return undefined;
      const update = () => {
        const rect = el.getBoundingClientRect();
        cb({ width: rect.width || 640, height: rect.height || 420 });
      };
      update();
      if (typeof ResizeObserver === 'undefined') return undefined;
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }
  });

  const virtualRows = rowVirtualizer.getVirtualItems();

  useEffect(() => {
    if (isSearching || !hasNextPage || isFetchingNextPage || virtualRows.length === 0) return;
    const last = virtualRows[virtualRows.length - 1];
    if (last && last.index >= allSessions.length - 5) {
      fetchNextPage();
    }
  }, [isSearching, virtualRows, allSessions.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

  useEffect(() => {
    setActiveIndex((index) =>
      visibleItems.length === 0 ? 0 : Math.min(index, visibleItems.length - 1)
    );
  }, [visibleItems.length]);

  const openSearchHit = async (hit: ArchiveSearchHit) => {
    onClose();
    if (hit.version_id) {
      await showVersion({ sessionId: hit.session_id, messageId: hit.version_id }).catch(() => {});
    }
    navigate(`/c/${hit.session_id}`, { state: { spaceId: hit.space_id || spaceId, spaceName: hit.space_name } });
  };

  const openSession = (session: ArchiveSessionItem) => {
    onClose();
    navigate(`/c/${session.id}`, { state: { spaceId: session.space_id || spaceId, spaceName: session.space_name } });
  };

  const handleDelete = (sessionId: string) => {
    deleteWithUndo({
      id: sessionId,
      message: 'Chat deleted.',
      commit: () => remove.mutateAsync(sessionId),
      errorMessage: 'Could not delete the chat.'
    });
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (visibleItems.length === 0) return;
      const next = (activeIndex + 1) % visibleItems.length;
      setActiveIndex(next);
      if (!isSearching) rowVirtualizer.scrollToIndex(next, { align: 'auto' });
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (visibleItems.length === 0) return;
      const next = (activeIndex - 1 + visibleItems.length) % visibleItems.length;
      setActiveIndex(next);
      if (!isSearching) rowVirtualizer.scrollToIndex(next, { align: 'auto' });
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      if (!isSearching && allSessions.length > 0) rowVirtualizer.scrollToIndex(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      const lastIdx = Math.max(visibleItems.length - 1, 0);
      setActiveIndex(lastIdx);
      if (!isSearching && allSessions.length > 0) rowVirtualizer.scrollToIndex(lastIdx);
      return;
    }
    if (event.key === 'Enter' && visibleItems[activeIndex]) {
      event.preventDefault();
      const item = visibleItems[activeIndex];
      if (isSearching) void openSearchHit(item as ArchiveSearchHit);
      else openSession(item as ArchiveSessionItem);
    }
  };

  const isSearchPending = isSearching && (debouncedQuery !== trimmed || searchQuery.isPending);
  const statusText = isSearchPending
    ? 'Searching chat history…'
    : !isSearching && isFetchingNextPage
      ? 'Loading older chats…'
      : '';

  return (
    <SearchModalShell
      open={open}
      onClose={onClose}
      ariaLabel={title}
      inputRef={inputRef}
      listRef={listRef}
      listId="archive-chat-list"
      query={query}
      onQueryChange={(val) => {
        setQuery(val);
        setActiveIndex(0);
      }}
      onInputKeyDown={handleInputKeyDown}
      inputAriaLabel={`Search ${scopeLabel}`}
      scope={spaceId ? { name: scopeLabel, Icon: getSpaceIcon(spaceIcon).Icon } : undefined}
      placeholder={spaceId ? 'Search chats in this Space…' : `Search titles, messages, or topics in ${scopeLabel}…`}
      activeIndex={activeIndex}
      itemCount={visibleItems.length}
      statusText={statusText}
    >
      <div className="chat-archive">
      {isSearching ? (
        isSearchPending ? null : searchQuery.isError ? (
          <SearchModalEmpty
            title="Could not search chat history"
            detail="Check the backend connection and try again."
          />
        ) : searchHits.length === 0 ? (
          <SearchModalEmpty
            title={`No matches for “${trimmed}”`}
            detail="Try different words. Search looks at titles, messages, and topics."
          />
        ) : (
          <div role="group" aria-label="Matching chats">
            <h3 className="chat-archive-heading"><Archive aria-hidden="true" /> Matching chats</h3>
            {searchHits.map((hit, idx) => (
              <SearchResultItem
                key={hit.session_id}
                id={`archive-chat-list-item-${idx}`}
                index={idx}
                selected={idx === activeIndex}
                icon={MessageCircle}
                label={hit.title || 'Untitled chat'}
                time={formatArchiveTime(hit.updated_at)}
                detail={hit.snippet || ''}
                onMouseMove={() => setActiveIndex(idx)}
                onClick={() => openSearchHit(hit)}
              />
            ))}
          </div>
        )
      ) : infiniteQuery.isPending ? (
        <p className="workspace-search-status" role="status">Loading chats…</p>
      ) : infiniteQuery.isError && allSessions.length === 0 ? (
        <div className="workspace-search-empty">
          <p className="text-body font-semibold">Could not load chats</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => infiniteQuery.refetch()}>
            Retry
          </Button>
        </div>
      ) : allSessions.length === 0 ? (
        <SearchModalEmpty title="No chats yet" detail={`No saved chats in ${scopeLabel}.`} />
      ) : (
        <div role="group" aria-label={spaceId ? 'Recent chats' : scopeLabel}>
          <h3 className="chat-archive-heading"><Archive aria-hidden="true" /> {spaceId ? 'Recent chats' : scopeLabel}</h3>
          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              position: 'relative',
              width: '100%'
            }}
          >
            {virtualRows.map((vRow) => {
              const chat = allSessions[vRow.index];
              if (!chat) return null;
              const label = chat.title || 'Untitled chat';
              const isEditing = editing?.id === chat.id;

              return (
                <div
                  key={chat.id}
                  data-index={vRow.index}
                  ref={rowVirtualizer.measureElement}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    transform: `translateY(${vRow.start}px)`
                  }}
                >
                  {isEditing && editing ? (
                    <form
                      className="chat-history-edit"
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
                            onSuccess: () =>
                              setEditing((curr) => (curr?.id === chat.id ? null : curr)),
                            onError: (err: Error) => toast.error(err.message || 'Could not rename the chat.')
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
                        size="md"
                        autoFocus
                        maxLength={255}
                        value={editing.title}
                        readOnly={rename.isPending}
                        onChange={(event) => setEditing({ id: chat.id, title: event.target.value })}
                      />
                      <IconButton className="chat-save-title" type="submit" label="Save title" disabled={!editing.title.trim() || rename.isPending}>
                        <Check />
                      </IconButton>
                      <IconButton label="Cancel rename" onClick={() => setEditing(null)}>
                        <X />
                      </IconButton>
                    </form>
                  ) : (
                    <SearchResultItem
                      id={`archive-chat-list-item-${vRow.index}`}
                      index={vRow.index}
                      selected={vRow.index === activeIndex}
                      icon={MessageCircle}
                      label={label}
                      time={formatArchiveTime(chat.updated_at || chat.created_at)}
                      onMouseMove={() => setActiveIndex(vRow.index)}
                      onClick={() => openSession(chat)}
                      aside={
                        <span
                          className="shrink-0"
                          onClick={(event) => event.stopPropagation()}
                        >
                          <ChatActionsMenu
                            size="sm"
                            title={label}
                            onRename={() => setEditing({ id: chat.id, title: chat.title || '' })}
                            onDelete={() => handleDelete(chat.id)}
                          />
                        </span>
                      }
                    />
                  )}
                </div>
              );
            })}
          </div>

          {hasNextPage && (
            <div className="chat-archive-footer">
              <Button
                variant="outline"
                size="sm"
                disabled={isFetchingNextPage}
                onClick={() => fetchNextPage()}
              >
                {isFetchingNextPage ? 'Loading more…' : 'Load more'}
              </Button>
            </div>
          )}
        </div>
      )}
      </div>
    </SearchModalShell>
  );
};
