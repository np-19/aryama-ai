import { useNavigate, useParams } from 'react-router';
import { BenchMark } from './BenchMark';
import { useAuthStore } from '../../store/useAuthStore';
import { useUIStore } from '../../store/useUIStore';
import { cn } from '../../lib/cn';
import { APP_NAME } from '../../lib/constants';

export const Brand = ({
  className,
  markClassName,
  showWordmark = true,
  wordmarkClassName,
  asLink = true,
  onClick
}) => {
  const navigate = useNavigate();
  const { sessionId } = useParams();
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  const setUnsavedChatModalOpen = useUIStore((state) => state.setUnsavedChatModalOpen);
  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);

  const handleClick = (e) => {
    if (onClick) {
      onClick(e);
      return;
    }
    if (!asLink) return;

    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches) {
      setSidebarOpen(false);
    }

    if (!authenticated && sessionId) {
      setUnsavedChatModalOpen(true, 'home');
      return;
    }

    navigate('/');
    requestComposerFocus();
  };

  const mark = (
    <div
      className={cn(
        'flex items-center gap-2 select-none',
        asLink && 'cursor-pointer hover:opacity-75 transition-opacity',
        className
      )}
    >
      <span
        className={cn(
          'flex size-6 shrink-0 items-center justify-center border border-current',
          markClassName
        )}
      >
        <BenchMark className="size-3.5" />
      </span>
      {showWordmark && (
        <span
          className={cn(
            'font-mono text-small font-medium tracking-[0.22em]',
            wordmarkClassName
          )}
        >
          {APP_NAME.toUpperCase()}
        </span>
      )}
    </div>
  );

  if (!asLink) {
    return mark;
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={`${APP_NAME} homepage`}
      className="inline-flex items-center text-left focus:outline-none focus-visible:ring-1 focus-visible:ring-accent"
    >
      {mark}
    </button>
  );
};
