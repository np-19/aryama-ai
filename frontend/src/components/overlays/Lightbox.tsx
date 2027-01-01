import { useCallback, useRef } from 'react';
import { ExternalLink, Image, X } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { useUIStore } from '../../store/useUIStore';
import { IconButton } from '../ui/IconButton';
import { Kbd } from '../ui/Kbd';
import './lightbox.css';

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
      className="workspace-lightbox"
    >
      <header className="workspace-lightbox-header">
        <Image size={18} aria-hidden="true" />
        <h2>Artifact preview</h2>
        <IconButton onClick={close} label="Close preview" title="Close preview">
          <X />
        </IconButton>
      </header>

      <div className="workspace-lightbox-stage">
        {displayUrl && <img src={displayUrl} alt="Image preview" />}
      </div>

      <footer className="workspace-lightbox-footer">
        <span className="flex items-center gap-2"><Kbd>Esc</Kbd> Close</span>
        <div className="flex shrink-0 items-center gap-1">
          {displayUrl && (
            <a
              href={displayUrl}
              target="_blank"
              rel="noreferrer"
              aria-label="Open original"
              className="workspace-lightbox-original"
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              <span>Open original</span>
            </a>
          )}
        </div>
      </footer>
    </Modal>
  );
};
