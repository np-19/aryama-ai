import { AlertTriangle, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';

export interface ChatTurnErrorProps {
  message: string;
  requestId?: string | null;
  retryable?: boolean;
  onRetry: () => void;
  onDismiss: () => void;
}

export const ChatTurnError = ({
  message,
  requestId,
  retryable = true,
  onRetry,
  onDismiss
}: ChatTurnErrorProps) => (
  <div className="chat-turn-error">
    <AlertTriangle aria-hidden="true" />
    <div className="chat-turn-error-copy">
      <strong>Message error</strong>
      <p role="alert">{message}</p>
      {requestId && (
        <span
          title={requestId}
          className="font-mono text-caption text-muted"
        >
          Ref: {requestId.slice(0, 8)}
        </span>
      )}
    </div>
    <div className="chat-turn-error-actions">
      {retryable !== false && (
        <Button variant="outline" size="sm" onClick={onRetry}>Retry</Button>
      )}
      <IconButton onClick={onDismiss} label="Dismiss error"><X /></IconButton>
    </div>
  </div>
);
