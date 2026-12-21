(() => {
  'use strict';

  const loginView = document.getElementById('login-view');
  const dashboardView = document.getElementById('dashboard-view');
  const loginForm = document.getElementById('login-form');
  const loginError = document.getElementById('login-error');
  const sessionInfo = document.getElementById('session-info');
  const globalStatus = document.getElementById('global-status');
  const scanForm = document.getElementById('scan-form');
  const scanRootSelect = document.getElementById('scan-root-select');
  const scanForce = document.getElementById('scan-force');
  const scanJobsEl = document.getElementById('scan-jobs');
  const rootForm = document.getElementById('root-form');
  const rootsListEl = document.getElementById('roots-list');
  const inviteForm = document.getElementById('invite-form');
  const createdInviteBox = document.getElementById('created-invite-box');
  const createdInviteCode = document.getElementById('created-invite-code');
  const copyInviteBtn = document.getElementById('copy-invite-btn');
  const invitesListEl = document.getElementById('invites-list');
  const usersListEl = document.getElementById('users-list');
  const refreshAllBtn = document.getElementById('refresh-all-btn');
  const logoutBtn = document.getElementById('logout-btn');

  let currentUser = null;
  let scanPollTimer = null;

  function showStatus(message, isError = false) {
    globalStatus.textContent = message;
    globalStatus.classList.remove('hidden');
    globalStatus.style.borderColor = isError ? 'rgba(239, 68, 68, 0.55)' : 'var(--border)';
  }

  function clearStatus() {
    globalStatus.classList.add('hidden');
  }

  function setLoggedOut() {
    currentUser = null;
    stopScanPolling();
    dashboardView.classList.add('hidden');
    loginView.classList.remove('hidden');
    createdInviteBox.classList.add('hidden');
    createdInviteCode.textContent = '';
  }

  function setLoggedIn(user) {
    currentUser = user;
    sessionInfo.textContent = `Signed in as ${user.username} (${user.role})`;
    loginView.classList.add('hidden');
    dashboardView.classList.remove('hidden');
  }

  async function apiFetch(url, options = {}, allowRefresh = true) {
    const res = await fetch(url, {
      ...options,
      credentials: 'same-origin',
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });

    if (res.status === 401 && allowRefresh && url !== '/api/v1/auth/login' && url !== '/api/v1/auth/refresh') {
      const refreshed = await fetch('/api/v1/auth/refresh', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (refreshed.ok) {
        return apiFetch(url, options, false);
      }
      setLoggedOut();
    }

    const contentType = res.headers.get('content-type') || '';
    const data = res.status !== 204 && contentType.includes('application/json') ? await res.json() : null;

    if (!res.ok) {
      const message = data?.error?.message || `Request failed (${res.status})`;
      throw new Error(message);
    }
    return data;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function formatDate(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
  }

  function renderRoots(items) {
    rootsListEl.replaceChildren();
    scanRootSelect.replaceChildren(el('option', '', 'All enabled roots'));
    scanRootSelect.firstChild.value = '';

    if (!items.length) {
      rootsListEl.append(el('p', 'muted', 'No library roots configured yet.'));
      return;
    }

    for (const root of items) {
      const opt = el('option', '', `${root.label} (${root.path})`);
      opt.value = root.id;
      scanRootSelect.append(opt);

      const row = el('div', 'item');
      const meta = el('div', 'item-meta');
      meta.append(el('span', 'item-title', root.label));
      meta.append(el('span', 'item-sub', root.path));
      row.append(meta, el('span', `badge ${root.isEnabled ? 'ok' : 'bad'}`, root.isEnabled ? 'enabled' : 'disabled'));
      rootsListEl.append(row);
    }
  }

  function renderScanJobs(items) {
    scanJobsEl.replaceChildren();
    let hasActive = false;

    if (!items.length) {
      scanJobsEl.append(el('p', 'muted', 'No scan jobs yet.'));
      stopScanPolling();
      return;
    }

    for (const job of items) {
      if (job.status === 'queued' || job.status === 'running') hasActive = true;
      const row = el('div', 'item');
      const meta = el('div', 'item-meta');
      meta.style.flex = '1';
      meta.append(el('span', 'item-title', `${job.status.toUpperCase()} — ${job.processed}/${job.totalFiles}`));
      meta.append(
        el(
          'span',
          'item-sub',
          `+${job.added} added, ${job.updated} updated, ${job.missing} missing · ${formatDate(job.createdAt)}`
        )
      );
      if (job.error) {
        meta.append(el('span', 'error', job.error));
      }
      if (job.totalFiles > 0 && (job.status === 'running' || job.status === 'completed')) {
        const bar = el('div', 'progress');
        const fill = el('div', 'progress-fill');
        const pct = Math.min(100, Math.round((job.processed / job.totalFiles) * 100));
        fill.style.width = `${pct}%`;
        bar.append(fill);
        meta.append(bar);
      }

      const badgeClass =
        job.status === 'completed' ? 'ok' : job.status === 'failed' ? 'bad' : 'warn';
      row.append(meta, el('span', `badge ${badgeClass}`, job.status));
      scanJobsEl.append(row);
    }

    if (hasActive) {
      startScanPolling();
    } else {
      stopScanPolling();
    }
  }

  function startScanPolling() {
    if (scanPollTimer !== null) return;
    scanPollTimer = setInterval(() => {
      loadScanJobs().catch(() => {});
    }, 2000);
  }

  function stopScanPolling() {
    if (scanPollTimer !== null) {
      clearInterval(scanPollTimer);
      scanPollTimer = null;
    }
  }

  function renderInvites(items) {
    invitesListEl.replaceChildren();
    if (!items.length) {
      invitesListEl.append(el('p', 'muted', 'No invites issued yet.'));
      return;
    }

    for (const inv of items) {
      const row = el('div', 'item');
      const meta = el('div', 'item-meta');
      meta.append(el('span', 'item-title', inv.emailHint || 'Any email'));
      meta.append(
        el(
          'span',
          'item-sub',
          inv.usedAt
            ? `Used by ${inv.usedByUsername || 'user'} on ${formatDate(inv.usedAt)}`
            : `Expires ${formatDate(inv.expiresAt)}`
        )
      );
      const expired = !inv.usedAt && Date.parse(inv.expiresAt) <= Date.now();
      const label = inv.usedAt ? 'used' : expired ? 'expired' : 'active';
      const badgeClass = inv.usedAt ? '' : expired ? 'bad' : 'ok';
      row.append(meta, el('span', `badge ${badgeClass}`, label));
      invitesListEl.append(row);
    }
  }

  function renderUsers(items) {
    usersListEl.replaceChildren();
    for (const user of items) {
      const row = el('div', 'item');
      const meta = el('div', 'item-meta');
      meta.append(el('span', 'item-title', `${user.username} (${user.role})`));
      meta.append(el('span', 'item-sub', `${user.email || 'no email'} · created ${formatDate(user.createdAt)}`));

      const actions = el('div', 'row');
      actions.append(el('span', `badge ${user.isActive ? 'ok' : 'bad'}`, user.isActive ? 'active' : 'disabled'));
      if (!currentUser || user.id !== currentUser.id) {
        const toggleBtn = el('button', 'btn', user.isActive ? 'Disable' : 'Enable');
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', async () => {
          try {
            await apiFetch(`/api/v1/admin/users/${encodeURIComponent(user.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({ isActive: !user.isActive }),
            });
            showStatus(`Updated user ${user.username}.`);
            await loadUsers();
          } catch (err) {
            showStatus(err.message, true);
          }
        });
        actions.append(toggleBtn);
      }

      row.append(meta, actions);
      usersListEl.append(row);
    }
  }

  async function loadRoots() {
    const data = await apiFetch('/api/v1/admin/roots');
    renderRoots(data.items || []);
  }

  async function loadScanJobs() {
    const data = await apiFetch('/api/v1/admin/scan');
    renderScanJobs(data.items || []);
  }

  async function loadInvites() {
    const data = await apiFetch('/api/v1/admin/invites');
    renderInvites(data.items || []);
  }

  async function loadUsers() {
    const data = await apiFetch('/api/v1/admin/users');
    renderUsers(data.items || []);
  }

  async function refreshAll() {
    clearStatus();
    await Promise.all([loadRoots(), loadScanJobs(), loadInvites(), loadUsers()]);
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    loginError.classList.add('hidden');
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;

    try {
      const res = await apiFetch(
        '/api/v1/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({
            username,
            password,
            deviceName: 'Web Admin',
            platform: 'web',
          }),
        },
        false
      );
      if (res.user.role !== 'admin') {
        await apiFetch('/api/v1/auth/logout', { method: 'POST' }, false).catch(() => {});
        throw new Error('Administrator privileges are required.');
      }
      document.getElementById('login-password').value = '';
      setLoggedIn(res.user);
      await refreshAll();
    } catch (err) {
      loginError.textContent = err.message;
      loginError.classList.remove('hidden');
    }
  });

  logoutBtn.addEventListener('click', async () => {
    try {
      await apiFetch('/api/v1/auth/logout', { method: 'POST' }, false);
    } catch {
      // Clear local UI regardless of server error.
    }
    setLoggedOut();
  });

  refreshAllBtn.addEventListener('click', () => {
    refreshAll().catch((err) => showStatus(err.message, true));
  });

  scanForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const rootId = scanRootSelect.value || undefined;
      const forceRescan = scanForce.checked;
      await apiFetch('/api/v1/admin/scan', {
        method: 'POST',
        body: JSON.stringify({ rootId, forceRescan }),
      });
      showStatus('Scan job started.');
      await loadScanJobs();
    } catch (err) {
      showStatus(err.message, true);
    }
  });

  rootForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const labelInput = document.getElementById('root-label');
    const pathInput = document.getElementById('root-path');
    try {
      await apiFetch('/api/v1/admin/roots', {
        method: 'POST',
        body: JSON.stringify({ label: labelInput.value.trim(), path: pathInput.value.trim() }),
      });
      labelInput.value = '';
      pathInput.value = '';
      showStatus('Library root added.');
      await loadRoots();
    } catch (err) {
      showStatus(err.message, true);
    }
  });

  inviteForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const emailInput = document.getElementById('invite-email');
    const ttlInput = document.getElementById('invite-ttl');
    const payload = { ttlHours: Number(ttlInput.value) || 72 };
    if (emailInput.value.trim()) payload.emailHint = emailInput.value.trim();

    try {
      const created = await apiFetch('/api/v1/admin/invites', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      createdInviteCode.textContent = created.inviteCode;
      createdInviteBox.classList.remove('hidden');
      emailInput.value = '';
      showStatus('Single-use invite created.');
      await loadInvites();
    } catch (err) {
      showStatus(err.message, true);
    }
  });

  copyInviteBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(createdInviteCode.textContent);
      showStatus('Invite code copied to clipboard.');
    } catch {
      showStatus('Copy failed — select and copy manually.', true);
    }
  });

  window.addEventListener('beforeunload', stopScanPolling);

  // Resume existing HttpOnly cookie session on page load.
  (async () => {
    try {
      const user = await apiFetch('/api/v1/auth/me');
      if (user.role === 'admin') {
        setLoggedIn(user);
        await refreshAll();
      } else {
        setLoggedOut();
      }
    } catch {
      setLoggedOut();
    }
  })();
})();
