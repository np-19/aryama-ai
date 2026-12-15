import { useLocation, useMatch } from 'react-router';
import { QUICK_CHAT_PATH } from '../lib/constants';
import { useChatTurn } from './useChatTurn';
import { useActiveSession } from './useActiveSession';
import { useSessionDetail } from './useSessions';
import { useSpaces } from './useSpaces';

export const useWorkspaceRoute = () => {
  const { state } = useLocation();
  const session = useActiveSession();
  const spacePage = useMatch('/s/:spaceId');
  const quickPage = useMatch(QUICK_CHAT_PATH);
  const sessionQuery = useSessionDetail(session.sessionId, { enabled: session.enabled });
  const savedChat = sessionQuery.data?.session;
  const routeSpaceId = spacePage?.params.spaceId;
  const spaceId = routeSpaceId || (savedChat ? savedChat.space_id : state?.spaceId) || null;
  const spacesQuery = useSpaces();
  const space = spacesQuery.data?.find((item) => item.id === spaceId) || null;
  const kind = session.sessionId ? 'saved-chat'
    : spacePage ? 'space'
    : quickPage ? 'quick-history'
    : 'spaces';

  const chatTurn = useChatTurn({
    sessionId: session.sessionId,
    activeSpaceId: spaceId,
    authenticated: session.authenticated,
    history: session.enabled ? sessionQuery.data?.messages : undefined
  });

  return {
    ...session,
    kind,
    routeSpaceId,
    spaceId,
    space,
    spaceName: space?.name || savedChat?.space_name || state?.spaceName,
    spaceIcon: space?.icon ?? (state?.spaceId === spaceId ? state.spaceIcon : undefined),
    spacesQuery,
    sessionQuery,
    chatTurn,
  };
};
