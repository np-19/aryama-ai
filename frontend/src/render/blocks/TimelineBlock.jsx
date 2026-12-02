import { BlockFrame } from '../BlockFrame';
import { cn } from '../../lib/cn';
import { InlineText } from './InlineText';

// ```timeline — grouped by When. Square markers: filled --ok = done, half-filled
// --now = now (with a NOW label), outlined = pending.

const STATUS_TEXT = { done: 'done', now: 'in progress', '': 'pending' };

const Marker = ({ status, chronological }) =>
  chronological ? (
    <span
      aria-hidden="true"
      data-marker="event"
      className="relative -top-px inline-block size-[7px] shrink-0 rounded-full bg-line-strong"
    />
  ) : (
    <span
      aria-hidden="true"
      data-marker={status || 'pending'}
      className={cn(
        'relative top-px inline-block size-[9px] shrink-0 border',
        status === 'done' ? 'border-ok bg-ok' : status === 'now' ? 'border-now' : 'border-ink'
      )}
    >
      {status === 'now' ? <span className="absolute inset-y-0 left-0 w-1/2 bg-now" /> : null}
    </span>
  );

export const TimelineBlock = ({ model, source, streaming }) => {
  const groups = model.groups || [];
  const all = groups.flatMap((g) => g.items || []);
  const done = all.filter((i) => i.status === 'done').length;
  const hasStatus = all.some((i) => i.status === 'done' || i.status === 'now');
  const status = !all.length
    ? undefined
    : hasStatus
      ? `${done} of ${all.length} done`
      : `${all.length} ${all.length === 1 ? 'event' : 'events'}`;

  return (
    <BlockFrame
      kind="timeline"
      title={model.title}
      status={status}
      source={source}
      origin="model"
      streaming={streaming}
      empty={all.length === 0}
    >
      {all.length ? (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4">
          {groups.map((g, gi) => (
            <div key={gi} className="contents">
              <div className="pt-1.5 font-mono text-caption tracking-[0.1em] text-muted uppercase">
                {g.when}
              </div>
              <ul
                className={cn(
                  'm-0 list-none p-0 pb-2',
                  gi < groups.length - 1 && 'border-b border-line'
                )}
              >
                {(g.items || []).map((item, i) => (
                  <li
                    key={i}
                    data-status={hasStatus ? item.status || 'pending' : 'event'}
                    className="flex items-baseline gap-2.5 py-1"
                  >
                    <Marker status={item.status} chronological={!hasStatus} />
                    <span className={cn('min-w-0', item.status === 'done' ? 'text-muted' : 'text-ink')}>
                      <InlineText text={item.what} />
                      {hasStatus ? (
                        <span className="sr-only"> ({STATUS_TEXT[item.status] ?? 'pending'})</span>
                      ) : null}
                    </span>
                    {item.status === 'now' ? (
                      <span
                        aria-hidden="true"
                        className="ml-auto shrink-0 font-mono text-caption tracking-[0.1em] text-now"
                      >
                        NOW
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="py-2 font-mono text-block text-note">No steps.</p>
      )}
    </BlockFrame>
  );
};
