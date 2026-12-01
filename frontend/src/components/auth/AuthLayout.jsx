import { AlertTriangle } from 'lucide-react';
import { Brand } from '../ui/Brand';
import { ThemeSwitch } from '../ui/ThemeSwitch';
import { cn } from '../../lib/cn';

const SPECS = [
  {
    id: '01',
    title: 'Tools',
    detail: 'Every call, argument, and result stays on the record.'
  },
  {
    id: '02',
    title: 'Library',
    detail: 'Documents become retrievable, citable context.'
  },
  {
    id: '03',
    title: 'Memory',
    detail: 'Preferences carry over from one chat to the next.'
  },
  {
    id: '04',
    title: 'Vision',
    detail: 'Images are read inline, beside the work.'
  }
];

export const AuthLayout = ({
  eyebrow,
  title,
  description,
  children,
  footer
}) => (
  <div className="flex h-[100dvh] flex-col overflow-y-auto bg-canvas text-ink">
    <header className="flex h-12 shrink-0 items-center justify-between border-b border-line px-3 sm:px-5">
      <Brand />
      <div className="flex items-center gap-3">
        <span className="hidden items-center gap-1.5 font-mono text-caption uppercase tracking-[0.14em] text-note sm:flex">
          <span className="size-1.5 bg-ink" />
          Agent workspace
        </span>
        <ThemeSwitch className="w-[200px]" />
      </div>
    </header>

    <main className="grid min-h-0 flex-1 lg:grid-cols-[1.05fr_0.95fr]">
      <section className="hidden flex-col justify-between border-r border-line bg-panel p-8 lg:flex xl:p-12">
        <div className="flex items-center justify-between gap-4">
          <span className="label">Workspace / Index</span>
          <span className="meta text-caption uppercase tracking-[0.12em] text-note">
            Build 1.0
          </span>
        </div>

        <div className="my-10 max-w-[34rem]">
          <h1 className="text-[clamp(2.8rem,5vw,4.6rem)] font-semibold leading-[0.94] tracking-[-0.055em] text-ink">
            Work at
            <br />
            the bench.
          </h1>
          <p className="mt-5 max-w-sm text-body leading-6 text-muted">
            A precise environment for an autonomous agent: tools on the record,
            documents in reach, and memory that survives the session.
          </p>

          <dl className="mt-10 border-t border-line">
            {SPECS.map((spec) => (
              <div
                key={spec.id}
                className="grid grid-cols-[2rem_1fr] gap-x-4 border-b border-line py-3"
              >
                <dt className="font-mono text-caption leading-5 text-note">
                  {spec.id}
                </dt>
                <dd className="min-w-0">
                  <span className="block font-mono text-caption uppercase tracking-[0.12em] text-ink">
                    {spec.title}
                  </span>
                  <span className="mt-0.5 block text-small leading-5 text-muted">
                    {spec.detail}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4 font-mono text-caption uppercase tracking-[0.14em] text-note">
          <span>Aryama / Agent workspace</span>
          <span>Tools · RAG · Memory</span>
        </div>
      </section>

      <section className="flex items-center justify-center px-4 py-10 sm:px-8 lg:px-10">
        <div className="w-full max-w-[360px]">
          <p className="label">{eyebrow}</p>
          <h2 className="mt-3 text-heading font-semibold leading-tight tracking-[-0.035em] text-ink">
            {title}
          </h2>
          <p className="mt-2 text-small leading-6 text-muted">{description}</p>
          <div className="mt-7">{children}</div>
          {footer && <div className="mt-6">{footer}</div>}
        </div>
      </section>
    </main>
  </div>
);

export const AuthField = ({
  id,
  label,
  hint,
  error,
  action,
  inputRef,
  className,
  ...props
}) => (
  <div>
    <div className="mb-1.5 flex items-center justify-between gap-3">
      <label htmlFor={id} className="label">
        {label}
      </label>
      {action}
    </div>
    <input
      id={id}
      ref={inputRef}
      aria-invalid={Boolean(error)}
      className={cn(
        'h-10 w-full rounded-bench border bg-raised px-3 text-body text-ink outline-none transition-colors placeholder:text-note',
        error ? 'border-dashed border-ink' : 'border-line hover:border-line-strong focus:border-accent',
        className
      )}
      {...props}
    />
    {error ? (
      <p className="mt-1.5 text-caption leading-4 text-ink">{error}</p>
    ) : hint ? (
      <p className="meta mt-1.5 text-caption uppercase tracking-[0.08em] text-note">
        {hint}
      </p>
    ) : null}
  </div>
);

export const AuthAlert = ({ children }) => (
  <div
    role="alert"
    className="flex items-start gap-2 border border-dashed border-ink bg-raised px-3 py-2"
  >
    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-ink" />
    <p className="text-small leading-5 text-ink-soft">{children}</p>
  </div>
);
