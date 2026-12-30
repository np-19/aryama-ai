import { Component, type ErrorInfo, type ReactNode } from 'react';
import { formatUserError } from '../../lib/errors';
import { Button } from './Button';
import { Brand } from './Brand';

export interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: unknown;
  compact?: boolean;
  fallback?: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: formatUserError(error, 'Unexpected rendering error')
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Aryama UI error:', error, info);
  }

  // A changed `resetKey` (e.g. a streaming block's source) clears the error and retries.
  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: null });
    }
  }

  render() {
    if (!this.state.hasError) return this.props.children;

    const { compact = false, fallback } = this.props;
    const { errorMessage } = this.state;

    if (fallback !== undefined) return fallback;

    if (compact) {
      return (
        <div className="flex h-full min-h-[200px] items-center justify-center p-5">
          <div className="workspace-card w-full max-w-sm p-4">
            <p className="label">Panel error</p>
            <p className="mt-2 text-small leading-5 text-muted">
              This panel stopped rendering. The rest of the workspace is unaffected.
            </p>
            {import.meta.env.DEV && errorMessage && (
              <p className="mt-2 break-words font-mono text-caption text-muted">{errorMessage}</p>
            )}
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => this.setState({ hasError: false, errorMessage: null })}
            >
              Retry panel
            </Button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex min-h-[100dvh] flex-col bg-canvas text-ink">
        <header className="flex h-12 items-center border-b border-line px-4">
          <Brand asLink={true} onClick={() => window.location.assign('/')} />
        </header>
        <main className="flex flex-1 items-center justify-center px-5">
          <div className="workspace-card w-full max-w-md p-6">
            <p className="label">Runtime error</p>
            <h1 className="mt-3 text-heading font-semibold tracking-[-0.02em]">
              The workspace stopped rendering.
            </h1>
            <p className="mt-2 text-small leading-6 text-muted">
              A runtime error occurred in this view. Return to a fresh workspace or reload the page.
            </p>
            {import.meta.env.DEV && errorMessage && (
              <p className="mt-2 break-words font-mono text-caption text-muted">{errorMessage}</p>
            )}
            <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
              <Button
                variant="primary"
                className="flex-1"
                onClick={() => window.location.assign('/')}
              >
                Return to workspace
              </Button>
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => window.location.reload()}
              >
                Reload page
              </Button>
            </div>
          </div>
        </main>
      </div>
    );
  }
}
