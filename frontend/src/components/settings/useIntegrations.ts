import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest } from '../../lib/api';
import { useModels } from '../../hooks/useModels';
import { useAuthStore } from '../../store/useAuthStore';
import { useChatStore } from '../../store/useChatStore';
import type { ModelSpec } from '../../types/api';

import { usePreferencesStore } from '../../store/usePreferencesStore';
import {
  MAX_MODELS, defaultCapabilities, buildEnabledModel, loadCatalog, backfillModel, catalogRows,
  type EnabledModel, type CatalogEntry, type ModelMetaOverride, type CapabilityDefaults
} from './providerCatalog';

const root = '/api/integrations';

type ProviderTuple = readonly [id: string, label: string, defaultHost: string, shortCode: string];

export const providers: ProviderTuple[] = [
  ['gemini', 'Google Gemini', 'generativelanguage.googleapis.com', 'GM'],
  ['openai', 'OpenAI', 'api.openai.com', 'OA'],
  ['anthropic', 'Anthropic', 'api.anthropic.com', 'AN'],
  ['custom', 'OpenAI-compatible (custom URL)', '', 'URL'],
];

export const SOURCE_MODES = [
  { value: 'catalog', label: 'Provider catalog' },
  { value: 'manual', label: 'Manual model ID' },
];

export type SourceMode = 'catalog' | 'manual';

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

const emptyForm: IntegrationForm = { name: '', provider: 'gemini', base_url: '', api_key: '', models: [] };

export const providerShort = (providerId: string): string =>
  providers.find(([id]) => id === providerId)?.[3] || 'AI';

export function useIntegrations() {
  const userId = useAuthStore((state) => state.user?.id);
  const queryClient = useQueryClient();
  const { data: connections = [], isLoading, isError, refetch } = useQuery<IntegrationConnection[]>({
    queryKey: ['integrations', userId],
    queryFn: () => apiRequest(root),
  });
  const { data: models = [] } = useModels() as { data: ModelSpec[] | undefined };

  const [editor, setEditor] = useState<EditorState>(null);
  const [form, setForm] = useState<IntegrationForm>(emptyForm);
  const [catalog, setCatalog] = useState<Map<string, CatalogEntry> | null>(null);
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

  const field = (name: 'api_key' | 'name', value: string) => {
    if (name === 'api_key') setCatalog(null);
    setForm((current) => ({ ...current, [name]: value }));
  };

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

  const chooseDefault = (id: string) => act(async () => {
    await apiRequest(root + '/default', { method: 'PUT', body: { model_id: id } });
    useChatStore.getState().setSelectedModel(null);
    usePreferencesStore.getState().applyChatPreferences(userId, { last_model_id: null });
    await refresh();
  });

  const chooseProvider = (provider: string) => {
    setForm({ ...emptyForm, provider });
    setCatalog(null);
    setCatalogSearch('');
    setManual('');
    setManualCaps(defaultCapabilities(provider));
    setNotice('');
    setError('');
  };

  const changeEndpoint = (base_url: string) => {
    setForm(current => ({ ...current, base_url, api_key: '', models: [] }));
    setCatalog(null);
    setNotice('');
  };

  const changeMode = (mode: SourceMode) => {
    setSourceMode(mode);
    setNotice('');
  };

  const addFilterAsManualId = () => {
    setManual(catalogSearch.trim());
    changeMode('manual');
    setCatalogSearch('');
  };

  const toggleModel = (id: string, caps?: ModelMetaOverride) => {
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
      const discovered = catalog?.get(id);
      const mergedMeta: ModelMetaOverride = { ...discovered, ...caps };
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
    if (!catalog?.size) return;
    setForm((current) => {
      const fallback = defaultCapabilities(current.provider);
      const next = [...current.models];
      for (const entry of catalog.values()) {
        if (next.length >= MAX_MODELS) break;
        if (!next.some((model) => model.id === entry.id)) {
          next.push(buildEnabledModel(entry.id, entry, fallback));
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

  const setMeta = (id: string, meta: { name?: string; context_window?: number }) =>
    setForm((current) => ({
      ...current,
      models: current.models.map((model) => {
        if (model.id !== id) return model;
        const next = { ...model };
        if ('name' in meta) {
          const name = (meta.name ?? '').trim();
          if (name && name !== id) next.name = name; else delete next.name;
        }
        if ('context_window' in meta) {
          const ctx = meta.context_window;
          if (typeof ctx === 'number' && Number.isFinite(ctx) && ctx >= 1024 && ctx <= 10_000_000) {
            next.context_window = Math.round(ctx);
          } else delete next.context_window;
        }
        return next;
      }),
    }));

  const addManualModel = () => {
    const trimmed = manual.trim();
    if (!trimmed) return;
    if (form.models.some((model) => model.id === trimmed)) {
      setNotice(`${trimmed} is already enabled.`);
      return;
    }
    toggleModel(trimmed, catalog?.has(trimmed) ? undefined : manualCaps);
    setManual('');
    setNotice('');
  };

  const discover = () => act(async () => {
    if (!editor) return;
    setDiscovering(true);
    try {
      const { provider, base_url, api_key } = form;
      const discovered = editor.mode === 'connect'
        ? await loadCatalog(root + '/discover', { provider, base_url, api_key })
        : await loadCatalog(root + '/' + editor.connection.id + '/models');
      setCatalog(discovered);
      if (discovered.size) {
        setForm(current => ({
          ...current,
          models: current.models.map(model => backfillModel(model, discovered.get(model.id)))
        }));
      } else {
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

  const mergedCatalog = useMemo(
    () => catalogRows(form.models, catalog, catalogSearch),
    [form.models, catalog, catalogSearch]
  );

  const canDiscover = !busy && (editor?.mode !== 'connect' || (Boolean(form.api_key) && Boolean(destination)));

  return {
    connections, isLoading, isError, refetch, models, chooseDefault,
    editor, editorHeading, form, reset, field, chooseProvider, changeEndpoint,
    busy, error, notice, save, disconnect, destination,
    discovery: { count: catalog?.size ?? null, discover, discovering, canDiscover },
    selection: {
      sourceMode, changeMode, catalogSearch, setCatalogSearch, addFilterAsManualId, enableAllCatalog,
      manual, setManual, manualCaps, setManualCaps, addManualModel,
      catalogProps: {
        items: mergedCatalog, atLimit: form.models.length >= MAX_MODELS, busy, toggleModel, setCapability, setMeta
      }
    }
  };
}
