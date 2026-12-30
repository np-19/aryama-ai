import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useDeleteSpace, useSpaceDetail } from '../../hooks/useSpaces';
import { getSpaceIcon } from '../../lib/spaceIcons';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { DialogHeader } from '../ui/DialogHeader';
import { Modal } from '../ui/Modal';
import { Skeleton } from '../ui/Skeleton';
import { EditSpaceModal } from './EditSpaceModal';
import type { Space } from '../../types/api';

export type SpaceDialogMode = 'edit' | 'delete' | null;

export interface SpaceManagementDialogsProps {
  space: Space | null | undefined;
  mode: SpaceDialogMode;
  onModeChange: (mode: SpaceDialogMode) => void;
  activeSpaceId?: string;
  initialTab?: string;
  detail?: Space;
}

export const SpaceManagementDialogs = ({
  space,
  mode,
  onModeChange,
  activeSpaceId,
  initialTab,
  detail,
}: SpaceManagementDialogsProps) => {
  const navigate = useNavigate();
  const remove = useDeleteSpace();
  const query = useSpaceDetail(space?.id, { enabled: mode === 'edit' && !detail });
  const editSpace = detail ?? (query.data as { space?: Space } | undefined)?.space;
  const close = () => onModeChange(null);

  const confirmDelete = async () => {
    if (!space || remove.isPending) return;
    const origin = window.location.pathname;

    try {
      await remove.mutateAsync(space.id);
      close();
      toast.success(`Deleted ${space.name}.`);
      if (space.id === activeSpaceId && window.location.pathname === origin) {
        navigate('/', { replace: true });
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : '';
      toast.error(message || 'Could not delete the Space.');
    }
  };

  if (!space) return null;

  return (
    <>
      {editSpace && (
        <EditSpaceModal
          key={space.id}
          open={mode === 'edit'}
          space={editSpace}
          onClose={close}
          onDelete={() => onModeChange('delete')}
          initialTab={initialTab}
        />
      )}
      <Modal open={mode === 'edit' && !editSpace} onClose={close} ariaLabel="Project settings" className="workspace-form-dialog workspace-form-dialog-compact">
        <DialogHeader
          title="Project settings"
          icon={getSpaceIcon(space.icon).Icon}
          closeLabel="Close project settings"
          onClose={close}
        />
        <div className="workspace-form-dialog-body">
          <div className="settings-rows settings-padded">
            {query.isError ? (
              <p role="alert" className="text-small text-muted">Could not load this Space.</p>
            ) : (
              <div role="status" aria-label="Loading Space" className="space-y-2.5">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-9 w-full" />
                <span className="sr-only">Loading Space…</span>
              </div>
            )}
          </div>
        </div>
        <footer className="workspace-dialog-footer justify-end!">
          <Button variant="ghost" onClick={close}>Cancel</Button>
          {query.isError && <Button variant="outline" onClick={() => query.refetch()}>Retry</Button>}
        </footer>
      </Modal>
      <ConfirmDialog
        open={mode === 'delete'}
        onClose={() => { if (!remove.isPending) close(); }}
        onConfirm={confirmDelete}
        busy={remove.isPending}
        title={`Delete ${space.name}?`}
        description="This deletes the Space, its files and every chat in it."
        confirmLabel="Delete Space"
      />
    </>
  );
};
