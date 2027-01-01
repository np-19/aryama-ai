import { useMatch, useNavigate } from 'react-router';
import { AlertCircle, LogIn, Trash2 } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { DialogHeader } from '../ui/DialogHeader';
import { useUIStore } from '../../store/useUIStore';
import { clearGuestSessionId, getGuestSessionId } from '../../lib/api';
import { QUICK_CHAT_PATH } from '../../lib/constants';

export const UnsavedChatModal = () => {
  const navigate = useNavigate();
  const activeSessionId = useMatch('/uc/:sessionId')?.params.sessionId;
  const quickPage = useMatch(QUICK_CHAT_PATH);
  const open = useUIStore((state) => state.unsavedChatModalOpen);
  const setOpen = useUIStore((state) => state.setUnsavedChatModalOpen);

  const sessionId = activeSessionId || (quickPage ? getGuestSessionId() : null);

  const handleClear = () => {
    clearGuestSessionId();
    try {
      sessionStorage.removeItem('bench.claimSessionId');
    } catch {
      /* ignore */
    }
    setOpen(false);
    useUIStore.getState().requestComposerFocus();
    navigate(QUICK_CHAT_PATH, { replace: true });
  };

  const handleSignIn = () => {
    if (sessionId) {
      try {
        sessionStorage.setItem('bench.claimSessionId', sessionId);
      } catch {
        /* ignore */
      }
    }
    setOpen(false);
    navigate('/login', {
      state: {
        from: sessionId ? `/c/${sessionId}` : '/',
        claimSessionId: sessionId || null
      }
    });
  };

  return (
    <Modal
      open={open}
      onClose={() => setOpen(false)}
      ariaLabel="Start new chat confirmation"
      className="w-full max-w-md"
    >
      <DialogHeader
        title="Start new chat?"
        icon={AlertCircle}
        closeLabel="Close"
        onClose={() => setOpen(false)}
      />

      <p className="chat-confirm-body text-small text-muted">
        Starting a new guest chat removes your current chat from Quick Chat on this browser.
      </p>

      <footer className="chat-confirm-footer">
        <Button
          variant="danger"
          onClick={handleClear}
        >
          <Trash2 className="size-3.5" />
          Discard chat
        </Button>
        <Button
          variant="primary"
          onClick={handleSignIn}
          className="study-action"
        >
          <LogIn className="size-3.5" />
          Sign in to save
        </Button>
      </footer>
    </Modal>
  );
};
