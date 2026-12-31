(() => {
  'use strict';

  const {
    el,
    icon,
    badge,
    progressBar,
    formatDuration,
    isSafeImageSrc,
    withBusy,
    toast,
    confirmDialog,
  } = window.MWL_DOM;
  const { api } = window.MWL_API;

  function importStatusVariant(status) {
    if (status === 'completed') return 'ok';
    if (status === 'failed') return 'bad';
    if (status === 'cancelled') return '';
    return 'warn';
  }

  function createDiscoverView() {
    let container = null;
    let ctx = null;
    let unmounted = false;
    let jobsPollTimer = null;
    let caps = null;
    let roots = [];
    let settings = {};
    let searchQuery = '';
    let searchType = 'all';
    let allowPreviewFallback = true;
    let lastResults = null;

    let capsBarEl = null;
    let resultsEl = null;
    let jobsBodyEl = null;
    let settingsFormRoot = null;
    let searchInput = null;
    let previewFallbackCb = null;

    function stopPolling() {
      if (jobsPollTimer !== null) {
        clearInterval(jobsPollTimer);
        jobsPollTimer = null;
      }
    }

    function ensurePolling(active) {
      if (unmounted) {
        stopPolling();
        return;
      }
      if (active && jobsPollTimer === null) {
        jobsPollTimer = setInterval(() => {
          loadJobs().catch(() => {});
        }, 2000);
      } else if (!active) {
        stopPolling();
      }
    }

    function renderCapabilities() {
      if (!capsBarEl) return;
      if (!caps) {
        capsBarEl.replaceChildren(badge('Capabilities unavailable', 'bad'));
        return;
      }
      const providers = Array.isArray(caps.providers) ? caps.providers : [];
      capsBarEl.replaceChildren(
        badge(caps.enabled ? 'Discover Enabled' : 'Discover Disabled', caps.enabled ? 'ok' : 'bad'),
        ...providers.map((p) => badge(String(p).toUpperCase(), 'info')),
        badge(caps.canFullStream ? 'Full Streams' : 'Preview 30s', caps.canFullStream ? 'ok' : 'warn'),
        badge(caps.losslessExternalAvailable ? `FLAC (${(caps.losslessProviders || []).join(', ')})` : 'No External FLAC', caps.losslessExternalAvailable ? 'ok' : ''),
        badge(caps.autoPersistStreams ? 'Auto-Persist ON' : 'Auto-Persist OFF', caps.autoPersistStreams ? 'ok' : ''),
        badge(caps.flacOnlySearch ? 'FLAC-Only Search' : 'All Quality Search', caps.flacOnlySearch ? 'info' : ''),
        badge(caps.importerAvailable ? 'yt-dlp / Fetcher Ready' : 'yt-dlp Not Found', caps.importerAvailable ? 'ok' : 'warn'),
        badge(caps.importRootConfigured ? 'Import Root Ready' : 'No Import Root', caps.importRootConfigured ? 'ok' : 'bad')
      );
      if (!caps.importerAvailable) {
        capsBarEl.appendChild(
          el('span', {
            className: 'muted-xs',
            text: 'Full-length import requires yt-dlp configured in Settings; enable preview fallback for 30s clip imports or use direct upload.',
          })
        );
      }
    }

    function makeCover(coverUrl) {
      if (isSafeImageSrc(coverUrl)) {
        const img = el('img', { className: 'discover-cover', src: coverUrl, alt: '', loading: 'lazy' });
        img.addEventListener('error', () => {
          img.replaceWith(el('div', { className: 'discover-cover-fallback', text: '♪' }));
        });
        return img;
      }
      return el('div', { className: 'discover-cover-fallback', text: '♪' });
    }

    function renderResults(data, titleText) {
      if (!resultsEl) return;
      const tracks = Array.isArray(data?.tracks) ? data.tracks : [];
      const artists = Array.isArray(data?.artists) ? data.artists : [];
      const albums = Array.isArray(data?.albums) ? data.albums : [];

      if (!tracks.length && !artists.length && !albums.length) {
        resultsEl.replaceChildren(
          el('div', { className: 'empty-state', text: 'No external results found. Try another search or load Trending.' })
        );
        return;
      }

      const blocks = [];
      if (titleText) {
        blocks.push(el('h3', { className: 'card-title', text: titleText }));
      }

      if (tracks.length) {
        const grid = el('div', { className: 'discover-grid' });
        for (const t of tracks) {
          const playBtn = el(
            'button',
            {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              onClick: () => {
                ctx?.playPreview({
                  key: `${t.provider}:${t.externalId}`,
                  title: t.title,
                  artist: t.artistName || t.artist || 'Unknown',
                  coverUrl: t.coverUrl,
                  streamUrl: t.streamUrl || `/api/v1/discover/stream/${encodeURIComponent(t.provider)}/${encodeURIComponent(t.externalId)}`,
                  isPreview: Boolean(t.isPreview),
                });
              },
            },
            icon('play', 12),
            el('span', { text: 'Play' })
          );

          const importBtn = el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: t.inLibrary ? 'In Library' : 'Import',
            disabled: Boolean(t.inLibrary) || !t.canImport,
            onClick: (e) => {
              withBusy(e.currentTarget, async () => {
                try {
                  const res = await api.discoverImport({
                    provider: t.provider,
                    externalId: t.externalId,
                    title: t.title,
                    artist: t.artistName || t.artist || 'Unknown',
                    album: t.albumTitle || t.album || undefined,
                    coverUrl: t.coverUrl || undefined,
                    allowPreviewFallback,
                  });
                  const job = res?.job;
                  toast(
                    job?.status === 'failed'
                      ? `Import failed: ${job.error || 'Unavailable'}`
                      : `Queued import for "${t.title}".`,
                    job?.status === 'failed' ? 'error' : 'ok'
                  );
                  await loadJobs();
                } catch (err) {
                  toast(err.message, 'error');
                }
              });
            },
          });

          grid.appendChild(
            el(
              'article',
              { className: 'discover-card' },
              el(
                'div',
                { className: 'discover-card-top' },
                makeCover(t.coverUrl),
                el(
                  'div',
                  { className: 'grow stack-sm' },
                  el('div', { className: 'cell-primary truncate', title: t.title, text: t.title }),
                  el('div', { className: 'cell-sub truncate', text: `${t.artistName || t.artist || ''}${t.albumTitle ? ` · ${t.albumTitle}` : ''}` }),
                  el(
                    'div',
                    { className: 'row' },
                    badge(String(t.provider || 'ext').toUpperCase(), 'info'),
                    badge(t.isPreview ? 'Preview 30s' : 'Full', t.isPreview ? 'warn' : 'ok'),
                    t.durationSec ? el('span', { className: 'mono-sm', text: formatDuration(t.durationSec) }) : null
                  )
                )
              ),
              el('div', { className: 'row-between' }, playBtn, importBtn)
            )
          );
        }
        blocks.push(grid);
      }

      if (artists.length) {
        blocks.push(el('h3', { className: 'card-title', text: 'Artists' }));
        blocks.push(
          el(
            'div',
            { className: 'discover-grid' },
            ...artists.map((a) =>
              el(
                'div',
                { className: 'discover-card' },
                el(
                  'div',
                  { className: 'discover-card-top' },
                  makeCover(a.imageUrl),
                  el(
                    'div',
                    { className: 'grow' },
                    el('div', { className: 'cell-primary truncate', text: a.name || 'Artist' }),
                    el('div', { className: 'cell-sub truncate', text: a.genre || a.provider || '' })
                  ),
                  badge(a.inLibrary ? 'In Library' : 'External', a.inLibrary ? 'ok' : '')
                )
              )
            )
          )
        );
      }

      if (albums.length) {
        blocks.push(el('h3', { className: 'card-title', text: 'Albums' }));
        blocks.push(
          el(
            'div',
            { className: 'discover-grid' },
            ...albums.map((a) =>
              el(
                'div',
                { className: 'discover-card' },
                el(
                  'div',
                  { className: 'discover-card-top' },
                  makeCover(a.coverUrl),
                  el(
                    'div',
                    { className: 'grow' },
                    el('div', { className: 'cell-primary truncate', text: a.title || 'Album' }),
                    el('div', { className: 'cell-sub truncate', text: `${a.artistName || a.artist || ''}${(a.releaseYear ?? a.year) ? ` · ${a.releaseYear ?? a.year}` : ''}` })
                  )
                )
              )
            )
          )
        );
      }

      resultsEl.replaceChildren(...blocks);
    }

    function renderJobs(jobs) {
      if (!jobsBodyEl) return;
      const items = Array.isArray(jobs) ? jobs : [];
      const activeCount = items.filter((j) => j.status === 'queued' || j.status === 'running').length;
      ctx?.setImportBadge(activeCount);
      ensurePolling(activeCount > 0);

      if (!items.length) {
        jobsBodyEl.replaceChildren(
          el('tr', null, el('td', { colspan: '6', className: 'muted', text: 'No import jobs queued yet.' }))
        );
        return;
      }

      jobsBodyEl.replaceChildren(
        ...items.map((job) => {
          const isActive = job.status === 'queued' || job.status === 'running';
          const rawProgress = Number(job.progress) || 0;
          const pct = Math.max(0, Math.min(100, rawProgress > 0 && rawProgress <= 1 ? Math.round(rawProgress * 100) : Math.round(rawProgress)));

          return el(
            'tr',
            null,
            el(
              'td',
              null,
              el('div', { className: 'cell-primary truncate', text: job.title || job.externalId }),
              el('div', { className: 'cell-sub truncate', text: `${job.artist || ''}${job.provider ? ` · ${String(job.provider).toUpperCase()}` : ''}` })
            ),
            el('td', null, badge(job.mode || 'none', job.mode === 'full' ? 'ok' : job.mode === 'preview' ? 'warn' : '')),
            el('td', null, badge(job.status, importStatusVariant(job.status))),
            el(
              'td',
              null,
              el(
                'div',
                { className: 'stack-sm' },
                progressBar(job.status === 'completed' ? 100 : pct, 100, job.status === 'failed' ? 'error' : isActive ? 'warn' : ''),
                el('span', { className: 'mono-sm', text: `${job.status === 'completed' ? 100 : pct}%` })
              )
            ),
            el(
              'td',
              { className: 'cell-sub wrap-anywhere', title: job.error || '' },
              job.error ? el('span', { className: 'text-danger', text: job.error }) : job.localTrackId ? el('span', { className: 'text-accent', text: 'Linked to library' }) : el('span', { text: '—' })
            ),
            el(
              'td',
              { className: 'col-actions' },
              el('button', {
                type: 'button',
                className: 'btn btn-danger btn-sm',
                text: isActive ? 'Cancel' : 'Delete',
                onClick: (e) => {
                  withBusy(e.currentTarget, async () => {
                    const ok = await confirmDialog({
                      title: isActive ? 'Cancel import job?' : 'Delete import job record?',
                      message: `Remove "${job.title || job.externalId}" from the import queue?`,
                      confirmLabel: isActive ? 'Cancel Job' : 'Delete',
                      danger: true,
                    });
                    if (!ok) return;
                    try {
                      await api.deleteImportJob(job.id);
                      toast(isActive ? 'Import cancelled.' : 'Import job deleted.', 'ok');
                      await loadJobs();
                    } catch (err) {
                      toast(err.message, 'error');
                    }
                  });
                },
              })
            )
          );
        })
      );
    }

    function renderSettingsForm() {
      if (!settingsFormRoot) return;
      const enabledCb = el('input', { type: 'checkbox', checked: Boolean(settings.discoverEnabled ?? true) });
      const previewCb = el('input', { type: 'checkbox', checked: Boolean(settings.allowPreviewImport ?? false) });
      const autoPersistCb = el('input', { type: 'checkbox', checked: Boolean(settings.autoPersistStreams ?? true) });
      const flacOnlyCb = el('input', { type: 'checkbox', checked: Boolean(settings.flacOnlySearch ?? false) });
      const providerSel = el(
        'select',
        null,
        el('option', { value: 'deezer', text: 'Deezer' }),
        el('option', { value: 'itunes', text: 'iTunes' })
      );
      providerSel.value = settings.discoverDefaultProvider || 'deezer';

      const losslessSel = el(
        'select',
        null,
        el('option', { value: 'none', text: 'Disabled (standard full stream / preview)' }),
        el('option', { value: 'slskd', text: 'Soulseek (slskd REST API, true FLAC)' })
      );
      losslessSel.value = settings.losslessProvider || 'none';

      const importRootSel = el('select', null, el('option', { value: '', text: 'Auto (first enabled root)' }));
      for (const r of roots) {
        importRootSel.appendChild(el('option', { value: r.id, text: `${r.label} (${r.path})` }));
      }
      importRootSel.value = settings.importRootId || '';

      const ytDlpInput = el('input', {
        type: 'text',
        placeholder: 'Optional path to yt-dlp binary',
        value: settings.ytDlpPath || '',
      });

      const slskdUrlInput = el('input', {
        type: 'text',
        placeholder: 'http://127.0.0.1:5030',
        value: settings.slskdUrl || '',
      });

      const slskdDirInput = el('input', {
        type: 'text',
        placeholder: 'Path to slskd downloads directory',
        value: settings.slskdDownloadDir || '',
      });

      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Save Discover Settings' });

      const form = el(
        'form',
        {
          className: 'stack',
          onSubmit: (e) => {
            e.preventDefault();
            withBusy(saveBtn, async () => {
              try {
                const updated = await api.updateSettings({
                  discoverEnabled: enabledCb.checked,
                  discoverDefaultProvider: providerSel.value,
                  importRootId: importRootSel.value || null,
                  allowPreviewImport: previewCb.checked,
                  autoPersistStreams: autoPersistCb.checked,
                  flacOnlySearch: flacOnlyCb.checked,
                  ytDlpPath: ytDlpInput.value.trim() || null,
                  losslessProvider: losslessSel.value,
                  slskdUrl: slskdUrlInput.value.trim() || null,
                  slskdDownloadDir: slskdDirInput.value.trim() || null,
                });
                settings = updated?.settings || updated || settings;
                allowPreviewFallback = Boolean(previewCb.checked);
                if (previewFallbackCb) previewFallbackCb.checked = allowPreviewFallback;
                toast('Discovery settings saved.', 'ok');
                caps = await api.discoverCapabilities().catch(() => caps);
                renderCapabilities();
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        },
        el(
          'div',
          { className: 'row' },
          el('label', { className: 'checkbox-row' }, enabledCb, el('span', { text: 'Enable external discovery' })),
          el('label', { className: 'checkbox-row' }, autoPersistCb, el('span', { text: 'Auto-persist played streams' })),
          el('label', { className: 'checkbox-row' }, flacOnlyCb, el('span', { text: 'Strict FLAC-only search' })),
          el('label', { className: 'checkbox-row' }, previewCb, el('span', { text: 'Allow 30s preview imports' }))
        ),
        el(
          'div',
          { className: 'field-grid' },
          el('label', { className: 'field' }, el('span', { text: 'Default Provider' }), providerSel),
          el('label', { className: 'field' }, el('span', { text: 'Import Library Root' }), importRootSel),
          el('label', { className: 'field' }, el('span', { text: 'yt-dlp Executable Path' }), ytDlpInput),
          el('label', { className: 'field' }, el('span', { text: 'Lossless FLAC Provider' }), losslessSel),
          el('label', { className: 'field' }, el('span', { text: 'slskd Base URL' }), slskdUrlInput),
          el('label', { className: 'field' }, el('span', { text: 'slskd Downloads Directory' }), slskdDirInput)
        ),
        el(
          'div',
          { className: 'row-between' },
          badge(
            settings.slskdApiKeyConfigured ? 'SLSKD_API_KEY configured via env' : 'SLSKD_API_KEY not set in env',
            settings.slskdApiKeyConfigured ? 'ok' : 'warn'
          ),
          saveBtn
        )
      );

      settingsFormRoot.replaceChildren(form);
    }

    async function runSearch(btn) {
      const q = searchQuery.trim();
      if (!q) {
        await loadTrending(btn);
        return;
      }
      const task = async () => {
        try {
          lastResults = await api.discoverSearch({ q, type: searchType, limit: 20 });
          if (!unmounted) renderResults(lastResults, `Results for "${q}"`);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      if (btn) await withBusy(btn, task);
      else await task();
    }

    async function loadTrending(btn) {
      const task = async () => {
        try {
          const res = await api.discoverTrending(16);
          lastResults = { tracks: res?.tracks || [], artists: [], albums: [] };
          if (!unmounted) renderResults(lastResults, `Trending on ${String(res?.provider || 'Catalog').toUpperCase()}`);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
      if (btn) await withBusy(btn, task);
      else await task();
    }

    async function loadJobs() {
      const jobs = await api.listImportJobs();
      if (!unmounted) renderJobs(jobs);
    }

    function buildUI() {
      capsBarEl = el('div', { className: 'row' });

      searchInput = el('input', {
        type: 'search',
        placeholder: 'Search Deezer / iTunes tracks, artists, albums...',
        value: searchQuery,
        onInput: (e) => { searchQuery = e.target.value; },
      });

      const typeSelect = el(
        'select',
        {
          className: 'select-compact',
          onChange: (e) => { searchType = e.target.value; },
        },
        el('option', { value: 'all', text: 'All' }),
        el('option', { value: 'track', text: 'Tracks' }),
        el('option', { value: 'artist', text: 'Artists' }),
        el('option', { value: 'album', text: 'Albums' })
      );
      typeSelect.value = searchType;

      const searchBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Search' });
      const trendingBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Load Trending',
        onClick: () => loadTrending(trendingBtn),
      });

      previewFallbackCb = el('input', {
        type: 'checkbox',
        checked: allowPreviewFallback,
        onChange: (e) => { allowPreviewFallback = e.target.checked; },
      });

      const searchForm = el(
        'form',
        {
          className: 'row',
          onSubmit: (e) => {
            e.preventDefault();
            runSearch(searchBtn);
          },
        },
        el('div', { className: 'input-with-icon grow' }, el('span', { className: 'input-icon' }, icon('search', 15)), searchInput),
        typeSelect,
        searchBtn,
        trendingBtn
      );

      resultsEl = el('div', { className: 'stack' }, el('div', { className: 'empty-state', text: 'Loading trending tracks...' }));

      const searchCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'External Catalog Search' }),
            el('p', { className: 'card-subtitle', text: 'Preview via authenticated server proxy and queue imports into your library' })
          ),
          el('label', { className: 'checkbox-row' }, previewFallbackCb, el('span', { text: 'Allow preview fallback' }))
        ),
        capsBarEl,
        searchForm,
        resultsEl
      );

      jobsBodyEl = el('tbody');
      const jobsCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Live Import Jobs Queue' }),
            el('p', { className: 'card-subtitle', text: 'Polls automatically every 2 seconds while jobs run' })
          )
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
                el('th', null, 'Track'),
                el('th', null, 'Mode'),
                el('th', null, 'Status'),
                el('th', null, 'Progress'),
                el('th', null, 'Result / Error'),
                el('th', { className: 'col-actions' }, 'Actions')
              )
            ),
            jobsBodyEl
          )
        )
      );

      settingsFormRoot = el('div');
      const settingsCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Discovery & Import Settings' }),
            el('p', { className: 'card-subtitle', text: 'Changes persist in SQLite server_settings immediately' })
          )
        ),
        settingsFormRoot
      );

      container.replaceChildren(searchCard, jobsCard, settingsCard);
    }

    async function refresh() {
      const [capsRes, jobsRes, settingsRes, rootsRes] = await Promise.allSettled([
        api.discoverCapabilities(),
        api.listImportJobs(),
        api.getSettings(),
        api.listRoots(),
      ]);
      if (unmounted) return;

      caps = capsRes.status === 'fulfilled' ? capsRes.value : null;
      renderCapabilities();

      if (rootsRes.status === 'fulfilled') roots = rootsRes.value;
      if (settingsRes.status === 'fulfilled') {
        settings = settingsRes.value?.settings || settingsRes.value || {};
        if (typeof settings.allowPreviewImport === 'boolean') {
          allowPreviewFallback = settings.allowPreviewImport;
          if (previewFallbackCb) previewFallbackCb.checked = allowPreviewFallback;
        }
      }
      renderSettingsForm();

      if (jobsRes.status === 'fulfilled') renderJobs(jobsRes.value);
      if (!lastResults && caps?.enabled !== false) {
        await loadTrending();
      } else if (caps?.enabled === false) {
        resultsEl?.replaceChildren(el('div', { className: 'empty-state', text: 'External discovery is currently disabled in settings.' }));
      }
    }

    return {
      id: 'discover',
      title: 'Discover & Imports',
      subtitle: 'Search online catalogs, preview tracks, and monitor import jobs',
      async mount(target, context) {
        container = target;
        ctx = context;
        unmounted = false;
        buildUI();
        await refresh();
      },
      refresh,
      focusSearch() {
        searchInput?.focus();
      },
      unmount() {
        unmounted = true;
        stopPolling();
      },
    };
  }

  window.MWL_VIEWS = window.MWL_VIEWS || {};
  window.MWL_VIEWS.discover = createDiscoverView;
})();
