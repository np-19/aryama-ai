import { useNavigate } from 'react-router';
import { ArrowUpRight, FolderOpen } from 'lucide-react';
import { BenchMark } from '../ui/BenchMark';
import { CAPABILITIES, PROMPT_STARTERS } from '../../lib/constants';

// Starters for a Space follow what it holds: with files they work on the files,
// without files they help plan and point to where files are added.
const spaceStarters = (space, navigate) => {
  const docs = space.documents || [];
  if (docs.length > 0) {
    const first = docs[0]?.filename || 'the first file';
    return [
      docs.length === 1
        ? {
            title: `Summarize ${first}`,
            detail: 'Key points, with citations',
            prompt: `Summarize ${first} and list its key points with citations.`
          }
        : {
            title: `Summarize the ${docs.length} files`,
            detail: 'One summary per file, with citations',
            prompt: `Summarize each file in ${space.name} in a few sentences, with citations.`
          },
      {
        title: 'Find the main ideas',
        detail: 'What the files agree and disagree on',
        prompt: `What are the main ideas across the files in ${space.name}? Note where they agree or disagree.`
      },
      {
        title: 'Look something up',
        detail: 'Finish the question in the box',
        prompt: `In the files of ${space.name}, find `
      },
      {
        title: 'Write a short brief',
        detail: 'A one-page overview someone else can read',
        prompt: `Write a one-page brief based on the files in ${space.name}.`
      }
    ];
  }
  return [
    {
      title: `Plan the work in ${space.name}`,
      detail: 'Goals, steps and open questions',
      prompt: `Help me plan ${space.name}: the goals, the next steps and the open questions.`
    },
    {
      title: 'Brainstorm ideas',
      detail: 'A list to react to',
      prompt: `Brainstorm ten ideas for ${space.name}.`
    },
    {
      title: 'Add files to this Space',
      detail: 'Answers in this Space will cite them',
      run: () => navigate(`/s/${space.id}`)
    }
  ];
};

const StarterList = ({ label, starters, onPickPrompt }) => (
  <div className="mt-6 border-t border-line">
    <div className="border-b border-line py-2">
      <span className="label">{label}</span>
    </div>
    <div className="divide-y divide-line">
      {starters.map((starter, index) => (
        <button
          key={starter.title}
          type="button"
          onClick={() => (starter.run ? starter.run() : onPickPrompt(starter.prompt))}
          className="group flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-hover sm:gap-4 sm:px-2"
        >
          <span className="font-mono text-caption text-note">
            {String(index + 1).padStart(2, '0')}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-small font-medium text-ink">{starter.title}</span>
            <span className="mt-0.5 block text-small text-muted">{starter.detail}</span>
          </span>
          <ArrowUpRight className="size-3.5 shrink-0 text-note transition-colors group-hover:text-ink" />
        </button>
      ))}
    </div>
  </div>
);

const Chip = ({ children }) => (
  <span className="inline-flex items-center border border-line bg-raised px-2 py-0.5 font-mono text-caption uppercase tracking-[0.08em] text-muted">
    {children}
  </span>
);

export const EmptySession = ({ onPickPrompt, space = null }) => {
  const navigate = useNavigate();

  if (space) {
    const docs = space.documents || [];
    const isStrict = Boolean(space.strict_kb_only);
    const alwaysSearch = Boolean(space.always_search_kb ?? true);

    return (
      <div className="h-full min-h-0 overflow-y-auto">
        <div className="flex min-h-full items-center py-8">
          <div className="mx-auto w-[92%] max-w-[840px] sm:w-[88%]">
            <div className="flex items-center gap-2">
              <span className="flex size-6 items-center justify-center border border-ink bg-raised text-ink">
                <FolderOpen className="size-3.5" />
              </span>
              <span className="label">Space</span>
            </div>

            <h1 className="mt-4 max-w-xl text-heading font-semibold leading-[1.15] tracking-[-0.03em] text-ink sm:text-display sm:leading-[1.1]">
              {space.name}
            </h1>
            <p className="mt-2.5 max-w-2xl text-body leading-6 text-muted">
              {space.description || 'Chats in this Space search its files and cite them.'}
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-1.5">
              <Chip>
                {docs.length} {docs.length === 1 ? 'file' : 'files'}
              </Chip>
              {alwaysSearch && <Chip>Searches files first</Chip>}
              {isStrict && <Chip>Files only</Chip>}
            </div>

            {docs.length > 0 && (
              <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {docs.slice(0, 4).map((doc) => (
                  <span
                    key={doc.id}
                    className="max-w-[220px] truncate border border-line bg-panel px-2 py-0.5 font-mono text-caption text-ink"
                    title={doc.filename}
                  >
                    {doc.filename}
                  </span>
                ))}
                {docs.length > 4 && (
                  <span className="font-mono text-caption text-note">+{docs.length - 4} more</span>
                )}
              </div>
            )}

            <StarterList
              label="Start with"
              starters={spaceStarters(space, navigate)}
              onPickPrompt={onPickPrompt}
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="flex min-h-full items-center py-8">
        <div className="mx-auto w-[92%] max-w-[840px] sm:w-[88%]">
          <div className="flex items-center gap-2">
            <span className="flex size-6 items-center justify-center border border-ink bg-inverse text-inverse-ink">
              <BenchMark className="size-3.5" />
            </span>
            <span className="label">New chat</span>
          </div>

          <h1 className="mt-4 max-w-xl text-heading font-semibold leading-[1.15] tracking-[-0.03em] text-ink sm:text-display sm:leading-[1.1]">
            Start with a task.
          </h1>
          <p className="mt-2.5 max-w-lg text-body leading-6 text-muted">
            Aryama runs tools, reads your documents, and keeps context across chats. Pick a
            starting point or describe the work directly.
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-caption uppercase tracking-[0.12em] text-note">
            {CAPABILITIES.map((capability, index) => (
              <span key={capability} className="flex items-center gap-3">
                {index > 0 && <span className="text-line-strong">/</span>}
                {capability}
              </span>
            ))}
          </div>

          <StarterList label="Suggested starts" starters={PROMPT_STARTERS} onPickPrompt={onPickPrompt} />
        </div>
      </div>
    </div>
  );
};
