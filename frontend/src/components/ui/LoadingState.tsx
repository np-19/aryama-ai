import type { ReactNode } from 'react';

export interface LoadingStateProps {
  children: ReactNode;
  variant?: 'inline' | 'list' | 'cards';
}

export const LoadingState = ({ children, variant = 'inline' }: LoadingStateProps) => {
  if (variant === 'cards') {
    return (
      <div className="ui-loading-cards" role="status">
        <span className="sr-only">{children}</span>
        {[0, 1, 2].map((item) => (
          <div key={item} className="ui-loading-card" aria-hidden="true">
            <span className="ui-loading-shape ui-loading-card-glyph" />
            <span className="ui-loading-shape" />
            <span className="ui-loading-shape ui-loading-card-line" />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'list') {
    return (
      <div className="ui-loading-list" role="status">
        <span className="sr-only">{children}</span>
        {[0, 1, 2].map((item) => (
          <div key={item} className="ui-loading-list-row" aria-hidden="true">
            <span className="ui-loading-shape" />
            <span className="ui-loading-shape ui-loading-list-meta" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="ui-loading-state" role="status">
      <span className="sr-only">{children}</span>
      <span className="ui-loading-shape" aria-hidden="true" />
      <span className="ui-loading-shape" aria-hidden="true" />
    </div>
  );
};
