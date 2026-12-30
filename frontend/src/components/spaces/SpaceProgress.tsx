import { useState, type FormEvent } from 'react';
import { ListChecks, Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  useClearSpaceProgress,
  useDeleteSpaceProgress,
  useSpaceProgress,
  useUpdateSpaceProgress,
  useUpsertSpaceProgress,
} from '../../hooks/useSpaces';
import { useMemorySettings } from '../../hooks/useMemories';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { formatRelative } from '../../lib/format';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { DialogHeader } from '../ui/DialogHeader';
import { Input, Select, Textarea } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { Skeleton } from '../ui/Skeleton';
import { Tag } from '../ui/Tag';
import type { Space, SpaceProgressItem, SpaceProgressLevel } from '../../types/api';

const LEVEL_OPTIONS: Array<{ value: SpaceProgressLevel; label: string }> = [
  { value: 'planned', label: 'Planned' },
  { value: 'introduced', label: 'Introduced' },
  { value: 'practicing', label: 'Practicing' },
  { value: 'covered', label: 'Covered' },
  { value: 'independent', label: 'Independent' },
];

export interface SpaceProgressProps {
  space: Space;
  hidden?: boolean;
}

export const SpaceProgress = ({ space, hidden }: SpaceProgressProps) => {
  const { id: spaceId } = space;
  const progressQuery = useSpaceProgress(spaceId, { enabled: !hidden });
  const memorySettings = useMemorySettings({ enabled: !hidden });
  const upsertProgress = useUpsertSpaceProgress(spaceId);
  const updateProgress = useUpdateSpaceProgress(spaceId);
  const deleteProgress = useDeleteSpaceProgress(spaceId);
  const clearProgress = useClearSpaceProgress(spaceId);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<SpaceProgressItem | null>(null);
  const [topic, setTopic] = useState('');
  const [section, setSection] = useState('');
  const [level, setLevel] = useState<SpaceProgressLevel>('introduced');
  const [notes, setNotes] = useState('');
  const [nextStep, setNextStep] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<SpaceProgressItem | null>(null);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const pendingDeletes = usePendingDeletes((state) => state.ids);

  const items = (progressQuery.data?.items ?? []).filter((item) => {
    const exclusive = item.exclusive_session_id !== undefined ? item.exclusive_session_id : item.source_session_id;
    return !exclusive || !pendingDeletes.has(exclusive);
  });
  const memoryOff = space.memory_mode === 'off';
  const learningOff = memorySettings.data?.memory_learning === false;
  const isBusy = upsertProgress.isPending || updateProgress.isPending;

  const openAddModal = () => {
    setEditingItem(null);
    setTopic('');
    setSection('');
    setLevel('introduced');
    setNotes('');
    setNextStep('');
    setModalOpen(true);
  };

  const openEditModal = (item: SpaceProgressItem) => {
    setEditingItem(item);
    setTopic(item.topic);
    setSection(item.section || '');
    setLevel(item.level);
    setNotes(item.notes || '');
    setNextStep(item.next_step || item.next || '');
    setModalOpen(true);
  };

  const submitModal = (e: FormEvent) => {
    e.preventDefault();
    const cleanTopic = topic.trim();
    if (!cleanTopic || isBusy) return;

    if (editingItem) {
      updateProgress.mutate(
        {
          progressId: editingItem.id,
          patch: {
            topic: cleanTopic,
            section: section.trim(),
            level,
            notes: notes.trim(),
            next_step: nextStep.trim(),
          },
        },
        {
          onSuccess: () => {
            toast.success('Progress updated.');
            setModalOpen(false);
          },
          onError: (err) => toast.error(err.message || 'Could not update progress.'),
        },
      );
      return;
    }

    upsertProgress.mutate(
      {
        topic: cleanTopic,
        section: section.trim(),
        level,
        notes: notes.trim(),
        next_step: nextStep.trim(),
      },
      {
        onSuccess: () => {
          toast.success('Topic added to progress.');
          setModalOpen(false);
        },
        onError: (err) => toast.error(err.message || 'Could not add topic.'),
      },
    );
  };

  const handleInlineLevel = (item: SpaceProgressItem, nextLevel: SpaceProgressLevel) => {
    if (nextLevel === item.level) return;
    updateProgress.mutate(
      { progressId: item.id, patch: { level: nextLevel } },
      {
        onError: (err) => toast.error(err.message || 'Could not update status.'),
      },
    );
  };

  const confirmDelete = () => {
    if (!deleteTarget) return;
    deleteProgress.mutate(deleteTarget.id, {
      onSuccess: () => {
        toast.success(`Removed ${deleteTarget.topic}.`);
        setDeleteTarget(null);
      },
      onError: (err) => toast.error(err.message || 'Could not remove topic.'),
    });
  };

  const confirmClear = () => {
    clearProgress.mutate(undefined, {
      onSuccess: () => {
        toast.success('Cleared Space progress.');
        setClearConfirmOpen(false);
      },
      onError: (err) => toast.error(err.message || 'Could not clear progress.'),
    });
  };

  const completedCount = items.filter((i) => i.level === 'covered' || i.level === 'independent').length;
  const activeCount = items.filter((i) => i.level === 'introduced' || i.level === 'practicing').length;
  const plannedCount = items.filter((i) => i.level === 'planned').length;

  const grouped = new Map<string, SpaceProgressItem[]>();
  for (const item of items) {
    const key = (item.section || '').trim();
    const list = grouped.get(key) ?? [];
    list.push(item);
    grouped.set(key, list);
  }
  const hasNamedSections = Array.from(grouped.keys()).some(Boolean);

  return (
    <div hidden={hidden}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={openAddModal} disabled={memoryOff}>
              <Plus className="size-3.5" aria-hidden="true" />
              Add topic
            </Button>
            {items.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setClearConfirmOpen(true)}
                disabled={clearProgress.isPending}
              >
                Clear all
              </Button>
            )}
          </div>
          {items.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
              <Tag>{items.length} total</Tag>
              {completedCount > 0 && <Tag tone="strong">{completedCount} completed</Tag>}
              {activeCount > 0 && <Tag>{activeCount} in progress</Tag>}
              {plannedCount > 0 && <Tag>{plannedCount} planned</Tag>}
            </div>
          )}
        </div>

        {memoryOff && (
          <div className="rounded-bench border border-line bg-panel px-3 py-2 text-small text-muted">
            Memory is turned off for this Space. Enable Space memory in Edit Space to track progress.
          </div>
        )}

        {!memoryOff && learningOff && (
          <div className="rounded-bench border border-line bg-panel px-3 py-2 text-small text-muted">
            Automatic background extraction is paused because &ldquo;Learn automatically&rdquo; is off in Memory settings. In-chat progress updates and manual edits here still save normally.
          </div>
        )}

        {progressQuery.isLoading ? (
          <div className="space-y-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : progressQuery.isError ? (
          <div className="rounded-bench border border-line bg-panel p-3 text-small text-muted" role="alert">
            <p>Could not load Space progress.</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={() => progressQuery.refetch()}>
              Retry
            </Button>
          </div>
        ) : items.length === 0 ? (
          <p className="mt-4 text-center text-small text-note">
            No tracked topics yet. Ask Aryama to track your progress in chat, or add a topic manually.
          </p>
        ) : (
          <div className="space-y-4">
            {Array.from(grouped.entries()).map(([groupName, groupItems]) => (
              <section key={groupName || '__ungrouped'} className="space-y-1.5">
                {hasNamedSections && (
                  <h3 className="text-caption font-semibold uppercase tracking-wide text-muted">
                    {groupName || 'Other topics'}
                  </h3>
                )}
                <ul className="border-t border-line">
                  {groupItems.map((item) => {
                    const nextLabel = item.next_step || item.next;
                    return (
                      <li
                        key={item.id}
                        className="workspace-list-row min-h-11 items-start justify-between gap-3 px-2.5 py-2.5"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-small font-medium text-ink [overflow-wrap:anywhere]">
                              {item.topic}
                            </p>
                            {item.updated_at && (
                              <span className="text-caption text-note">
                                Updated {formatRelative(item.updated_at)}
                              </span>
                            )}
                          </div>
                          {item.notes && (
                            <p className="text-caption text-muted [overflow-wrap:anywhere]">{item.notes}</p>
                          )}
                          {nextLabel && (
                            <p className="text-caption text-ink [overflow-wrap:anywhere]">
                              <span className="font-medium text-muted">Next:</span> {nextLabel}
                            </p>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Select
                            aria-label={`Status for ${item.topic}`}
                            size="sm"
                            value={item.level}
                            disabled={updateProgress.isPending}
                            onChange={(val) => handleInlineLevel(item, String(val) as SpaceProgressLevel)}
                            options={LEVEL_OPTIONS}
                          />
                          <IconButton
                            size="sm"
                            onClick={() => openEditModal(item)}
                            title="Edit topic"
                            label={`Edit ${item.topic}`}
                          >
                            <Pencil />
                          </IconButton>
                          <IconButton
                            size="sm"
                            variant="danger"
                            onClick={() => setDeleteTarget(item)}
                            disabled={deleteProgress.isPending}
                            title="Remove topic"
                            label={`Remove ${item.topic}`}
                          >
                            <Trash2 />
                          </IconButton>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>

      <Modal
        open={modalOpen}
        onClose={() => { if (!isBusy) setModalOpen(false); }}
        ariaLabel={editingItem ? 'Edit progress topic' : 'Add progress topic'}
        className="workspace-form-dialog max-w-lg"
      >
        <DialogHeader
          title={editingItem ? 'Edit progress topic' : 'Add progress topic'}
          icon={ListChecks}
          onClose={() => { if (!isBusy) setModalOpen(false); }}
          closeLabel="Close progress dialog"
        />
        <form onSubmit={submitModal} className="space-y-4 p-5">
          <div className="space-y-1.5">
            <label htmlFor="progress-topic-input" className="workspace-field-label">Topic</label>
            <Input
              id="progress-topic-input"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              placeholder="e.g. 1.3 Compilation Toolchain"
              maxLength={160}
              required
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="progress-section-input" className="workspace-field-label">Section (optional)</label>
              <Input
                id="progress-section-input"
                value={section}
                onChange={(e) => setSection(e.target.value)}
                placeholder="e.g. Phase 1: Memory"
                maxLength={120}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="progress-level-select" className="workspace-field-label">Status</label>
              <Select
                id="progress-level-select"
                value={level}
                onChange={(val) => setLevel(String(val) as SpaceProgressLevel)}
                options={LEVEL_OPTIONS}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="progress-notes-input" className="workspace-field-label">Notes (optional)</label>
            <Textarea
              id="progress-notes-input"
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="What was covered or demonstrated"
              maxLength={1000}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="progress-next-input" className="workspace-field-label">Next step (optional)</label>
            <Input
              id="progress-next-input"
              value={nextStep}
              onChange={(e) => setNextStep(e.target.value)}
              placeholder="Agreed next exercise, reading, or topic"
              maxLength={300}
            />
          </div>
          <footer className="workspace-dialog-footer flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setModalOpen(false)} disabled={isBusy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={!topic.trim() || isBusy}>
              {isBusy ? 'Saving…' : editingItem ? 'Save' : 'Add topic'}
            </Button>
          </footer>
        </form>
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={confirmDelete}
        busy={deleteProgress.isPending}
        title={`Remove ${deleteTarget?.topic}?`}
        description="This topic will no longer appear in this Space's progress tracker."
        confirmLabel="Remove"
      />

      <ConfirmDialog
        open={clearConfirmOpen}
        onClose={() => setClearConfirmOpen(false)}
        onConfirm={confirmClear}
        busy={clearProgress.isPending}
        title="Clear all Space progress?"
        description="This will remove all tracked topics and milestones from this Space."
        confirmLabel="Clear all"
      />
    </div>
  );
};
