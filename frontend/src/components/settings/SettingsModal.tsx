import { useLayoutEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { accountAppearance, appearanceFields, usePreferencesStore } from '../../store/usePreferencesStore';
import { useNavigate } from 'react-router';
import {
  Activity, AlertTriangle, Bookmark, Keyboard, LogOut, Plug, Cog as SettingsIcon, SlidersHorizontal, UserRound
} from 'lucide-react';
import { toast } from 'sonner';
import { IntegrationsPanel } from './IntegrationsPanel';
import { SettingsRow } from './SettingsRow';
import { StorageUsageSection } from './StorageUsageSection';
import { TabbedSettingsDialog, type SettingsTabItem } from './TabbedSettingsDialog';
import { Button } from '../ui/Button';
import { Kbd } from '../ui/Kbd';
import { Modal } from '../ui/Modal';
import { Skeleton } from '../ui/Skeleton';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Swatch } from '../ui/Swatch';
import { ThemeSwitch } from '../ui/ThemeSwitch';
import { ToggleSwitch } from '../ui/ToggleSwitch';
import { MemoryManager } from '../memory/MemoryManager';
import { useUIStore } from '../../store/useUIStore';
import { useAuthStore } from '../../store/useAuthStore';
import { useLogout } from '../../hooks/useAuth';
import { useMemoryActions, useMemorySettings, useUpdateMemorySettings } from '../../hooks/useMemories';
import { useAccountUsage } from '../../hooks/useUsage';
import { formatModelLabel, formatTokens, initialsFor, pluralize } from '../../lib/format';
import { ACCENTS, PALETTES, PALETTE_LABELS, TEXT_SIZES } from '../../lib/palette';
import { shortcut } from '../../lib/keys';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import type { User } from '../../types/api';

type AppearanceField = 'themeMode' | 'appPalette' | 'accent' | 'textSize';

interface UsageByModelItem {
  model: string;
  turns_count: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  estimated_turns: number;
}

interface AccountUsageData {
  sessions_count?: number;
  turns_count?: number;
  input_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  total_tokens?: number;
  estimated_turns?: number;
  by_model?: UsageByModelItem[];
}

interface MemorySettingsData {
  memory_enabled?: boolean;
  memory_learning?: boolean;
  memory_history?: boolean;
  memory_share?: boolean;
}

const TABS: SettingsTabItem[] = [
  { id: 'general', label: 'General', icon: SlidersHorizontal, description: 'Personalize how Aryama looks and works.' },
  { id: 'usage', label: 'Usage', icon: Activity, description: 'See token usage across your saved chats.' },
  { id: 'account', label: 'Account', icon: UserRound, description: 'View the account you’re using and manage this session.' },
  { id: 'memory', label: 'Memory', icon: Bookmark, description: 'Manage the facts and preferences Aryama remembers across chats.' },
  { id: 'integrations', label: 'Integrations', icon: Plug, description: 'Choose your default model and connect your own providers.' }
];

const choiceOptions = (values: readonly string[]) => values.map((value) => ({
  value,
  label: value[0].toUpperCase() + value.slice(1)
}));

const TEXT_SIZE_OPTIONS = choiceOptions(TEXT_SIZES);
const ACCENT_STYLE_OPTIONS = PALETTES.map((value) => ({
  value,
  label: PALETTE_LABELS[value]
}));

export interface TextSizeSectionProps {
  onPreview?: (field: 'textSize', value: string) => void;
}

export const TextSizeSection = ({ onPreview }: TextSizeSectionProps = {}) => {
  const textSize = useUIStore((state) => state.textSize);
  const setTextSize = useUIStore((state) => state.setTextSize);
  return (
    <SettingsRow title="Text size" description="Adjust text throughout the workspace.">
      <SegmentedControl
        ariaLabel="Text size"
        options={TEXT_SIZE_OPTIONS}
        value={textSize}
        onChange={onPreview ? (value) => onPreview('textSize', value) : setTextSize}
      />
    </SettingsRow>
  );
};

export interface ColoursSectionProps {
  onPreview?: (field: 'appPalette' | 'accent', value: string) => void;
}

