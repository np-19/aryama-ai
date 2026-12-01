import { useNavigate } from 'react-router';
import { LogOut, Settings as SettingsIcon, X } from 'lucide-react';
import { toast } from 'sonner';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { ThemeSwitch } from '../ui/ThemeSwitch';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import { MemoryManager } from '../memory/MemoryManager';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useLogout } from '../../hooks/useAuth';
import {
  useMemorySettings,
  useUpdateMemorySettings
} from '../../hooks/useMemories';
import { useAccountUsage } from '../../hooks/useUsage';
import { formatModelLabel, formatTokens, initialsFor } from '../../lib/format';
import { ACCENTS, PALETTES, TEXT_SIZES } from '../../lib/palette';
import { cn } from '../../lib/cn';
import { shortcut } from '../../lib/keys';
import { handleTabKeyDown } from '../../lib/tabs';

const TABS = [
  { id: 'general', label: 'General' },
  { id: 'usage', label: 'Usage' },
  { id: 'account', label: 'Account' },
  { id: 'memory', label: 'Memory' }
];
const TAB_IDS = TABS.map((tab) => tab.id);
const tabDomId = (id) => `settings-tab-${id}`;

const SectionHeading = ({ children }) => (
  <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">{children}</h3>
);

const BlockSwatches = ({ palette }) => (
  <span data-block-palette={palette} className="flex items-center gap-1" aria-hidden="true">
    {['bg-c1', 'bg-c2', 'bg-c3', 'bg-c4', 'bg-c5'].map((tone) => (
      <span key={tone} className={cn('size-3.5', tone)} />
    ))}
  </span>
);

// How the accent is used: fill, tint, text, text on accent, focus ring.
const AccentSwatches = ({ palette }) => (
  <span data-app-palette={palette} className="flex items-center gap-1" aria-hidden="true">
    <span className="size-3.5 bg-accent" />
    <span className="size-3.5 border border-line bg-accent-tint" />
    <span className="flex size-3.5 items-center justify-center font-mono text-tiny font-medium leading-none text-accent">
      Aa
    </span>
    <span className="flex size-3.5 items-center justify-center bg-accent font-mono text-tiny font-medium leading-none text-accent-ink">
      A
    </span>
    <span className="size-3.5 outline-1 -outline-offset-1 outline-accent outline-dashed" />
  </span>
);

const PaletteRow = ({ id, label, value, onChange, swatches, options = PALETTES }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
    <span id={id} className="w-28 shrink-0 text-small font-medium text-ink">
      {label}
    </span>
    <div
      className="grid w-[204px] grid-cols-3 border border-line bg-raised p-0.5"
      role="group"
      aria-labelledby={id}
    >
      {options.map((palette) => {
        const active = value === palette;
        return (
          <button
            key={palette}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(palette)}
            className={cn(
              'flex h-7 items-center justify-center border border-transparent font-mono text-caption uppercase tracking-[0.12em] transition-colors',
              active
                ? 'border-accent bg-accent text-accent-ink'
                : 'text-muted hover:bg-hover hover:text-ink'
            )}
          >
            {palette}
          </button>
        );
      })}
    </div>
    {swatches}
  </div>
);

// One square per hue, filled with that hue in the chosen style. Mono ignores the hue,
// so the row is disabled then (previewed in soft so the hues stay recognisable).
const AccentHueRow = ({ style, value, onChange }) => {
  const isMono = style === 'mono';
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <span id="settings-accent-hue" className="w-28 shrink-0 text-small font-medium text-ink">
        Accent hue
      </span>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-labelledby="settings-accent-hue">
        {ACCENTS.map((hue) => {
          const active = value === hue;
          return (
            <button
              key={hue}
              type="button"
              aria-label={hue}
              title={hue}
              aria-pressed={active}
              disabled={isMono}
              onClick={() => onChange(hue)}
              data-accent={hue}
              data-app-palette={isMono ? 'soft' : style}
              className={cn(
                'flex size-7 items-center justify-center border p-[3px] transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                active ? 'border-ink' : 'border-line hover:border-line-strong'
              )}
            >
              <span className="block size-full bg-accent" />
            </button>
          );
        })}
      </div>
      {isMono ? (
        <span className="font-mono text-caption text-note">Mono uses ink. Pick soft or rich for a hue.</span>
      ) : null}
    </div>
  );
};

