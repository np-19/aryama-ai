import { useNavigate } from 'react-router';
import {
  Brain,
  Check,
  Gauge,
  LogOut,
  Settings as SettingsIcon,
  User as UserIcon,
  X
} from 'lucide-react';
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
import { useModels } from '../../hooks/useModels';
import { useAccountUsage } from '../../hooks/useUsage';
import { useChatStore } from '../../store/useChatStore';
import { formatModelLabel, formatTokens, initialsFor } from '../../lib/format';
import { PALETTES } from '../../lib/palette';
import { cn } from '../../lib/cn';

const TABS = [
  { id: 'general', label: 'General', icon: SettingsIcon },
  { id: 'usage', label: 'Usage', icon: Gauge },
  { id: 'account', label: 'Account', icon: UserIcon },
  { id: 'memory', label: 'Memory', icon: Brain }
];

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
    <span className="flex size-3.5 items-center justify-center font-mono text-[10px] font-medium leading-none text-accent">
      Aa
    </span>
    <span className="flex size-3.5 items-center justify-center bg-accent font-mono text-[10px] font-medium leading-none text-accent-ink">
      A
    </span>
    <span className="size-3.5 outline-1 -outline-offset-1 outline-accent outline-dashed" />
  </span>
);

const PaletteRow = ({ id, label, value, onChange, swatches }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
    <span id={id} className="w-28 shrink-0 text-small font-medium text-ink">
      {label}
    </span>
    <div
      className="grid w-[204px] grid-cols-3 border border-line bg-raised p-0.5"
      role="group"
      aria-labelledby={id}
    >
      {PALETTES.map((palette) => {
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

export const ColoursSection = () => {
  const blockPalette = useUIStore((state) => state.blockPalette);
  const setBlockPalette = useUIStore((state) => state.setBlockPalette);
  const appPalette = useUIStore((state) => state.appPalette);
  const setAppPalette = useUIStore((state) => state.setAppPalette);

  return (
    <div className="border-t border-line pt-5">
      <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Colours</h3>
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
      </div>
    </div>
  );
};

const GeneralPanel = () => {
  const { data: models = [] } = useModels();
  const selectedModel = useChatStore((state) => state.selectedModel);
  const setSelectedModel = useChatStore((state) => state.setSelectedModel);

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Appearance</h3>
        <p className="mt-1 text-small text-muted">
          Choose how the workspace interface adapts to your device or preference.
        </p>
        <div className="mt-3 max-w-xs">
          <ThemeSwitch />
        </div>
      </div>

      <ColoursSection />

      <div className="border-t border-line pt-5">
        <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Preferred Model</h3>
        <p className="mt-1 text-small text-muted">
          Default model used when initiating new sessions and reasoning tasks.
        </p>
        <div className="mt-3 grid max-w-md gap-1.5">
          {models.map((model) => {
            const active = selectedModel === model.id;
            return (
              <button
                key={model.id}
                type="button"
                onClick={() => setSelectedModel(model.id)}
                className={cn(
                  'flex items-center justify-between border px-3 py-2 text-left transition-colors',
                  active
                    ? 'border-ink bg-raised text-ink'
                    : 'border-line text-muted hover:border-line-strong hover:bg-hover hover:text-ink'
                )}
              >
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-small font-medium text-ink">{model.name}</span>
                    {model.supports_vision && (
                      <span className="font-mono text-caption uppercase tracking-wider text-note border border-line px-1 py-0.5">
                        Vision
                      </span>
                    )}
                  </div>
                  <p className="text-small text-muted">{model.provider}</p>
                </div>
                {active && <Check className="size-4 text-ink" />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-line pt-5">
        <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Keyboard Shortcuts</h3>
        <p className="mt-1 text-small text-muted">Core shortcuts for fast navigation.</p>
        <div className="mt-3 grid max-w-sm grid-cols-2 gap-2 font-mono text-small">
          <div className="flex items-center justify-between border border-line bg-raised px-2.5 py-1.5">
            <span className="text-muted">Command Palette</span>
            <span className="text-ink font-semibold">⌘K</span>
          </div>
          <div className="flex items-center justify-between border border-line bg-raised px-2.5 py-1.5">
            <span className="text-muted">Settings</span>
            <span className="text-ink font-semibold">⌘,</span>
          </div>
          <div className="flex items-center justify-between border border-line bg-raised px-2.5 py-1.5">
            <span className="text-muted">Toggle Sidebar</span>
            <span className="text-ink font-semibold">⌘B</span>
          </div>
          <div className="flex items-center justify-between border border-line bg-raised px-2.5 py-1.5">
            <span className="text-muted">Inspector Drawer</span>
            <span className="text-ink font-semibold">⌘J</span>
          </div>
        </div>
      </div>
    </div>
  );
};

const UsageSettingsPanel = () => {
  const { data: usage, isLoading } = useAccountUsage();
  const showTurnTokens = useUIStore((state) => state.showTurnTokens);
  const setShowTurnTokens = useUIStore((state) => state.setShowTurnTokens);
  const showContextMeter = useUIStore((state) => state.showContextMeter);
  const setShowContextMeter = useUIStore((state) => state.setShowContextMeter);

  const estPrefix = usage?.estimated_turns > 0 ? '~' : '';
  const byModel = usage?.by_model || [];

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Global Token Usage</h3>
          {usage && (
            <span className="font-mono text-caption text-note">
              {usage.sessions_count || 0} chats · {usage.turns_count || 0} turns
            </span>
          )}
        </div>
        <p className="mt-1 text-small text-muted">
          Cumulative tokens consumed across all your saved conversations.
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
          <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Usage by Model</h3>
          <p className="mt-1 text-small text-muted">
            Breakdown of token consumption per model across saved turns.
          </p>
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
        <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Inline Chat Display</h3>
        <p className="mt-1 text-small text-muted">
          Control token and context telemetry shown directly inside the chat workspace.
        </p>
        <div className="mt-3 max-w-md space-y-2 border border-line bg-raised p-3">
          <ToggleSwitch
            id="settings-usage-turn-tokens"
            checked={showTurnTokens}
            onChange={setShowTurnTokens}
            label="Show tokens on each turn"
            description="Displays input, output, and total tokens below each assistant reply."
          />
          <ToggleSwitch
            id="settings-usage-context-meter"
            checked={showContextMeter}
            onChange={setShowContextMeter}
            label="Show live chat context"
            description="Displays active context window usage in the top bar."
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
        <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Account Profile</h3>
        <p className="mt-1 text-small text-muted">
          Your credentials and identity for durable memories and knowledge indexation.
        </p>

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
        <h3 className="text-body font-semibold tracking-[-0.01em] text-ink">Session Security</h3>
        <p className="mt-1 text-small text-muted">
          Signing out clears your access tokens and returns this device to guest mode.
        </p>

        <Button
          variant="outline"
          className="mt-4 border-danger/40 text-danger hover:bg-danger/10 hover:border-danger"
          onClick={handleSignOut}
        >
          <LogOut className="size-3.5 mr-2" />
          Sign Out of Workspace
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
      {/* Top Header & Master Toggle */}
      <div className="space-y-3 border border-line bg-raised p-3.5">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-1.5 text-body font-semibold tracking-[-0.01em] text-ink">
              <Brain className="size-4 text-ink" />
              Global Memory
            </h3>
            <p className="mt-0.5 text-small text-muted">
              Account-wide preferences, identity, and rules shared across all chats. Project-specific memories live inside each Space.
            </p>
            <p className="mt-2 text-small leading-5 text-muted">
              When enabled, background Gemini processing extracts facts and summarizes chats; saved facts and summaries are embedded through Cloudflare Workers AI. Turning this off pauses future extraction, summaries, and recall. Existing memories remain stored.
            </p>
          </div>
          <ToggleSwitch
            id="settings-memory-toggle"
            checked={memoryEnabled}
            onChange={(checked) => updateSettings.mutate({ memory_enabled: checked })}
            label=""
          />
        </div>
        {!memoryEnabled && (
          <div className="border-t border-line pt-2 text-small text-warning">
            Memory recall and auto-dreaming are currently paused. Past memories remain safely preserved.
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
          className="flex shrink-0 flex-row overflow-y-auto border-b border-line bg-raised sm:w-[190px] sm:flex-col sm:border-b-0 sm:border-r"
          role="tablist"
        >
          {TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSettingsTab(tab.id)}
                className={cn(
                  'flex flex-1 items-center gap-2 px-3.5 py-2.5 text-left text-small font-medium transition-colors sm:flex-initial',
                  active
                    ? 'border-b-2 border-ink bg-panel text-ink sm:border-b-0 sm:border-r-2 sm:border-ink'
                    : 'text-muted hover:bg-hover hover:text-ink'
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Tab Content Panel */}
        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {activeTab === 'general' && <GeneralPanel />}
          {activeTab === 'usage' && <UsageSettingsPanel />}
          {activeTab === 'account' && <AccountPanel onClose={closeSettings} />}
          {activeTab === 'memory' && <MemoryPanelTab active={open && activeTab === 'memory'} />}
        </div>
      </div>

      <footer className="flex h-10 shrink-0 items-center justify-between border-t border-line bg-raised px-4 font-mono text-caption uppercase tracking-[0.14em] text-note">
        <span>Aryama / Preferences</span>
        <span>ESC to close</span>
      </footer>
    </Modal>
  );
};
