import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  AlertTriangle,
  ArrowUpToLine,
  Check,
  CheckCircle,
  Clock,
  Lock,
  Pencil,
  Trash2,
  Unlock
} from 'lucide-react';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { FieldLabel, SearchField, Select, Textarea } from '../ui/Field';
import { deleteWithUndo, usePendingDeletes } from '../../lib/deleteWithUndo';
import {
  useCreateMemory,
  useDeleteMemory,
  useMemories,
  useMemoryConflicts,
  useResolveMemoryConflict,
  useUpdateMemory
} from '../../hooks/useMemories';
import { MEMORY_CATEGORIES } from '../../lib/constants';
import { formatRelative } from '../../lib/format';
import { IconButton } from '../ui/IconButton';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Tag } from '../ui/Tag';
import type { MemoryConflict, MemoryItem } from '../../types/api';

interface MemoryEntry extends MemoryItem {
  source_session_id?: string | null;
}

interface MemoryConflictEntry extends MemoryConflict {
  rationale?: string | null;
}

export interface MemoryManagerProps {
  active?: boolean;
  spaceId?: string | null;
  spaceName?: string | null;
}

type MemorySubTab = 'facts' | 'conflicts';

const CATEGORY_OPTIONS = MEMORY_CATEGORIES.map((c: string) => ({
  value: c,
  label: c.charAt(0).toUpperCase() + c.slice(1)
}));
const EXPIRY_OPTIONS = [
  { value: '', label: 'Never' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' }
];

/**
 * Reusable memory management panel parameterized by scope.
 * When `spaceId` is null, manages Global memories only.
 * When `spaceId` is set, manages memories scoped strictly to that Space.
 */
export const MemoryManager = ({ active = true, spaceId = null, spaceName = null }: MemoryManagerProps) => {
  const isSpaceMode = Boolean(spaceId);
  const [subTab, setSubTab] = useState<MemorySubTab>('facts');
  const [search, setSearch] = useState('');

  // Create form state
  const [showForm, setShowForm] = useState(false);
  const [fact, setFact] = useState('');
  const [category, setCategory] = useState<string>(isSpaceMode ? 'project' : 'preference');
  const [formTtlDays, setFormTtlDays] = useState('');
  const [formLocked, setFormLocked] = useState(true);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editCategory, setEditCategory] = useState<string>('preference');

  const memoriesQuery = useMemories({
    spaceId: isSpaceMode ? spaceId ?? undefined : undefined,
    scope: isSpaceMode ? 'space' : 'global',
    enabled: active && subTab !== 'conflicts'
  });

  const conflictsQuery = useMemoryConflicts({
    spaceId: isSpaceMode ? spaceId ?? undefined : undefined,
    scope: isSpaceMode ? undefined : 'global',
    enabled: active
  });

  const createMemory = useCreateMemory();
  const updateMemory = useUpdateMemory();
  const deleteMemory = useDeleteMemory();
  const resolveConflict = useResolveMemoryConflict();

  const pendingDeletes = usePendingDeletes((state) => state.ids);
  const memories = useMemo<MemoryEntry[]>(
    () => ((memoriesQuery.data as MemoryEntry[] | undefined) || []).filter((m) => !pendingDeletes.has(m.id)),
    [memoriesQuery.data, pendingDeletes]
  );
  const conflicts = (conflictsQuery.data as MemoryConflictEntry[] | undefined) || [];

  const filteredMemories = useMemo(() => {
    if (!search.trim()) return memories;
    const q = search.toLowerCase();
    return memories.filter(
      (m) =>
        m.fact?.toLowerCase().includes(q) ||
        (m.category && m.category.toLowerCase().includes(q))
    );
  }, [memories, search]);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const trimmed = fact.trim();
    if (!trimmed) return;
    try {
      await createMemory.mutateAsync({
        fact: trimmed,
        category,
        space_id: isSpaceMode ? spaceId : null,
        ttl_days: formTtlDays ? parseInt(formTtlDays, 10) : null,
        is_locked: formLocked
      });
      setFact('');
      setFormTtlDays('');
      setShowForm(false);
    } catch {
      /* handled in hook */
    }
  };

  const handleStartEdit = (m: MemoryEntry) => {
    setEditingId(m.id);
    setEditDraft(m.fact);
    setEditCategory(m.category || 'preference');
  };

  const handleSaveEdit = async (id: string) => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    try {
      await updateMemory.mutateAsync({
        id,
        fact: trimmed,
        category: editCategory
      });
      setEditingId(null);
    } catch {
      /* handled in hook */
    }
  };

  const [deleteId, setDeleteId] = useState<string | null>(null);
  const handleForget = (memory: MemoryEntry, everywhere: boolean) => {
    setDeleteId(null);
    deleteWithUndo({
      id: memory.id,
      message: everywhere ? 'Forgetting across chats.' : 'Saved fact removed. Chat history is unchanged.',
      commit: () => deleteMemory.mutateAsync({ id: memory.id, everywhere }),
      errorMessage: 'Could not forget the memory.'
    });
  };

  return (
    <div className="space-y-4">
      <div className="memory-toolbar flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <SegmentedControl
          ariaLabel="Memory view"
          value={subTab}
          onChange={(value) => setSubTab(value as MemorySubTab)}
          className="self-start"
          options={[
            { value: 'facts', label: 'Facts' },
            {
              value: 'conflicts',
              label: 'Conflicts',
              badge: conflicts.length > 0 ? conflicts.length : undefined
            }
          ]}
        />

        <Button
          variant="primary"
          size="sm"
          className="shrink-0 self-start sm:self-auto"
          onClick={() => setShowForm((v) => !v)}
        >
          {showForm ? 'Cancel' : 'Add fact'}
        </Button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} noValidate className="space-y-3 rounded-surface border border-line bg-raised p-3.5">
          <FieldLabel htmlFor={`memory-fact-input-${spaceId || 'global'}`}>
            {isSpaceMode ? `New fact for ${spaceName || 'this Space'}` : 'New fact or preference'}
          </FieldLabel>
          <Textarea
            id={`memory-fact-input-${spaceId || 'global'}`}
            rows={2}
            maxLength={500}
            value={fact}
            onChange={(e) => setFact(e.target.value)}
            placeholder={
              isSpaceMode
                ? 'e.g. Uses PostgreSQL 16 with halfvec(1024) and pytest from Backend-Python/.'
                : 'e.g. Always answer concisely with runnable examples.'
            }
          />

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <FieldLabel htmlFor="memory-category">Category</FieldLabel>
              <Select
                id="memory-category"
                value={category}
                onChange={(v) => setCategory(String(v))}
                options={CATEGORY_OPTIONS}
              />
            </div>

            <div>
              <FieldLabel htmlFor="memory-expires">Forget after</FieldLabel>
              <Select
                id="memory-expires"
                value={formTtlDays}
                onChange={(v) => setFormTtlDays(String(v))}
                options={EXPIRY_OPTIONS}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setFormLocked((v) => !v)}
              className="-ml-2.5"
            >
              {formLocked ? (
                <>
                  <Lock className="size-3 text-accent" />
                  <span>Locked: Aryama won't change it</span>
                </>
              ) : (
                <>
                  <Unlock className="size-3 text-note" />
                  <span>Unlocked: Aryama can refine it from later chats</span>
                </>
              )}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!fact.trim() || createMemory.isPending}
            >
              {createMemory.isPending ? 'Saving…' : 'Save fact'}
            </Button>
          </div>
        </form>
      )}

      {subTab === 'conflicts' ? (
        <div className="space-y-3">
          {conflictsQuery.isLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </div>
          ) : conflictsQuery.isError && !conflictsQuery.data ? (
            <div className="memory-empty py-3" role="alert">
              <p className="text-small text-muted">Could not load memory conflicts.</p>
              <Button className="mt-2" variant="outline" onClick={() => conflictsQuery.refetch()}>Retry</Button>
            </div>
          ) : conflicts.length === 0 ? (
            <div className="memory-empty py-6 text-center">
              <CheckCircle className="mx-auto size-5 text-accent" />
              <p className="mt-2 text-small font-medium text-ink">No unresolved conflicts</p>
              <p className="mt-1 text-small text-note">
                When a chat suggests changing a locked fact, it shows up here for you to review.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {conflicts.map((c) => (
                <div key={c.id} className="space-y-2 rounded-surface border border-line bg-raised p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 text-small font-medium text-ink">
                      <AlertTriangle className="size-3.5" />
                      Conflict in {c.proposed_category || c.existing_category || 'rule'}
                    </span>
                    <span className="meta text-caption text-note">
                      {formatRelative(c.created_at)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2 text-small sm:grid-cols-2">
                    <div className="rounded-bench border border-line bg-panel p-2">
                      <span className="label block text-muted">Current (locked)</span>
                      <p className="mt-1 text-ink">{c.existing_fact}</p>
                    </div>
                    <div className="rounded-bench border border-line bg-panel p-2">
                      <span className="label block text-accent">Suggested</span>
                      <p className="mt-1 text-ink">{c.proposed_fact}</p>
                    </div>
                  </div>

                  {c.rationale && (
                    <p className="text-small italic text-muted">Reason: {c.rationale}</p>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => resolveConflict.mutate({ conflictId: c.id, action: 'dismiss' })}
                      disabled={resolveConflict.isPending}
                    >
                      Keep current
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        resolveConflict.mutate({ conflictId: c.id, action: 'accept', lock_adopted: true })
                      }
                      disabled={resolveConflict.isPending}
                    >
                      Use suggested
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <SearchField
            className="memory-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              isSpaceMode ? `Search ${spaceName || 'Space'} facts…` : 'Search facts or categories…'
            }
            aria-label="Search memories"
          />

          {memoriesQuery.isLoading ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="space-y-2 rounded-surface border border-line bg-raised p-3">
                  <Skeleton className="h-3 w-1/4" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              ))}
            </div>
          ) : memoriesQuery.isError && !memoriesQuery.data ? (
            <div className="memory-empty py-3" role="alert">
              <p className="text-small text-muted">Could not load saved facts.</p>
              <Button className="mt-2" variant="outline" onClick={() => memoriesQuery.refetch()}>Retry</Button>
            </div>
          ) : filteredMemories.length === 0 ? (
            <div className="memory-empty py-6 text-center">
              <p className="text-small text-muted">
                {search
                  ? 'No memories match your search.'
                  : isSpaceMode
                    ? `No facts saved for ${spaceName || 'this Space'} yet.`
                    : 'No facts saved yet.'}
              </p>
              <p className="mt-1 text-small text-note">
                {isSpaceMode
                  ? 'Facts about this project appear here as you chat in the Space. You can also add them.'
                  : 'Aryama picks up your preferences as you chat. You can also add them.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-line overflow-hidden rounded-surface border border-line">
              {filteredMemories.map((m) => {
                const isEditing = editingId === m.id;

                return (
                  <div
                    key={m.id}
                    className="memory-fact group flex flex-wrap items-start justify-between gap-3 bg-panel p-3 transition-colors hover:bg-hover"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Tag>{m.category || 'general'}</Tag>

                        {m.is_locked ? (
                          <span className="inline-flex items-center gap-0.5 text-accent" title="Locked memory">
                            <Lock className="size-2.5" />
                            <span className="font-mono text-caption uppercase tracking-wider">Locked</span>
                          </span>
                        ) : null}

                        <span className="font-mono text-caption text-muted">
                          {m.confidence === 'inferred' ? 'Inferred from chat' : m.source_type === 'explicit' ? 'Added by you' : m.source_type === 'consolidated' ? 'Combined from chats' : 'Learned from chat'}
                        </span>

                        {(m.evidence_count ?? 0) > 1 ? (
                          <span className="font-mono text-caption text-accent">
                            ✓ {m.evidence_count} confirmations
                          </span>
                        ) : null}

                        {m.expires_at ? (
                          <span className="inline-flex items-center gap-0.5 font-mono text-caption text-note" title="Expires">
                            <Clock className="size-2.5" />
                            {formatRelative(m.expires_at)}
                          </span>
                        ) : null}

                        <span className="meta ml-auto text-caption text-note">
                          {formatRelative(m.updated_at || m.created_at)}
                        </span>
                      </div>

                      {isEditing ? (
                        <div className="mt-2 space-y-2">
                          <Textarea
                            rows={2}
                            maxLength={500}
                            value={editDraft}
                            aria-label="Fact"
                            onChange={(e) => setEditDraft(e.target.value)}
                          />
                          <div className="flex items-center justify-between gap-2">
                            <Select
                              value={editCategory}
                              aria-label="Category"
                              onChange={(v) => setEditCategory(String(v))}
                              options={CATEGORY_OPTIONS}
                              size="sm"
                              className="w-auto min-w-32"
                            />
                            <div className="flex items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => setEditingId(null)}
                              >
                                Cancel
                              </Button>
                              <Button
                                size="xs"
                                variant="primary"
                                onClick={() => handleSaveEdit(m.id)}
                                disabled={updateMemory.isPending}
                              >
                                <Check className="size-3" />
                                Save
                              </Button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <p className="mt-1 text-small leading-5 text-ink">{m.fact}</p>
                      )}
                      {!isEditing && m.source_session_id ? (
                        <Link className="text-caption text-muted underline hover:text-ink" to={`/c/${m.source_session_id}`}>
                          Open source chat
                        </Link>
                      ) : null}
                    </div>

                    {!isEditing && (
                      <div className="memory-actions flex shrink-0 items-center gap-1 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                        <IconButton size="sm"
                          onClick={() => updateMemory.mutate({ id: m.id, is_locked: !m.is_locked })}
                          title={m.is_locked ? 'Unlock: let Aryama refine it' : "Lock: Aryama won't change it"}
                          label={m.is_locked ? 'Unlock memory' : 'Lock memory'}
                        >
                          {m.is_locked ? <Lock className="size-3.5 text-accent" /> : <Unlock />}
                        </IconButton>

                        {isSpaceMode && (
                          <IconButton size="sm"
                            onClick={() => updateMemory.mutate({ id: m.id, promote_to_global: true })}
                            title="Move to global memory (used in every chat)"
                            label="Move to global memory"
                          >
                            <ArrowUpToLine />
                          </IconButton>
                        )}

                        <IconButton size="sm"
                          onClick={() => handleStartEdit(m)}
                          title="Edit fact"
                          label="Edit fact"
                        >
                          <Pencil />
                        </IconButton>

                        <IconButton size="sm" variant="danger"
                          onClick={() => setDeleteId(deleteId === m.id ? null : m.id)}
                          disabled={deleteMemory.isPending}
                          title="Forget memory"
                          label="Forget memory"
                        >
                          <Trash2 />
                        </IconButton>
                      </div>
                    )}
                    {deleteId === m.id && (
                      <div className="mt-2 flex basis-full flex-wrap gap-2">
                        <p className="w-full text-small text-muted">Delete just this fact, or also remove matching copies and exclude linked chats from future personalization. Original messages remain in history.</p>
                        <Button size="sm" onClick={() => setDeleteId(null)}>Cancel</Button>
                        <Button size="sm" variant="outline" onClick={() => handleForget(m, false)}>Delete fact</Button>
                        <Button size="sm" variant="danger" onClick={() => handleForget(m, true)}>Forget across chats</Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};
