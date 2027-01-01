// Saved replies can contain these bare emphasis tags. Render them as React
// elements and keep all other markup in ordinary text nodes.
const boldMarkup = /(<b>[^<>]*<\/b>|<strong>[^<>]*<\/strong>)/gi;

export interface CalloutBodyProps {
  text?: string | number | null;
  className?: string;
}

export function CalloutBody({ text, className = '' }: CalloutBodyProps) {
  const lines = String(text ?? '').replace(/[ \t]+(?=•[ \t])/g, '\n');

  return (
    <div className={`genui-callout-copy whitespace-pre-line ${className}`}>
      {lines.split(boldMarkup).map((part, index) =>
        index % 2 === 0 ? part : (
          <strong key={index}>{part.slice(part.indexOf('>') + 1, part.lastIndexOf('<'))}</strong>
        )
      )}
    </div>
  );
}
