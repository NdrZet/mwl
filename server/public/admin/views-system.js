(() => {
  'use strict';

  const {
    el,
    icon,
    badge,
    formatBytes,
    formatDate,
    withBusy,
    toast,
    confirmDialog,
  } = window.MWL_DOM;
  const { api } = window.MWL_API;

  function createSystemView() {
    let container = null;
    let ctx = null;
    let unmounted = false;
    let roots = [];
    let settings = {};
    let recOverview = null;
    let auditAction = '';
    let auditLimit = 100;

    let backupsBodyEl = null;
    let recStatusRootEl = null;
    let settingsRootEl = null;
    let auditBodyEl = null;
    let auditActionInput = null;

    function renderRecStatusBar() {
      if (!recStatusRootEl) return;
      const enr = recOverview?.enrichment || null;
      const extEnabled = enr ? Boolean(enr.externalMetadataEnabled) : Boolean(settings.externalMetadataEnabled ?? true);
      const audioEnabled = enr ? Boolean(enr.audioAnalysisEnabled) : Boolean(settings.audioAnalysisEnabled ?? true);
      const ffmpegAvailable = enr ? Boolean(enr.ffmpegAvailable) : null;
      const lastfmConfigured = Boolean(enr?.lastfmConfigured ?? settings.lastfmConfigured);
      const preset = settings.recPreset || 'balanced';

      recStatusRootEl.replaceChildren(
        el(
          'div',
          { className: 'subcard' },
          el(
            'div',
            { className: 'row-between' },
            el(
              'div',
              { className: 'stack-sm' },
              el('strong', { text: 'Recommendation Engine & Enrichment' }),
              el(
                'div',
                { className: 'row' },
                badge(extEnabled ? 'External Metadata ON' : 'External Metadata OFF (Offline)', extEnabled ? 'ok' : ''),
                badge(
                  audioEnabled
                    ? ffmpegAvailable === false
                      ? 'Audio Analysis (Tag Fallback)'
                      : 'Audio Analysis ON'
                    : 'Audio Analysis OFF',
                  audioEnabled ? (ffmpegAvailable === false ? 'warn' : 'ok') : ''
                ),
                badge(lastfmConfigured ? 'Last.fm Key Set' : 'Last.fm Key Unset', lastfmConfigured ? 'info' : ''),
                badge(`Preset: ${String(preset)}`, 'info')
              )
            ),
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              text: 'Manage Recommendations →',
              onClick: () => ctx?.navigate('recommendations'),
            })
          )
        )
      );
    }

    function renderBackups(items) {
      if (!backupsBodyEl) return;
      if (!items.length) {
        backupsBodyEl.replaceChildren(
          el('tr', null, el('td', { colspan: '3', className: 'muted', text: 'No backups created yet.' }))
        );
        return;
      }
      backupsBodyEl.replaceChildren(
        ...items.map((b) =>
          el(
            'tr',
            null,
            el('td', { className: 'mono cell-primary', text: b.fileName || b.filename || b.name || 'backup.sqlite' }),
            el('td', { className: 'col-num mono-sm', text: formatBytes(b.sizeBytes ?? b.size ?? 0) }),
            el('td', { className: 'cell-sub', text: formatDate(b.createdAt || b.modifiedAt) })
          )
        )
      );
    }

    function renderSettings() {
      if (!settingsRootEl) return;

      const maxCoverInput = el('input', { type: 'number', min: '50', max: '50000', value: settings.maxCoverCacheMb ?? 500 });
      const scanConcInput = el('input', { type: 'number', min: '1', max: '8', value: settings.scanConcurrency ?? 2 });
      const maxUploadInput = el('input', { type: 'number', min: '10', max: '2048', value: settings.maxUploadMb ?? 250 });
      const ytDlpInput = el('input', { type: 'text', placeholder: 'Auto-detect from PATH / YT_DLP_PATH', value: settings.ytDlpPath || '' });

      const providerSel = el(
        'select',
        null,
        el('option', { value: 'deezer', text: 'Deezer' }),
        el('option', { value: 'itunes', text: 'iTunes' })
      );
      providerSel.value = settings.discoverDefaultProvider || 'deezer';

      const importRootSel = el('select', null, el('option', { value: '', text: 'Auto (first enabled root)' }));
      for (const r of roots) {
        importRootSel.appendChild(el('option', { value: r.id, text: `${r.label} (${r.path})` }));
      }
      importRootSel.value = settings.importRootId || '';

      const lyricsAutoCb = el('input', { type: 'checkbox', checked: Boolean(settings.lyricsAutoFetch ?? true) });
      const discoverCb = el('input', { type: 'checkbox', checked: Boolean(settings.discoverEnabled ?? true) });
      const previewImportCb = el('input', { type: 'checkbox', checked: Boolean(settings.allowPreviewImport ?? false) });

      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Save Server Settings' });

      const form = el(
        'form',
        {
          className: 'stack',
          onSubmit: (e) => {
            e.preventDefault();
            withBusy(saveBtn, async () => {
              const payload = {
                maxCoverCacheMb: Number(maxCoverInput.value) || 512,
                scanConcurrency: Number(scanConcInput.value) || 2,
                maxUploadMb: Number(maxUploadInput.value) || 250,
                lyricsAutoFetch: lyricsAutoCb.checked,
                discoverEnabled: discoverCb.checked,
                discoverDefaultProvider: providerSel.value,
                allowPreviewImport: previewImportCb.checked,
                importRootId: importRootSel.value || null,
                ytDlpPath: ytDlpInput.value.trim() || null,
              };
              try {
                const updated = await api.updateSettings(payload);
                settings = updated?.settings || updated || payload;
                toast('Server settings saved.', 'ok');
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        },
        el(
          'div',
          { className: 'field-grid' },
          el('label', { className: 'field' }, el('span', { text: 'Max Cover Cache (MB)' }), maxCoverInput),
          el('label', { className: 'field' }, el('span', { text: 'Scan Concurrency' }), scanConcInput),
          el('label', { className: 'field' }, el('span', { text: 'Max Upload Size (MB)' }), maxUploadInput),
          el('label', { className: 'field' }, el('span', { text: 'Default Discover Provider' }), providerSel),
          el('label', { className: 'field' }, el('span', { text: 'Import Root' }), importRootSel),
          el('label', { className: 'field' }, el('span', { text: 'yt-dlp Path' }), ytDlpInput)
        ),
        el(
          'div',
          { className: 'row' },
          el('label', { className: 'checkbox-row' }, lyricsAutoCb, el('span', { text: 'Auto-fetch lyrics (LRCLIB)' })),
          el('label', { className: 'checkbox-row' }, discoverCb, el('span', { text: 'Discover enabled' })),
          el('label', { className: 'checkbox-row' }, previewImportCb, el('span', { text: 'Allow preview imports' }))
        ),
        el('div', { className: 'row' }, saveBtn)
      );

      settingsRootEl.replaceChildren(form);
    }

    function formatDetails(raw) {
      if (!raw) return '—';
      if (typeof raw === 'string') {
        try {
          return JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
          return raw;
        }
      }
      try {
        return JSON.stringify(raw, null, 2);
      } catch {
        return String(raw);
      }
    }

    function renderAuditLogs(logs) {
      if (!auditBodyEl) return;
      if (!logs.length) {
        auditBodyEl.replaceChildren(
          el('tr', null, el('td', { colspan: '5', className: 'muted', text: 'No audit logs match this filter.' }))
        );
        return;
      }

      auditBodyEl.replaceChildren(
        ...logs.map((entry) => {
          const detailsText = formatDetails(entry.details ?? entry.detailsJson);
          return el(
            'tr',
            null,
            el('td', { className: 'cell-sub', text: formatDate(entry.createdAt) }),
            el('td', { className: 'cell-primary', text: entry.actorUsername || 'system' }),
            el('td', null, badge(entry.action || 'action', 'info')),
            el(
              'td',
              { className: 'cell-sub mono' },
              entry.targetType ? `${entry.targetType}${entry.targetId ? `:${entry.targetId}` : ''}` : '—'
            ),
            el(
              'td',
              null,
              detailsText && detailsText !== '—' && detailsText !== '{}'
                ? el('pre', { className: 'audit-details', text: detailsText })
                : el('span', { className: 'muted-xs', text: '—' })
            )
          );
        })
      );
    }

    async function loadBackups() {
      renderBackups(await api.listBackups());
    }

    async function loadAudit() {
      const logs = await api.listAuditLogs({
        limit: auditLimit,
        action: auditAction.trim() || undefined,
      });
      if (!unmounted) renderAuditLogs(logs);
    }

    function buildUI() {
      // Backups card
      const createBackupBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          onClick: () => {
            withBusy(createBackupBtn, async () => {
              try {
                const res = await api.createBackup();
                toast(`Backup created: ${res?.fileName || res?.filename || res?.backup?.fileName || 'snapshot saved'}.`, 'ok');
                await loadBackups();
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        },
        icon('database', 14),
        el('span', { text: 'Create Backup' })
      );

      backupsBodyEl = el('tbody');
      const backupsCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'SQLite Backups' }),
            el('p', { className: 'card-subtitle', text: 'Online consistent snapshot via better-sqlite3 backup API' })
          ),
          createBackupBtn
        ),
        el(
          'div',
          { className: 'table-wrap' },
          el(
            'table',
            { className: 'data-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, 'Filename'),
                el('th', { className: 'col-num' }, 'Size'),
                el('th', null, 'Created')
              )
            ),
            backupsBodyEl
          )
        )
      );

      // Maintenance card
      const makeActionCard = ({ title, desc, buttonLabel, danger, onConfirm }) => {
        const btn = el('button', {
          type: 'button',
          className: `btn ${danger ? 'btn-danger' : 'btn-secondary'} btn-sm`,
          text: buttonLabel,
          onClick: () => {
            withBusy(btn, async () => {
              const ok = await confirmDialog({
                title: `${buttonLabel}?`,
                message: desc,
                confirmLabel: buttonLabel,
                danger,
              });
              if (!ok) return;
              try {
                const msg = await onConfirm();
                toast(msg, 'ok');
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        });

        return el(
          'div',
          { className: 'subcard' },
          el('div', { className: 'row-between' }, el('strong', { text: title }), btn),
          el('p', { className: 'muted-xs', text: desc })
        );
      };

      const maintenanceCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          null,
          el('h2', { className: 'card-title', text: 'Database & Cache Maintenance' }),
          el('p', { className: 'card-subtitle', text: 'Safe recovery and optimization operations' })
        ),
        makeActionCard({
          title: 'Rebuild FTS5 Search Index',
          desc: 'Re-indexes all tracks into the SQLite full-text search table. Run if search results ever feel stale.',
          buttonLabel: 'Rebuild FTS5',
          danger: false,
          onConfirm: async () => {
            const r = await api.rebuildFts();
            return `FTS5 rebuilt (${r?.indexedCount ?? r?.count ?? 'ok'} tracks indexed).`;
          },
        }),
        makeActionCard({
          title: 'Vacuum Database',
          desc: 'Reclaims free SQLite pages and rebuilds the FTS5 index safely afterward. May briefly lock writes.',
          buttonLabel: 'Vacuum DB',
          danger: false,
          onConfirm: async () => {
            const r = await api.vacuum();
            const before = Number(r?.beforeBytes);
            const after = Number(r?.afterBytes);
            const reclaimed = Number.isFinite(before) && Number.isFinite(after) ? Math.max(0, before - after) : 0;
            const delta = Number.isFinite(before) && Number.isFinite(after)
              ? ` (${formatBytes(before)} → ${formatBytes(after)}${reclaimed > 0 ? `, reclaimed ${formatBytes(reclaimed)}` : ''})`
              : '';
            return `Database vacuum completed${delta}.`;
          },
        }),
        makeActionCard({
          title: 'Clear Cover Cache',
          desc: 'Deletes cached cover thumbnails on disk (remote discover covers and derived artwork will re-cache on demand).',
          buttonLabel: 'Clear Cache',
          danger: true,
          onConfirm: async () => {
            const r = await api.clearCoverCache();
            return `Cover cache cleared (${r?.filesRemoved ?? r?.deletedFiles ?? 0} files, ${formatBytes(r?.bytesFreed ?? r?.freedBytes ?? 0)} freed).`;
          },
        })
      );

      // Settings card
      recStatusRootEl = el('div');
      settingsRootEl = el('div', null, el('div', { className: 'skeleton' }));
      const settingsCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          null,
          el('h2', { className: 'card-title', text: 'Server Settings' }),
          el('p', { className: 'card-subtitle', text: 'Persistent non-secret runtime configuration stored in SQLite' })
        ),
        recStatusRootEl,
        settingsRootEl
      );

      // Audit logs card
      auditActionInput = el('input', {
        type: 'search',
        placeholder: 'Filter by action (e.g. root.delete, user.update)...',
        value: auditAction,
        onInput: (e) => { auditAction = e.target.value; },
      });

      const limitSel = el(
        'select',
        {
          className: 'select-compact',
          onChange: (e) => {
            auditLimit = Number(e.target.value) || 100;
            loadAudit().catch((err) => toast(err.message, 'error'));
          },
        },
        el('option', { value: '50', text: '50 rows' }),
        el('option', { value: '100', text: '100 rows' }),
        el('option', { value: '250', text: '250 rows' })
      );
      limitSel.value = String(auditLimit);

      const filterBtn = el('button', { type: 'submit', className: 'btn btn-secondary btn-sm', text: 'Filter' });
      const auditForm = el(
        'form',
        {
          className: 'row',
          onSubmit: (e) => {
            e.preventDefault();
            withBusy(filterBtn, () => loadAudit().catch((err) => toast(err.message, 'error')));
          },
        },
        el('div', { className: 'input-with-icon grow' }, el('span', { className: 'input-icon' }, icon('search', 15)), auditActionInput),
        limitSel,
        filterBtn
      );

      auditBodyEl = el('tbody');
      const auditCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Audit Logs' }),
            el('p', { className: 'card-subtitle', text: 'Immutable log of administrative mutations' })
          )
        ),
        auditForm,
        el(
          'div',
          { className: 'table-wrap' },
          el(
            'table',
            { className: 'data-table' },
            el(
              'thead',
              null,
              el(
                'tr',
                null,
                el('th', null, 'Timestamp'),
                el('th', null, 'Actor'),
                el('th', null, 'Action'),
                el('th', null, 'Target'),
                el('th', null, 'Details')
              )
            ),
            auditBodyEl
          )
        )
      );

      container.replaceChildren(
        el('div', { className: 'grid-2' }, backupsCard, maintenanceCard),
        settingsCard,
        auditCard
      );
    }

    async function refresh() {
      const [backupsRes, settingsRes, rootsRes, auditRes, recOvRes] = await Promise.allSettled([
        api.listBackups(),
        api.getSettings(),
        api.listRoots(),
        api.listAuditLogs({ limit: auditLimit, action: auditAction.trim() || undefined }),
        api.getRecOverview(),
      ]);
      if (unmounted) return;

      if (backupsRes.status === 'fulfilled') renderBackups(backupsRes.value);
      if (rootsRes.status === 'fulfilled') roots = rootsRes.value;
      if (recOvRes.status === 'fulfilled') recOverview = recOvRes.value;
      if (settingsRes.status === 'fulfilled') {
        settings = settingsRes.value?.settings || settingsRes.value || {};
        renderSettings();
      }
      renderRecStatusBar();
      if (auditRes.status === 'fulfilled') renderAuditLogs(auditRes.value);
    }

    return {
      id: 'system',
      title: 'System & Maintenance',
      subtitle: 'Backups, database maintenance, runtime settings, and audit logs',
      async mount(target, context) {
        container = target;
        ctx = context || null;
        unmounted = false;
        buildUI();
        await refresh();
      },
      refresh,
      focusSearch() {
        auditActionInput?.focus();
      },
      unmount() {
        unmounted = true;
      },
    };
  }

  window.MWL_VIEWS = window.MWL_VIEWS || {};
  window.MWL_VIEWS.system = createSystemView;
})();
