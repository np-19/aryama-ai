import { MAX_SEQUENCE_CELLS } from './WidgetRuntime';

export interface WidgetSequenceProps {
  label?: string;
  values: Array<string | number>;
  index?: number;
  checkpoint?: number;
}

export function WidgetSequence({ label, values, index, checkpoint }: WidgetSequenceProps) {
  if (!Array.isArray(values) || values.length > MAX_SEQUENCE_CELLS) return null;
  const cells = index === values.length ? [...values, 'End'] : values;

  return (
    <div className="grid min-w-0 gap-1.5">
      {label && <h5 className="text-small font-semibold text-ink">{label}</h5>}
      <ol aria-label={label || 'Indexed sequence'} role="list" className="flex flex-wrap gap-1.5">
        {cells.map((value, position) => {
          const current = position === index;
          const saved = position === checkpoint;
          return (
            <li
              key={position}
              aria-current={current ? 'true' : undefined}
              className="grid min-w-8 justify-items-stretch gap-0.5 text-center"
            >
              <span className={`whitespace-pre-wrap break-all rounded-md border px-1.5 py-1 font-mono text-small ${
                current ? 'border-accent bg-accent-tint font-bold text-accent' : 'border-line bg-canvas text-ink'
              } ${saved ? 'border-dashed' : ''}`}>
                {String(value ?? '')}
              </span>
              <span className="text-caption tabular-nums text-muted">{current ? '▲ ' : ''}{position}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
