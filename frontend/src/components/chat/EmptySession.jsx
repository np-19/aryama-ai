import { ArrowUpRight, BookOpen, Database, FileText, FolderOpen, Ghost, ShieldCheck } from 'lucide-react';
import { BenchMark } from '../ui/BenchMark';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';
import { CAPABILITIES, PROMPT_STARTERS } from '../../lib/constants';

export const EmptySession = ({ onPickPrompt, space = null }) => {
  const isTemporaryChat = useChatStore((state) => state.isTemporaryChat);
  const setIsTemporaryChat = useChatStore((state) => state.setIsTemporaryChat);
  // Temporary chat is account-scoped; guests always get a normal session.
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  const showTemporaryBanner = authenticated && isTemporaryChat;
  if (space) {
    const docs = space.documents || [];
    const docCount = docs.length;
    const isStrict = Boolean(space.strict_kb_only);
    const alwaysSearch = Boolean(space.always_search_kb ?? true);

    const spaceStarters = docCount > 0
      ? [
          {
            id: '01',
            title: `Summarize key concepts in ${space.name}`,
            detail: `Grounded in ${docs[0]?.filename || 'uploaded files'}${docCount > 1 ? ` and ${docCount - 1} more` : ''}`,
            prompt: `Summarize the most important concepts, principles, and takeaways covered in the knowledge base of ${space.name}.`
          },
          {
            id: '02',
            title: 'Analyze architectures & system designs',
            detail: 'Break down component workflows, patterns, and trade-offs',
            prompt: `What are the core technical architectures, design patterns, and trade-offs described in the uploaded documents for ${space.name}?`
          },
          {
            id: '03',
            title: 'Query specific chapters or equations',
            detail: 'Targeted search across all indexed chunks',
            prompt: `Search the knowledge base in ${space.name} and provide a deep dive into the primary algorithms and implementations.`
          },
          {
            id: '04',
            title: 'Draft an engineering plan or review',
            detail: 'Synthesize document insights into an actionable document',
            prompt: `Using the knowledge base in ${space.name}, draft a comprehensive engineering RFC and recommendations.`
          }
        ]
      : [
          {
            id: '01',
            title: `Plan work in ${space.name}`,
            detail: 'Outline project goals, architecture, and scope',
            prompt: `I'm starting a new session in ${space.name}. Help me outline the project architecture, goals, and key components.`
          },
          {
            id: '02',
            title: 'Brainstorm implementations & tech stack',
            detail: 'Explore patterns and library recommendations',
            prompt: `What are the best patterns and architectural recommendations for working in ${space.name}?`
          },
          {
            id: '03',
            title: 'Draft project roadmap',
            detail: 'Create phased milestones and deliverables',
            prompt: `Create a phased roadmap and implementation plan for the tasks we need to complete in ${space.name}.`
          },
          {
            id: '04',
            title: 'Tip: Upload PDFs or documents',
            detail: 'Ground all chats in this Space with your private files',
            prompt: `How do I add documents and configure pre-retrieval for ${space.name}?`
          }
        ];

    return (
      <div className="h-full min-h-0 overflow-y-auto">
        <div className="flex min-h-full items-center py-8">
          <div className="mx-auto w-[92%] max-w-[840px] sm:w-[88%]">
            <div className="flex items-center gap-2">
              <span className="flex size-6 items-center justify-center border border-ink bg-raised text-ink">
                <FolderOpen className="size-3.5" />
              </span>
              <span className="font-mono text-caption uppercase tracking-[0.16em] text-muted">
                Space / {space.name}
              </span>
            </div>

            <h1 className="mt-4 max-w-xl text-heading font-semibold leading-[1.15] tracking-[-0.03em] text-ink sm:text-display sm:leading-[1.1]">
              {space.name}
            </h1>
            <p className="mt-2.5 max-w-2xl text-body leading-6 text-muted">
              {space.description ||
                'New chat in this Space. All questions search and cite your Space Knowledge Base and uploaded files.'}
            </p>

            {/* Grounding & Knowledge Base status pill box */}
            {showTemporaryBanner && (
            <div className="mt-4 flex items-center justify-between border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-small text-warning">
              <div className="flex items-center gap-2">
                <Ghost className="size-4 shrink-0" />
                <span>Temporary Chat active: Memories and history from this session are not saved.</span>
              </div>
              <button
                type="button"
                onClick={() => setIsTemporaryChat(false)}
                className="ml-3 underline hover:no-underline font-medium shrink-0"
              >
                Turn off
              </button>
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1.5 border border-line bg-raised px-2.5 py-1 font-mono text-caption text-muted">
              <Database className="size-3 text-ink" />
              <span>
                {docCount} {docCount === 1 ? 'file' : 'files'} indexed
              </span>
            </div>
            {alwaysSearch && (
              <div className="inline-flex items-center gap-1.5 border border-line bg-raised px-2.5 py-1 font-mono text-caption text-muted">
                <BookOpen className="size-3 text-ink" />
                <span>Always search KB first</span>
              </div>
            )}
            {isStrict && (
              <div className="inline-flex items-center gap-1.5 border border-line bg-raised px-2.5 py-1 font-mono text-caption text-muted">
                <ShieldCheck className="size-3 text-ink" />
                <span>Strict KB Grounding</span>
              </div>
            )}
          </div>

          {/* Uploaded Files Mini-List */}
          {docs.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5">
              <span className="font-mono text-caption uppercase tracking-[0.1em] text-note">
                Knowledge Base:
              </span>
              {docs.slice(0, 4).map((doc) => (
                <span
                  key={doc.id}
                  className="inline-flex items-center gap-1 border border-line bg-panel px-2 py-0.5 font-mono text-caption text-ink"
                  title={doc.filename}
                >
                  <FileText className="size-2.5 text-muted" />
                  <span className="max-w-[200px] truncate">{doc.filename}</span>
                </span>
              ))}
              {docs.length > 4 && (
                <span className="font-mono text-caption text-note">
                  +{docs.length - 4} more
                </span>
              )}
            </div>
          )}

          <div className="mt-6 border-t border-line">
            <div className="flex items-center justify-between border-b border-line py-2">
              <span className="label">Space Starters</span>
              <span className="meta text-caption">04</span>
            </div>

            <div className="divide-y divide-line">
              {spaceStarters.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  onClick={() => onPickPrompt(starter.prompt)}
                  className="group flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-hover sm:gap-4 sm:px-2"
                >
                  <span className="font-mono text-caption text-note">{starter.id}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-small font-medium text-ink">
                      {starter.title}
                    </span>
                    <span className="mt-0.5 block text-small text-muted">
                      {starter.detail}
                    </span>
                  </span>
                  <ArrowUpRight className="size-3.5 shrink-0 text-note transition-colors group-hover:text-ink" />
                </button>
              ))}
            </div>
          </div>
          </div>
        </div>
      </div>
    );
  }

  // Generic global landing page (/)
  return (
    <div className="h-full min-h-0 overflow-y-auto">
      <div className="flex min-h-full items-center py-8">
        <div className="mx-auto w-[92%] max-w-[840px] sm:w-[88%]">
          <div className="flex items-center gap-2">
            <span className="flex size-6 items-center justify-center border border-ink bg-inverse text-inverse-ink">
              <BenchMark className="size-3.5" />
            </span>
            <span className="font-mono text-caption uppercase tracking-[0.16em] text-muted">
              New session / 00
            </span>
          </div>

          <h1 className="mt-4 max-w-xl text-heading font-semibold leading-[1.15] tracking-[-0.03em] text-ink sm:text-display sm:leading-[1.1]">
            Start with a task.
          </h1>
          <p className="mt-2.5 max-w-lg text-body leading-6 text-muted">
            Aryama runs tools, reads your documents, and keeps context across
            sessions. Pick a starting point or describe the work directly.
          </p>

          {showTemporaryBanner && (
            <div className="mt-4 flex items-center justify-between border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-small text-warning">
              <div className="flex items-center gap-2">
                <Ghost className="size-4 shrink-0" />
                <span>Temporary Chat active: Aryama will not read or store memories for this session.</span>
              </div>
              <button
                type="button"
                onClick={() => setIsTemporaryChat(false)}
                className="ml-3 underline hover:no-underline font-medium shrink-0"
              >
                Turn off
              </button>
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-caption uppercase tracking-[0.12em] text-note">
            {CAPABILITIES.map((capability, index) => (
              <span key={capability} className="flex items-center gap-3">
                {index > 0 && <span className="text-line-strong">/</span>}
                {capability}
              </span>
            ))}
          </div>

          <div className="mt-6 border-t border-line">
            <div className="flex items-center justify-between border-b border-line py-2">
              <span className="label">Suggested starts</span>
              <span className="meta text-caption">04</span>
            </div>

            <div className="divide-y divide-line">
              {PROMPT_STARTERS.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  onClick={() => onPickPrompt(starter.prompt)}
                  className="group flex w-full items-center gap-3 py-3 text-left transition-colors hover:bg-hover sm:gap-4 sm:px-2"
                >
                  <span className="font-mono text-caption text-note">{starter.id}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-small font-medium text-ink">
                      {starter.title}
                    </span>
                    <span className="mt-0.5 block text-small text-muted">
                      {starter.detail}
                    </span>
                  </span>
                  <ArrowUpRight className="size-3.5 shrink-0 text-note transition-colors group-hover:text-ink" />
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
