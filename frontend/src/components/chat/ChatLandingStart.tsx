import { ArrowRight, Clock3 } from 'lucide-react';
import { Button } from '../ui/Button';
import { ChatComposer, type ComposerAttachment, type SendOptions } from './ChatComposer';
import { ChatHistoryList, type ChatHistorySession } from './ChatHistoryList';
import { ChatTurnError } from './ChatTurnError';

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
  showHistory?: boolean;
  onShowChats: () => void;
  spaceId?: string | null;
  spaceName?: string | null;
  spaceModelId?: string | null;
}

export const ChatLandingStart = ({
  chatTurn,
  latestChat,
  showHistory = Boolean(latestChat),
  onShowChats,
  spaceId,
  spaceName,
  spaceModelId
}: ChatLandingStartProps) => {
  return (
    <div className="chat-draft-desk">
      <div className="chat-draft-work">
        {chatTurn.turnError && (
          <ChatTurnError
            message={chatTurn.turnError}
            onRetry={chatTurn.handleRetry}
            onDismiss={() => chatTurn.setTurnError(null)}
          />
        )}
        <ChatComposer
          onSend={chatTurn.handleSend}
          spaceId={spaceId}
          spaceModelId={spaceModelId}
          variant="centered"
          columnClassName="chat-draft-column"
          placeholder={spaceId ? 'Ask about this Space…' : undefined}
        />
      </div>

      {showHistory && (
        <aside className="chat-draft-context" aria-label="Recent chat">
          <section>
            <h2 className="chat-context-heading"><Clock3 aria-hidden="true" /> Pick up where you left off</h2>
            {latestChat ? (
              <ChatHistoryList sessions={[latestChat]} spaceId={spaceId} spaceName={spaceName} />
            ) : (
              <p className="chat-context-copy">Your latest saved chat will appear here.</p>
            )}
            <Button variant="quiet" size="sm" className="chat-context-link" onClick={onShowChats}>
              All chats <ArrowRight aria-hidden="true" />
            </Button>
          </section>
        </aside>
      )}
    </div>
  );
};
