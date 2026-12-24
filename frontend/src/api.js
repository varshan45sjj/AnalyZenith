// =========================================================
// AnalyZenith API client — Django DRF at :8000 (token auth)
// =========================================================
const BASE = 'http://127.0.0.1:8000/api';

const TOKEN_KEY = 'az_token';
const USER_KEY = 'az_user';

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const getStoredUser = () => {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
};

export function storeSession(token, user) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

/** Merge fields into the stored session user (avatar, availability, …) so a
 *  Settings change reflects immediately after reloads too. */
export function patchStoredUser(patch) {
  try {
    const cur = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
    if (!cur) return null;
    const next = { ...cur, ...patch };
    localStorage.setItem(USER_KEY, JSON.stringify(next));
    return next;
  } catch {
    return null;
  }
}

export class ApiError extends Error {
  constructor(message, status, data = null) {
    super(message);
    this.status = status;
    this.data = data; // raw DRF payload for field-level error display
  }
}

async function request(path, { method = 'GET', body, auth = true } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  const token = getToken();
  if (auth && token) headers.Authorization = `Token ${token}`;

  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError('Cannot reach the server at 127.0.0.1:8000', 0);
  }

  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON body */
  }

  if (!res.ok) {
    const detail =
      (data && typeof data.detail === 'string' && data.detail) ||
      (data && typeof data === 'object' && Object.values(data).flat().join(' ')) ||
      `Request failed (${res.status})`;
    throw new ApiError(detail, res.status, data);
  }
  return data;
}

// ---- auth ----------------------------------------------------------------
export const loginRequest = (email, password) =>
  request('/auth/login/', { method: 'POST', body: { email, password }, auth: false });

export const meRequest = () => request('/auth/me/');

export const logoutRequest = () => request('/auth/logout/', { method: 'POST' });

// ---- generic GET (Admin Modules etc.) ------------------------------------
export const getRequest = (path) => request(path);

// ---- writes (Create Project wizard, task assignment) ----------------------
export const postRequest = (path, body) => request(path, { method: 'POST', body });
export const patchRequest = (path, body) => request(path, { method: 'PATCH', body });
export const deleteRequest = (path) => request(path, { method: 'DELETE' });

// ---- file uploads (multipart — must NOT send a JSON Content-Type) ---------
export function uploadRequest(path, formData) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Token ${token}`;

  return fetch(BASE + path, { method: 'POST', headers, body: formData }).then(
    async (res) => {
      let data = null;
      try {
        data = await res.json();
      } catch {
        /* non-JSON body */
      }
      if (!res.ok) {
        const detail =
          (data && typeof data.detail === 'string' && data.detail) ||
          (data && typeof data === 'object' && Object.values(data).flat().join(' ')) ||
          `Upload failed (${res.status})`;
        throw new ApiError(detail, res.status, data);
      }
      return data;
    },
    () => {
      throw new ApiError('Cannot reach the server at 127.0.0.1:8000', 0);
    },
  );
}

const API_ORIGIN = BASE.replace(/\/api$/, '');

/** Normalise a stored file reference: attachments come back absolute,
 *  project documents come back as `/media/…`. */
export const mediaUrl = (url) =>
  (!url ? '' : /^https?:\/\//i.test(url) ? url : `${API_ORIGIN}${url}`);

/** WebSocket endpoint for real-time live sync (item 7) — same origin as
 *  the REST API, authenticated with the DRF token as a query param. */
export function liveUpdatesUrl(token = getToken()) {
  const origin = API_ORIGIN.replace(/^http/, 'ws'); // http→ws, https→wss
  return `${origin}/ws/live-updates/?token=${encodeURIComponent(token || '')}`;
}

// ---- multi-project scope (Project Switcher) ------------------------------
export const myProjectsRequest = () => request('/my-projects/');
