import type { ModelSpec } from '../types/api';

export type DateInput = string | number | Date | null | undefined;
export type SessionGroupLabel = 'Today' | 'Yesterday' | 'Previous 7 days' | 'Older';

export const formatTime = (value: DateInput): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

export const formatDateShort = (value: DateInput): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

export const formatDateTime = (value: DateInput): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
};

export const formatRelative = (value: DateInput): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';

  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.round(seconds / 86400)}d ago`;
  return formatDateShort(value);
};

// Short age for tight rows (sidebar chat list): now, 5m, 2h, 3d, then "18 Nov".
export const formatAge = (value: DateInput): string => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d`;
  return formatDateShort(value);
};

export const getSessionGroup = (value: DateInput): SessionGroupLabel => {
  if (!value) return 'Older';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Older';

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  const startOfWeek = new Date(startOfToday);
  startOfWeek.setDate(startOfWeek.getDate() - 7);

  if (date >= startOfToday) return 'Today';
  if (date >= startOfYesterday) return 'Yesterday';
  if (date >= startOfWeek) return 'Previous 7 days';
  return 'Older';
};

export const groupSessions = <T extends { updated_at?: string | null; created_at?: string | null }>(
  sessions: T[] = []
): Array<{ label: SessionGroupLabel; sessions: T[] }> => {
  const order: SessionGroupLabel[] = ['Today', 'Yesterday', 'Previous 7 days', 'Older'];
  const groups = new Map<SessionGroupLabel, T[]>(order.map((label) => [label, []]));

  for (const session of sessions) {
    const label = getSessionGroup(session.updated_at || session.created_at);
    groups.get(label)!.push(session);
  }

  return order
    .filter((label) => groups.get(label)!.length > 0)
    .map((label) => ({ label, sessions: groups.get(label)! }));
};

export const formatDuration = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.round(ms / 1000)}s`;
};

export const formatBytes = (bytes: number | null | undefined): string => {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

export const formatTokens = (count: number | string | null | undefined): string => {
  const num = Number(count);
  if (!Number.isFinite(num) || num < 0) return '0';
  if (num < 1000) return `${Math.round(num)}`;
  if (num < 10000) return `${(num / 1000).toFixed(1)}k`;
  if (num < 1000000) return `${Math.round(num / 1000)}k`;
  return `${(num / 1000000).toFixed(2)}M`;
};

export const pluralize = (
  count: number,
  singular: string,
  plural = `${singular}s`
): string => `${count} ${count === 1 ? singular : plural}`;

export const safeJson = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

export const initialsFor = (
  nameOrEmail: string | null | undefined,
  fallbackEmail?: string | null
): string => {
  const clean = typeof nameOrEmail === 'string' ? nameOrEmail.trim() : '';
  if (clean && !clean.includes('@')) {
    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return clean.slice(0, 2).toUpperCase();
  }
  const email = (clean || fallbackEmail || '').trim();
  if (!email) return 'U';
  return email.charAt(0).toUpperCase();
};

export const formatModelLabel = (modelId: string | null | undefined, modelName?: string | null): string => {
  if (modelName?.trim()) return modelName.trim();
  if (!modelId) return '';
  const clean = String(modelId)
    .replace(/^connected:[^:]+:/i, '')
    .replace(/^(nvidia|google|openai|anthropic)\//i, '')
    .replace(/-(a12b|a55b)$/i, '')
    .replace(/-/g, ' ');
  if (/gemini.*flash.*lite/i.test(clean)) return 'GEMINI 3.5 FLASH LITE';
  if (/gemini.*flash/i.test(clean)) return 'GEMINI FLASH';
  if (/nemotron.*3.*ultra/i.test(clean)) return 'NEMOTRON 3 ULTRA 550B';
  if (/nemotron.*super.*vl/i.test(clean)) return 'NEMOTRON 3.5 SUPER VL 120B';
  if (/nemotron/i.test(clean)) return 'NEMOTRON';
  return clean.toUpperCase();
};

export const modelDisplayName = (
  modelId: string | null | undefined,
  models?: ReadonlyArray<Pick<ModelSpec, 'id' | 'model_name' | 'name'>> | null
): string => {
  const match = modelId
    ? models?.find((model) => model.id === modelId || model.model_name === modelId)
    : undefined;
  return formatModelLabel(modelId, match?.name);
};
