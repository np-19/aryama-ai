import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { useDeleteSpace, useSpaceDetail } from '../../hooks/useSpaces';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Modal } from '../ui/Modal';
import { EditSpaceModal } from './EditSpaceModal';

export const SpaceManagementDialogs = ({ space, mode, onModeChange, activeSpaceId, initialTab, detail }) => {
  const navigate = useNavigate();
  const remove = useDeleteSpace();
  const query = useSpaceDetail(space?.id, { enabled: mode === 'edit' && !detail });
  const editSpace = detail ?? query.data?.space;
  const close = () => onModeChange(null);

  const confirmDelete = async () => {
    if (remove.isPending) return;
    const origin = window.location.pathname;

    try {
      await remove.mutateAsync(space.id);
      close();
      toast.success(`Deleted ${space.name}.`);
      if (space.id === activeSpaceId && window.location.pathname === origin) {
        navigate('/', { replace: true });
      }
    } catch (error) {
      toast.error(error?.message || 'Could not delete the Space.');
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
      <Modal open={mode === 'edit' && !editSpace} onClose={close} ariaLabel="Edit Space" className="max-w-sm">
        <div className="space-y-3 p-4">
          <h2 className="text-title font-semibold">Edit Space</h2>
          <p role={query.isError ? 'alert' : 'status'} className="text-small text-muted">
            {query.isError ? 'Could not load this Space.' : 'Loading Space…'}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            {query.isError && <Button variant="outline" onClick={() => query.refetch()}>Retry</Button>}
          </div>
        </div>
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
