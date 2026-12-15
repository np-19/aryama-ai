import { AlertTriangle, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

export const ChatTurnError = ({ message, onRetry, onDismiss }) => (
  <div className="flex items-center gap-2.5">
    <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-ink" />
    <p role="alert" className="min-w-0 flex-1 break-words text-small leading-5 text-ink-soft">{message}</p>
    <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
    <IconButton onClick={onDismiss} label="Dismiss error"><X /></IconButton>
  </div>
);