export const ColoursSection = ({ onPreview }: ColoursSectionProps = {}) => {
  const appPalette = useUIStore((state) => state.appPalette);
  const setAppPalette = useUIStore((state) => state.setAppPalette);
  const accent = useUIStore((state) => state.accent);
  const setAccent = useUIStore((state) => state.setAccent);
  const isNeutral = appPalette === 'bw' || appPalette === 'mono';

  return (
    <>
      <SettingsRow title="App accent" description="Used for active items, buttons, links, user messages and focus.">
        <SegmentedControl
          ariaLabel="App accent"
          options={ACCENT_STYLE_OPTIONS}
          value={appPalette}
          onChange={onPreview ? (value) => onPreview('appPalette', value) : setAppPalette}
        />
      </SettingsRow>
      <SettingsRow
        title="Accent hue"
        description={isNeutral ? `${PALETTE_LABELS[appPalette as keyof typeof PALETTE_LABELS]} has no hue. Pick Soft or Rich for a colour.` : 'Choose the colour for your accent.'}
      >
        <div className="settings-hues" role="group" aria-label="Accent hue">
          {ACCENTS.map((hue) => (
            <Swatch key={hue} label={hue} pressed={accent === hue} disabled={isNeutral}
              onClick={() => onPreview ? onPreview('accent', hue) : setAccent(hue)} data-accent={hue} data-app-palette={isNeutral ? 'soft' : appPalette} />
          ))}
        </div>
      </SettingsRow>
    </>
  );
};

interface GeneralPanelProps {
  saving: boolean;
  saveError: string | null;
  changes: Record<string, unknown>;
  saved?: Record<string, unknown>;
  onPreview: (field: AppearanceField, value: string) => void;
  onApply: () => void;
  onDiscard: () => void;
}

const GeneralPanel = ({ saving, saveError, changes, onPreview, onApply, onDiscard }: GeneralPanelProps) => {
  const closeSettings = useUIStore((state) => state.closeSettings);
  const setShortcutsOpen = useUIStore((state) => state.setShortcutsOpen);
  const status = usePreferencesStore((state) => state.status);

  return (
    <>
      <section className="settings-group" aria-labelledby="settings-appearance-heading">
        <h4 id="settings-appearance-heading">Appearance</h4>
        <fieldset disabled={saving || status !== 'ready'} className="settings-rows min-w-0">
          <SettingsRow title="Theme" description="Use a light or dark theme, or follow your device.">
            <ThemeSwitch textOnly onChange={(value: string) => onPreview('themeMode', value)} />
          </SettingsRow>
          <TextSizeSection onPreview={onPreview} />
          <ColoursSection onPreview={onPreview} />
        </fieldset>
        {status === 'error' && <p role="alert" className="settings-note">Account preferences could not load.</p>}
        {saveError && <p role="alert" className="settings-note">{saveError}</p>}
        {status === 'ready' && (
          <div className="mt-3 flex justify-end gap-2">
            <Button variant="ghost" disabled={saving || !Object.keys(changes).length}
              onClick={onDiscard}>Cancel preview</Button>
            <Button variant="primary" disabled={saving || !Object.keys(changes).length} onClick={onApply}>
              {saving ? 'Saving…' : 'Apply'}
            </Button>
          </div>
        )}
      </section>
      <section className="settings-group" aria-labelledby="settings-shortcuts-heading">
        <h4 id="settings-shortcuts-heading">Keyboard</h4>
        <div className="settings-rows">
          <SettingsRow title="Keyboard shortcuts" description={<>Open the shortcut list with <Kbd>{shortcut('mod', '/')}</Kbd>.</>}>
            <Button variant="outline" onClick={() => { onDiscard(); closeSettings(); setShortcutsOpen(true); }}>
              <Keyboard aria-hidden="true" /> Show shortcuts
            </Button>
          </SettingsRow>
        </div>
      </section>
    </>
  );
};

