import { useId, useState } from 'react';
import { CheckCircle2, Send, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import { useChatStore } from '../../store/useChatStore';
import { Button } from '../ui/Button';
import { dispatchSendPrompt } from './bridge';

export interface QuizQuestion {
  question: string;
  choices: string[];
  answer?: string;
  explanation?: string;
}

function isCorrectChoice(choices: string[], selected: number | undefined, answer: string | undefined): boolean {
  if (selected === undefined || !answer) return false;
  const chosen = choices[selected];
  if (chosen === undefined) return false;
  if (chosen === answer) return true;
  const normChosen = chosen.trim().toLowerCase();
  const normAnswer = answer.trim().toLowerCase();
  if (normChosen === normAnswer) return true;
  if (/^[a-f]$/i.test(normAnswer) && !choices.some((c) => c.trim().toLowerCase() === normAnswer)) {
    const idx = normAnswer.charCodeAt(0) - 97;
    return selected === idx;
  }
  return false;
}

function Question({
  item, number, selected, onSelect
}: {
  item: QuizQuestion;
  number?: number;
  selected?: number;
  onSelect: (choice: number) => void;
}) {
  const name = useId();
  const hasAnswer = Boolean(item.answer);
  const answered = selected !== undefined;
  const correct = hasAnswer && isCorrectChoice(item.choices, selected, item.answer);

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2.5 flex gap-2 text-body font-semibold leading-snug text-ink">
        {number !== undefined && <span className="shrink-0 font-mono text-small tabular-nums text-muted">{number}.</span>}
        <span className="min-w-0 [overflow-wrap:anywhere]">{item.question}</span>
      </legend>
      <div className="grid gap-1.5">
        {item.choices.map((choice, index) => {
          const isSelected = selected === index;
          const showCorrect = hasAnswer && isSelected && correct;
          const showWrong = hasAnswer && isSelected && !correct;

          const cardTone = showCorrect
            ? 'border-success/50 bg-success/[0.08] font-medium'
            : showWrong
              ? 'border-danger/45 bg-danger/[0.07] font-medium'
              : isSelected
                ? 'genui-choice-current border-[var(--study-action)]'
                : 'border-line bg-canvas hover:border-line-strong hover:bg-hover';

          return (
            <label
              key={index}
              className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-[10px] border px-3 py-2 text-small leading-snug text-ink transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${cardTone}`}
            >
              <input
                type="radio"
                name={name}
                checked={isSelected}
                onChange={() => onSelect(index)}
                className="sr-only"
              />
              {showCorrect ? (
                <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />
              ) : showWrong ? (
                <XCircle className="size-4 shrink-0 text-danger" aria-hidden="true" />
              ) : (
                <span
                  aria-hidden="true"
                  className={`flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    isSelected ? 'genui-selection-marker' : 'border-line-strong bg-canvas'
                  }`}
                >
                  {isSelected && <span className="size-1.5 rounded-full bg-current" />}
                </span>
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">{choice}</span>
            </label>
          );
        })}
      </div>
      {hasAnswer && answered && (
        <div
          role="status"
          className={`mt-2.5 flex items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-small text-ink ${
            correct
              ? 'border-success/25 bg-success/[0.06]'
              : 'border-danger/25 bg-danger/[0.06]'
          }`}
        >
          {correct ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
          ) : (
            <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden="true" />
          )}
          <p className="min-w-0 leading-relaxed">
            <strong>{correct ? 'Correct.' : 'Try again.'}</strong>
            {correct ? (item.explanation ? ` ${item.explanation}` : '') : ' Choose another answer.'}
          </p>
        </div>
      )}
    </fieldset>
  );
}

export function Quiz({
  title,
  questions,
  mode
}: {
  title?: string;
  questions: QuizQuestion[];
  mode?: 'self-check' | 'assessment';
}) {
  const [selections, setSelections] = useState<Partial<Record<number, number>>>({});
  const [sentPrompt, setSentPrompt] = useState<string>();
  const busy = useChatStore((state) => state.isStreaming);
  // OpenUI can provide partial tuples while streaming.
  const items = questions.filter((item) => item?.question && item.choices?.length >= 2 && item.choices.every(Boolean));
  if (!items.length) return null;

  const resolvedMode = mode ?? (items.every((item) => Boolean(item.answer)) ? 'self-check' : 'assessment');
  const answers = items.map((item, index) => item.choices[selections[index] ?? -1]);
  const count = answers.filter(Boolean).length;
  const complete = count === items.length;
  const prompt = [
    title ? `My answers for "${title}":` : 'My quiz answers:',
    ...items.map((item, index) => `${index + 1}. ${item.question}\nAnswer: ${answers[index]}`)
  ].join('\n\n');
  const sent = sentPrompt === prompt;

  return (
    <div className="grid gap-4">
      {items.map((item, index) => (
        <div key={index} className={index ? 'border-t border-line pt-4' : undefined}>
          <Question
            item={item}
            number={items.length > 1 ? index + 1 : undefined}
            selected={selections[index]}
            onSelect={(choice) => setSelections((previous) => ({ ...previous, [index]: choice }))}
          />
        </div>
      ))}
      {resolvedMode === 'assessment' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <span aria-live="polite" className="font-mono text-caption tabular-nums text-muted">
            {sent ? 'Answers sent' : `${count} of ${items.length} answered`}
          </span>
          <Button
            size="sm"
            variant="primary"
            disabled={!complete || sent || busy}
            onClick={() => {
              if (dispatchSendPrompt(prompt)) {
                setSentPrompt(prompt);
              } else {
                toast.info('Wait for the current reply to finish or open a chat to send your answers.');
              }
            }}
          >
            <Send aria-hidden="true" />
            Send answers
          </Button>
        </div>
      )}
    </div>
  );
}
