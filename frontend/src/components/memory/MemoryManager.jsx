import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import {
  AlertTriangle,
  Check,
  CheckCircle,
  Clock,
  Globe,
  Lock,
  Pencil,
  Plus,
  Search,
  Trash2,
  Unlock
} from 'lucide-react';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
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
import { cn } from '../../lib/cn';

/**
 * Reusable memory management panel parameterized by scope.
 * When `spaceId` is null, manages Global memories only.
 * When `spaceId` is set, manages memories scoped strictly to that Space.
 */
export const MemoryManager = ({ active = true, spaceId = null, spaceName = null }) => {
  const isSpaceMode = Boolean(spaceId);
  const [subTab, setSubTab] = useState('facts'); // 'facts' | 'conflicts'
  const [search, setSearch] = useState('');

  // Create form state
  const [showForm, setShowForm] = useState(false);
  const [fact, setFact] = useState('');
  const [category, setCategory] = useState(isSpaceMode ? 'project' : 'preference');
  const [formTtlDays, setFormTtlDays] = useState('');
  const [formLocked, setFormLocked] = useState(true);

  // Edit state
  const [editingId, setEditingId] = useState(null);
  const [editDraft, setEditDraft] = useState('');
  const [editCategory, setEditCategory] = useState('preference');

  const memoriesQuery = useMemories({
    spaceId: isSpaceMode ? spaceId : undefined,
    scope: isSpaceMode ? 'space' : 'global',
    enabled: active && subTab !== 'conflicts'
  });

  const conflictsQuery = useMemoryConflicts({
    spaceId: isSpaceMode ? spaceId : undefined,
    scope: isSpaceMode ? undefined : 'global',
    enabled: active
  });

  const createMemory = useCreateMemory();
  const updateMemory = useUpdateMemory();
  const deleteMemory = useDeleteMemory();
  const resolveConflict = useResolveMemoryConflict();

  const memories = useMemo(() => memoriesQuery.data || [], [memoriesQuery.data]);
  const conflicts = conflictsQuery.data || [];

  const filteredMemories = useMemo(() => {
    if (!search.trim()) return memories;
    const q = search.toLowerCase();
    return memories.filter(
      (m) =>
        m.fact?.toLowerCase().includes(q) ||
        (m.category && m.category.toLowerCase().includes(q))
    );
  }, [memories, search]);

  const handleSubmit = async (e) => {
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

  const handleStartEdit = (m) => {
    setEditingId(m.id);
    setEditDraft(m.fact);
    setEditCategory(m.category || 'preference');
  };

  const handleSaveEdit = async (id) => {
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

  const handleForget = (memory) => {
    const confirmed = window.confirm(
      `Permanently erase this memory?\n\n“${memory.fact}”\n\nThe original chat will remain unchanged.`
    );
    if (confirmed) deleteMemory.mutate(memory.id);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-1 border border-line bg-raised p-0.5">
          {[
            { id: 'facts', label: isSpaceMode ? 'Space Facts' : 'Global Facts' },
            {
              id: 'conflicts',
              label: 'Conflicts',
              badge: conflicts.length > 0 ? conflicts.length : null
            }
          ].map((tab) => {
            const activeSub = subTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setSubTab(tab.id)}
                className={cn(
                  'flex items-center gap-1.5 px-2.5 py-1 text-small font-medium transition-colors',
                  activeSub
                    ? 'bg-panel text-ink'
                    : 'text-muted hover:text-ink'
                )}
              >
                <span>{tab.label}</span>
                {tab.badge && (
                  <span className="flex size-4 items-center justify-center rounded-full bg-amber-500 font-mono text-caption font-bold text-black">
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <Button
          variant="primary"
          size="sm"
          className="shrink-0 self-start sm:self-auto"
          onClick={() => setShowForm((v) => !v)}
        >
          <Plus className="mr-1 size-3.5" />
          {showForm ? 'Cancel' : isSpaceMode ? 'Add Space Fact' : 'Add Global Fact'}
        </Button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="space-y-3 border border-line bg-raised p-3.5">
          <label className="label block" htmlFor={`memory-fact-input-${spaceId || 'global'}`}>
            {isSpaceMode ? `New Fact or Rule for ${spaceName || 'Space'}` : 'New Global Fact or Preference'}
          </label>
          <textarea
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
            className="w-full resize-none border border-line bg-panel p-2 text-small leading-5 outline-none focus:border-ink"
          />

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div>
              <label className="label block text-caption">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="mt-1 h-8 w-full border border-line bg-panel px-2 font-mono text-caption uppercase text-muted outline-none focus:border-ink"
              >
                {MEMORY_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="label block text-caption">Expiration (TTL)</label>
              <select
                value={formTtlDays}
                onChange={(e) => setFormTtlDays(e.target.value)}
                className="mt-1 h-8 w-full border border-line bg-panel px-2 font-mono text-caption text-muted outline-none focus:border-ink"
              >
                <option value="">Permanent (No TTL)</option>
                <option value="7">7 Days (Sprint / Temp)</option>
                <option value="30">30 Days (Monthly)</option>
                <option value="90">90 Days (Quarterly)</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => setFormLocked((v) => !v)}
              className="flex cursor-pointer items-center gap-1.5 text-small text-muted hover:text-ink"
            >
              {formLocked ? (
                <>
                  <Lock className="size-3 text-warning" />
                  <span>Locked (Protected against auto-overwrites)</span>
                </>
              ) : (
                <>
                  <Unlock className="size-3 text-note" />
                  <span>Unlocked (Refinable by background dreaming)</span>
                </>
              )}
            </button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={!fact.trim() || createMemory.isPending}
            >
              {createMemory.isPending ? 'Saving…' : 'Save Fact'}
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
          ) : conflicts.length === 0 ? (
            <div className="border border-dashed border-line p-6 text-center">
              <CheckCircle className="mx-auto size-5 text-success" />
              <p className="mt-2 text-small font-medium text-ink">No unresolved conflicts</p>
              <p className="mt-1 text-small text-note">
                When background extraction proposes changes that contradict locked facts, they appear here for review.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {conflicts.map((c) => (
                <div key={c.id} className="space-y-2 border border-line bg-raised p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1 text-small font-medium text-warning">
                      <AlertTriangle className="size-3.5" />
                      Conflict in {c.proposed_category || c.existing_category || 'rule'}
                    </span>
                    <span className="meta text-caption text-note">
                      {formatRelative(c.created_at)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-2 text-small sm:grid-cols-2">
                    <div className="border border-line bg-panel p-2">
                      <span className="label block text-caption text-warning">Existing (Locked)</span>
                      <p className="mt-1 text-ink">{c.existing_fact}</p>
                    </div>
                    <div className="border border-line bg-panel p-2">
                      <span className="label block text-caption text-success">Proposed New Fact</span>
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
                      Keep Current
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() =>
                        resolveConflict.mutate({ conflictId: c.id, action: 'accept', lock_adopted: true })
                      }
                      disabled={resolveConflict.isPending}
                    >
                      Accept New Fact
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2 border border-line bg-raised px-2.5 py-1.5">
            <Search className="size-3.5 text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                isSpaceMode
                  ? `Search ${spaceName || 'Space'} facts or rules…`
                  : 'Search global facts, preferences, or categories…'
              }
              className="w-full bg-transparent text-small text-ink outline-none placeholder:text-note"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="text-small text-muted hover:text-ink"
              >
                Clear
              </button>
            )}
          </div>

          {memoriesQuery.isLoading ? (
            <div className="space-y-2">
              {[0, 1, 2].map((i) => (
                <div key={i} className="space-y-2 border border-line bg-raised p-3">
                  <Skeleton className="h-3 w-1/4" />
                  <Skeleton className="h-4 w-3/4" />
                </div>
              ))}
            </div>
          ) : filteredMemories.length === 0 ? (
            <div className="border border-dashed border-line p-6 text-center">
              <p className="text-small text-muted">
                {search
                  ? 'No memories match your search.'
                  : isSpaceMode
                    ? `No project memories stored for ${spaceName || 'this Space'} yet.`
                    : 'No global memories stored yet.'}
              </p>
              <p className="mt-1 text-small text-note">
                {isSpaceMode
                  ? 'Facts specific to this Space appear here as you chat inside it, or you can add rules above.'
                  : 'Aryama learns your global preferences and identity across chats, or you can add them above.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-line border border-line">
              {filteredMemories.map((m) => {
                const isEditing = editingId === m.id;

                return (
                  <div
                    key={m.id}
                    className="group flex items-start justify-between gap-3 bg-panel p-3 transition-colors hover:bg-hover"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="border border-line bg-raised px-1.5 py-0.5 font-mono text-caption uppercase tracking-wider text-muted">
                          {m.category || 'general'}
                        </span>

                        {m.is_locked ? (
                          <span className="inline-flex items-center gap-0.5 text-warning" title="Locked memory">
                            <Lock className="size-2.5" />
                            <span className="font-mono text-caption uppercase tracking-wider">Locked</span>
                          </span>
                        ) : null}

                        <span className="font-mono text-caption text-muted">
                          {m.source_type === 'explicit' ? 'Added by you' : m.source_type === 'consolidated' ? 'Combined from chats' : 'Learned from chat'}
                        </span>

                        {m.evidence_count > 1 ? (
                          <span className="font-mono text-caption text-success">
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
                          <textarea
                            rows={2}
                            maxLength={500}
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            className="w-full resize-none border border-line bg-raised p-2 text-small leading-5 outline-none focus:border-ink"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <select
                              value={editCategory}
                              onChange={(e) => setEditCategory(e.target.value)}
                              className="h-7 border border-line bg-raised px-2 font-mono text-caption uppercase text-muted outline-none"
                            >
                              {MEMORY_CATEGORIES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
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
                                <Check className="mr-1 size-3" />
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
                      <div className="flex shrink-0 items-center gap-1 opacity-100 transition-opacity md:opacity-80 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
                        <button
                          type="button"
                          onClick={() => updateMemory.mutate({ id: m.id, is_locked: !m.is_locked })}
                          title={m.is_locked ? 'Unlock memory' : 'Lock memory (prevent auto-overwrite)'}
                          aria-label={m.is_locked ? 'Unlock memory' : 'Lock memory'}
                          className="p-1 text-note transition-colors hover:text-ink"
                        >
                          {m.is_locked ? <Lock className="size-3.5 text-warning" /> : <Unlock className="size-3.5" />}
                        </button>

                        {isSpaceMode && (
                          <button
                            type="button"
                            onClick={() => updateMemory.mutate({ id: m.id, promote_to_global: true })}
                            title="Promote to Global Memory (shared across all chats)"
                            aria-label="Promote to Global Memory"
                            className="p-1 text-note transition-colors hover:text-ink"
                          >
                            <Globe className="size-3.5" />
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handleStartEdit(m)}
                          title="Edit fact"
                          aria-label="Edit fact"
                          className="p-1 text-note transition-colors hover:text-ink"
                        >
                          <Pencil className="size-3.5" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleForget(m)}
                          disabled={deleteMemory.isPending}
                          title="Forget memory"
                          aria-label="Forget memory"
                          className="p-1 text-note transition-colors hover:text-danger"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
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
