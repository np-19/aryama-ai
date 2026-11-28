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
  get(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* storage can be unavailable in private contexts */
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* ignore */
    }
  }
};

export const API_BASE = RAW_BASE;

export const apiUrl = (path = '') => {
  if (!path) return RAW_BASE;
  if (/^(https?:|blob:|data:)/i.test(path)) return path;
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${RAW_BASE}${normalized}`;
};

export const assetUrl = (path) => apiUrl(path);

export const getToken = () => storage.get(TOKEN_KEY) || storage.get(LEGACY_TOKEN_KEY) || null;

export const setToken = (token) => {
  if (token) {
    storage.set(TOKEN_KEY, token);
    storage.remove(LEGACY_TOKEN_KEY);
  } else {
    storage.remove(TOKEN_KEY);
    storage.remove(LEGACY_TOKEN_KEY);
  }
};

export const clearToken = () => setToken(null);

export const getStoredUser = () => {
  const raw = storage.get(USER_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

export const setStoredUser = (user) => {
  if (user) storage.set(USER_KEY, JSON.stringify(user));
  else storage.remove(USER_KEY);
};

export const getGuestSessionId = () => storage.get(GUEST_SESSION_KEY);

export const setGuestSessionId = (id) => {
  if (id) storage.set(GUEST_SESSION_KEY, id);
  else storage.remove(GUEST_SESSION_KEY);
};

export const clearGuestSessionId = () => storage.remove(GUEST_SESSION_KEY);

export class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

const messageFromPayload = (payload, fallback) => {
  if (!payload) return fallback;
  if (typeof payload === 'string') return payload;
  if (Array.isArray(payload.detail)) {
    return payload.detail
      .map((entry) => entry?.msg || entry?.message || JSON.stringify(entry))
      .join('; ');
  }
  if (typeof payload.detail === 'string') return payload.detail;
  if (typeof payload.error === 'string') return payload.error;
  if (typeof payload.message === 'string') return payload.message;
  return fallback;
};

const parseBody = async (response) => {
  const text = await response.text().catch(() => '');
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
};

let refreshPromise = null;

export const refreshAccessToken = async () => {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    try {
      const response = await fetch(apiUrl('/api/auth/refresh'), {
        method: 'POST',
        headers: { Accept: 'application/json' },
        credentials: 'include'
      });

      if (!response.ok) {
        throw new Error('Refresh failed');
      }

      const data = await parseBody(response);
      const newToken = data?.access_token || data?.accessToken;
      if (newToken) {
        setToken(newToken);
        if (data?.user) {
          setStoredUser(data.user);
        }
        window.dispatchEvent(
          new CustomEvent('bench:token_refreshed', {
            detail: { token: newToken, user: data?.user }
          })
        );
        return newToken;
      }
      throw new Error('No access token in refresh response');
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
};

export const apiRequest = async (path, options = {}) => {
  const {
    method = 'GET',
    body,
    headers = {},
    signal,
    handleUnauthorized = true,
    _isRetry = false
  } = options;

  const token = getToken();
  const finalHeaders = { Accept: 'application/json', ...headers };
  if (token) finalHeaders.Authorization = `Bearer ${token}`;

  let finalBody = body;
  const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
  if (body !== undefined && body !== null && !isFormData && typeof body !== 'string') {
    finalBody = JSON.stringify(body);
  }
  if (finalBody !== undefined && finalBody !== null && !isFormData && !finalHeaders['Content-Type']) {
    finalHeaders['Content-Type'] = 'application/json';
  }

  const response = await fetch(apiUrl(path), {
    method,
    body: finalBody,
    headers: finalHeaders,
    credentials: 'include',
    signal
  });

  if (response.status === 401) {
    const isAuthRoute =
      path.startsWith('/api/auth/login') ||
      path.startsWith('/api/auth/register') ||
      path.startsWith('/api/auth/refresh');

    if (!_isRetry && handleUnauthorized && !isAuthRoute) {
      try {
        const refreshedToken = await refreshAccessToken();
        if (refreshedToken) {
          return await apiRequest(path, {
            ...options,
            _isRetry: true
          });
        }
      } catch {
        /* Refresh failed, proceed to unauthorized handling */
      }
    }

    if (token && handleUnauthorized) {
      clearToken();
      window.dispatchEvent(new CustomEvent('bench:unauthorized'));
    }
  }

  if (!response.ok) {
    const payload = await parseBody(response);
    throw new ApiError(
      messageFromPayload(payload, `Request failed (${response.status})`),
      response.status,
      payload
    );
  }

  return parseBody(response);
};

export const uploadWithProgress = async (path, formData, options = {}) => {
  const { onProgress, handleUnauthorized = true, _isRetry = false } = options;
  const token = getToken();

  const attemptUpload = () =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', apiUrl(path));
      xhr.withCredentials = true;
      xhr.setRequestHeader('Accept', 'application/json');
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);

      xhr.upload.onprogress = (event) => {
        if (!onProgress) return;
        const percent = event.lengthComputable && event.total > 0
          ? Math.round((event.loaded / event.total) * 100)
          : 0;
        onProgress({ loaded: event.loaded, total: event.total, percent });
      };

      xhr.onload = () => {
        let payload = null;
        try {
          payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
        } catch {
          payload = xhr.responseText || null;
        }
        resolve({ status: xhr.status, payload });
      };

      xhr.onerror = () => {
        reject(new ApiError('Network error during file upload.', 0, null));
      };

      xhr.send(formData);
    });

  const { status, payload } = await attemptUpload();

  if (status === 401 && !_isRetry && handleUnauthorized) {
    try {
      const refreshedToken = await refreshAccessToken();
      if (refreshedToken) {
        return await uploadWithProgress(path, formData, { ...options, _isRetry: true });
      }
    } catch {
      /* Refresh failed */
    }
    if (token) {
      clearToken();
      window.dispatchEvent(new CustomEvent('bench:unauthorized'));
    }
  }

  if (status < 200 || status >= 300) {
    throw new ApiError(
      messageFromPayload(payload, `Upload failed (${status})`),
      status,
      payload
    );
  }

  return payload;
};

export const apiFetch = apiRequest;
