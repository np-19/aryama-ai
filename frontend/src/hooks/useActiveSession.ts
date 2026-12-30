import { useMatch } from 'react-router';
import { useAuthStore } from '../store/useAuthStore';

export interface ActiveSessionState {
  sessionId: string | null;
  authenticated: boolean;
  isPrivateRoute: boolean;
  enabled: boolean;
}

/**
 * Resolves the active session plus the guest/private-route rules in one place.
 * `/c/:id` is the authenticated route; `/uc/:id` is the guest route.
 */
export const useActiveSession = (): ActiveSessionState => {
  const privateChat = useMatch('/c/:sessionId');
  const guestChat = useMatch('/uc/:sessionId');
  const sessionId = privateChat?.params.sessionId || guestChat?.params.sessionId || null;
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );

  const isPrivateRoute = Boolean(privateChat) && !authenticated;

  return {
    sessionId,
    authenticated,
    isPrivateRoute,
    enabled: Boolean(sessionId) && !isPrivateRoute
  };
};
