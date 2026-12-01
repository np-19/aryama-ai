import { X } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { MemoryManager } from '../memory/MemoryManager';

export const SpaceMemoryModal = ({ open, onClose, space }) => {
  if (!open || !space) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      ariaLabel={`${space.name} memory`}
      className="flex h-[560px] max-h-[calc(100dvh-2rem)] w-full max-w-[720px] flex-col border border-line-strong bg-panel p-0"
    >
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="label shrink-0">Space memory</span>
          <span className="truncate text-small font-semibold tracking-[-0.01em] text-ink">
            {space.name}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="flex size-7 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink"
          aria-label="Close Space memory"
        >
          <X className="size-4" />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        <p className="mb-4 text-small leading-5 text-muted">
          Facts Aryama uses only in{' '}
          <strong className="font-medium text-ink">{space.name}</strong>. To use a fact in every
          chat, move it to global memory with the arrow button.
        </p>

        <MemoryManager
          active={open}
          spaceId={space.id}
          spaceName={space.name}
        />
      </div>

      <footer className="flex h-10 shrink-0 items-center justify-between border-t border-line bg-raised px-4 font-mono text-caption uppercase tracking-[0.14em] text-note">
        <span>Changes save automatically</span>
        <span>Esc to close</span>
      </footer>
    </Modal>
  );
};
