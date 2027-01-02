import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import {
  AlertTriangle,
  ArrowUpToLine,
  Bookmark,
  Check,
  CheckCircle,
  Clock,
  Lock,
  Pencil,
  Plus,
  Trash2,
  Unlock
} from 'lucide-react';
import { Button } from '../ui/Button';
import { ErrorState } from '../ui/ErrorState';
import { LoadingState } from '../ui/LoadingState';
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
import { SettingsChoices } from '../settings/SettingsChoices';
import type { MemoryConflict, MemoryItem } from '../../types/api';
import '../../study-panels.css';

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
    <div className="memory-workbench">
      <header className="memory-register-header">
        <div className="memory-register-tools">
          <SettingsChoices
            label="Memory view"
            value={subTab}
            onChange={setSubTab}
            options={[
              { value: 'facts', label: 'Facts', icon: Bookmark },
              { value: 'conflicts', label: 'Conflicts', icon: AlertTriangle, badge: conflicts.length },
            ]}
          />
          <Button variant={showForm ? 'ghost' : 'primary'} aria-expanded={showForm}
            onClick={() => setShowForm((v) => !v)}>
            {!showForm && <Plus aria-hidden="true" />}
            {showForm ? 'Cancel' : 'Add fact'}
          </Button>
        </div>
        {subTab === 'facts' && (
          <SearchField
            className="memory-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              isSpaceMode ? `Search ${spaceName || 'Space'} facts…` : 'Search facts or categories…'
            }
            aria-label="Search memories"
          />
        )}
      </header>

      {showForm && (
        <form onSubmit={handleSubmit} noValidate className="memory-fact-editor">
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

          <div className="memory-fact-fields">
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

          <footer className="memory-form-footer">
            <Button
              variant="outline"
              aria-pressed={formLocked}
              onClick={() => setFormLocked((v) => !v)}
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
          </footer>
        </form>
      )}

      {subTab === 'conflicts' ? (
        <div className="space-y-3">
          {conflictsQuery.isLoading ? (
            <LoadingState>Loading conflicts…</LoadingState>
          ) : conflictsQuery.isError && !conflictsQuery.data ? (
            <ErrorState
              className="memory-empty"
              message="Could not load memory conflicts."
              messageClassName="text-small text-muted"
              buttonClassName="mt-2"
              onRetry={() => conflictsQuery.refetch()}
            />
          ) : conflicts.length === 0 ? (
            <div className="memory-empty">
              <CheckCircle aria-hidden="true" className="size-5" />
              <p className="mt-2 text-body font-medium text-ink">No unresolved conflicts</p>
              <p className="mt-1 text-small text-note">
                When a chat suggests changing a locked fact, it shows up here for you to review.
              </p>
            </div>
          ) : (
            <ul className="memory-conflicts">
              {conflicts.map((c) => (
                <li key={c.id} className="memory-conflict">
                  <header className="flex flex-wrap items-center justify-between gap-2">
                    <h5 className="inline-flex items-center gap-2 text-body font-semibold text-ink">
                      <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-warning" />
                      Conflict in {c.proposed_category || c.existing_category || 'rule'}
                    </h5>
                    <time className="text-caption text-muted" dateTime={c.created_at}>
                      {formatRelative(c.created_at)}
                    </time>
                  </header>

                  <dl className="memory-comparison">
                    <div>
                      <dt><Lock aria-hidden="true" /> Current (locked)</dt>
                      <dd>{c.existing_fact}</dd>
                    </div>
                    <div>
                      <dt>Suggested</dt>
                      <dd>{c.proposed_fact}</dd>
                    </div>
                  </dl>

                  {c.rationale && (
                    <p className="text-small text-muted"><strong>Reason:</strong> {c.rationale}</p>
                  )}

                  <footer className="memory-form-footer">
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
                  </footer>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          {memoriesQuery.isLoading ? (
            <LoadingState>Loading saved facts…</LoadingState>
          ) : memoriesQuery.isError && !memoriesQuery.data ? (
            <ErrorState
              className="memory-empty"
              message="Could not load saved facts."
              messageClassName="text-small text-muted"
              buttonClassName="mt-2"
              onRetry={() => memoriesQuery.refetch()}
            />
          ) : filteredMemories.length === 0 ? (
            <div className="memory-empty">
              <Bookmark aria-hidden="true" />
              <p className="font-medium text-ink">
                {search
                  ? 'No memories match your search.'
                  : isSpaceMode
                    ? `No facts saved for ${spaceName || 'this Space'} yet.`
                    : 'No facts saved yet.'}
              </p>
              <p className="mt-1 text-small text-note">
                {search ? 'Try a different fact or category.' : isSpaceMode
                  ? 'Facts about this project appear here as you chat in the Space. You can also add them.'
                  : 'Aryama picks up your preferences as you chat. You can also add them.'}
              </p>
            </div>
          ) : (
            <ul className="memory-records">
              {filteredMemories.map((m) => {
                const isEditing = editingId === m.id;

                return (
                  <li key={m.id} className="memory-record">
                    <header className="memory-record-heading">
                      <span className="memory-category">{m.category || 'general'}</span>
                      <time dateTime={m.updated_at || m.created_at}>{formatRelative(m.updated_at || m.created_at)}</time>
                    </header>
                      {isEditing ? (
                        <div className="memory-inline-edit">
                          <Textarea
                            rows={2}
                            maxLength={500}
                            value={editDraft}
                            aria-label="Fact"
                            onChange={(e) => setEditDraft(e.target.value)}
                          />
                          <div className="flex flex-wrap items-center justify-between gap-2">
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
                        <p className="memory-record-text">{m.fact}</p>
                      )}
                    <footer className="memory-record-footer">
                      <div className="memory-record-meta">
                        {m.is_locked && (
                          <span title="Locked memory">
                            <Lock aria-hidden="true" /> Locked
                          </span>
                        )}
                        <span>
                          {m.confidence === 'inferred' ? 'Inferred from chat' : m.source_type === 'explicit' ? 'Added by you' : m.source_type === 'consolidated' ? 'Combined from chats' : 'Learned from chat'}
                        </span>
                        {(m.evidence_count ?? 0) > 1 && (
                          <span>
                            <Check aria-hidden="true" /> {m.evidence_count} confirmations
                          </span>
                        )}
                        {m.expires_at && (
                          <span title="Expires">
                            <Clock aria-hidden="true" /> {formatRelative(m.expires_at)}
                          </span>
                        )}
                        {!isEditing && m.source_session_id && (
                          <Link to={`/c/${m.source_session_id}`}>Open source chat</Link>
                        )}
                      </div>
                    {!isEditing && (
                      <div className="memory-record-actions">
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
                    </footer>
                    {deleteId === m.id && (
                      <div className="memory-forget flex flex-wrap gap-2">
                        <p className="w-full text-small text-muted">Delete just this fact, or also remove matching copies and exclude linked chats from future personalization. Original messages remain in history.</p>
                        <Button size="sm" onClick={() => setDeleteId(null)}>Cancel</Button>
                        <Button size="sm" variant="outline" onClick={() => handleForget(m, false)}>Delete fact</Button>
                        <Button size="sm" variant="danger" onClick={() => handleForget(m, true)}>Forget across chats</Button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
};
