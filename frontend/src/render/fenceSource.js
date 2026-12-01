const FENCE = '```';

// The fence text as the model wrote it (normalised to backticks), for SOURCE and COPY.
// An unclosed fence gets no closer, so SOURCE shows exactly what has arrived.
export function fenceSource(seg) {
  const opener = FENCE + seg.lang + (seg.arg ? ` ${seg.arg}` : '');
  return [opener, ...seg.lines, ...(seg.closed ? [FENCE] : [])].join('\n');
}
