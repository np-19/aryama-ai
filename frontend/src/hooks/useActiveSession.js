import { useLocation, useParams } from 'react-router';
import { useAuthStore } from '../store/useAuthStore';

/**
 * Resolves the active session plus the guest/private-route rules in one place.
 * `/c/:id` is the authenticated route; `/uc/:id` is the guest route.
 */
export const useActiveSession = () => {
  const { sessionId } = useParams();
  const { pathname } = useLocation();
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );

  const isPrivateRoute =
    Boolean(sessionId) && !authenticated && pathname.startsWith('/c/');

  return {
    sessionId: sessionId || null,
    authenticated,
    isPrivateRoute,
    enabled: Boolean(sessionId) && !isPrivateRoute
  };
};