const UsageSettingsPanel = ({ onClose }: { onClose: () => void }) => {
  const { data: rawUsage, isLoading, isError, refetch } = useAccountUsage();
  const usage = rawUsage as AccountUsageData | undefined;
  const showTurnTokens = useUIStore((state) => state.showTurnTokens);
  const status = usePreferencesStore((state) => state.status);
  const [savingTokens, setSavingTokens] = useState(false);
  const setShowTurnTokens = async (value: boolean) => {
    setSavingTokens(true);
    try {
      await usePreferencesStore.getState().save({ show_turn_tokens: value });
    } catch {
      toast.error('Could not save token display.');
    } finally {
      setSavingTokens(false);
    }
  };
  const byModel = usage?.by_model || [];
  const estimated = usage?.estimated_turns || 0;
  const prefix = estimated ? '~' : '';
  const totals: Array<[string, string]> = [
    ['Input', prefix + formatTokens(usage?.input_tokens || 0)],
    ['Output', prefix + formatTokens(usage?.output_tokens || 0)],
    ['Cached', formatTokens(usage?.cached_tokens || 0)],
    ['Total', prefix + formatTokens(usage?.total_tokens || 0)],
  ];

  return (
    <>
      <StorageUsageSection onClose={onClose} />
      <section className="settings-group" aria-labelledby="settings-usage-overview">
        <div className="settings-section-heading">
          <h4 id="settings-usage-overview">Token usage</h4>
          {usage && <span>{pluralize(usage.sessions_count || 0, 'chat')} · {pluralize(usage.turns_count || 0, 'turn')}</span>}
        </div>
        {isLoading ? (
          <div aria-label="Loading token usage" role="status">
            <Skeleton className="block h-24 w-full rounded-surface" />
          </div>
        ) : isError && !usage ? (
          <div className="settings-status" role="alert">
            <p>Could not load token usage.</p><Button variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : (
          <dl className="settings-metrics">
            {totals.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
          </dl>
        )}
        {estimated > 0 && <p className="settings-note">Includes {pluralize(estimated, 'older or estimated turn')} at about one token per four characters.</p>}
      </section>
      {byModel.length > 0 && (
        <section className="settings-group" aria-labelledby="settings-usage-models">
          <h4 id="settings-usage-models">Usage by model</h4>
          <div className="settings-model-table">
            <table>
              <thead><tr><th scope="col">Model</th><th scope="col">Total tokens</th></tr></thead>
              <tbody>{byModel.map((item) => {
                const estimate = item.estimated_turns > 0 ? '~' : '';
                return (
                  <tr key={item.model}>
                    <th scope="row">
                      <span>{formatModelLabel(item.model)}</span>
                      <small>{pluralize(item.turns_count, 'turn')} · {estimate}{formatTokens(item.input_tokens)} in · {estimate}{formatTokens(item.output_tokens)} out</small>
                    </th>
                    <td>{estimate}{formatTokens(item.total_tokens)}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </section>
      )}
      <section className="settings-group" aria-labelledby="settings-in-chat">
        <h4 id="settings-in-chat">Chat display</h4>
        <div className="settings-rows settings-padded">
          <ToggleSwitch
            id="settings-usage-turn-tokens"
            checked={showTurnTokens}
            disabled={savingTokens || status !== 'ready'}
            onChange={setShowTurnTokens}
            label="Show tokens on each turn"
            description="Show input, output and total tokens below each reply."
          />
        </div>
      </section>
    </>
  );
};

interface AccountPanelProps {
  onClose: () => void;
}

const AccountPanel = ({ onClose }: AccountPanelProps) => {
  const navigate = useNavigate();
  const user = useAuthStore((state) => state.user) as (User & { plan?: string }) | null;
  const logout = useLogout();

  return (
    <>
      <section className="settings-group" aria-labelledby="settings-profile-heading">
        <h4 id="settings-profile-heading">Signed-in account</h4>
        <div className="settings-identity">
          <span className="settings-avatar" aria-hidden="true">{initialsFor(user?.name, user?.email)}</span>
          <div>
            <p>{user?.name?.trim() || user?.email || 'Signed in'}</p>
            {user?.name?.trim() && user?.email ? <small>{user.email}</small> : user?.plan ? <small>{user.plan}</small> : null}
          </div>
        </div>
      </section>
      <section className="settings-group" aria-labelledby="settings-session-heading">
        <h4 id="settings-session-heading">This device</h4>
        <div className="settings-rows">
          <SettingsRow title="Sign out" description="Your chats, files and memory stay saved in your account.">
            <Button variant="danger" onClick={() => {
              onClose();
              logout();
              navigate(QUICK_CHAT_PATH, { replace: true });
              toast.success('Signed out.');
            }}><LogOut aria-hidden="true" /> Sign out</Button>
          </SettingsRow>
        </div>
      </section>
    </>
  );
};

const MEMORY_TOGGLES: Array<[keyof MemorySettingsData, string, string]> = [
  ['memory_learning', 'Learn automatically', 'Save lasting facts and summarize chats for future use. You can still explicitly ask Aryama to remember a fact when this is off.'],
  ['memory_history', 'Reference past chats', 'Use earlier conversations and learning progress in replies.'],
  ['memory_share', 'Allow global learning from Spaces', 'Let universal personal preferences from a Space carry over to other chats. Space-only mode always keeps them local.']
];

const MemoryPanelTab = () => {
  const { data: rawData, isLoading, isError, refetch } = useMemorySettings();
  const data = rawData as MemorySettingsData | undefined;
  const update = useUpdateMemorySettings();
  const enabled = data?.memory_enabled ?? true;
  const { clear, download } = useMemoryActions();
  const [confirmClear, setConfirmClear] = useState(false);
  return (
    <>
      <section className="settings-group" aria-labelledby="settings-global-memory">
        <h4 id="settings-global-memory">Global memory</h4>
        <div className="settings-rows settings-padded">
          {isLoading ? (
            <div aria-label="Loading memory settings" role="status">
              <Skeleton className="block h-12 w-full rounded-bench" />
            </div>
          ) : isError && !data ? (
            <div className="settings-status" role="alert">
              <p>Could not load memory settings.</p><Button variant="outline" onClick={() => refetch()}>Retry</Button>
            </div>
          ) : (
            <>
              <ToggleSwitch
                id="settings-memory-toggle"
                checked={enabled}
                onChange={(checked: boolean) => update.mutate({ memory_enabled: checked })}
                disabled={update.isPending}
                label="Use memory"
                description="Use saved facts and enable the memory controls below."
              />
              {MEMORY_TOGGLES.map(([key, label, description]) => (
                <ToggleSwitch key={key} id={key} checked={Boolean(data?.[key])}
                  label={label} description={description} disabled={!enabled || update.isPending}
                  onChange={(value: boolean) => update.mutate({ [key]: value })} />
              ))}
              {!enabled && <p className="settings-note text-muted">Memory is off. Your saved facts are kept.</p>}
            </>
          )}
        </div>
      </section>
      <section className="settings-group settings-memory" aria-labelledby="settings-saved-memory">
        <h4 id="settings-saved-memory">Saved facts</h4>
        <MemoryManager />
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={download.isPending} onClick={() => download.mutate()}>Export all saved facts</Button>
          {!confirmClear && <Button variant="danger" onClick={() => setConfirmClear(true)}>Clear all memory</Button>}
        </div>
        {confirmClear && (
          <div className="mt-3 space-y-3">
            <p className="text-small text-ink">Delete saved and pending facts, conflicts and learning progress across all Spaces? Existing chats stay in history and will be excluded from future personalization. This cannot be undone.</p>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setConfirmClear(false)}>Cancel</Button>
              <Button variant="danger" disabled={clear.isPending} onClick={() => clear.mutate(undefined, { onSuccess: () => setConfirmClear(false) })}>Delete all memory</Button>
            </div>
          </div>
        )}
      </section>
    </>
  );
};

export const SettingsModal = () => {
  const open = useUIStore((state) => state.settingsOpen);
  const activeTab = useUIStore((state) => state.settingsTab);
  const setSettingsTab = useUIStore((state) => state.setSettingsTab);
  const closeSettings = useUIStore((state) => state.closeSettings);
  const authenticated = useAuthStore((state) => state.status === 'authenticated' && Boolean(state.token));
  const status = usePreferencesStore((state) => state.status);
  const data = usePreferencesStore((state) => state.data);
  const accountId = usePreferencesStore((state) => state.accountId);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmCloseOpen, setConfirmCloseOpen] = useState(false);

  const appearance = useUIStore(useShallow((state) => Object.fromEntries(
    Object.keys(appearanceFields).map((key) => [key, (state as unknown as Record<string, unknown>)[key]])
  )));
  const saved = accountAppearance(data) as Record<string, unknown>;
  const changes: Record<string, unknown> = status === 'ready'
    ? Object.fromEntries(Object.entries(appearanceFields)
      .filter(([field]) => appearance[field] !== saved[field])
      .map(([field, apiField]) => [apiField, appearance[field]]))
    : {};
  const hasUnsavedChanges = Object.keys(changes).length > 0;

  useLayoutEffect(() => {
    if (!open) {
      setConfirmCloseOpen(false);
      setSaveError(null);
      const preferences = usePreferencesStore.getState();
      if (accountId && preferences.accountId === accountId && preferences.status === 'ready') {
        useUIStore.setState(accountAppearance(preferences.data));
      }
    }
  }, [open, accountId]);

  if (!authenticated) return null;

  const preview = (field: AppearanceField, value: string) => {
    setSaveError(null);
    useUIStore.setState({ [field]: value });
  };

  const discardPreview = () => {
    useUIStore.setState(saved);
    setSaveError(null);
  };

  const applyChanges = async ({ closeAfter = false }: { closeAfter?: boolean } = {}) => {
    setSaving(true);
    setSaveError(null);
    try {
      await usePreferencesStore.getState().save(changes);
      if (closeAfter) {
        setConfirmCloseOpen(false);
        closeSettings();
      }
    } catch {
      setSaveError('Could not save appearance. Try again.');
      setConfirmCloseOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (saving) return;
    if (confirmCloseOpen) {
      setConfirmCloseOpen(false);
      return;
    }
    if (hasUnsavedChanges) {
      setConfirmCloseOpen(true);
      return;
    }
    closeSettings();
  };

  const confirmDiscardAndClose = () => {
    discardPreview();
    setConfirmCloseOpen(false);
    closeSettings();
  };

  const tab = TABS.find((item) => item.id === activeTab) ?? TABS[0];
  return (
    <>
      <TabbedSettingsDialog
        open={open}
        title="Settings"
        icon={SettingsIcon}
        onClose={requestClose}
        tabs={TABS}
        activeTab={tab.id}
        onTabChange={setSettingsTab}
        idPrefix="settings"
      >
        {open && tab.id === 'general' && (
          <GeneralPanel
            saving={saving}
            saveError={saveError}
            changes={changes}
            saved={saved}
            onPreview={preview}
            onApply={() => applyChanges()}
            onDiscard={discardPreview}
          />
        )}
        {tab.id === 'usage' && <UsageSettingsPanel onClose={() => { discardPreview(); closeSettings(); }} />}
        {tab.id === 'account' && <AccountPanel onClose={() => { discardPreview(); closeSettings(); }} />}
        {tab.id === 'integrations' && <IntegrationsPanel />}
        {tab.id === 'memory' && <MemoryPanelTab />}
      </TabbedSettingsDialog>

      <Modal
        open={open && confirmCloseOpen}
        onClose={() => { if (!saving) setConfirmCloseOpen(false); }}
        ariaLabel="Unsaved settings"
        className="max-w-sm"
      >
        <header className="workspace-dialog-header py-2">
          <AlertTriangle aria-hidden="true" className="size-4 shrink-0 text-accent" />
          <h2 className="break-words">Unapplied settings</h2>
        </header>
        <p className="px-4 py-4 text-body text-muted">
          You have appearance changes that haven’t been applied yet. Do you want to apply them before closing?
        </p>
        <div className="workspace-dialog-footer justify-end!">
          <Button variant="ghost" size="sm" onClick={confirmDiscardAndClose} disabled={saving}>
            Discard
          </Button>
          <Button variant="outline" size="sm" onClick={() => setConfirmCloseOpen(false)} disabled={saving}>
            Keep editing
          </Button>
          <Button variant="primary" size="sm" onClick={() => applyChanges({ closeAfter: true })} disabled={saving}>
            {saving ? 'Saving…' : 'Apply & close'}
          </Button>
        </div>
      </Modal>
    </>
  );
};
