import type { ReactNode } from 'react';
import { Button, type ButtonProps } from './Button';

export interface ErrorStateProps {
  message: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
  size?: ButtonProps['size'];
  className?: string;
  messageClassName?: string;
  buttonClassName?: string;
}

export const ErrorState = ({
  message,
  onRetry,
  retryLabel = 'Retry',
  size,
  className,
  messageClassName,
  buttonClassName,
}: ErrorStateProps) => (
  <div className={className} role="alert">
    <p className={messageClassName}>{message}</p>
    {onRetry && (
      <Button variant="outline" size={size} className={buttonClassName} onClick={onRetry}>
        {retryLabel}
      </Button>
    )}
  </div>
);
