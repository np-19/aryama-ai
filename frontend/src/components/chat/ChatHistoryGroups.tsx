import { groupSessions } from '../../lib/format';
import { ChatHistoryList, type ChatHistorySession } from './ChatHistoryList';

export interface ChatHistoryGroupsProps {
  sessions: ChatHistorySession[];
  spaceId?: string;
  spaceName?: string;
}

export const ChatHistoryGroups = ({ sessions, spaceId, spaceName }: ChatHistoryGroupsProps) => (
  <div className="chat-history-groups">
    {groupSessions(sessions).map(({ label, sessions: group }) => (
      <section key={label} className="chat-history-panel">
        <h2 className="chat-history-panel-head">{label}</h2>
        <ChatHistoryList sessions={group} spaceId={spaceId} spaceName={spaceName} />
      </section>
    ))}
  </div>
);
