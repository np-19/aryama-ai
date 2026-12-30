import { Brand } from '../ui/Brand';
import { Spinner } from '../ui/Spinner';

export const BootScreen = () => (
  <div className="flex min-h-[100dvh] flex-col bg-canvas text-ink">
    <header className="workspace-topbar">
      <Brand asLink={false} />
    </header>
    <main className="flex flex-1 items-center justify-center px-5">
      <div className="workspace-card flex items-center gap-3 px-5 py-4" role="status">
        <Spinner className="text-ink" />
        <p className="text-body font-medium">Opening your workspace…</p>
      </div>
    </main>
  </div>
);
