import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from '../ui/IconButton';

// "< 2/3 >" under messages with multiple saved versions.
export const VersionSwitcher = ({ message, onShow, disabled, compact = false }) => {
  const { versions, role } = message;
  const index = versions ? versions.indexOf(message.id) : -1;
  if (index < 0 || versions.length < 2) return null;
  const what = role === 'user' ? 'prompt' : 'reply';
  return (
    <div
      role="group"
      aria-label={`Versions of this ${what}`}
      className={compact ? 'inline-flex items-center gap-0.5' : 'mt-2 -ml-1.5 flex items-center gap-0.5'}
    >
      <IconButton
        size="sm"
        label={`Previous ${what} version`}
        disabled={disabled || index === 0}
        onClick={() => onShow(versions[index - 1])}
      >
        <ChevronLeft />
      </IconButton>
      <span className="font-mono text-caption text-muted tabular-nums">
        {index + 1}/{versions.length}
      </span>
      <IconButton
        size="sm"
        label={`Next ${what} version`}
        disabled={disabled || index === versions.length - 1}
        onClick={() => onShow(versions[index + 1])}
      >
        <ChevronRight />
      </IconButton>
    </div>
  );
};
