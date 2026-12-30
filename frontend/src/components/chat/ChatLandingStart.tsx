import type { ReactNode } from 'react';
import { ArrowRight, Lightbulb, ListChecks, Pencil } from 'lucide-react';
import { useChatStore } from '../../store/useChatStore';
import { useUIStore } from '../../store/useUIStore';
import { Button } from '../ui/Button';
import { ChatComposer, type ComposerAttachment, type SendOptions } from './ChatComposer';
import { ChatHistoryList, type ChatHistorySession } from './ChatHistoryList';
import { ChatTurnError } from './ChatTurnError';

interface QuickPromptItem {
  label: string;
  icon: ReactNode;
  text: string;
}

const quickPrompts: QuickPromptItem[] = [
  { label: 'Plan something', icon: <ListChecks aria-hidden="true" />, text: 'Help me make a plan for ' },
  { label: 'Draft a message', icon: <Pencil aria-hidden="true" />, text: 'Help me draft a message about ' },
  { label: 'Explain a topic', icon: <Lightbulb aria-hidden="true" />, text: 'Explain this topic with a simple example: ' }
];

const spacePrompts: QuickPromptItem[] = [
  { label: 'Summarize this Space', icon: <ListChecks aria-hidden="true" />, text: 'Summarize the files and context available in this Space.' },
  { label: 'Draft an update', icon: <Pencil aria-hidden="true" />, text: 'Help me draft an update using the context in this Space.' }
];

export interface ChatTurnState {
  turnError: string | null;
  setTurnError: (error: string | null) => void;
  handleSend: (
    text: string,
    attachments?: ComposerAttachment[],
    options?: SendOptions
  ) => boolean | void;
  handleRetry: () => void;
}

export interface ChatLandingStartProps {
  chatTurn: ChatTurnState;
  latestChat?: ChatHistorySession;
  onShowChats: () => void;
  spaceId?: string | null;
  spaceName?: string | null;
  spaceModelId?: string | null;
}

export const ChatLandingStart = ({
  chatTurn,
  latestChat,
  onShowChats,
  spaceId,
  spaceName,
  spaceModelId
}: ChatLandingStartProps) => {
  const prompt = useChatStore((state) => state.prompt);
  const prompts = spaceId ? spacePrompts : quickPrompts;

  const fillPrompt = (text: string) => {
    const chat = useChatStore.getState();
    if (chat.prompt.trim()) return;
    chat.setPrompt(text);
    useUIStore.getState().requestComposerFocus();
  };

  return (
    <div className="chat-landing-start">
      <h2 className="mb-3 text-title font-semibold">Start a conversation</h2>
      {chatTurn.turnError && (
        <div className="mb-3 rounded-surface border border-line bg-raised p-2">
          <ChatTurnError
            message={chatTurn.turnError}
            onRetry={chatTurn.handleRetry}
            onDismiss={() => chatTurn.setTurnError(null)}
          />
        </div>
      )}
      <ChatComposer
        onSend={chatTurn.handleSend}
        spaceId={spaceId}
        spaceModelId={spaceModelId}
        variant="centered"
        columnClassName="chat-landing-column"
        placeholder={spaceId ? 'Ask about this Space…' : undefined}
      />
      <div className="mt-3 flex flex-wrap gap-2" aria-label="Starter prompts" role="group">
        {prompts.map(({ label, icon, text }) => (
          <Button
            key={label}
            variant="outline"
            size="sm"
            disabled={Boolean(prompt.trim())}
            onClick={() => fillPrompt(text)}
          >
            {icon}
            {label}
          </Button>
        ))}
      </div>

      {latestChat && (
        <section className="mt-6">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
            <h2 className="text-title font-semibold">Continue a chat</h2>
            <Button variant="quiet" size="sm" onClick={onShowChats}>
              All chats <ArrowRight aria-hidden="true" />
            </Button>
          </div>
          <div className="rounded-surface border border-line">
            <ChatHistoryList sessions={[latestChat]} spaceId={spaceId} spaceName={spaceName} />
          </div>
        </section>
      )}
    </div>
  );
};
