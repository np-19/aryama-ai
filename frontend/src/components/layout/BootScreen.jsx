import { Brand } from '../ui/Brand';
import { Spinner } from '../ui/Spinner';

export const BootScreen = () => (
  <div className="flex min-h-[100dvh] flex-col bg-canvas text-ink">
    <header className="flex h-12 items-center border-b border-line px-4">
      <Brand asLink={false} />
    </header>
    <main className="flex flex-1 items-center justify-center px-5">
      <div className="flex flex-col items-center gap-4 text-center">
        <span className="flex size-10 items-center justify-center border border-line-strong bg-raised">
          <span className="font-mono text-small tracking-[0.2em]">01</span>
        </span>
        <div>
          <p className="label">Verifying session</p>
          <p className="mt-2 text-small text-muted">
            Checking your workspace credentials.
          </p>
        </div>
        <Spinner className="text-ink" />
      </div>
    </main>
    <footer className="flex h-10 items-center justify-between border-t border-line px-4 font-mono text-caption uppercase tracking-[0.14em] text-note">
      <span>Aryama / Agent workspace</span>
      <span>Local API</span>
    </footer>
  </div>
);
