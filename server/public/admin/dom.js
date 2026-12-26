(() => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  const ICON_PATHS = {
    dashboard: [
      ['rect', { x: 3, y: 3, width: 7, height: 9, rx: 1.5 }],
      ['rect', { x: 14, y: 3, width: 7, height: 5, rx: 1.5 }],
      ['rect', { x: 14, y: 12, width: 7, height: 9, rx: 1.5 }],
      ['rect', { x: 3, y: 16, width: 7, height: 5, rx: 1.5 }],
    ],
    library: [
      ['path', { d: 'm16 6 4 14' }],
      ['path', { d: 'M12 6v14' }],
      ['path', { d: 'M8 8v12' }],
      ['path', { d: 'M4 4v16' }],
    ],
    discover: [
      ['circle', { cx: 12, cy: 12, r: 9 }],
      ['polygon', { points: '16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76' }],
    ],
    users: [
      ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
      ['circle', { cx: 9, cy: 7, r: 4 }],
      ['path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }],
      ['path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }],
    ],
    analytics: [
      ['line', { x1: 18, y1: 20, x2: 18, y2: 10 }],
      ['line', { x1: 12, y1: 20, x2: 12, y2: 4 }],
      ['line', { x1: 6, y1: 20, x2: 6, y2: 14 }],
    ],
    system: [
      ['rect', { x: 2, y: 2, width: 20, height: 8, rx: 2 }],
      ['rect', { x: 2, y: 14, width: 20, height: 8, rx: 2 }],
      ['line', { x1: 6, y1: 6, x2: 6.01, y2: 6 }],
      ['line', { x1: 6, y1: 18, x2: 6.01, y2: 18 }],
    ],
    play: [['polygon', { points: '6 4 20 12 6 20 6 4', fill: 'currentColor', stroke: 'none' }]],
    pause: [
      ['rect', { x: 6, y: 4, width: 4, height: 16, rx: 1, fill: 'currentColor', stroke: 'none' }],
      ['rect', { x: 14, y: 4, width: 4, height: 16, rx: 1, fill: 'currentColor', stroke: 'none' }],
    ],
    upload: [
      ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
      ['polyline', { points: '17 8 12 3 7 8' }],
      ['line', { x1: 12, y1: 3, x2: 12, y2: 15 }],
    ],
    search: [
      ['circle', { cx: 11, cy: 11, r: 8 }],
      ['line', { x1: 21, y1: 21, x2: 16.65, y2: 16.65 }],
    ],
    x: [
      ['line', { x1: 18, y1: 6, x2: 6, y2: 18 }],
      ['line', { x1: 6, y1: 6, x2: 18, y2: 18 }],
    ],
    trash: [
      ['polyline', { points: '3 6 5 6 21 6' }],
      ['path', { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }],
      ['path', { d: 'M10 11v6' }],
      ['path', { d: 'M14 11v6' }],
      ['path', { d: 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }],
    ],
    edit: [
      ['path', { d: 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7' }],
      ['path', { d: 'M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z' }],
    ],
    key: [
      ['circle', { cx: 7.5, cy: 15.5, r: 5.5 }],
      ['path', { d: 'm21 2-9.6 9.6' }],
      ['path', { d: 'm15.5 7.5 3 3L22 7l-3-3' }],
    ],
    copy: [
      ['rect', { x: 9, y: 9, width: 13, height: 13, rx: 2 }],
      ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }],
    ],
    download: [
      ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
      ['polyline', { points: '7 10 12 15 17 10' }],
      ['line', { x1: 12, y1: 15, x2: 12, y2: 3 }],
    ],
    refresh: [
      ['polyline', { points: '23 4 23 10 17 10' }],
      ['path', { d: 'M20.49 15a9 9 0 1 1-2.12-9.36L23 10' }],
    ],
    database: [
      ['ellipse', { cx: 12, cy: 5, rx: 9, ry: 3 }],
      ['path', { d: 'M21 12c0 1.66-4 3-9 3s-9-1.34-9-3' }],
      ['path', { d: 'M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5' }],
    ],
    shield: [['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }]],
    music: [
      ['path', { d: 'M9 18V5l12-2v13' }],
      ['circle', { cx: 6, cy: 18, r: 3 }],
      ['circle', { cx: 18, cy: 16, r: 3 }],
    ],
    folder: [
      ['path', { d: 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z' }],
    ],
    plus: [
      ['line', { x1: 12, y1: 5, x2: 12, y2: 19 }],
      ['line', { x1: 5, y1: 12, x2: 19, y2: 12 }],
    ],
    clock: [
      ['circle', { cx: 12, cy: 12, r: 10 }],
      ['polyline', { points: '12 6 12 12 16 14' }],
    ],
    devices: [
      ['rect', { x: 2, y: 4, width: 14, height: 11, rx: 2 }],
      ['rect', { x: 18, y: 8, width: 4, height: 11, rx: 1 }],
      ['line', { x1: 6, y1: 19, x2: 12, y2: 19 }],
    ],
  };

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'className' || key === 'class') {
          node.className = String(value);
        } else if (key === 'text') {
          node.textContent = String(value);
        } else if (key === 'dataset' && typeof value === 'object') {
          for (const [dk, dv] of Object.entries(value)) {
            if (dv !== undefined && dv !== null) node.dataset[dk] = String(dv);
          }
        } else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'required' || key === 'multiple') {
          node[key] = Boolean(value);
        } else if (key === 'value') {
          node.value = String(value);
        } else if (key === 'style') {
          // Intentionally ignore inline style attribute strings for strict CSP compliance.
        } else {
          node.setAttribute(key, value === true ? '' : String(value));
        }
      }
    }
    appendChildren(node, children);
    return node;
  }

  function svgEl(tag, attrs, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs && typeof attrs === 'object') {
      for (const [key, value] of Object.entries(attrs)) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'className' || key === 'class') {
          node.setAttribute('class', String(value));
        } else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else {
          node.setAttribute(key, String(value));
        }
      }
    }
    appendChildren(node, children);
    return node;
  }

  function appendChildren(parent, children) {
    for (const child of children) {
      if (child === undefined || child === null || child === false) continue;
      if (Array.isArray(child)) {
        appendChildren(parent, child);
      } else if (child instanceof Node) {
        parent.appendChild(child);
      } else {
        parent.appendChild(document.createTextNode(String(child)));
      }
    }
  }

  function icon(name, size = 18) {
    const defs = ICON_PATHS[name] || ICON_PATHS.music;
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
    for (const [tag, attrs] of defs) {
      node.appendChild(svgEl(tag, attrs));
    }
    return node;
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '0 B';
    if (n < 1024) return `${Math.round(n)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let val = n / 1024;
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i += 1;
    }
    return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[i]}`;
  }

  function formatNumber(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '0';
    return n.toLocaleString();
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function formatListeningTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    if (s < 60) return `${s}s`;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h >= 24) {
      const d = Math.floor(h / 24);
      const rh = h % 24;
      return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
    }
    if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
    return `${m}m`;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h ${m}m`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m`;
    return `${s}s`;
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatShortDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr.length === 10 ? `${dateStr}T00:00:00` : dateStr);
    if (Number.isNaN(d.getTime())) return String(dateStr);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  function isSafeRelativeUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\');
  }

  function isSafeImageSrc(url) {
    return isSafeRelativeUrl(url);
  }

  async function copyToClipboard(text) {
    const value = String(text ?? '');
    if (!value) return false;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        // Fall through to execCommand fallback for LAN HTTP or denied permissions.
      }
    }
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.readOnly = true;
    ta.setAttribute('aria-hidden', 'true');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, value.length);
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    } finally {
      document.body.removeChild(ta);
    }
    return copied;
  }

  async function withBusy(btn, fn) {
    if (!btn || btn.disabled) return undefined;
    btn.disabled = true;
    btn.classList.add('is-busy');
    try {
      return await fn();
    } finally {
      btn.disabled = false;
      btn.classList.remove('is-busy');
    }
  }

  function toast(message, kind = 'info', durationMs = 4200) {
    const root = document.getElementById('toast-root');
    if (!root) return;
    const item = el(
      'div',
      { className: `toast toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      el('span', { className: 'toast-dot', 'aria-hidden': 'true' }),
      el('span', { className: 'toast-msg', text: message }),
      el('button', {
        type: 'button',
        className: 'icon-btn',
        'aria-label': 'Dismiss notification',
        onClick: () => item.remove(),
      }, icon('x', 14))
    );
    root.appendChild(item);
    while (root.children.length > 5) {
      root.firstElementChild.remove();
    }
    if (durationMs > 0) {
      setTimeout(() => {
        if (item.isConnected) item.remove();
      }, durationMs);
    }
  }

  let modalPreviousFocus = null;
  let modalOnClose = null;

  function closeModal() {
    const root = document.getElementById('modal-root');
    if (!root || root.classList.contains('hidden')) return;
    root.classList.add('hidden');
    root.replaceChildren();
    const cb = modalOnClose;
    modalOnClose = null;
    if (modalPreviousFocus && typeof modalPreviousFocus.focus === 'function') {
      modalPreviousFocus.focus();
    }
    modalPreviousFocus = null;
    if (cb) cb();
  }

  function openModal({ title, subtitle, body, footer, size = 'md', onClose = null }) {
    const root = document.getElementById('modal-root');
    if (!root) return;
    modalPreviousFocus = document.activeElement;
    modalOnClose = onClose;

    const card = el(
      'div',
      {
        className: `modal-card ${size === 'lg' ? 'modal-lg' : ''}`,
        onClick: (e) => e.stopPropagation(),
      },
      el(
        'div',
        { className: 'modal-header' },
        el(
          'div',
          { className: 'stack-sm' },
          el('h2', { id: 'modal-title', text: title }),
          subtitle ? el('p', { className: 'card-subtitle', text: subtitle }) : null
        ),
        el('button', {
          type: 'button',
          className: 'icon-btn',
          'aria-label': 'Close dialog',
          onClick: closeModal,
        }, icon('x', 18))
      ),
      el('div', { className: 'modal-body' }, body),
      footer ? el('div', { className: 'modal-footer' }, footer) : null
    );

    root.replaceChildren(card);
    root.classList.remove('hidden');
    root.onclick = closeModal;

    const focusTarget = card.querySelector('input, select, textarea, button.btn-primary, button');
    if (focusTarget) focusTarget.focus();
  }

  function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false, note = null }) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        closeModal();
        resolve(val);
      };

      const cancelBtn = el('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancel', onClick: () => done(false) });
      const confirmBtn = el('button', {
        type: 'button',
        className: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
        text: confirmLabel,
        onClick: () => done(true),
      });

      openModal({
        title,
        body: el(
          'div',
          { className: 'stack' },
          el('p', { className: 'muted', text: message }),
          note ? el('div', { className: 'subcard' }, el('span', { className: 'muted-xs', text: note })) : null
        ),
        footer: [cancelBtn, confirmBtn],
        onClose: () => {
          if (!settled) {
            settled = true;
            resolve(false);
          }
        },
      });
    });
  }

  let drawerPreviousFocus = null;

  function closeDrawer() {
    const root = document.getElementById('drawer-root');
    if (!root || root.classList.contains('hidden')) return;
    root.classList.add('hidden');
    root.replaceChildren();
    if (drawerPreviousFocus && typeof drawerPreviousFocus.focus === 'function') {
      drawerPreviousFocus.focus();
    }
    drawerPreviousFocus = null;
  }

  function openDrawer({ title, subtitle, body }) {
    const root = document.getElementById('drawer-root');
    if (!root) return;
    drawerPreviousFocus = document.activeElement;

    const panel = el(
      'div',
      { className: 'drawer-panel', onClick: (e) => e.stopPropagation() },
      el(
        'div',
        { className: 'drawer-header' },
        el(
          'div',
          { className: 'stack-sm' },
          el('h2', { id: 'drawer-title', text: title }),
          subtitle ? el('p', { className: 'card-subtitle', text: subtitle }) : null
        ),
        el('button', {
          type: 'button',
          className: 'icon-btn',
          'aria-label': 'Close panel',
          onClick: closeDrawer,
        }, icon('x', 18))
      ),
      el('div', { className: 'drawer-body' }, body)
    );

    root.replaceChildren(panel);
    root.classList.remove('hidden');
    root.onclick = closeDrawer;
    const focusTarget = panel.querySelector('button');
    if (focusTarget) focusTarget.focus();
  }

  function badge(text, variant = '') {
    return el('span', { className: `badge ${variant ? `badge-${variant}` : ''}`, text });
  }

  function progressBar(value, max = 100, variant = '') {
    const safeMax = Math.max(1, Number(max) || 100);
    const safeVal = Math.max(0, Math.min(safeMax, Number(value) || 0));
    return el('progress', {
      className: `mwl-progress ${variant ? `is-${variant}` : ''}`,
      value: String(safeVal),
      max: String(safeMax),
    });
  }

  window.MWL_DOM = {
    el,
    svgEl,
    icon,
    badge,
    progressBar,
    formatBytes,
    formatNumber,
    formatDuration,
    formatListeningTime,
    formatUptime,
    formatDate,
    formatShortDate,
    isSafeRelativeUrl,
    isSafeImageSrc,
    copyToClipboard,
    withBusy,
    toast,
    openModal,
    closeModal,
    confirmDialog,
    openDrawer,
    closeDrawer,
  };
})();
