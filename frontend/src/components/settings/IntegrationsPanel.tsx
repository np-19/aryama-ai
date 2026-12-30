import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, KeyRound, Plug, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import { cn } from '../../lib/cn';
import { formatTokens, pluralize } from '../../lib/format';
import { useModels } from '../../hooks/useModels';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';
import { usePreferencesStore } from '../../store/usePreferencesStore';
import { Button } from '../ui/Button';
import { Checkbox, Input, SearchField, Select } from '../ui/Field';
import { IconButton } from '../ui/IconButton';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Skeleton } from '../ui/Skeleton';
import { Tag } from '../ui/Tag';
import { SettingsRow } from './SettingsRow';
import { ExternalConnectionsSection } from './ExternalConnectionsSection';
import type { ModelSpec } from '../../types/api';

const root = '/api/integrations';
const MAX_MODELS = 50;

type ProviderTuple = readonly [id: string, label: string, defaultHost: string, shortCode: string];

const providers: ProviderTuple[] = [
  ['gemini', 'Google Gemini', 'generativelanguage.googleapis.com', 'GM'],
  ['openai', 'OpenAI', 'api.openai.com', 'OA'],
  ['anthropic', 'Anthropic', 'api.anthropic.com', 'AN'],
  ['custom', 'OpenAI-compatible (custom URL)', '', 'URL'],
];

const SOURCE_MODES = [
  { value: 'catalog', label: 'Provider catalog' },
  { value: 'manual', label: 'Manual model ID' },
];

type SourceMode = 'catalog' | 'manual';

interface EnabledModel {
  id: string;
  name?: string;
  context_window?: number;
  vision: boolean;
  tools: boolean;
  thinking?: boolean;
  description?: string;
}

interface RawCatalogObject {
  id?: string;
  name?: string;
  context_window?: number;
  vision?: boolean;
  tools?: boolean;
  thinking?: boolean;
  description?: string;
}

type RawCatalogEntry = string | RawCatalogObject;

interface CatalogEntry {
  id: string;
  name?: string;
  context_window?: number;
  vision?: boolean;
  tools?: boolean;
  thinking?: boolean;
  description?: string;
  _rich: boolean;
}

interface CatalogDisplayItem extends EnabledModel {
  enabled: boolean;
}

interface IntegrationConnection {
  id: string;
  provider: string;
  name: string;
  base_url: string;
  key_suffix?: string;
  models: EnabledModel[];
}

interface IntegrationForm {
  name: string;
  provider: string;
  base_url: string;
  api_key: string;
  models: EnabledModel[];
}

type EditorState =
  | { mode: 'connect'; connection: null }
  | { mode: 'models' | 'key' | 'disconnect'; connection: IntegrationConnection }
  | null;

interface CapabilityDefaults {
  vision: boolean;
  tools: boolean;
}

interface ModelMetaOverride {
  name?: string;
  context_window?: number;
  vision?: boolean;
  tools?: boolean;
  thinking?: boolean;
  description?: string;
}

const emptyForm: IntegrationForm = { name: '', provider: 'gemini', base_url: '', api_key: '', models: [] };

const providerShort = (providerId: string): string =>
  providers.find(([id]) => id === providerId)?.[3] || 'AI';

const defaultCapabilities = (providerId: string): CapabilityDefaults => ({
  vision: providerId === 'anthropic' || providerId === 'gemini',
  tools: providerId === 'anthropic' || providerId === 'gemini' || providerId === 'openai',
});

const normalizeCatalogEntry = (entry: RawCatalogEntry): CatalogEntry | null => {
  if (typeof entry === 'string') return { id: entry, _rich: false };
  if (!entry || typeof entry !== 'object' || !entry.id) return null;
  return {
    id: entry.id,
    name: entry.name || undefined,
    context_window: typeof entry.context_window === 'number' && Number.isFinite(entry.context_window) ? entry.context_window : undefined,
    vision: typeof entry.vision === 'boolean' ? entry.vision : undefined,
    tools: typeof entry.tools === 'boolean' ? entry.tools : undefined,
    thinking: typeof entry.thinking === 'boolean' ? entry.thinking : undefined,
    description: entry.description || undefined,
    _rich: true,
  };
};

