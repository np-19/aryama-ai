import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Textarea } from '../ui/Field';
import { SegmentedControl } from '../ui/SegmentedControl';

const MAX_SPACE_INSTRUCTION_LENGTH = 30_000;

interface SpaceInstructionsFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  rows: number;
  optional?: boolean;
}

export const SpaceInstructionsField = ({ id, value, onChange, rows, optional }: SpaceInstructionsFieldProps) => {
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');
  const hintId = `${id}-hint`;
  const Label = mode === 'edit' ? 'label' : 'span';

  return (
    <section className="study-space-instructions" aria-label="Space instructions">
      <div className="workspace-field-row-header">
        <Label htmlFor={mode === 'edit' ? id : undefined} className="workspace-field-label">
          Instructions{optional && <> <span className="workspace-field-optional">(optional)</span></>}
        </Label>
        <SegmentedControl
          ariaLabel="Instructions view"
          className="workspace-dialog-seg"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'preview', label: 'Preview' },
            { value: 'edit', label: 'Edit' },
          ]}
        />
      </div>
      {mode === 'preview' ? (
        <div
          role="region"
          aria-label="Instructions preview"
          tabIndex={0}
          className={`workspace-md-preview${optional ? '' : ' workspace-md-preview--tall'}`}
        >
          {value.trim() ? (
            <div className="md">
              <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{value}</ReactMarkdown>
            </div>
          ) : (
            <div className="workspace-md-preview-empty text-small text-muted">
              No instructions yet. Select Edit to add instructions.
            </div>
          )}
        </div>
      ) : (
        <Textarea
          id={id}
          aria-describedby={hintId}
          rows={rows}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Write instructions in Markdown"
          maxLength={MAX_SPACE_INSTRUCTION_LENGTH}
        />
      )}
      <p id={hintId} className="workspace-field-hint">
        Aryama follows these instructions in every chat started in this Space. Up to {MAX_SPACE_INSTRUCTION_LENGTH.toLocaleString('en-US')} characters.
      </p>
    </section>
  );
};
