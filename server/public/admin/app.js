(() => {
  'use strict';

  const {
    el,
    svgEl,
    icon,
    formatDuration,
    formatUptime,
    isSafeRelativeUrl,
    isSafeImageSrc,
    withBusy,
    toast,
    closeModal,
    closeDrawer,
  } = window.MWL_DOM;
  const { api, setAuthExpiredHandler } = window.MWL_API;

  const NAV_ITEMS = [
    { id: 'dashboard', label: 'Dashboard', icon: 'dashboard', key: '1' },
    { id: 'library', label: 'Library & Tracks', icon: 'library', key: '2' },
    { id: 'discover', label: 'Discover & Imports', icon: 'discover', key: '3' },
    { id: 'recommendations', label: 'Recommendations', icon: 'recommendations', key: '4' },
    { id: 'users', label: 'Users & Invites', icon: 'users', key: '5' },
    { id: 'analytics', label: 'Analytics', icon: 'analytics', key: '6' },
    { id: 'system', label: 'System & Logs', icon: 'system', key: '7' },
  ];

  function renderNavIcon(name, size = 18) {
    if (name === 'recommendations') {
      const node = svgEl('svg', {
        viewBox: '0 0 24 24',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.9,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        'aria-hidden': 'true',
      });
      node.appendChild(svgEl('line', { x1: 4, y1: 21, x2: 4, y2: 14 }));
      node.appendChild(svgEl('line', { x1: 4, y1: 10, x2: 4, y2: 3 }));
      node.appendChild(svgEl('line', { x1: 12, y1: 21, x2: 12, y2: 12 }));
      node.appendChild(svgEl('line', { x1: 12, y1: 8, x2: 12, y2: 3 }));
      node.appendChild(svgEl('line', { x1: 20, y1: 21, x2: 20, y2: 16 }));
      node.appendChild(svgEl('line', { x1: 20, y1: 12, x2: 20, y2: 3 }));
      node.appendChild(svgEl('line', { x1: 1, y1: 14, x2: 7, y2: 14 }));
      node.appendChild(svgEl('line', { x1: 9, y1: 8, x2: 15, y2: 8 }));
      node.appendChild(svgEl('line', { x1: 17, y1: 16, x2: 23, y2: 16 }));
      return node;
    }
    return icon(name, size);
  }

  const COLLAPSE_STORAGE_KEY = 'mwl.admin.sidebarCollapsed';

  const loginView = document.getElementById('login-view');
  const loginForm = document.getElementById('login-form');
  const loginUsername = document.getElementById('login-username');
  const loginPassword = document.getElementById('login-password');
  const loginError = document.getElementById('login-error');
  const loginSubmitBtn = document.getElementById('login-submit-btn');

  const appShell = document.getElementById('app-shell');
  const sidebarNav = document.getElementById('sidebar-nav');
  const sidebarOverlay = document.getElementById('sidebar-overlay');
  const sidebarCollapseBtn = document.getElementById('sidebar-collapse-btn');
  const mobileMenuBtn = document.getElementById('mobile-menu-btn');
  const sidebarUserAvatar = document.getElementById('sidebar-user-avatar');
  const sidebarUserName = document.getElementById('sidebar-user-name');
  const sidebarUserRole = document.getElementById('sidebar-user-role');
  const logoutBtn = document.getElementById('logout-btn');

  const pageTitle = document.getElementById('page-title');
  const pageSubtitle = document.getElementById('page-subtitle');
  const statusPill = document.getElementById('server-status-pill');
  const statusText = document.getElementById('server-status-text');
  const quickScanBtn = document.getElementById('quick-scan-btn');
  const refreshBtn = document.getElementById('refresh-all-btn');
  const viewContainer = document.getElementById('view-container');

  // Preview audio bar
  const previewPlayer = document.getElementById('preview-player');
  const previewAudio = document.getElementById('preview-audio');
  const previewCover = document.getElementById('preview-cover');
  const previewCoverFallback = document.getElementById('preview-cover-fallback');
  const previewTitle = document.getElementById('preview-title');
  const previewArtist = document.getElementById('preview-artist');
  const previewKindBadge = document.getElementById('preview-kind-badge');
  const previewToggleBtn = document.getElementById('preview-toggle-btn');
  const previewSeek = document.getElementById('preview-seek');
  const previewTimeCurrent = document.getElementById('preview-time-current');
  const previewTimeDuration = document.getElementById('preview-time-duration');
  const previewVolume = document.getElementById('preview-volume');
  const previewCloseBtn = document.getElementById('preview-close-btn');
  const toastRoot = document.getElementById('toast-root');

  let currentUser = null;
  let activeView = null;
  let activeViewId = '';
  let importBadgeCount = 0;
  let recJobBadgeCount = 0;
  let isScanning = false;
  let lastUptimeSec = null;
  let statusPollTimer = null;
  let isSeeking = false;
  let currentPreviewKey = null;

  function safeStorageGet(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }

  function safeStorageSet(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch {
      // Ignore storage errors (private mode / quota).
    }
  }

  function updateStatusPill(state, text) {
    statusPill.classList.remove('online', 'scanning', 'offline');
    if (state) statusPill.classList.add(state);
    statusText.textContent = text;
  }

  function setScanningState(scanning) {
    isScanning = Boolean(scanning);
    if (isScanning) {
      updateStatusPill('scanning', 'Scanning');
    } else if (currentUser) {
      updateStatusPill('online', lastUptimeSec !== null ? `Online · ${formatUptime(lastUptimeSec)}` : 'Online');
    }
  }

  function updateOverviewMeta(ov) {
    if (!ov) return;
    if (typeof ov.uptimeSec === 'number') lastUptimeSec = ov.uptimeSec;
    const scanning = Boolean(ov.scanner?.activeJob && (ov.scanner.activeJob.status === 'queued' || ov.scanner.activeJob.status === 'running'));
    setScanningState(scanning);
  }

  function renderNav() {
    sidebarNav.replaceChildren(
      ...NAV_ITEMS.map((item) => {
        const badgeCount =
          item.id === 'discover'
            ? importBadgeCount
            : item.id === 'recommendations'
              ? recJobBadgeCount
              : 0;
        const btn = el(
          'button',
          {
            type: 'button',
            className: `nav-item ${activeViewId === item.id ? 'active' : ''}`,
            title: `${item.label} (${item.key})`,
            dataset: { view: item.id },
            onClick: () => navigate(item.id),
          },
          el('span', { className: 'nav-icon' }, renderNavIcon(item.icon, 18)),
          el('span', { className: 'nav-label', text: item.label }),
          badgeCount > 0
            ? el('span', { className: 'nav-badge', text: String(badgeCount) })
            : el('span', { className: 'nav-kbd', text: item.key })
        );
        return btn;
      })
    );
  }

  function setImportBadge(count) {
    const next = Math.max(0, Number(count) || 0);
    if (next === importBadgeCount) return;
    importBadgeCount = next;
    renderNav();
  }

  function setRecJobBadge(count) {
    const next = Math.max(0, Number(count) || 0);
    if (next === recJobBadgeCount) return;
    recJobBadgeCount = next;
    renderNav();
  }

  function closeMobileNav() {
    appShell.classList.remove('mobile-nav-open');
    sidebarOverlay.classList.add('hidden');
  }

  function setPreviewToggleIcon(playing) {
    previewToggleBtn.replaceChildren(icon(playing ? 'pause' : 'play', 14));
  }

  function playPreview({ key, title, artist, coverUrl, streamUrl, isPreview }) {
    if (!isSafeRelativeUrl(streamUrl)) {
      toast('Blocked unsafe preview stream URL.', 'error');
      return;
    }
    if (currentPreviewKey === key && previewAudio.src) {
      if (previewAudio.paused) {
        previewAudio.play().catch((err) => toast(`Playback error: ${err.message}`, 'error'));
      } else {
        previewAudio.pause();
      }
      return;
    }

    currentPreviewKey = key;
    previewTitle.textContent = title || 'Untitled';
    previewArtist.textContent = artist || '';
    previewKindBadge.textContent = isPreview ? 'Preview 30s' : 'Full';
    previewKindBadge.className = `badge ${isPreview ? 'badge-warn' : 'badge-ok'}`;

    if (isSafeImageSrc(coverUrl)) {
      previewCover.src = coverUrl;
      previewCover.classList.remove('hidden');
      previewCoverFallback.classList.add('hidden');
      previewCover.onerror = () => {
        previewCover.classList.add('hidden');
        previewCoverFallback.classList.remove('hidden');
      };
    } else {
      previewCover.classList.add('hidden');
      previewCoverFallback.classList.remove('hidden');
    }

    previewAudio.src = streamUrl;
    previewAudio.volume = Number(previewVolume.value) || 0.85;
    previewSeek.value = '0';
    previewTimeCurrent.textContent = '0:00';
    previewTimeDuration.textContent = '0:00';

    previewPlayer.classList.remove('hidden');
    appShell.classList.add('has-player');
    toastRoot.classList.add('above-player');

    previewAudio.play().catch((err) => {
      toast(`Could not play preview: ${err.message}`, 'error');
    });
  }

  function stopPreview() {
    previewAudio.pause();
    previewAudio.removeAttribute('src');
    previewAudio.load();
    currentPreviewKey = null;
    previewPlayer.classList.add('hidden');
    appShell.classList.remove('has-player');
    toastRoot.classList.remove('above-player');
    setPreviewToggleIcon(false);
  }

  const viewContext = {
    navigate: (id) => navigate(id),
    setScanningState,
    updateOverviewMeta,
    setImportBadge,
    setRecJobBadge,
    playPreview,
    getCurrentUser: () => currentUser,
  };

  async function navigate(viewId, updateHash = true) {
    const valid = NAV_ITEMS.some((i) => i.id === viewId) ? viewId : 'dashboard';
    closeMobileNav();

    if (activeView && activeViewId === valid) {
      return;
    }
    if (activeView?.unmount) {
      activeView.unmount();
    }

    const factory = window.MWL_VIEWS?.[valid];
    if (typeof factory !== 'function') return;

    activeViewId = valid;
    activeView = factory();
    pageTitle.textContent = activeView.title || valid;
    pageSubtitle.textContent = activeView.subtitle || '';
    renderNav();
    if (updateHash && window.location.hash !== `#${valid}`) {
      window.location.hash = `#${valid}`;
    }

    viewContainer.replaceChildren();
    await activeView.mount(viewContainer, viewContext);
  }

  function stopStatusPolling() {
    if (statusPollTimer !== null) {
      clearInterval(statusPollTimer);
      statusPollTimer = null;
    }
  }

  function startStatusPolling() {
    stopStatusPolling();
    const check = async () => {
      if (!currentUser) return;
      try {
        await api.live();
        if (!isScanning) {
          updateStatusPill('online', lastUptimeSec !== null ? `Online · ${formatUptime(lastUptimeSec)}` : 'Online');
        }
      } catch {
        updateStatusPill('offline', 'Offline');
      }
    };
    check();
    statusPollTimer = setInterval(check, 20000);
  }

  function setLoggedOut(showExpiredNotice = false) {
    currentUser = null;
    isScanning = false;
    lastUptimeSec = null;
    importBadgeCount = 0;
    recJobBadgeCount = 0;
    stopStatusPolling();
    stopPreview();
    closeModal();
    closeDrawer();
    if (activeView?.unmount) {
      activeView.unmount();
    }
    activeView = null;
    activeViewId = '';
    viewContainer.replaceChildren();
    appShell.classList.add('hidden');
    loginView.classList.remove('hidden');
    loginError.classList.add('hidden');
    loginPassword.value = '';
    if (showExpiredNotice) {
      loginError.textContent = 'Your session expired. Please sign in again.';
      loginError.classList.remove('hidden');
    }
  }

  async function setLoggedIn(user) {
    currentUser = user;
    sidebarUserName.textContent = user.username || 'Admin';
    sidebarUserRole.textContent = user.role || 'admin';
    sidebarUserAvatar.textContent = (user.username || 'A')[0].toUpperCase();
    loginView.classList.add('hidden');
    appShell.classList.remove('hidden');
    updateStatusPill('online', 'Online');
    startStatusPolling();

    const hashView = window.location.hash.replace('#', '').trim();
    const initial = NAV_ITEMS.some((n) => n.id === hashView) ? hashView : 'dashboard';
    await navigate(initial, true);
  }

  // Wire auth expiry callback (triggered only on non-silent 401 after single-flight refresh fails).
  setAuthExpiredHandler(() => {
    if (currentUser) setLoggedOut(true);
  });

  // Restore sidebar collapse preference
  if (safeStorageGet(COLLAPSE_STORAGE_KEY) === '1') {
    appShell.classList.add('sidebar-collapsed');
  }

  sidebarCollapseBtn.addEventListener('click', () => {
    const collapsed = appShell.classList.toggle('sidebar-collapsed');
    safeStorageSet(COLLAPSE_STORAGE_KEY, collapsed ? '1' : '0');
  });

  mobileMenuBtn.addEventListener('click', () => {
    appShell.classList.add('mobile-nav-open');
    sidebarOverlay.classList.remove('hidden');
  });

  sidebarOverlay.addEventListener('click', () => {
    closeMobileNav();
    sidebarOverlay.classList.add('hidden');
  });

  loginForm.addEventListener('submit', (event) => {
    event.preventDefault();
    loginError.classList.add('hidden');
    const username = loginUsername.value.trim();
    const password = loginPassword.value;
    if (!username || !password) {
      loginError.textContent = 'Enter both username and password.';
      loginError.classList.remove('hidden');
      return;
    }

    withBusy(loginSubmitBtn, async () => {
      try {
        const res = await api.login({
          username,
          password,
          deviceName: 'Web Admin Control Panel',
          platform: 'web',
        });
        if (res?.user?.role !== 'admin') {
          await api.logout().catch(() => {});
          throw new Error('Administrator privileges are required.');
        }
        loginPassword.value = '';
        await setLoggedIn(res.user);
      } catch (err) {
        loginError.textContent = err.message || 'Sign in failed.';
        loginError.classList.remove('hidden');
      }
    });
  });

  logoutBtn.addEventListener('click', () => {
    withBusy(logoutBtn, async () => {
      try {
        await api.logout();
      } catch {
        // Always clear UI even if server logout fails.
      }
      setLoggedOut(false);
    });
  });

  quickScanBtn.addEventListener('click', () => {
    withBusy(quickScanBtn, async () => {
      try {
        await api.startScan({ forceRescan: false });
        toast('Quick scan started across enabled roots.', 'ok');
        setScanningState(true);
        if (activeViewId === 'dashboard' && activeView?.refresh) {
          await activeView.refresh();
        }
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  });

  refreshBtn.addEventListener('click', () => {
    if (!activeView?.refresh) return;
    withBusy(refreshBtn, async () => {
      await activeView.refresh();
    });
  });

  // Preview audio events
  setPreviewToggleIcon(false);
  previewToggleBtn.addEventListener('click', () => {
    if (!previewAudio.src) return;
    if (previewAudio.paused) {
      previewAudio.play().catch((err) => toast(err.message, 'error'));
    } else {
      previewAudio.pause();
    }
  });
  previewCloseBtn.addEventListener('click', stopPreview);
  previewAudio.addEventListener('play', () => setPreviewToggleIcon(true));
  previewAudio.addEventListener('pause', () => setPreviewToggleIcon(false));
  previewAudio.addEventListener('ended', () => setPreviewToggleIcon(false));
  previewAudio.addEventListener('error', () => {
    if (previewAudio.getAttribute('src')) {
      toast('Preview audio failed to load.', 'error');
    }
  });
  previewAudio.addEventListener('timeupdate', () => {
    const dur = Number.isFinite(previewAudio.duration) ? previewAudio.duration : 0;
    const cur = previewAudio.currentTime || 0;
    previewTimeCurrent.textContent = formatDuration(cur);
    previewTimeDuration.textContent = formatDuration(dur);
    if (!isSeeking && dur > 0) {
      previewSeek.value = String((cur / dur) * 100);
    }
  });
  previewSeek.addEventListener('input', () => {
    isSeeking = true;
    const dur = Number.isFinite(previewAudio.duration) ? previewAudio.duration : 0;
    if (dur > 0) {
      previewAudio.currentTime = (Number(previewSeek.value) / 100) * dur;
    }
  });
  previewSeek.addEventListener('change', () => {
    isSeeking = false;
  });
  previewVolume.addEventListener('input', () => {
    previewAudio.volume = Math.max(0, Math.min(1, Number(previewVolume.value) || 0));
  });

  // Hash navigation
  window.addEventListener('hashchange', () => {
    if (!currentUser) return;
    const hashView = window.location.hash.replace('#', '').trim();
    if (NAV_ITEMS.some((i) => i.id === hashView) && hashView !== activeViewId) {
      navigate(hashView, false);
    }
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      closeDrawer();
      closeMobileNav();
      sidebarOverlay.classList.add('hidden');
      return;
    }
    if (!currentUser || e.ctrlKey || e.metaKey || e.altKey) return;
    const tag = (document.activeElement?.tagName || '').toLowerCase();
    const editing = tag === 'input' || tag === 'textarea' || tag === 'select' || document.activeElement?.isContentEditable;
    if (editing) return;

    const modalOpen = !document.getElementById('modal-root').classList.contains('hidden');
    if (modalOpen) return;

    if (e.key === '/') {
      if (typeof activeView?.focusSearch === 'function') {
        e.preventDefault();
        activeView.focusSearch();
      }
      return;
    }
    if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      refreshBtn.click();
      return;
    }
    const navMatch = NAV_ITEMS.find((item) => item.key === e.key);
    if (navMatch) {
      e.preventDefault();
      navigate(navMatch.id);
    }
  });

  window.addEventListener('beforeunload', () => {
    stopStatusPolling();
    activeView?.unmount?.();
  });

  // Initial silent session check — never displays noisy error banner on logged-out visit.
  (async () => {
    try {
      const user = await api.me({ silentAuth: true });
      if (user && user.role === 'admin') {
        await setLoggedIn(user);
      } else {
        setLoggedOut(false);
      }
    } catch {
      setLoggedOut(false);
    }
  })();
})();
