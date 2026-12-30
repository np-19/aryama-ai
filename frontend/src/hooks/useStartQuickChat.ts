import { useCallback } from 'react';
import { useMatch, useNavigate, useSearchParams } from 'react-router';
import { getGuestSessionId } from '../lib/api';
import { QUICK_CHAT_PATH } from '../lib/constants';
import { useUIStore } from '../store/useUIStore';
import { useActiveSession } from './useActiveSession';

export const useStartQuickChat = (): (() => void) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { authenticated, enabled, sessionId } = useActiveSession();
  const onQuickPage = Boolean(useMatch(QUICK_CHAT_PATH));
  const onHistoryTab = onQuickPage && searchParams.get('tab') === 'chats';
  const openUnsavedChatModal = useUIStore((state) => state.setUnsavedChatModalOpen);

  return useCallback(() => {
    useUIStore.getState().closeWorkspaceOverlays();
    if (!authenticated && ((enabled && sessionId) || (onQuickPage && getGuestSessionId()))) {
      openUnsavedChatModal(true);
      return;
    }
    useUIStore.getState().requestComposerFocus();
    if (!onQuickPage) navigate(QUICK_CHAT_PATH);
    else if (onHistoryTab) {
      setSearchParams(
        (current) => {
          const params = new URLSearchParams(current);
          params.delete('tab');
          return params;
        },
        { preventScrollReset: true }
      );
    }
  }, [
    authenticated,
    enabled,
    sessionId,
    onQuickPage,
    onHistoryTab,
    navigate,
    setSearchParams,
    openUnsavedChatModal
  ]);
};