export const TextSizeSection = () => {
  const textSize = useUIStore((state) => state.textSize);
  const setTextSize = useUIStore((state) => state.setTextSize);
  return (
    <div className="border-t border-line pt-5">
      <SectionHeading>Text</SectionHeading>
      <p className="mt-1 text-small text-muted">Scales every font size in the app.</p>
      <div className="mt-3">
        <PaletteRow
          id="settings-text-size"
          label="Text size"
          value={textSize}
          onChange={setTextSize}
          options={TEXT_SIZES}
        />
      </div>
    </div>
  );
};

export const ColoursSection = () => {
  const blockPalette = useUIStore((state) => state.blockPalette);
  const setBlockPalette = useUIStore((state) => state.setBlockPalette);
  const appPalette = useUIStore((state) => state.appPalette);
  const setAppPalette = useUIStore((state) => state.setAppPalette);
  const accent = useUIStore((state) => state.accent);
  const setAccent = useUIStore((state) => state.setAccent);

  return (
    <div className="border-t border-line pt-5">
      <SectionHeading>Colours</SectionHeading>
      <p className="mt-1 text-small text-muted">
        Block colours tint charts, timelines and other blocks in replies. The app accent marks
        links, buttons, focus and selection. Text and surfaces stay monochrome.
      </p>
      <div className="mt-3 space-y-2.5">
        <PaletteRow
          id="settings-block-palette"
          label="Block colours"
          value={blockPalette}
          onChange={setBlockPalette}
          swatches={<BlockSwatches palette={blockPalette} />}
        />
        <PaletteRow
          id="settings-app-palette"
          label="App accent"
          value={appPalette}
          onChange={setAppPalette}
          swatches={<AccentSwatches palette={appPalette} />}
        />
        <AccentHueRow style={appPalette} value={accent} onChange={setAccent} />
      </div>
    </div>
  );
};

const GeneralPanel = () => {
  const closeSettings = useUIStore((state) => state.closeSettings);
  const setShortcutsOpen = useUIStore((state) => state.setShortcutsOpen);

  return (
    <div className="space-y-6">
      <div>
        <SectionHeading>Appearance</SectionHeading>
        <p className="mt-1 text-small text-muted">
          Light, dark, or follow your device.
        </p>
        <div className="mt-3 max-w-xs">
          <ThemeSwitch />
        </div>
      </div>

      <TextSizeSection />

      <ColoursSection />

      <div className="border-t border-line pt-5">
        <SectionHeading>Keyboard shortcuts</SectionHeading>
        <p className="mt-1 text-small text-muted">
          Press {shortcut('mod', '/')} anywhere to see them all.
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => {
            closeSettings();
            setShortcutsOpen(true);
          }}
        >
          Show shortcuts
        </Button>
      </div>
    </div>
  );
};

