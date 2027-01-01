(() => {
  'use strict';

  const CSRF_HEADERS = { 'X-MWL-Admin': '1' };
  const AUTH_NO_REFRESH_PATHS = new Set([
    '/api/v1/auth/login',
    '/api/v1/auth/refresh',
    '/api/v1/auth/logout',
  ]);

  let refreshPromise = null;
  let refreshEpoch = 0;
  let authExpiredHandler = null;

  class ApiError extends Error {
    constructor(message, status, code, details) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code || null;
      this.details = details || null;
    }
  }

  function setAuthExpiredHandler(fn) {
    authExpiredHandler = typeof fn === 'function' ? fn : null;
  }

  async function runSingleFlightRefresh() {
    if (refreshPromise) return refreshPromise;

    refreshPromise = (async () => {
      try {
        const res = await fetch('/api/v1/auth/refresh', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            ...CSRF_HEADERS,
          },
          body: '{}',
        });
        if (!res.ok) return false;
        refreshEpoch += 1;
        return true;
      } catch {
        return false;
      } finally {
        refreshPromise = null;
      }
    })();

    return refreshPromise;
  }

  async function parseResponseBody(res) {
    if (res.status === 204) return null;
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      try {
        return await res.json();
      } catch {
        return null;
      }
    }
    return null;
  }

  async function request(url, options = {}) {
    const {
      method = 'GET',
      body,
      headers = {},
      allowRefresh = true,
      silentAuth = false,
      signal,
    } = options;

    const reqEpoch = refreshEpoch;
    const isJsonBody = body !== undefined && !(body instanceof Blob) && !(body instanceof ArrayBuffer) && !(body instanceof FormData);

    const finalHeaders = {
      ...CSRF_HEADERS,
      ...(isJsonBody ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    };

    const res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: finalHeaders,
      body: isJsonBody ? JSON.stringify(body) : body,
      signal,
    });

    if (res.status === 401 && allowRefresh && !AUTH_NO_REFRESH_PATHS.has(url)) {
      const refreshed = refreshEpoch > reqEpoch ? true : await runSingleFlightRefresh();
      if (refreshed) {
        return request(url, { ...options, allowRefresh: false });
      }
      if (!silentAuth && authExpiredHandler) {
        authExpiredHandler();
      }
      const data = await parseResponseBody(res);
      throw new ApiError(data?.error?.message || 'Session expired', 401, data?.error?.code || 'UNAUTHORIZED');
    }

    const data = await parseResponseBody(res);
    if (!res.ok) {
      throw new ApiError(
        data?.error?.message || `Request failed (${res.status})`,
        res.status,
        data?.error?.code,
        data?.error?.details
      );
    }
    return data;
  }

  function buildQuery(params) {
    const qs = new URLSearchParams();
    if (!params) return '';
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    const str = qs.toString();
    return str ? `?${str}` : '';
  }

  function sendUploadXhr({ file, rootId, onProgress, allowRefresh = true }) {
    return new Promise((resolve, reject) => {
      const reqEpoch = refreshEpoch;
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/v1/admin/upload-track', true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('X-MWL-Admin', '1');
      xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
      if (rootId) xhr.setRequestHeader('X-Root-Id', rootId);
      xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');

      xhr.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable && typeof onProgress === 'function') {
          onProgress(Math.round((event.loaded / event.total) * 100), event.loaded, event.total);
        }
      });

      xhr.addEventListener('load', async () => {
        let data = null;
        try {
          if (xhr.responseText) data = JSON.parse(xhr.responseText);
        } catch {
          data = null;
        }

        if (xhr.status === 401 && allowRefresh) {
          const refreshed = refreshEpoch > reqEpoch ? true : await runSingleFlightRefresh();
          if (refreshed) {
            try {
              const retried = await sendUploadXhr({ file, rootId, onProgress, allowRefresh: false });
              resolve(retried);
            } catch (err) {
              reject(err);
            }
            return;
          }
          if (authExpiredHandler) authExpiredHandler();
        }

        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(data);
        } else {
          reject(new ApiError(data?.error?.message || `Upload failed (${xhr.status})`, xhr.status, data?.error?.code));
        }
      });

      xhr.addEventListener('error', () => {
        reject(new ApiError('Network error during upload', 0, 'NETWORK_ERROR'));
      });
      xhr.addEventListener('abort', () => {
        reject(new ApiError('Upload cancelled', 0, 'ABORTED'));
      });

      xhr.send(file);
    });
  }

  function asList(data, keys = ['items']) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    for (const key of keys) {
      if (Array.isArray(data[key])) return data[key];
    }
    return [];
  }

  const api = {
    // Auth
    me: (opts = {}) => request('/api/v1/auth/me', opts),
    login: (payload) => request('/api/v1/auth/login', { method: 'POST', body: payload, allowRefresh: false, silentAuth: true }),
    logout: () => request('/api/v1/auth/logout', { method: 'POST', body: {}, allowRefresh: false, silentAuth: true }),
    refresh: runSingleFlightRefresh,

    // Health
    live: () => request('/health/live', { allowRefresh: false, silentAuth: true }),

    // Overview & Analytics
    overview: () => request('/api/v1/admin/overview'),
    analytics: (days = 30) => request(`/api/v1/admin/analytics${buildQuery({ days })}`),

    // Scanner
    listScans: async () => asList(await request('/api/v1/admin/scan'), ['items', 'jobs']),
    startScan: (payload) => request('/api/v1/admin/scan', { method: 'POST', body: payload }),
    cancelScan: (jobId) => request(`/api/v1/admin/scan/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} }),

    // Library Roots
    listRoots: async () => asList(await request('/api/v1/admin/library/roots'), ['items', 'roots']),
    createRoot: (payload) => request('/api/v1/admin/library/roots', { method: 'POST', body: payload }),
    updateRoot: (id, payload) => request(`/api/v1/admin/library/roots/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
    deleteRoot: (id, force = false) => request(`/api/v1/admin/library/roots/${encodeURIComponent(id)}${force ? '?force=true' : ''}`, { method: 'DELETE' }),

    // Tracks & Upload
    listTracks: (params) => request(`/api/v1/admin/tracks${buildQuery(params)}`),
    updateTrack: (id, payload) => request(`/api/v1/admin/tracks/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
    purgeUnavailable: () => request('/api/v1/admin/tracks/unavailable', { method: 'DELETE' }),
    uploadTrack: sendUploadXhr,

    // Discover & Imports
    discoverCapabilities: () => request('/api/v1/discover/capabilities'),
    discoverSearch: (params) => request(`/api/v1/discover/search${buildQuery(params)}`),
    discoverTrending: (limit = 20) => request(`/api/v1/discover/trending${buildQuery({ limit })}`),
    discoverImport: (payload) => request('/api/v1/discover/import', { method: 'POST', body: payload }),
    listImportJobs: async () => asList(await request('/api/v1/discover/jobs'), ['jobs', 'items']),
    deleteImportJob: (id) => request(`/api/v1/discover/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // Recommendations Control Center
    getRecOverview: () => request('/api/v1/admin/recommendations/overview'),
    getRecAnalytics: (days = 30) => request(`/api/v1/admin/recommendations/analytics${buildQuery({ days })}`),
    inspectRecommendations: (payload) => request('/api/v1/admin/recommendations/inspect', { method: 'POST', body: payload }),
    getSimilarArtists: (artistId, params) => request(`/api/v1/recommendations/similar-artists/${encodeURIComponent(artistId)}${buildQuery(params)}`),
    getRecJobs: async (kind, limit = 20) => asList(await request(`/api/v1/admin/recommendations/jobs${buildQuery({ kind, limit })}`), ['items', 'jobs']),
    getRecJob: (jobId) => request(`/api/v1/admin/recommendations/jobs/${encodeURIComponent(jobId)}`),
    cancelRecJob: (jobId) => request(`/api/v1/admin/recommendations/jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: {} }),
    triggerRecRebuild: (payload = {}) => request('/api/v1/admin/recommendations/rebuild-index', { method: 'POST', body: payload }),
    triggerRecEnrich: (payload = {}) => request('/api/v1/admin/recommendations/enrich-metadata', { method: 'POST', body: payload }),
    triggerAudioAnalysis: (payload = {}) => request('/api/v1/admin/recommendations/analyze-audio', { method: 'POST', body: payload }),
    clearRecCache: (payload = {}) => request('/api/v1/admin/recommendations/clear-cache', { method: 'POST', body: payload }),

    // Users, Sessions, Invites
    listUsers: async () => asList(await request('/api/v1/admin/users'), ['items', 'users']),
    updateUser: (id, payload) => request(`/api/v1/admin/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload }),
    deleteUser: (id) => request(`/api/v1/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    listUserSessions: async (id) => asList(await request(`/api/v1/admin/users/${encodeURIComponent(id)}/sessions`), ['items', 'sessions']),
    revokeSession: (id) => request(`/api/v1/admin/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    listInvites: async () => asList(await request('/api/v1/admin/invites'), ['items', 'invites']),
    createInvite: (payload) => request('/api/v1/admin/invites', { method: 'POST', body: payload }),
    deleteInvite: (id) => request(`/api/v1/admin/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // Settings, Maintenance, Backups, Audit
    getSettings: () => request('/api/v1/admin/settings'),
    updateSettings: (payload) => request('/api/v1/admin/settings', { method: 'PATCH', body: payload }),
    rebuildFts: () => request('/api/v1/admin/maintenance/fts-rebuild', { method: 'POST', body: {} }),
    vacuum: () => request('/api/v1/admin/maintenance/vacuum', { method: 'POST', body: {} }),
    clearCoverCache: () => request('/api/v1/admin/maintenance/clear-cover-cache', { method: 'POST', body: {} }),
    listBackups: async () => asList(await request('/api/v1/admin/backups'), ['items', 'backups']),
    createBackup: () => request('/api/v1/admin/backups', { method: 'POST', body: {} }),
    listAuditLogs: async (params) => asList(await request(`/api/v1/admin/audit-logs${buildQuery(params)}`), ['items', 'logs']),
  };

  window.MWL_API = {
    api,
    ApiError,
    setAuthExpiredHandler,
    asList,
  };
})();
