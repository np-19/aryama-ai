import { Monitor, Moon, Sun } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useUIStore } from '../../store/useUIStore';

const OPTIONS = [
  { mode: 'light', label: 'Light theme', icon: Sun },
  { mode: 'system', label: 'System theme', icon: Monitor },
  { mode: 'dark', label: 'Dark theme', icon: Moon }
];

export const ThemeSwitch = ({ className }) => {
  const themeMode = useUIStore((state) => state.themeMode);
  const setThemeMode = useUIStore((state) => state.setThemeMode);

  return (
    <div
      className={cn(
        'grid grid-cols-3 border border-line bg-raised p-0.5',
        className
      )}
      role="group"
      aria-label="Appearance"
    >
      {OPTIONS.map((option) => {
        const Icon = option.icon;
        const active = themeMode === option.mode;
        return (
          <button
            key={option.mode}
            type="button"
            aria-label={option.label}
            aria-pressed={active}
            title={option.label}
            onClick={() => setThemeMode(option.mode)}
            className={cn(
              'flex h-7 items-center justify-center gap-1.5 border border-transparent text-caption font-medium transition-colors',
              active
                ? 'border-inverse bg-inverse text-inverse-ink'
                : 'text-muted hover:bg-hover hover:text-ink'
            )}
          >
            <Icon className="size-3.5" />
            <span className="hidden sm:inline">{option.mode.toUpperCase()}</span>
          </button>
        );
      })}
    </div>
  );
};
