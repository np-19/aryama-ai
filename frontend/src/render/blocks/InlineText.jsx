// Lightweight inline formatter for block text cells: renders `code` and **bold**
// without pulling ReactMarkdown into every table cell or timeline item.
const INLINE_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;

export const InlineText = ({ text }) => {
  if (typeof text !== 'string' || (!text.includes('`') && !text.includes('**'))) {
    return text ?? '';
  }
  const parts = text.split(INLINE_RE);
  return parts.map((part, i) => {
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={i}
          className="rounded-bench border border-line bg-panel px-1 py-px font-mono text-[0.9em] text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={i} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return part;
  });
};
