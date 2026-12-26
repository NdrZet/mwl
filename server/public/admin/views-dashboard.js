(() => {
  'use strict';

  const {
    el,
    badge,
    progressBar,
    formatBytes,
    formatNumber,
    formatUptime,
    formatListeningTime,
    formatDate,
    withBusy,
    toast,
    confirmDialog,
  } = window.MWL_DOM;
  const { api } = window.MWL_API;
  const { renderAreaChart, renderFormatBreakdown } = window.MWL_CHARTS;

  function statusVariant(status) {
    if (status === 'completed') return 'ok';
    if (status === 'failed') return 'bad';
    if (status === 'cancelled') return '';
    return 'warn';
  }

  function createDashboardView() {
    let container = null;
    let ctx = null;
    let pollTimer = null;
    let chartMode = 'area';
    let lastOverview = null;
    let lastAnalytics = null;
    let roots = [];
    let selectedRootId = '';
    let forceRescan = false;
    let unmounted = false;

    let kpiRoot = null;
    let formatRoot = null;
    let chartRoot = null;
    let scanSelect = null;
    let scanJobsRoot = null;
    let auditRoot = null;
    let startScanBtn = null;

    function stopPolling() {
      if (pollTimer !== null) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    function ensurePolling(active) {
      if (unmounted) {
        stopPolling();
        return;
      }
      if (active && pollTimer === null) {
        pollTimer = setInterval(() => {
          pollScannerAndStatus().catch(() => {});
        }, 2000);
      } else if (!active) {
        stopPolling();
      }
    }

    async function pollScannerAndStatus() {
      const jobs = await api.listScans();
      if (unmounted) return;
      renderScanJobs(jobs);
      const hasActive = jobs.some((j) => j.status === 'queued' || j.status === 'running');
      ctx?.setScanningState(hasActive);
      if (!hasActive) {
        stopPolling();
        // Refresh overview totals once a scan finishes.
        const ov = await api.overview().catch(() => null);
        if (ov && !unmounted) {
          lastOverview = ov;
          renderKpis(ov);
          renderFormats(ov);
          renderAudit(ov.recentAudit || []);
          ctx?.updateOverviewMeta(ov);
        }
      }
    }

    function renderKpis(ov) {
      if (!kpiRoot || !ov) return;
      const mem = ov.memory || {};
      const st = ov.storage || {};
      const t = ov.totals || {};

      const cards = [
        { label: 'Uptime', value: formatUptime(ov.uptimeSec), sub: ov.nodeVersion ? `Node ${ov.nodeVersion}` : 'Server process' },
        { label: 'Memory (RSS)', value: formatBytes(mem.rssBytes), sub: `Heap ${formatBytes(mem.heapUsedBytes)} / ${formatBytes(mem.heapTotalBytes)}` },
        { label: 'Audio Storage', value: formatBytes(st.totalAudioBytes), sub: `DB ${formatBytes((st.dbBytes || 0) + (st.walBytes || 0))} · Covers ${formatBytes(st.coverCacheBytes)}` },
        { label: 'Cache Footprint', value: formatBytes(st.cacheBytes), sub: `DB ${formatBytes(st.dbBytes)} · WAL ${formatBytes(st.walBytes)}` },
        {
          label: 'Available Tracks',
          value: formatNumber(t.availableTracks),
          sub: t.unavailableTracks > 0 ? `${formatNumber(t.unavailableTracks)} unavailable · ${formatNumber(t.tracks)} total` : `${formatNumber(t.tracks)} indexed total`,
        },
        { label: 'Albums & Artists', value: formatNumber(t.albums), sub: `${formatNumber(t.artists)} artists · ${formatNumber(t.playlists)} playlists` },
        { label: 'Users', value: formatNumber(t.users), sub: `${formatNumber(t.activeSessions)} active sessions` },
        { label: 'Total Plays', value: formatNumber(t.totalPlays), sub: `${formatNumber(t.likes)} liked tracks` },
      ];

      kpiRoot.replaceChildren(
        ...cards.map((c) =>
          el(
            'div',
            { className: 'kpi-card' },
            el('div', { className: 'kpi-label', text: c.label }),
            el('div', { className: 'kpi-value', text: c.value }),
            el('div', { className: 'kpi-sub', title: c.sub, text: c.sub })
          )
        )
      );
    }

    function renderFormats(ov) {
      if (!formatRoot) return;
      formatRoot.replaceChildren(renderFormatBreakdown(ov?.formats || []));
    }

    function renderChart(analytics) {
      if (!chartRoot) return;
      const daily = analytics?.dailyPlays || [];
      chartRoot.replaceChildren(
        renderAreaChart({
          data: daily,
          labelKey: 'date',
          valueKey: 'plays',
          secondaryKey: 'listenedSec',
          mode: chartMode,
          formatValue: (v) => `${formatNumber(v)} plays`,
          formatSecondary: (s) => `${formatListeningTime(s)} listened`,
          emptyText: 'No plays recorded over the last 30 days.',
        })
      );
    }

    function renderRootOptions() {
      if (!scanSelect) return;
      const prev = selectedRootId;
      scanSelect.replaceChildren(el('option', { value: '', text: 'All enabled roots' }));
      for (const r of roots) {
        if (!r.isEnabled) continue;
        scanSelect.appendChild(el('option', { value: r.id, text: `${r.label} — ${r.path}` }));
      }
      scanSelect.value = roots.some((r) => r.id === prev && r.isEnabled) ? prev : '';
      selectedRootId = scanSelect.value;
    }

    function renderScanJobs(jobs) {
      if (!scanJobsRoot) return;
      const items = Array.isArray(jobs) ? jobs : [];
      const hasActive = items.some((j) => j.status === 'queued' || j.status === 'running');
      if (startScanBtn) startScanBtn.disabled = hasActive;
      ensurePolling(hasActive);

      if (!items.length) {
        scanJobsRoot.replaceChildren(el('div', { className: 'empty-state', text: 'No library scan jobs yet.' }));
        return;
      }

      scanJobsRoot.replaceChildren(
        ...items.slice(0, 8).map((job) => {
          const isActive = job.status === 'queued' || job.status === 'running';
          const pct = job.totalFiles > 0 ? Math.min(100, Math.round((job.processed / job.totalFiles) * 100)) : 0;

          const cancelBtn = isActive
            ? el('button', {
                type: 'button',
                className: 'btn btn-danger btn-sm',
                text: 'Cancel',
                onClick: (e) => {
                  withBusy(e.currentTarget, async () => {
                    const ok = await confirmDialog({
                      title: 'Cancel library scan?',
                      message: 'The active scanner will stop after finishing its current file.',
                      confirmLabel: 'Cancel Scan',
                      danger: true,
                    });
                    if (!ok) return;
                    try {
                      await api.cancelScan(job.id);
                      toast('Scan cancellation requested.', 'warn');
                      await pollScannerAndStatus();
                    } catch (err) {
                      toast(err.message, 'error');
                    }
                  });
                },
              })
            : null;

          return el(
            'div',
            { className: 'list-item' },
            el(
              'div',
              { className: 'list-item-meta' },
              el(
                'div',
                { className: 'row' },
                el('span', { className: 'list-item-title', text: `${job.processed} / ${job.totalFiles} files` }),
                badge(job.status, statusVariant(job.status)),
                isActive && job.totalFiles > 0 ? el('span', { className: 'mono-sm', text: `${pct}%` }) : null
              ),
              el('span', {
                className: 'list-item-sub',
                text: `+${job.added} added · ${job.updated} updated · ${job.missing} missing · ${formatDate(job.createdAt)}`,
              }),
              job.error ? el('span', { className: 'text-danger', text: job.error }) : null,
              isActive || (job.status === 'completed' && job.totalFiles > 0)
                ? progressBar(job.processed, Math.max(1, job.totalFiles), job.status === 'failed' ? 'error' : isActive ? 'warn' : '')
                : null
            ),
            cancelBtn
          );
        })
      );
    }

    function renderAudit(logs) {
      if (!auditRoot) return;
      const items = Array.isArray(logs) ? logs : [];
      if (!items.length) {
        auditRoot.replaceChildren(el('div', { className: 'empty-state', text: 'No recent administrative actions.' }));
        return;
      }

      auditRoot.replaceChildren(
        ...items.slice(0, 10).map((entry) =>
          el(
            'div',
            { className: 'list-item' },
            el(
              'div',
              { className: 'list-item-meta' },
              el(
                'div',
                { className: 'row' },
                badge(entry.action || 'action', 'info'),
                el('span', { className: 'cell-primary', text: entry.actorUsername || 'system' }),
                entry.targetType ? el('span', { className: 'muted-xs', text: `${entry.targetType}${entry.targetId ? `:${String(entry.targetId).slice(0, 8)}` : ''}` }) : null
              ),
              el('span', { className: 'muted-xs', text: formatDate(entry.createdAt) })
            )
          )
        )
      );
    }

    function buildSkeleton() {
      kpiRoot = el('div', { className: 'kpi-grid' });
      for (let i = 0; i < 8; i += 1) {
        kpiRoot.appendChild(
          el('div', { className: 'kpi-card' }, el('div', { className: 'skeleton' }), el('div', { className: 'skeleton' }))
        );
      }

      formatRoot = el('div', null, el('div', { className: 'skeleton' }));
      chartRoot = el('div', { className: 'chart-box' }, el('div', { className: 'skeleton' }));
      scanSelect = el('select', {
        id: 'dash-scan-root',
        onChange: (e) => { selectedRootId = e.target.value; },
      }, el('option', { value: '', text: 'All enabled roots' }));

      const forceCheckbox = el('input', {
        id: 'dash-scan-force',
        type: 'checkbox',
        checked: forceRescan,
        onChange: (e) => { forceRescan = e.target.checked; },
      });

      startScanBtn = el('button', {
        type: 'submit',
        className: 'btn btn-primary btn-sm',
        text: 'Start Scan',
      });

      const scanForm = el(
        'form',
        {
          className: 'row',
          onSubmit: (e) => {
            e.preventDefault();
            withBusy(startScanBtn, async () => {
              try {
                await api.startScan({
                  rootId: selectedRootId || undefined,
                  forceRescan,
                });
                toast('Library scan started.', 'ok');
                await pollScannerAndStatus();
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        },
        el('div', { className: 'grow' }, scanSelect),
        el('label', { className: 'checkbox-row' }, forceCheckbox, el('span', { text: 'Force' })),
        startScanBtn
      );

      scanJobsRoot = el('div', { className: 'list' });
      auditRoot = el('div', { className: 'list' });

      const areaBtn = el('button', { type: 'button', className: 'pill-btn active', text: 'Area' });
      const barBtn = el('button', { type: 'button', className: 'pill-btn', text: 'Bars' });
      const setMode = (next) => {
        chartMode = next;
        areaBtn.classList.toggle('active', next === 'area');
        barBtn.classList.toggle('active', next === 'bar');
        if (lastAnalytics) renderChart(lastAnalytics);
      };
      areaBtn.addEventListener('click', () => setMode('area'));
      barBtn.addEventListener('click', () => setMode('bar'));

      const playsCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: '30-Day Plays Activity' }),
            el('p', { className: 'card-subtitle', text: 'Daily playback events across all users' })
          ),
          el(
            'div',
            { className: 'row' },
            el('div', { className: 'pill-group' }, areaBtn, barBtn),
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: 'Analytics',
              onClick: () => ctx?.navigate('analytics'),
            })
          )
        ),
        chartRoot
      );

      const formatsCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Audio Formats Breakdown' }),
            el('p', { className: 'card-subtitle', text: 'Distribution by file container and disk footprint' })
          )
        ),
        formatRoot
      );

      const scannerCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Live Library Scanner' }),
            el('p', { className: 'card-subtitle', text: 'Polls automatically every 2 seconds while active' })
          )
        ),
        scanForm,
        scanJobsRoot
      );

      const auditCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Recent Audit Activity' }),
            el('p', { className: 'card-subtitle', text: 'Latest administrative actions' })
          ),
          el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'All logs',
            onClick: () => ctx?.navigate('system'),
          })
        ),
        auditRoot
      );

      container.replaceChildren(
        kpiRoot,
        formatsCard,
        playsCard,
        el('div', { className: 'grid-asymmetric' }, scannerCard, auditCard)
      );
    }

    async function refresh() {
      const [ovRes, analyticsRes, rootsRes] = await Promise.allSettled([
        api.overview(),
        api.analytics(30),
        api.listRoots(),
      ]);
      if (unmounted) return;

      if (rootsRes.status === 'fulfilled') {
        roots = rootsRes.value;
        renderRootOptions();
      }
      if (ovRes.status === 'fulfilled') {
        lastOverview = ovRes.value;
        renderKpis(lastOverview);
        renderFormats(lastOverview);
        renderAudit(lastOverview.recentAudit || []);
        const scannerJobs = [];
        if (lastOverview.scanner?.activeJob) scannerJobs.push(lastOverview.scanner.activeJob);
        if (Array.isArray(lastOverview.scanner?.recentJobs)) {
          for (const j of lastOverview.scanner.recentJobs) {
            if (!scannerJobs.some((x) => x.id === j.id)) scannerJobs.push(j);
          }
        }
        renderScanJobs(scannerJobs);
        ctx?.updateOverviewMeta(lastOverview);
      } else {
        toast(`Failed to load overview: ${ovRes.reason?.message || 'Error'}`, 'error');
      }

      if (analyticsRes.status === 'fulfilled') {
        lastAnalytics = analyticsRes.value;
        renderChart(lastAnalytics);
      } else {
        chartRoot?.replaceChildren(el('div', { className: 'empty-state', text: 'Analytics unavailable.' }));
      }
    }

    return {
      id: 'dashboard',
      title: 'Dashboard',
      subtitle: 'Server health, storage, scanner progress, and recent activity',
      async mount(target, context) {
        container = target;
        ctx = context;
        unmounted = false;
        buildSkeleton();
        await refresh();
      },
      refresh,
      focusSearch() {
        scanSelect?.focus();
      },
      unmount() {
        unmounted = true;
        stopPolling();
      },
    };
  }

  window.MWL_VIEWS = window.MWL_VIEWS || {};
  window.MWL_VIEWS.dashboard = createDashboardView;
})();
