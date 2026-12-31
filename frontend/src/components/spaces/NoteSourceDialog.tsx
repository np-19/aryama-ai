import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { useCreateSpaceSource, useUpdateSpaceSource } from '../../hooks/useSpaces';
import type { SpaceSource } from '../../types/api';
import { StickyNote } from 'lucide-react';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { Input, Textarea } from '../ui/Field';
import { Modal } from '../ui/Modal';

interface Props { spaceId: string; onClose: () => void; editingNote?: SpaceSource }

export function NoteSourceDialog({ spaceId, onClose, editingNote }: Props) {
  const createSource = useCreateSpaceSource(spaceId);
  const updateSource = useUpdateSpaceSource(spaceId);
  const noteTitleRef = useRef<HTMLInputElement | null>(null);
  const isSourceSubmitting = createSource.isPending || updateSource.isPending;
  const closeModal = () => { if (!isSourceSubmitting) onClose(); };
  const [noteTitle, setNoteTitle] = useState(editingNote?.title ?? '');
  const [noteContent, setNoteContent] = useState(
    typeof editingNote?.config?.content === 'string' ? editingNote.config.content : ''
  );

  const submitNote = (e: FormEvent) => {
    e.preventDefault();
    if (editingNote) {
      updateSource.mutate(
        {
          sourceId: editingNote.id,
          body: { title: noteTitle.trim(), content: noteContent },
        },
        {
          onSuccess: () => {
            toast.success('Note updated.');
            onClose();
          },
          onError: (err) => toast.error(err.message || 'Could not update note.'),
        },
      );
      return;
    }

    createSource.mutate(
      { kind: 'note', title: noteTitle.trim(), content: noteContent },
      {
        onSuccess: () => {
          toast.success('Note added to Space.');
          onClose();
        },
        onError: (err) => toast.error(err.message || 'Could not add note.'),
      },
    );
  };

  return (
    <Modal
      open
      onClose={closeModal}
      initialFocusRef={noteTitleRef}
      ariaLabel={editingNote ? 'Edit note' : 'New note'}
      className="workspace-form-dialog"
    >
      <DialogHeader
        title={editingNote ? 'Edit note' : 'New note'}
        icon={StickyNote}
        closeLabel={editingNote ? 'Close Edit note dialog' : 'Close New note dialog'}
        onClose={closeModal}
      />
      <form onSubmit={submitNote} className="workspace-form-dialog-form">
        <div className="workspace-form-dialog-body">
          <p className="workspace-form-intro">
            Write or paste reference notes, specs, or snippets searchable in every chat in this Space.
          </p>
          <section className="settings-group" aria-labelledby="source-note-heading">
            <h4 id="source-note-heading">Note</h4>
            <div className="settings-rows">
              <div className="workspace-field-row">
                <label htmlFor="source-note-title" className="workspace-field-label">Title</label>
                <Input
                  ref={noteTitleRef}
                  id="source-note-title"
                  size="lg"
                  required
                  placeholder="Architecture decisions"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                />
              </div>
              <div className="workspace-field-row">
                <div className="workspace-field-row-header">
                  <label htmlFor="source-note-content" className="workspace-field-label">Markdown content</label>
                  {noteContent.length > 0 && (
                    <span className="font-mono text-caption text-muted">
                      {noteContent.length.toLocaleString()} chars
                    </span>
                  )}
                </div>
                <Textarea
                  id="source-note-content"
                  required
                  rows={10}
                  className="min-h-52 resize-y font-mono"
                  placeholder="Write or paste notes, specs, or reference snippets…"
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                />
              </div>
            </div>
          </section>
        </div>
        <footer className="workspace-dialog-footer justify-end!">
          <Button type="button" variant="ghost" onClick={closeModal} disabled={isSourceSubmitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={isSourceSubmitting || !noteTitle.trim() || !noteContent.trim()}
          >
            {isSourceSubmitting ? 'Saving…' : editingNote ? 'Save note' : 'Add note'}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
