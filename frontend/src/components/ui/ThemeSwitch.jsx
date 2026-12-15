import { Monitor, Moon, Sun } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { SegmentedControl } from './SegmentedControl';

const OPTIONS = [
  { value: 'light', label: 'Light', icon: Sun, ariaLabel: 'Light theme' },
  { value: 'system', label: 'System', icon: Monitor, ariaLabel: 'System theme' },
  { value: 'dark', label: 'Dark', icon: Moon, ariaLabel: 'Dark theme' }
];

export const ThemeSwitch = ({ className, textOnly = false, onChange }) => {
  const themeMode = useUIStore((state) => state.themeMode);
  const setThemeMode = useUIStore((state) => state.setThemeMode);
  return (
    <SegmentedControl
      options={textOnly ? OPTIONS.map((option) => ({ ...option, icon: undefined })) : OPTIONS}
      value={themeMode}
      onChange={onChange ?? setThemeMode}
      ariaLabel="Appearance"
      className={className}
    />
  );
};
