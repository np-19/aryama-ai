import type { MouseEvent } from 'react';
import { useNavigate } from 'react-router';
import { useUIStore } from '../../store/useUIStore';
import { cn } from '../../lib/cn';
import { APP_NAME } from '../../lib/constants';

export interface BrandProps {
  className?: string;
  showWordmark?: boolean;
  wordmarkClassName?: string;
  asLink?: boolean;
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void;
}

export const Brand = ({
  className,
  showWordmark = true,
  wordmarkClassName,
  asLink = true,
  onClick
}: BrandProps) => {
  const navigate = useNavigate();
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (onClick) {
      onClick(e);
      return;
    }
    if (!asLink) return;

    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches) {
      setSidebarOpen(false);
    }

    navigate('/');
  };

  const mark = (
    <div
      className={cn(
        'flex items-center gap-2 select-none',
        asLink && 'cursor-pointer hover:opacity-75 transition-opacity',
        className
      )}
    >
      <span className="aryama-brand-mark size-5 shrink-0" aria-hidden="true" />
      {showWordmark && (
        <span
          className={cn(
            'font-serif text-[calc(25px*var(--fs))] font-normal leading-none tracking-[-0.02em]',
            wordmarkClassName
          )}
        >
          {APP_NAME}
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