const buildEnabledModel = (
  id: string,
  meta: ModelMetaOverride | null | undefined,
  fallback: CapabilityDefaults
): EnabledModel => {
  const model: EnabledModel = {
    id,
    vision: meta?.vision ?? fallback.vision,
    tools: meta?.tools ?? fallback.tools,
  };
  if (meta?.name && meta.name !== id) model.name = meta.name;
  if (typeof meta?.context_window === 'number' && Number.isFinite(meta.context_window) && meta.context_window >= 1024) {
    model.context_window = Math.round(meta.context_window);
  }
  if (typeof meta?.thinking === 'boolean') model.thinking = meta.thinking;
  if (meta?.description) model.description = meta.description;
  return model;
};

export function IntegrationsPanel() {
  const userId = useAuthStore((state) => state.user?.id);
  const queryClient = useQueryClient();
  const { data: connections = [], isLoading, isError, refetch } = useQuery<IntegrationConnection[]>({
    queryKey: ['integrations', userId],
    queryFn: () => apiRequest(root),
  });
  const { data: models = [] } = useModels() as { data: ModelSpec[] | undefined };

  const [editor, setEditor] = useState<EditorState>(null);
  const [form, setForm] = useState<IntegrationForm>(emptyForm);
  const [catalog, setCatalog] = useState<RawCatalogEntry[] | null>(null); // null = not fetched yet, [] = empty
  const [sourceMode, setSourceMode] = useState<SourceMode>('catalog');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [manual, setManual] = useState('');
  const [manualCaps, setManualCaps] = useState<CapabilityDefaults>({ vision: false, tools: true });
  const [discovering, setDiscovering] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const editorHeading = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    if (editor) editorHeading.current?.focus();
  }, [editor]);

  const reset = (mode: 'connect' | 'models' | 'key' | 'disconnect' | null, connection: IntegrationConnection | null = null) => {
    if (mode === null) {
      setEditor(null);
    } else if (mode === 'connect') {
      setEditor({ mode: 'connect', connection: null });
    } else if (connection) {
      setEditor({ mode, connection });
    }
    const nextProvider = connection?.provider || emptyForm.provider;
    setForm(connection ? { ...connection, api_key: '' } : emptyForm);
    setCatalog(null);
    setSourceMode('catalog');
    setCatalogSearch('');
    setManual('');
    setManualCaps(defaultCapabilities(nextProvider));
    setDiscovering(false);
    setError('');
    setNotice('');
  };

  const field = <K extends keyof IntegrationForm>(name: K, value: IntegrationForm[K]) =>
    setForm((current) => ({ ...current, [name]: value }));

  const act = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (failure: unknown) {
      const message = failure instanceof Error ? failure.message : '';
      setError(message || 'Could not update the provider connection.');
    } finally {
      setBusy(false);
    }
  };

  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['integrations', userId] }),
    queryClient.invalidateQueries({ queryKey: ['models'] }),
  ]);

  const catalogById = useMemo(() => {
    const map = new Map<string, CatalogEntry>();
    if (Array.isArray(catalog)) {
      for (const raw of catalog) {
        const entry = normalizeCatalogEntry(raw);
        if (entry) map.set(entry.id, entry);
      }
    }
    return map;
  }, [catalog]);

  const toggleModel = (id: string, caps?: Partial<ModelMetaOverride>) => {
    setForm((current) => {
      const exists = current.models.some((model) => model.id === id);
      if (exists) {
        return { ...current, models: current.models.filter((model) => model.id !== id) };
      }
      if (current.models.length >= MAX_MODELS) {
        setNotice(`You can enable up to ${MAX_MODELS} models per connection.`);
        return current;
      }
      const fallback = defaultCapabilities(current.provider);
      const discovered = catalogById.get(id);
      const mergedMeta: ModelMetaOverride = { ...(discovered?._rich ? discovered : {}), ...(caps || {}) };
      return {
        ...current,
        models: [
          ...current.models,
          buildEnabledModel(id, mergedMeta, fallback),
        ],
      };
    });
  };

  const enableAllCatalog = () => {
    if (!Array.isArray(catalog) || !catalog.length) return;
    setForm((current) => {
      const fallback = defaultCapabilities(current.provider);
      const next = [...current.models];
      for (const raw of catalog) {
        const entry = normalizeCatalogEntry(raw);
        if (!entry) continue;
        if (next.length >= MAX_MODELS) break;
        if (!next.some((model) => model.id === entry.id)) {
          next.push(buildEnabledModel(entry.id, entry._rich ? entry : null, fallback));
        }
      }
      return { ...current, models: next };
    });
  };

  const setCapability = (id: string, capability: 'vision' | 'tools' | 'thinking', value: boolean) =>
    setForm((current) => ({
      ...current,
      models: current.models.map((model) => (model.id === id ? { ...model, [capability]: value } : model)),
    }));

  const addManualModel = () => {
    const trimmed = manual.trim();
    if (!trimmed) return;
    if (form.models.some((model) => model.id === trimmed)) {
      setNotice(`${trimmed} is already enabled.`);
      return;
    }
    toggleModel(trimmed, manualCaps);
    setManual('');
    setNotice('');
  };

  const discover = () => act(async () => {
    if (!editor) return;
    setDiscovering(true);
    try {
      const result = editor.mode === 'connect'
        ? await apiRequest(root + '/discover', {
          method: 'POST',
          body: { provider: form.provider, base_url: form.base_url, api_key: form.api_key },
        })
        : await apiRequest(root + '/' + editor.connection.id + '/models');
      const discovered: RawCatalogEntry[] = Array.isArray((result as { models?: unknown })?.models)
        ? (result as { models: RawCatalogEntry[] }).models
        : [];
      setCatalog(discovered);
      // Backfill newly discovered metadata onto already-enabled models that lack it.
      const richMap = new Map<string, CatalogEntry>();
      for (const raw of discovered) {
        const entry = normalizeCatalogEntry(raw);
        if (entry?._rich) richMap.set(entry.id, entry);
      }
      if (richMap.size > 0) {
        setForm((current) => ({
          ...current,
          models: current.models.map((m) => {
            const meta = richMap.get(m.id);
            if (!meta) return m;
            return {
              ...m,
              ...(m.name || !meta.name || meta.name === m.id ? {} : { name: meta.name }),
              ...(m.context_window || !meta.context_window ? {} : { context_window: meta.context_window }),
              ...(typeof m.thinking === 'boolean' || typeof meta.thinking !== 'boolean' ? {} : { thinking: meta.thinking }),
              ...(m.description || !meta.description ? {} : { description: meta.description }),
            };
          }),
        }));
      }
      if (!discovered.length) {
        setNotice('No model list is available from this provider. Enter a manual model ID instead.');
      }
    } finally {
      setDiscovering(false);
    }
  });

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor) return;
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const testModel = submitter?.value;
    void act(async () => {
      if (editor.mode === 'connect') {
        await apiRequest(root, { method: 'POST', body: form });
      } else {
        const key = editor.mode === 'key';
        await apiRequest(root + '/' + editor.connection.id + (key ? '/key' : '/models'), {
          method: 'PUT',
          body: key
            ? { api_key: form.api_key, ...(testModel ? { test_model: testModel } : {}) }
            : { models: form.models },
        });
      }
      reset(null);
      await refresh();
    });
  };

  const disconnect = () => act(async () => {
    if (!editor || editor.mode === 'connect') return;
    await apiRequest(root + '/' + editor.connection.id, { method: 'DELETE' });
    const chat = useChatStore.getState();
    if (chat.selectedModel?.startsWith('connected:' + editor.connection.id + ':')) {
      chat.setSelectedModel(null);
    }
    reset(null);
    await refresh();
  });

  let destination = providers.find(([id]) => id === form.provider)?.[2];
  if (form.provider === 'custom') {
    try { destination = new URL(form.base_url).hostname; } catch { destination = ''; }
  }

  const mergedCatalog = useMemo<CatalogDisplayItem[]>(() => {
    const query = catalogSearch.trim().toLowerCase();
    const map = new Map<string, CatalogDisplayItem>();
    for (const model of form.models) {
      map.set(model.id, { ...model, enabled: true });
    }
    if (Array.isArray(catalog)) {
      for (const raw of catalog) {
        const entry = normalizeCatalogEntry(raw);
        if (!entry) continue;
        if (!map.has(entry.id)) {
          map.set(entry.id, {
            id: entry.id,
            name: entry.name,
            context_window: entry.context_window,
            vision: entry.vision ?? false,
            tools: entry.tools ?? false,
            thinking: entry.thinking,
            description: entry.description,
            enabled: false,
          });
        }
      }
    }
    const all = Array.from(map.values());
    if (!query) return all;
    return all.filter(
      (item) =>
        item.id.toLowerCase().includes(query) ||
        (item.name && item.name.toLowerCase().includes(query))
    );
  }, [form.models, catalog, catalogSearch]);

  const canDiscover = !busy && (editor?.mode !== 'connect' || (Boolean(form.api_key) && Boolean(destination)));

  const feedback = (
    <>
      {error && <p role="alert" className="text-small text-danger">{error}</p>}
      {notice && <p role="status" className="text-small text-muted">{notice}</p>}
    </>
  );

  const renderCatalogList = (listLabel = 'Models') => (
    <div className="integration-catalog-list" role="list" aria-label={listLabel}>
      {mergedCatalog.map((item) => {
        const atCap = !item.enabled && form.models.length >= MAX_MODELS;
        return (
          <div key={item.id} role="listitem" className={cn('integration-catalog-item', item.enabled && 'is-enabled')}>
            <Checkbox
              checked={item.enabled}
              disabled={busy || atCap}
              onChange={() => toggleModel(item.id)}
              className="integration-catalog-check min-w-0 flex-1"
            >
              <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                {item.name && item.name !== item.id ? (
                  <>
                    <span className="text-small font-medium text-ink">{item.name}</span>
                    <span className="font-mono text-caption text-muted break-all">{item.id}</span>
                  </>
                ) : (
                  <span className="font-mono text-small text-ink break-all">{item.id}</span>
                )}
                {typeof item.context_window === 'number' && Number.isFinite(item.context_window) && (
                  <Tag tone="subtle" title={`${item.context_window.toLocaleString()}-token context window`}>
                    {formatTokens(item.context_window)}
                  </Tag>
                )}
              </span>
            </Checkbox>
            <div className="integration-catalog-caps">
              {item.enabled ? (
                <>
                  <Checkbox
                    checked={item.vision}
                    disabled={busy}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setCapability(item.id, 'vision', event.target.checked)}
                    className="text-caption text-muted"
                  >
                    Images
                  </Checkbox>
                  <Checkbox
                    checked={item.tools}
                    disabled={busy}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setCapability(item.id, 'tools', event.target.checked)}
                    className="text-caption text-muted"
                  >
                    Tools
                  </Checkbox>
                  <Checkbox
                    checked={Boolean(item.thinking)}
                    disabled={busy}
                    onChange={(event: ChangeEvent<HTMLInputElement>) => setCapability(item.id, 'thinking', event.target.checked)}
                    className="text-caption text-muted"
                  >
                    Thinking
                  </Checkbox>
                </>
              ) : (
                <Tag tone="subtle">Available</Tag>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );

  /* Concept 1: Connect a provider card */
  const connectCard = editor?.mode === 'connect' && (
    <div className="integration-editor-wrap">
      <form className="integration-editor integration-connect-card" onSubmit={save}>
        <div className="integration-editor-header">
          <div>
            <h5 tabIndex={-1} ref={editorHeading} className="focus:outline-none">Connect a provider</h5>
            <p className="text-caption text-muted">Verify your key to load available models, or enter model IDs manually.</p>
          </div>
          <IconButton label="Close connect form" size="sm" disabled={busy} onClick={() => reset(null)}>
            <X aria-hidden="true" />
          </IconButton>
        </div>

        <div className="integration-form-grid">
          <label className="integration-field">
            Provider
            <Select
              aria-label="Provider"
              value={form.provider}
              disabled={busy}
              options={providers.map(([value, label]) => ({ value, label }))}
              onChange={(value) => {
                const provider = String(value);
                setForm({ ...emptyForm, provider });
                setCatalog(null);
                setCatalogSearch('');
                setManual('');
                setManualCaps(defaultCapabilities(provider));
                setNotice('');
                setError('');
              }}
            />
          </label>
          <label className="integration-field">
            Display name
            <Input
              required
              maxLength={80}
              placeholder="e.g. OpenAI Work"
              value={form.name}
              disabled={busy}
              onChange={(event) => field('name', event.target.value)}
            />
          </label>
          {form.provider === 'custom' && (
            <label className="integration-field integration-field-full">
              Base URL
              <Input
                type="url"
                required
                value={form.base_url}
                placeholder="https://provider.example/v1"
                className="font-mono"
                disabled={busy}
                onChange={(event) => {
                  setForm((current) => ({ ...current, base_url: event.target.value, api_key: '', models: [] }));
                  setCatalog(null);
                  setNotice('');
                }}
              />
            </label>
          )}
          <div className="integration-field integration-field-full">
            <label htmlFor="integration-connect-key">API key</label>
            <div className="integration-key-row">
              <Input
                id="integration-connect-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                required
                placeholder="sk-..."
                className="font-mono"
                value={form.api_key}
                disabled={busy}
                onChange={(event) => {
                  field('api_key', event.target.value);
                  setCatalog(null);
                }}
              />
              <Button
                type="button"
                variant="outline"
                onClick={discover}
                disabled={!canDiscover}
              >
                <RefreshCw aria-hidden="true" className={cn(discovering && 'animate-spin')} />
                {discovering ? 'Loading…' : catalog !== null ? 'Reload models' : 'Load provider models'}
              </Button>
            </div>
            {destination && (
              <p className="break-all text-caption text-muted">
                Your key and chat requests go directly to <span className="font-mono">{destination}</span>.
              </p>
            )}
          </div>
        </div>

        <div className="integration-connect-models">
          <div className="integration-picker-toolbar">
            <span className="text-small font-semibold text-ink">
              Models to enable ({form.models.length} selected)
            </span>
            {catalog !== null && catalog.length > 0 && (
              <Button type="button" variant="ghost" size="xs" disabled={busy} onClick={enableAllCatalog}>
                Enable all
              </Button>
            )}
          </div>

          {catalog !== null && mergedCatalog.length > 0 ? (
            <>
              {(catalog.length > 6 || catalogSearch) && (
                <SearchField
                  aria-label="Filter models"
                  placeholder="Filter loaded models…"
                  value={catalogSearch}
                  disabled={busy}
                  onChange={(event) => setCatalogSearch(event.target.value)}
                  trailing={catalogSearch ? (
                    <IconButton label="Clear filter" size="sm" onClick={() => setCatalogSearch('')}>
                      <X aria-hidden="true" />
                    </IconButton>
                  ) : null}
                />
              )}
              {renderCatalogList('Models')}
            </>
          ) : form.models.length > 0 ? (
            renderCatalogList('Models')
          ) : (
            <div className="integration-connect-hint">
              Click <strong>Load provider models</strong> above to fetch the live model list, or add a model ID manually below.
            </div>
          )}

          <div className="integration-manual-inline">
            <Input
              aria-label="Manual model ID"
              maxLength={200}
              placeholder="Or enter a manual model ID (e.g. ft:gpt-4o:custom)"
              value={manual}
              disabled={busy}
              className="font-mono"
              onChange={(event) => setManual(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addManualModel();
                }
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !manual.trim() || form.models.length >= MAX_MODELS}
              onClick={addManualModel}
            >
              <Plus aria-hidden="true" /> Add manual ID
            </Button>
          </div>
        </div>

        <div className="integration-actions integration-actions-end">
          <Button type="button" variant="ghost" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !form.models.length || !destination}
          >
            Connect provider
          </Button>
        </div>
      </form>
      {feedback}
    </div>
  );

  /* Concept 1: Inline Catalog Picker for an existing connected provider */
  const inlineModelsPanel = editor?.mode === 'models' && (
    <div className="integration-inline-drawer">
      <form className="integration-picker" onSubmit={save}>
        <div className="integration-picker-toolbar">
          <SegmentedControl
            ariaLabel="Model source"
            className="integration-source-seg"
            options={SOURCE_MODES}
            value={sourceMode}
            onChange={(mode) => {
              setSourceMode(mode as SourceMode);
              setNotice('');
            }}
          />
          <div className="integration-picker-meta">
            <Tag tone="default">{form.models.length}/{MAX_MODELS} enabled</Tag>
            {sourceMode === 'catalog' && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={discover}
                  disabled={!canDiscover}
                >
                  <RefreshCw aria-hidden="true" className={cn(discovering && 'animate-spin')} />
                  {discovering ? 'Loading…' : catalog !== null ? 'Refresh catalog' : 'Load from provider'}
                </Button>
                {catalog !== null && catalog.length > 0 && (
                  <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={enableAllCatalog}>
                    Enable all
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        {sourceMode === 'catalog' ? (
          <>
            {(mergedCatalog.length > 0 || catalogSearch) && (
              <SearchField
                aria-label="Filter models"
                placeholder="Filter models…"
                value={catalogSearch}
                disabled={busy}
                onChange={(event) => setCatalogSearch(event.target.value)}
                trailing={catalogSearch ? (
                  <IconButton label="Clear filter" size="sm" onClick={() => setCatalogSearch('')}>
                    <X aria-hidden="true" />
                  </IconButton>
                ) : null}
              />
            )}

            {catalog === null && (
              <div className="integration-catalog-callout">
                <p className="text-small text-muted">
                  Showing your {pluralize(form.models.length, 'enabled model')}. Load the full list from <strong>{editor.connection.name}</strong> to pick without typing IDs.
                </p>
                <Button type="button" variant="primary" size="sm" onClick={discover} disabled={!canDiscover}>
                  <RefreshCw aria-hidden="true" className={cn(discovering && 'animate-spin')} />
                  Load models
                </Button>
              </div>
            )}

            {mergedCatalog.length > 0 ? (
              renderCatalogList('Models')
            ) : catalogSearch ? (
              <div className="integration-catalog-empty">
                <p className="text-small text-muted">No models match “{catalogSearch}”.</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setManual(catalogSearch.trim());
                    setSourceMode('manual');
                    setCatalogSearch('');
                  }}
                >
                  <Plus aria-hidden="true" /> Add “{catalogSearch.trim()}” manually
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="integration-manual-panel">
            <p className="text-small text-muted">
              Add a fine-tuned, preview, or custom model ID not returned by the provider’s catalog.
            </p>
            <div className="integration-manual-row">
              <label className="integration-field min-w-0 flex-1">
                Model ID
                <Input
                  maxLength={200}
                  placeholder="e.g. gpt-4.1 or ft:gpt-4o:team-v1"
                  value={manual}
                  disabled={busy}
                  className="font-mono"
                  onChange={(event) => setManual(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addManualModel();
                    }
                  }}
                />
              </label>
              <Button
                type="button"
                variant="primary"
                disabled={busy || !manual.trim() || form.models.length >= MAX_MODELS}
                onClick={addManualModel}
              >
                <Plus aria-hidden="true" /> Add model
              </Button>
            </div>
            <div className="integration-manual-caps">
              <span className="text-caption text-muted">Capabilities:</span>
              <Checkbox
                checked={manualCaps.vision}
                disabled={busy}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setManualCaps((c) => ({ ...c, vision: event.target.checked }))}
                className="text-small text-ink"
              >
                Images
              </Checkbox>
              <Checkbox
                checked={manualCaps.tools}
                disabled={busy}
                onChange={(event: ChangeEvent<HTMLInputElement>) => setManualCaps((c) => ({ ...c, tools: event.target.checked }))}
                className="text-small text-ink"
              >
                Tools
              </Checkbox>
            </div>
            {form.models.length > 0 && renderCatalogList('Enabled models')}
          </div>
        )}

        <div className="integration-actions integration-actions-end">
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          <Button type="submit" variant="primary" size="sm" disabled={busy}>Save changes</Button>
        </div>
      </form>
      {feedback}
    </div>
  );

  const inlineKeyOrDisconnect = editor && (editor.mode === 'key' || editor.mode === 'disconnect') && (
    <div className="integration-inline-drawer">
      {editor.mode === 'disconnect' ? (
        <div className="integration-picker">
          <h5 tabIndex={-1} ref={editorHeading} className="text-body font-semibold text-ink focus:outline-none">
            Disconnect {editor.connection.name}?
          </h5>
          <p className="text-small text-muted">Existing replies will remain readable.</p>
          <div className="integration-actions">
            <Button variant="danger" size="sm" disabled={busy} onClick={disconnect}>Confirm disconnect</Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <form className="integration-picker" onSubmit={save}>
          <h5 tabIndex={-1} ref={editorHeading} className="text-body font-semibold text-ink focus:outline-none">
            Replace key for {editor.connection.name}
          </h5>
          <label className="integration-field">
            New API key
            <Input
              type="password"
              autoComplete="off"
              spellCheck={false}
              required
              className="font-mono"
              value={form.api_key}
              disabled={busy}
              onChange={(event) => field('api_key', event.target.value)}
            />
          </label>
          <div className="integration-actions">
            <Button type="submit" variant="primary" size="sm" disabled={busy}>Save key</Button>
            {editor.connection.provider === 'custom' && editor.connection.models[0] && (
              <Button type="submit" variant="outline" size="sm" value={editor.connection.models[0].id} disabled={busy}>
                Test and replace key (may incur a charge)
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => reset(null)}>Cancel</Button>
          </div>
        </form>
      )}
      {feedback}
    </div>
  );

  return (
    <>
      <section className="settings-group" aria-labelledby="settings-default-model">
        <h4 id="settings-default-model">Default model</h4>
        <div className="settings-rows integration-surface">
          <SettingsRow
            className="settings-default-model"
            titleId="settings-default-model-label"
            title="Default for new chats"
            description="You can still switch models in a conversation."
          >
            <Select
              aria-labelledby="settings-default-model-label"
              value={models.find((model) => model.is_default)?.id || ''}
              size="lg"
              disabled={busy || !models.length}
              options={models.map((model) => ({
                value: model.id,
                label: model.name + ' · ' + (model.connection_id ? model.provider : 'Included with Aryama'),
              }))}
              onChange={(id) => {
                void act(async () => {
                  await apiRequest(root + '/default', { method: 'PUT', body: { model_id: String(id) } });
                  useChatStore.getState().setSelectedModel(null);
                  usePreferencesStore.getState().applyChatPreferences(userId, { last_model_id: null });
                  await refresh();
                });
              }}
            />
          </SettingsRow>
        </div>
        {!editor && feedback}
      </section>

      <section className="settings-group" aria-labelledby="settings-provider-connections">
        <div className="integration-section-heading">
          <div>
            <h4 id="settings-provider-connections">Provider connections</h4>
            <p>Use your own API keys for models billed directly to your provider account.</p>
          </div>
          {editor?.mode !== 'connect' && (
            <Button
              variant="primary"
              onClick={() => reset('connect')}
              aria-expanded={false}
              disabled={busy}
            >
              <Plus aria-hidden="true" /> Connect provider
            </Button>
          )}
        </div>

        {connectCard}

        {isLoading ? (
          <div aria-label="Loading connections" role="status">
            <Skeleton className="block h-24 w-full rounded-surface" />
          </div>
        ) : isError && !connections.length ? (
          <div className="settings-status px-0" role="alert">
            <p>Could not load connections.</p>
            <Button variant="outline" onClick={() => refetch()}>Retry</Button>
          </div>
        ) : !connections.length && editor?.mode !== 'connect' ? (
          <div className="integration-empty integration-surface">
            <Plug aria-hidden="true" />
            <p>No connected providers yet.</p>
          </div>
        ) : connections.length > 0 && (
          <ul className="settings-rows integration-surface">
            {connections.map((connection) => {
              const isOpen = editor?.connection?.id === connection.id;
              const isModelsOpen = isOpen && editor.mode === 'models';
              return (
                <li key={connection.id} className={cn('integration-connection', isOpen && 'is-open')}>
                  <div
                    className="integration-connection-row"
                    onClick={() => !busy && (isModelsOpen ? reset(null) : reset('models', connection))}
                  >
                    <div className="integration-provider">
                      <span className="settings-avatar font-mono text-caption" aria-hidden="true">
                        {providerShort(connection.provider)}
                      </span>
                      <div>
                        <div className="integration-provider-title">
                          <h5>{connection.name}</h5>
                          <span className="integration-status-dot" aria-hidden="true" />
                        </div>
                        <p className="integration-provider-meta">
                          <span className="font-mono">{connection.base_url}</span>
                          <span aria-hidden="true">·</span>
                          <span>{pluralize(connection.models.length, 'enabled model')}</span>
                          {connection.key_suffix && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono">•••{connection.key_suffix}</span>
                            </>
                          )}
                        </p>
                      </div>
                    </div>

                    <div className="integration-row-actions" onClick={(event) => event.stopPropagation()}>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        aria-expanded={isModelsOpen}
                        onClick={() => (isModelsOpen ? reset(null) : reset('models', connection))}
                      >
                        {isModelsOpen ? 'Done' : 'Models'}
                        {isModelsOpen
                          ? <ChevronDown aria-hidden="true" />
                          : <ChevronRight aria-hidden="true" />}
                      </Button>
                      <IconButton
                        label={`Replace key for ${connection.name}`}
                        size="md"
                        disabled={busy}
                        pressed={isOpen && editor.mode === 'key'}
                        onClick={() => (isOpen && editor.mode === 'key' ? reset(null) : reset('key', connection))}
                      >
                        <KeyRound aria-hidden="true" />
                      </IconButton>
                      <IconButton
                        label={`Disconnect ${connection.name}`}
                        size="md"
                        disabled={busy}
                        pressed={isOpen && editor.mode === 'disconnect'}
                        onClick={() => (isOpen && editor.mode === 'disconnect' ? reset(null) : reset('disconnect', connection))}
                      >
                        <Trash2 aria-hidden="true" />
                      </IconButton>
                    </div>
                  </div>
                  {isOpen && (editor.mode === 'models' ? inlineModelsPanel : inlineKeyOrDisconnect)}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <ExternalConnectionsSection />
    </>
  );
}
