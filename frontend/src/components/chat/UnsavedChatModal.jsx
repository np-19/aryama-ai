import { useNavigate, useParams } from 'react-router';
import { AlertCircle, LogIn, Trash2, X } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { useUIStore } from '../../store/useUIStore';
import { clearGuestSessionId } from '../../lib/api';

export const UnsavedChatModal = () => {
  const navigate = useNavigate();
  const { sessionId } = useParams();
  const open = useUIStore((state) => state.unsavedChatModalOpen);
  const context = useUIStore((state) => state.unsavedChatModalContext);
  const setOpen = useUIStore((state) => state.setUnsavedChatModalOpen);
  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);

  if (!open) return null;

  const isHome = context === 'home';

  const handleClear = () => {
    clearGuestSessionId();
    try {
      sessionStorage.removeItem('bench.claimSessionId');
    } catch {
      /* ignore */
    }
    setOpen(false);
    navigate('/', { replace: true });
    requestComposerFocus();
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
      ariaLabel={isHome ? 'Return to homepage confirmation' : 'Start new chat confirmation'}
      className="w-full max-w-md border border-line bg-panel p-6"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-2 text-ink">
          <AlertCircle className="h-5 w-5 text-note" />
          <h2 className="text-title font-semibold tracking-[-0.015em]">
            {isHome ? 'Leave current chat?' : 'Start new chat?'}
          </h2>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="text-muted hover:text-ink transition-colors"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <p className="mt-3 text-small leading-relaxed text-muted">
        {isHome
          ? 'Your current chat is in guest mode and not saved to an account. Returning to the homepage will clear this conversation.'
          : 'Your current chat is in guest mode and not saved to an account. Starting a new chat will clear this conversation.'}
      </p>

      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          variant="secondary"
          onClick={handleClear}
          className="w-full sm:w-auto text-small font-medium"
        >
          <Trash2 className="mr-1.5 h-3.5 w-3.5 text-muted" />
          {isHome ? 'Discard & return home' : 'Clear chat'}
        </Button>
        <Button
          variant="primary"
          onClick={handleSignIn}
          className="w-full sm:w-auto text-small font-medium"
        >
          <LogIn className="mr-1.5 h-3.5 w-3.5" />
          Sign in to save
        </Button>
      </div>
    </Modal>
  );
};