const UsageSettingsPanel = () => {
  const { data: usage, isLoading } = useAccountUsage();
  const showTurnTokens = useUIStore((state) => state.showTurnTokens);
  const setShowTurnTokens = useUIStore((state) => state.setShowTurnTokens);

  const estPrefix = usage?.estimated_turns > 0 ? '~' : '';
  const byModel = usage?.by_model || [];

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center justify-between gap-2">
          <SectionHeading>Token usage</SectionHeading>
          {usage && (
            <span className="font-mono text-caption text-note">
              {usage.sessions_count || 0} chats · {usage.turns_count || 0} turns
            </span>
          )}
        </div>
        <p className="mt-1 text-small text-muted">
          Tokens used across all your saved chats.
        </p>

        {isLoading ? (
          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="border border-line bg-raised p-3">
              <span className="label block text-caption">Input</span>
              <span className="mt-1 block font-mono text-title font-semibold text-ink">
                {estPrefix}{formatTokens(usage?.input_tokens || 0)}
              </span>
            </div>
            <div className="border border-line bg-raised p-3">
              <span className="label block text-caption">Output</span>
              <span className="mt-1 block font-mono text-title font-semibold text-ink">
                {estPrefix}{formatTokens(usage?.output_tokens || 0)}
              </span>
            </div>
            <div className="border border-line bg-raised p-3">
              <span className="label block text-caption">Cached</span>
              <span className="mt-1 block font-mono text-title font-semibold text-ink">
                {formatTokens(usage?.cached_tokens || 0)}
              </span>
            </div>
            <div className="border border-line-strong bg-raised p-3">
              <span className="label block text-caption">Total</span>
              <span className="mt-1 block font-mono text-title font-semibold text-ink">
                {estPrefix}{formatTokens(usage?.total_tokens || 0)}
              </span>
            </div>
          </div>
        )}

        {usage?.estimated_turns > 0 && (
          <p className="mt-2 font-mono text-caption text-note">
            Includes {usage.estimated_turns} older or estimated {usage.estimated_turns === 1 ? 'turn' : 'turns'} (~chars/4).
          </p>
        )}
      </div>

      {byModel.length > 0 && (
        <div className="border-t border-line pt-5">
          <SectionHeading>Usage by model</SectionHeading>
          <p className="mt-1 text-small text-muted">Tokens per model across saved turns.</p>
          <div className="mt-3 divide-y divide-line border border-line bg-raised">
            {byModel.map((item) => {
              const prefix = item.estimated_turns > 0 ? '~' : '';
              return (
                <div key={item.model} className="flex items-center justify-between gap-3 px-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-small font-medium text-ink">
                      {formatModelLabel(item.model)}
                    </p>
                    <p className="font-mono text-caption text-note">
                      {item.turns_count} {item.turns_count === 1 ? 'turn' : 'turns'} · {prefix}
                      {formatTokens(item.input_tokens)} in · {prefix}
                      {formatTokens(item.output_tokens)} out
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-small font-semibold text-ink">
                    {prefix}{formatTokens(item.total_tokens)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="border-t border-line pt-5">
        <SectionHeading>Shown in chat</SectionHeading>
        <p className="mt-1 text-small text-muted">Token counts you can see while chatting.</p>
        <div className="mt-3 max-w-md space-y-2 border border-line bg-raised p-3">
          <ToggleSwitch
            id="settings-usage-turn-tokens"
            checked={showTurnTokens}
            onChange={setShowTurnTokens}
            label="Show tokens on each turn"
            description="Input, output and total tokens below each reply."
          />
        </div>
      </div>
    </div>
  );
};

const AccountPanel = ({ onClose }) => {
  const navigate = useNavigate();
  const user = useAuthStore((state) => state.user);
  const logout = useLogout();

  const handleSignOut = () => {
    onClose();
    logout();
    navigate('/login');
    toast.success('Signed out.');
  };

  return (
    <div className="space-y-6">
      <div>
        <SectionHeading>Account</SectionHeading>
        <p className="mt-1 text-small text-muted">Your chats, files and memory belong to this account.</p>

        <div className="mt-4 flex items-center gap-3 border border-line bg-raised p-4">
          <span className="flex size-11 shrink-0 items-center justify-center border border-line-strong bg-panel font-mono text-body font-semibold">
            {initialsFor(user?.email)}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-medium text-ink">{user?.email}</p>
            {user?.plan ? (
              <p className="meta text-caption uppercase tracking-[0.12em] text-note">
                {user.plan}
              </p>
            ) : null}
          </div>
        </div>
      </div>

      <div className="border-t border-line pt-5">
        <SectionHeading>Sign out</SectionHeading>
        <p className="mt-1 text-small text-muted">
          Signs this device out. Your chats stay saved in your account.
        </p>

        <Button variant="danger" className="mt-4" onClick={handleSignOut}>
          <LogOut className="size-3.5" />
          Sign out
        </Button>
      </div>
    </div>
  );
};

const MemoryPanelTab = ({ active }) => {
  const { data: settingsData } = useMemorySettings({ enabled: active });
  const updateSettings = useUpdateMemorySettings();
  const memoryEnabled = settingsData?.memory_enabled ?? true;

  return (
    <div className="space-y-5">
      <div className="space-y-3 border border-line bg-raised p-3.5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <SectionHeading>Global memory</SectionHeading>
            <p className="mt-1 text-small leading-5 text-muted">
              Facts about you and your preferences that Aryama uses in every chat. It learns them
              from your chats, and you can add, edit or lock them below. Each Space has its own
              memory for that project.
            </p>
          </div>
          <ToggleSwitch
            id="settings-memory-toggle"
            checked={memoryEnabled}
            onChange={(checked) => updateSettings.mutate({ memory_enabled: checked })}
            ariaLabel="Use memory"
          />
        </div>
        {!memoryEnabled && (
          <div className="border-t border-line pt-2 text-small text-warning">
            Memory is off. Aryama won't learn new facts or use saved ones. Saved facts are kept.
          </div>
        )}
      </div>

      <MemoryManager active={active} />
    </div>
  );
};

export const SettingsModal = () => {
  const open = useUIStore((state) => state.settingsOpen);
  const activeTab = useUIStore((state) => state.settingsTab);
  const setSettingsTab = useUIStore((state) => state.setSettingsTab);
  const closeSettings = useUIStore((state) => state.closeSettings);
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );

  // If unauthenticated, do not render modal at all
  if (!authenticated || !open) return null;

  return (
    <Modal
      open={open}
      onClose={closeSettings}
      ariaLabel="Settings"
      className="flex h-[580px] max-h-[calc(100dvh-2rem)] w-full max-w-[760px] flex-col border border-line-strong bg-panel p-0"
    >
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-line px-4">
        <div className="flex items-center gap-2">
          <SettingsIcon className="size-4 text-muted" />
          <span className="text-small font-semibold tracking-[-0.01em] text-ink">Settings</span>
        </div>
        <button
          type="button"
          onClick={closeSettings}
          className="flex size-7 items-center justify-center text-muted hover:bg-hover hover:text-ink"
          aria-label="Close settings"
        >
          <X className="size-4" />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-hidden sm:flex-row">
        {/* Left Navigation Tabs */}
        <nav
          className="flex shrink-0 flex-row overflow-x-auto border-b border-line bg-raised sm:w-[170px] sm:flex-col sm:border-b-0 sm:border-r"
          role="tablist"
          aria-label="Settings sections"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={tabDomId(tab.id)}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls="settings-panel"
                tabIndex={active ? 0 : -1}
                onClick={() => setSettingsTab(tab.id)}
                onKeyDown={(event) =>
                  handleTabKeyDown(event, TAB_IDS, activeTab, setSettingsTab, tabDomId)
                }
                className={cn(
                  'flex flex-1 items-center justify-center border-b-2 border-transparent px-3.5 py-2.5 text-small font-medium transition-colors sm:flex-initial sm:justify-start sm:border-b-0 sm:border-r-2',
                  active
                    ? 'border-accent bg-accent-tint text-ink'
                    : 'text-muted hover:bg-hover hover:text-ink'
                )}
              >
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Tab Content Panel */}
        <div
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={tabDomId(activeTab)}
          className="min-h-0 flex-1 overflow-y-auto p-5"
        >
          {activeTab === 'general' && <GeneralPanel />}
          {activeTab === 'usage' && <UsageSettingsPanel />}
          {activeTab === 'account' && <AccountPanel onClose={closeSettings} />}
          {activeTab === 'memory' && <MemoryPanelTab active={open && activeTab === 'memory'} />}
        </div>
      </div>

      <footer className="flex h-10 shrink-0 items-center justify-between border-t border-line bg-raised px-4 font-mono text-caption uppercase tracking-[0.14em] text-note">
        <span>Settings save automatically</span>
        <span>Esc to close</span>
      </footer>
    </Modal>
  );
};
