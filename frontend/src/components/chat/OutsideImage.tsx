import { useContext, useState, type ReactNode, type RefObject } from 'react';
import { ImageIcon } from 'lucide-react';
import { PlainButton } from '../ui/ListRow';
import { cn } from '../../lib/cn';
import { loadsByItself, ReplyToolsContext } from '../../lib/outsideImages';

// Shown once, an image stays shown when its block is drawn again.
const shown = new Set<string>();

export interface OutsideImageProps {
  src?: string | null;
  alt?: string;
  className?: string;
  previewRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}

/** The image (`children`) when it may load, else a button that names its site and loads it. */
export function OutsideImage({ src, alt, className, previewRef, children }: OutsideImageProps) {
  const tools = useContext(ReplyToolsContext);
  const [, redraw] = useState(0);
  const url = String(src || '').trim();
  if (shown.has(url) || loadsByItself(url, tools)) return children;
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // No address to name.
  }
  return (
    <PlainButton
      type="button"
      title={url}
      onClick={(event) => {
        shown.add(url);
        redraw((n) => n + 1);
        if (event.detail === 0) requestAnimationFrame(() => previewRef?.current?.focus());
      }}
      className={cn(
        'chat-external-image',
        className
      )}
    >
      <ImageIcon className="size-4" aria-hidden="true" />
      <span>
        <strong>{alt ? `Show image: ${alt}` : 'Show image'}</strong>
        {host ? <span className="block text-caption break-all">from {host}</span> : null}
      </span>
    </PlainButton>
  );
}
