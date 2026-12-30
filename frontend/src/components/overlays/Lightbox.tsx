import { useCallback, useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { useUIStore } from '../../store/useUIStore';
import { IconButton } from '../ui/IconButton';

export const Lightbox = () => {
  const lightboxUrl = useUIStore((state) => state.lightboxUrl) as string | null;
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);

  // Keep the last image mounted during the exit animation.
  const lastUrlRef = useRef<string | null>(lightboxUrl);
  if (lightboxUrl) lastUrlRef.current = lightboxUrl;
  const displayUrl = lightboxUrl || lastUrlRef.current;

  const close = useCallback(() => setLightboxUrl(null), [setLightboxUrl]);

  return (
    <Modal
      open={Boolean(lightboxUrl)}
      onClose={close}
      ariaLabel="Artifact preview"
      scrimClassName="bg-black/85"
      className="max-w-[min(1100px,94vw)] border-line-strong p-0"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line bg-panel px-3 py-2">
        <span className="label">Artifact preview</span>
        <div className="flex shrink-0 items-center gap-1">
          {displayUrl && (
            <a
              href={displayUrl}
              target="_blank"
              rel="noreferrer"
              aria-label="Open original"
              className="flex min-h-9 items-center gap-1.5 whitespace-nowrap px-2 text-small font-medium text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              <span>Open original</span>
            </a>
          )}
          <IconButton
            onClick={close}
            label="Close preview"
            title="Close preview"
          >
            <X />
          </IconButton>
        </div>
      </div>

      <div className="flex max-h-[78vh] min-h-[180px] items-center justify-center overflow-auto bg-code-bg p-2">
        {displayUrl && (
          <img
            src={displayUrl}
            alt="Image preview"
            className="max-h-[74vh] w-auto max-w-full object-contain"
          />
        )}
      </div>

      <div className="flex items-center justify-between border-t border-line bg-panel px-3 py-1.5">
        <span className="font-mono text-caption uppercase tracking-[0.12em] text-note">
          Image
        </span>
        <span className="font-mono text-caption uppercase tracking-[0.1em] text-note">
          Esc to close
        </span>
      </div>
    </Modal>
  );
};
