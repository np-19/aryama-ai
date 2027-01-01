import { Monitor, Moon, Sun } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { SegmentedControl, type SegmentedOption } from './SegmentedControl';

export type ThemeMode = 'light' | 'system' | 'dark';

const OPTIONS: ReadonlyArray<SegmentedOption<ThemeMode>> = [
  { value: 'light', label: 'Light', icon: Sun, ariaLabel: 'Light theme' },
  { value: 'system', label: 'System', icon: Monitor, ariaLabel: 'System theme' },
  { value: 'dark', label: 'Dark', icon: Moon, ariaLabel: 'Dark theme' }
];

export interface ThemeSwitchProps {
  className?: string;
  textOnly?: boolean;
  onChange?: (mode: ThemeMode) => void;
}

export const ThemeSwitch = ({ className, textOnly = false, onChange }: ThemeSwitchProps) => {
  const themeMode = useUIStore((state) => state.themeMode) as ThemeMode;
  const setThemeMode = useUIStore((state) => state.setThemeMode);
  return (
    <SegmentedControl
      options={textOnly ? OPTIONS.map((option) => ({ ...option, icon: undefined })) : OPTIONS}
      value={themeMode}
      onChange={onChange ?? setThemeMode}
      ariaLabel="Appearance"
      className={className}
      iconOnlyOnPhone={false}
    />
  );
};
