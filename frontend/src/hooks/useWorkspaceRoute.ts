import { useLocation, useMatch } from 'react-router';
import { QUICK_CHAT_PATH } from '../lib/constants';
import { useChatTurn, type UseChatTurnResult } from './useChatTurn';
import { useActiveSession, type ActiveSessionState } from './useActiveSession';
import { useSessionDetail } from './useSessions';
import { useSpaces, type SpaceListItem } from './useSpaces';

export type WorkspaceRouteKind = 'dashboard' | 'saved-chat' | 'space' | 'quick-history' | 'spaces' | 'files';

interface WorkspaceLocationState {
  spaceId?: string | null;
  spaceName?: string;
  spaceIcon?: string;
}

export interface WorkspaceRouteResult extends ActiveSessionState {
  kind: WorkspaceRouteKind;
  routeSpaceId: string | undefined;
  spaceId: string | null;
  space: SpaceListItem | null;
  spaceName: string | undefined;
  spaceIcon: string | undefined;
  spacesQuery: ReturnType<typeof useSpaces>;
  sessionQuery: ReturnType<typeof useSessionDetail>;
  chatTurn: UseChatTurnResult;
}

export const useWorkspaceRoute = (): WorkspaceRouteResult => {
  const location = useLocation();
  const state = (location.state as WorkspaceLocationState | null) ?? null;
  const session = useActiveSession();
  const spacePage = useMatch('/s/:spaceId');
  const filesPage = useMatch('/files');
  const spacesPage = useMatch('/spaces');
  const dashboardPage = useMatch('/');
  const quickPage = useMatch(QUICK_CHAT_PATH);
  const sessionQuery = useSessionDetail(session.sessionId, { enabled: session.enabled });
  const savedChat = sessionQuery.data?.session;
  const routeSpaceId = spacePage?.params.spaceId;
  const spaceId = routeSpaceId || (savedChat ? savedChat.space_id : state?.spaceId) || null;
  const spacesQuery = useSpaces();
  const space = spacesQuery.data?.find((item) => item.id === spaceId) || null;
  const kind: WorkspaceRouteKind = session.sessionId
    ? 'saved-chat'
    : spacePage
      ? 'space'
      : filesPage
        ? 'files'
        : quickPage
          ? 'quick-history'
          : spacesPage
            ? 'spaces'
            : dashboardPage
              ? 'dashboard'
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
    spaceIcon: space?.icon ?? (state?.spaceId === spaceId ? state?.spaceIcon : undefined),
    spacesQuery,
    sessionQuery,
    chatTurn
  };
};
