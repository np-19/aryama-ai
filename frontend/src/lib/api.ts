import type { User } from '../types/api';
import { isAbortError } from './errors';

const RAW_BASE = (() => {
  const envUrl = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/+$/, '');
  if (!envUrl) return '';
  // If envUrl is explicitly set to localhost:8000 but the browser is accessing from a non-localhost host (like mobile on LAN),
  // fallback to relative path so Vite dev proxy forwards the request
  if (typeof window !== 'undefined') {
    const isLocal = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (!isLocal && (envUrl.includes('localhost') || envUrl.includes('127.0.0.1'))) {
      return '';
    }
  }
  return envUrl;
})();

const TOKEN_KEY = 'bench.accessToken';
const LEGACY_TOKEN_KEY = 'accessToken';
const USER_KEY = 'bench.user';
export const GUEST_SESSION_KEY = 'bench.guestSessionId';

const storage = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage can be unavailable in private contexts */
    }
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
};

export const apiUrl = (path = ''): string => {
  if (!path) return RAW_BASE;
  if (/^(https?:|blob:|data:)/i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${RAW_BASE}${normalized}`;
};

export const assetUrl = (path = ''): string => apiUrl(path);

export const getToken = (): string | null =>
  storage.get(TOKEN_KEY) || storage.get(LEGACY_TOKEN_KEY) || null;

let authGeneration = 0;
let pendingRefresh: { controller: AbortController; promise: Promise<string> } | null = null;

const writeToken = (token: string | null | undefined): void => {
  if (token) {
    storage.set(TOKEN_KEY, token);
    storage.remove(LEGACY_TOKEN_KEY);
  } else {
    storage.remove(TOKEN_KEY);
    storage.remove(LEGACY_TOKEN_KEY);
  }
};

export const setToken = (token: string | null | undefined): void => {
  if (!token || token !== getToken()) {
    authGeneration += 1;
    const previousRefresh = pendingRefresh;
    pendingRefresh = null;
    previousRefresh?.controller.abort();
  }
  writeToken(token);
};

export const clearToken = (): void => setToken(null);

export const getStoredUser = (): User | null => {
  const raw = storage.get(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
};

export const setStoredUser = (user: User | null | undefined): void => {
  if (user) storage.set(USER_KEY, JSON.stringify(user));
  else storage.remove(USER_KEY);
};

export const getGuestSessionId = (): string | null => storage.get(GUEST_SESSION_KEY);

export const setGuestSessionId = (id: string | null | undefined): void => {
  if (id) storage.set(GUEST_SESSION_KEY, id);
  else storage.remove(GUEST_SESSION_KEY);
};

export const clearGuestSessionId = (): void => storage.remove(GUEST_SESSION_KEY);

export interface ApiErrorMeta {
  requestId?: string | null;
  code?: string | null;
  retryable?: boolean;
}

export class ApiError extends Error {
  status: number;
  payload: unknown;
  requestId: string | null;
  code: string | null;
  retryable: boolean;

  constructor(message: string, status: number, payload: unknown, meta?: ApiErrorMeta) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
    this.requestId = meta?.requestId ?? null;
    this.code = meta?.code ?? null;
    this.retryable =
      meta?.retryable ?? (status === 0 || status === 408 || status === 409 || status === 429 || status >= 500);
  }
}

interface ErrorPayload {
  detail?: string | Array<{ msg?: string; message?: string; [key: string]: unknown }>;
  error?: string;
  message?: string;
  request_id?: string;
}

const requestIdFromPayload = (payload: unknown): string | null => {
  if (!payload || typeof payload !== 'object') return null;
  const rid = (payload as ErrorPayload).request_id;
  return typeof rid === 'string' && rid ? rid : null;
};

const messageFromPayload = (payload: unknown, fallback: string): string => {
  if (!payload) return fallback;
  if (typeof payload === 'string') return payload;
  const obj = payload as ErrorPayload;
  if (Array.isArray(obj.detail)) {
    return obj.detail
      .map((entry) => entry?.msg || entry?.message || JSON.stringify(entry))
      .join('; ');
  }
  if (typeof obj.detail === 'string') return obj.detail;
  if (typeof obj.error === 'string') return obj.error;
  if (typeof obj.message === 'string') return obj.message;
  return fallback;
};

const parseBody = async (response: Response): Promise<unknown> => {
  const text = await response.text().catch(() => '');
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

interface RefreshBody {
  access_token?: string;
  accessToken?: string;
  user?: User;
}

export const refreshAccessToken = async (): Promise<string> => {
  if (pendingRefresh) {
    return pendingRefresh.promise;
  }

  const generation = authGeneration;
  const controller = new AbortController();
  const promise = (async () => {
    const response = await fetch(apiUrl('/api/auth/refresh'), {
      method: 'POST',
      headers: { Accept: 'application/json' },
      credentials: 'include',
      signal: controller.signal
    });

    if (!response.ok) throw new Error('Refresh failed');

    const data = (await parseBody(response)) as RefreshBody | null;
    if (generation !== authGeneration) throw new Error('Session changed during refresh');
    const newToken = data?.access_token || data?.accessToken;
    if (!newToken) throw new Error('No access token in refresh response');
    writeToken(newToken);
    if (data?.user) {
      setStoredUser(data.user);
    }
    window.dispatchEvent(
      new CustomEvent('bench:token_refreshed', {
        detail: { token: newToken, user: data?.user }
      })
    );
    return newToken;
  })().finally(() => {
    if (pendingRefresh?.controller === controller) pendingRefresh = null;
  });

  pendingRefresh = { controller, promise };
  return promise;
};

export const captureRequestAuth = () => ({ token: getToken(), generation: authGeneration });
type RequestAuth = ReturnType<typeof captureRequestAuth>;

export const refreshRequestAuth = async ({ token, generation }: RequestAuth): Promise<boolean> => {
  if (generation !== authGeneration) return false;
  const currentToken = getToken();
  if (currentToken && currentToken !== token) return true;
  return Boolean(await refreshAccessToken().catch(() => null));
};

export const isCurrentRequestAuth = ({ generation }: RequestAuth): boolean => generation === authGeneration;

export const expireRequestAuth = ({ token, generation }: RequestAuth): void => {
  if (token && token === getToken() && generation === authGeneration) {
    clearToken();
    window.dispatchEvent(new CustomEvent('bench:unauthorized'));
  }
};

export interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  keepalive?: boolean;
  rawResponse?: boolean;
  handleUnauthorized?: boolean;
  _isRetry?: boolean;
}

export const apiRequest = async <T = any>(path: string, options: ApiRequestOptions = {}): Promise<T> => {
  const {
    method = 'GET',
    body,
    headers = {},
    signal,
    keepalive = false,
    rawResponse = false,
    handleUnauthorized = true,
    _isRetry = false
  } = options;

  const auth = captureRequestAuth();
  const { token } = auth;
  const finalHeaders: Record<string, string> = { Accept: 'application/json', ...headers };
  if (token) finalHeaders.Authorization = `Bearer ${token}`;

  let finalBody: BodyInit | undefined;
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && body !== null && !isFormData && typeof body !== 'string') {
    finalBody = JSON.stringify(body);
  } else if (body !== undefined && body !== null) {
    finalBody = body as BodyInit;
  }
  if (finalBody !== undefined && finalBody !== null && !isFormData && !finalHeaders['Content-Type']) {
    finalHeaders['Content-Type'] = 'application/json';
  }

  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      method,
      body: finalBody,
      headers: finalHeaders,
      credentials: 'include',
      signal,
      keepalive
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    const netError = new ApiError(
      'Unable to reach the server. Check your connection and try again.',
      0,
      null,
      { code: 'network_error', retryable: true }
    );
    console.error('[api] network error:', { method, path, error });
    throw netError;
  }

  if (response.status === 401) {
    const isAuthRoute =
      path.startsWith('/api/auth/login') ||
      path.startsWith('/api/auth/register') ||
      path.startsWith('/api/auth/refresh');

    if (!_isRetry && handleUnauthorized && !isAuthRoute) {
      signal?.throwIfAborted();
      const refreshed = await refreshRequestAuth(auth);
      signal?.throwIfAborted();
      if (refreshed && isCurrentRequestAuth(auth)) {
        return apiRequest<T>(path, { ...options, _isRetry: true });
      }
    }

    if (handleUnauthorized) expireRequestAuth(auth);
  }

  if (!response.ok) {
    const payload = await parseBody(response);
    const requestId = response.headers.get('X-Request-ID') || requestIdFromPayload(payload);
    const apiError = new ApiError(
      messageFromPayload(payload, `Request failed (${response.status})`),
      response.status,
      payload,
      { requestId }
    );
    if (response.status >= 500) {
      console.error('[api] server error:', { method, path, status: response.status, requestId, message: apiError.message });
    } else if (response.status === 429) {
      console.warn('[api] rate limited:', { method, path, requestId, message: apiError.message });
    }
    throw apiError;
  }

  return (rawResponse ? response : await parseBody(response)) as T;
};

export interface UploadProgressEvent {
  loaded: number;
  total: number;
  percent: number;
}

export interface UploadOptions {
  onProgress?: (event: UploadProgressEvent) => void;
  handleUnauthorized?: boolean;
  _isRetry?: boolean;
}

export const uploadWithProgress = async <T = any>(
  path: string,
  formData: FormData,
  options: UploadOptions = {}
): Promise<T> => {
  const { onProgress, handleUnauthorized = true, _isRetry = false } = options;
  const auth = captureRequestAuth();
  const { token } = auth;

  const attemptUpload = (): Promise<{ status: number; payload: unknown; requestId: string | null }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiUrl(path));
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      xhr.upload.onprogress = (event) => {
        if (!onProgress) return;
        const percent =
          event.lengthComputable && event.total > 0
            ? Math.floor((event.loaded / event.total) * 100)
            : 0;
        onProgress({ loaded: event.loaded, total: event.total, percent });
      };
      xhr.upload.onload = (event) => {
        onProgress?.({ loaded: event.loaded, total: event.total, percent: 100 });
      };

      xhr.onload = () => {
        let payload: unknown = null;
        try {
          payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          payload = xhr.responseText || null;
        }
        const requestId = xhr.getResponseHeader('X-Request-ID') || requestIdFromPayload(payload);
        resolve({ status: xhr.status, payload, requestId });
      };

      xhr.onerror = () => {
        const netErr = new ApiError('The upload connection was interrupted. Check your sources before retrying.', 0, null, {
          code: 'network_error',
          retryable: true
        });
        console.error('[upload] network error:', { path });
        reject(netErr);
      };

      xhr.send(formData);
    });

  const { status, payload, requestId } = await attemptUpload();

  if (status === 401 && handleUnauthorized) {
    if (!_isRetry) {
      const refreshed = await refreshRequestAuth(auth);
      if (refreshed && isCurrentRequestAuth(auth)) {
        return uploadWithProgress<T>(path, formData, { ...options, _isRetry: true });
      }
    }
    expireRequestAuth(auth);
  }

  if (status < 200 || status >= 300) {
    const fallback = status === 413
      ? 'The upload exceeds the server’s size limit. Try a smaller file.'
      : status >= 500
        ? 'The server could not finish the upload. Check your sources before retrying.'
        : `Upload failed (HTTP ${status}).`;
    const detail = messageFromPayload(typeof payload === 'object' ? payload : null, fallback);
    const uploadError = new ApiError(
      detail === 'Internal Server Error' ? fallback : detail,
      status,
      payload,
      { requestId }
    );
    if (status >= 500) {
      console.error('[upload] server error:', { path, status, requestId, message: uploadError.message });
    }
    throw uploadError;
  }

  return payload as T;
};
