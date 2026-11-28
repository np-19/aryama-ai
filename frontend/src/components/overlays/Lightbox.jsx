import { useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { useUIStore } from '../../store/useUIStore';

export const Lightbox = () => {
  const lightboxUrl = useUIStore((state) => state.lightboxUrl);
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);

  // Keep the last image mounted during the exit animation.
  const lastUrlRef = useRef(lightboxUrl);
  if (lightboxUrl) lastUrlRef.current = lightboxUrl;
  const displayUrl = lightboxUrl || lastUrlRef.current;

  const close = () => setLightboxUrl(null);

  return (
    <Modal
      open={Boolean(lightboxUrl)}
      onClose={close}
      ariaLabel="Artifact preview"
      backdropClassName="bg-black/85"
      className="max-w-[min(1100px,94vw)] border-line-strong p-0"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line bg-panel px-3 py-2">
        <span className="label">Artifact preview</span>
        <div className="flex items-center gap-1">
          {displayUrl && (
            <a
              href={displayUrl}
              target="_blank"
              rel="noreferrer"
              className="flex h-7 items-center gap-1.5 px-2 font-mono text-caption uppercase tracking-[0.1em] text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <ExternalLink className="size-3" />
              <span className="hidden sm:inline">Open original</span>
            </a>
          )}
          <button
            type="button"
            onClick={close}
            className="flex size-7 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-ink"
            aria-label="Close preview"
            title="Close preview"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      <div className="flex max-h-[78vh] min-h-[180px] items-center justify-center overflow-auto bg-code-bg p-2">
        {displayUrl && (
          <img
            src={displayUrl}
            alt="Generated artifact"
            className="max-h-[74vh] w-auto max-w-full object-contain"
          />
        )}
      </div>

      <div className="flex items-center justify-between border-t border-line bg-panel px-3 py-1.5">
        <span className="font-mono text-caption uppercase tracking-[0.12em] text-note">
          Image / Generated
        </span>
        <span className="font-mono text-caption uppercase tracking-[0.1em] text-note">
          Esc to close
        </span>
      </div>
    </Modal>
  );
};
