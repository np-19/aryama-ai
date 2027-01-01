import { apiRequest } from '../../lib/api';

export const MAX_MODELS = 50;

export interface EnabledModel {
  id: string;
  name?: string;
  context_window?: number;
  vision: boolean;
  tools: boolean;
  thinking?: boolean;
  description?: string;
}

export type ModelMetaOverride = Partial<Omit<EnabledModel, 'id'>>;
type RawCatalogEntry = string | Partial<EnabledModel>;
export type CatalogEntry = ModelMetaOverride & { id: string };
export type CatalogDisplayItem = EnabledModel & { enabled: boolean };
export type CapabilityDefaults = Pick<EnabledModel, 'vision' | 'tools' | 'thinking'>;

export const defaultCapabilities = (providerId: string): CapabilityDefaults => ({
  vision: providerId === 'anthropic' || providerId === 'gemini',
  tools: providerId === 'anthropic' || providerId === 'gemini' || providerId === 'openai',
});

const normalizeCatalogEntry = (entry: RawCatalogEntry): CatalogEntry | null => {
  if (typeof entry === 'string') return { id: entry };
  if (!entry || typeof entry !== 'object' || !entry.id) return null;
  return {
    id: entry.id,
    name: entry.name || undefined,
    context_window: typeof entry.context_window === 'number' && Number.isFinite(entry.context_window) ? entry.context_window : undefined,
    vision: typeof entry.vision === 'boolean' ? entry.vision : undefined,
    tools: typeof entry.tools === 'boolean' ? entry.tools : undefined,
    thinking: typeof entry.thinking === 'boolean' ? entry.thinking : undefined,
    description: entry.description || undefined,
  };
};

export const buildEnabledModel = (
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


export async function loadCatalog(path: string, credentials?: { provider: string; base_url: string; api_key: string }) {
  const response = await apiRequest<{ models?: RawCatalogEntry[] }>(
    path, credentials ? { method: 'POST', body: credentials } : undefined
  );
  const entries = new Map<string, CatalogEntry>();
  if (Array.isArray(response?.models)) {
    for (const raw of response.models) {
      const entry = normalizeCatalogEntry(raw);
      if (entry) entries.set(entry.id, entry);
    }
  }
  return entries;
}

export function backfillModel(model: EnabledModel, meta?: CatalogEntry): EnabledModel {
  if (!meta) return model;
  const next: EnabledModel = { ...model };
  if (meta.name && meta.name !== model.id) next.name = meta.name;
  if (typeof meta.context_window === 'number' && Number.isFinite(meta.context_window) && meta.context_window >= 1024) {
    next.context_window = Math.round(meta.context_window);
  }
  if (typeof meta.vision === 'boolean') next.vision = meta.vision;
  if (typeof meta.tools === 'boolean') next.tools = meta.tools;
  if (typeof meta.thinking === 'boolean') next.thinking = meta.thinking;
  if (meta.description) next.description = meta.description;
  return next;
}

export function catalogRows(enabled: EnabledModel[], entries: Map<string, CatalogEntry> | null, filter: string) {
  const rows = new Map<string, CatalogDisplayItem>();
  for (const model of enabled) rows.set(model.id, { ...model, enabled: true });
  for (const entry of entries?.values() ?? []) {
    if (rows.has(entry.id)) continue;
    rows.set(entry.id, {
      ...entry, vision: entry.vision ?? false, tools: entry.tools ?? false, enabled: false
    });
  }
  const query = filter.trim().toLowerCase();
  return [...rows.values()].filter(item =>
    !query || item.id.toLowerCase().includes(query) || item.name?.toLowerCase().includes(query)
  );
}
