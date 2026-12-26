(() => {
  'use strict';

  const ALLOWED_EXTS = new Set(['.mp3', '.flac', '.m4a', '.ogg', '.opus', '.wav', '.aac', '.webm']);
  const PAGE_SIZE = 50;

  const {
    el,
    icon,
    badge,
    progressBar,
    formatBytes,
    formatDuration,
    formatNumber,
    withBusy,
    toast,
    openModal,
    closeModal,
    confirmDialog,
  } = window.MWL_DOM;
  const { api } = window.MWL_API;

  function fileExt(name) {
    const idx = String(name || '').lastIndexOf('.');
    return idx >= 0 ? String(name).slice(idx).toLowerCase() : '';
  }

  function createLibraryView() {
    let container = null;
    let ctx = null;
    let unmounted = false;
    let roots = [];
    let tracksQuery = '';
    let unavailableOnly = false;
    let offset = 0;
    let totalTracks = 0;
    let searchDebounce = null;
    let uploadQueue = [];
    let uploadCounter = 0;
    let uploadBusy = false;

    let rootsListEl = null;
    let uploadRootSelect = null;
    let uploadQueueEl = null;
    let tracksBodyEl = null;
    let tracksSummaryEl = null;
    let searchInput = null;
    let prevBtn = null;
    let nextBtn = null;
    let purgeBtn = null;

    function renderRoots() {
      if (!rootsListEl || !uploadRootSelect) return;

      const prevRoot = uploadRootSelect.value;
      uploadRootSelect.replaceChildren(el('option', { value: '', text: 'Default enabled root' }));
      for (const r of roots) {
        if (!r.isEnabled) continue;
        uploadRootSelect.appendChild(el('option', { value: r.id, text: `${r.label} (${r.path})` }));
      }
      if (roots.some((r) => r.id === prevRoot && r.isEnabled)) {
        uploadRootSelect.value = prevRoot;
      }

      if (!roots.length) {
        rootsListEl.replaceChildren(el('div', { className: 'empty-state', text: 'No library roots configured yet. Add a folder path above.' }));
        return;
      }

      rootsListEl.replaceChildren(
        ...roots.map((r) => {
          const toggleBtn = el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: r.isEnabled ? 'Disable' : 'Enable',
            onClick: (e) => {
              withBusy(e.currentTarget, async () => {
                try {
                  await api.updateRoot(r.id, { isEnabled: !r.isEnabled });
                  toast(`Root "${r.label}" ${r.isEnabled ? 'disabled' : 'enabled'}.`, 'ok');
                  await loadRoots();
                } catch (err) {
                  toast(err.message, 'error');
                }
              });
            },
          });

          const scanBtn = el('button', {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            text: 'Scan',
            disabled: !r.isEnabled,
            onClick: (e) => {
              withBusy(e.currentTarget, async () => {
                try {
                  await api.startScan({ rootId: r.id, forceRescan: false });
                  toast(`Scan started for "${r.label}".`, 'ok');
                  ctx?.setScanningState(true);
                } catch (err) {
                  toast(err.message, 'error');
                }
              });
            },
          });

          const delBtn = el('button', {
            type: 'button',
            className: 'btn btn-danger btn-sm',
            text: 'Delete',
            onClick: (e) => {
              withBusy(e.currentTarget, async () => {
                const ok = await confirmDialog({
                  title: `Remove root "${r.label}"?`,
                  message: 'Files on disk are never deleted. Removing this root will also remove any indexed tracks under it from the database catalog (playlists/likes referencing them will be cleared).',
                  confirmLabel: 'Remove Root',
                  danger: true,
                  note: r.path,
                });
                if (!ok) return;
                try {
                  await api.deleteRoot(r.id, true);
                  toast(`Root "${r.label}" removed.`, 'ok');
                  await Promise.all([loadRoots(), loadTracks()]);
                } catch (err) {
                  toast(err.message, 'error');
                }
              });
            },
          });

          return el(
            'div',
            { className: 'list-item' },
            el(
              'div',
              { className: 'list-item-meta' },
              el(
                'div',
                { className: 'row' },
                el('span', { className: 'list-item-title', text: r.label }),
                badge(r.isEnabled ? 'enabled' : 'disabled', r.isEnabled ? 'ok' : 'bad')
              ),
              el('span', { className: 'list-item-sub mono', text: r.path })
            ),
            el('div', { className: 'row' }, scanBtn, toggleBtn, delBtn)
          );
        })
      );
    }

    function renderUploadQueue() {
      if (!uploadQueueEl) return;
      if (!uploadQueue.length) {
        uploadQueueEl.replaceChildren();
        return;
      }

      uploadQueueEl.replaceChildren(
        ...uploadQueue.map((item) => {
          const variant = item.status === 'done' ? 'ok' : item.status === 'error' ? 'bad' : item.status === 'uploading' ? 'warn' : '';
          return el(
            'div',
            { className: 'list-item' },
            el(
              'div',
              { className: 'list-item-meta' },
              el(
                'div',
                { className: 'row' },
                el('span', { className: 'list-item-title', text: item.file.name }),
                badge(item.status === 'uploading' ? `${item.progress}%` : item.status, variant)
              ),
              el('span', {
                className: 'list-item-sub',
                text: item.error ? item.error : `${formatBytes(item.file.size)}${item.note ? ` · ${item.note}` : ''}`,
              }),
              item.status === 'uploading' || item.status === 'done' || item.status === 'error'
                ? progressBar(item.progress, 100, item.status === 'error' ? 'error' : item.status === 'uploading' ? 'warn' : '')
                : null
            )
          );
        })
      );
    }

    function enqueueFiles(fileList) {
      const files = Array.from(fileList || []);
      if (!files.length) return;
      let rejected = 0;

      for (const file of files) {
        const ext = fileExt(file.name);
        if (!ALLOWED_EXTS.has(ext)) {
          rejected += 1;
          uploadQueue.unshift({
            id: ++uploadCounter,
            file,
            rootId: '',
            progress: 0,
            status: 'error',
            error: `Unsupported extension "${ext || 'none'}". Allowed: ${Array.from(ALLOWED_EXTS).join(', ')}`,
            note: '',
          });
          continue;
        }
        uploadQueue.unshift({
          id: ++uploadCounter,
          file,
          rootId: uploadRootSelect?.value || '',
          progress: 0,
          status: 'queued',
          error: '',
          note: '',
        });
      }

      if (uploadQueue.length > 25) uploadQueue = uploadQueue.slice(0, 25);
      if (rejected > 0) toast(`${rejected} file(s) skipped due to unsupported format.`, 'warn');
      renderUploadQueue();
      processUploadQueue();
    }

    async function processUploadQueue() {
      if (uploadBusy) return;
      uploadBusy = true;
      let uploadedCount = 0;
      let scanTriggered = false;

      try {
        // Upload queued items oldest-first for predictable order.
        while (!unmounted) {
          const next = [...uploadQueue].reverse().find((item) => item.status === 'queued');
          if (!next) break;
          next.status = 'uploading';
          next.progress = 0;
          renderUploadQueue();

          try {
            const res = await api.uploadTrack({
              file: next.file,
              rootId: next.rootId || undefined,
              onProgress: (pct) => {
                next.progress = pct;
                if (!unmounted) renderUploadQueue();
              },
            });
            next.status = 'done';
            next.progress = 100;
            next.note = res?.scanJobId || res?.scanStarted ? 'Uploaded · auto-scan started' : 'Uploaded';
            if (res?.scanJobId || res?.scanStarted) scanTriggered = true;
            uploadedCount += 1;
          } catch (err) {
            next.status = 'error';
            next.error = err.message;
          }
          renderUploadQueue();
        }
      } finally {
        uploadBusy = false;
      }

      if (uploadedCount > 0 && !unmounted) {
        toast(
          `Uploaded ${uploadedCount} track(s).${scanTriggered ? ' Incremental library scan triggered.' : ''}`,
          'ok'
        );
        if (scanTriggered) ctx?.setScanningState(true);
        setTimeout(() => {
          if (!unmounted) loadTracks().catch(() => {});
        }, 1200);
      }
    }

    function openTrackEditor(track) {
      const titleInput = el('input', { type: 'text', value: track.title || '', required: true });
      const artistInput = el('input', { type: 'text', value: track.artistName || '', required: true });
      const albumInput = el('input', { type: 'text', value: track.albumTitle || '' });
      const genreInput = el('input', { type: 'text', value: track.genre || '' });
      const yearInput = el('input', { type: 'number', min: '1900', max: '2100', value: track.year ?? '' });
      const trackNumInput = el('input', { type: 'number', min: '1', max: '999', value: track.trackNumber ?? '' });
      const discNumInput = el('input', { type: 'number', min: '1', max: '99', value: track.discNumber ?? '' });
      const errEl = el('p', { className: 'form-error hidden', role: 'alert' });

      const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary', text: 'Save Metadata' });
      const cancelBtn = el('button', { type: 'button', className: 'btn btn-ghost', text: 'Cancel', onClick: closeModal });

      const form = el(
        'form',
        {
          id: 'edit-track-form',
          className: 'stack',
          onSubmit: (e) => {
            e.preventDefault();
            errEl.classList.add('hidden');
            withBusy(saveBtn, async () => {
              const payload = {
                title: titleInput.value.trim(),
                artistName: artistInput.value.trim(),
                genre: genreInput.value.trim() || null,
              };
              const albumVal = albumInput.value.trim();
              if (albumVal) payload.albumTitle = albumVal;
              if (yearInput.value !== '') payload.year = Number(yearInput.value);
              if (trackNumInput.value !== '') payload.trackNumber = Number(trackNumInput.value);
              if (discNumInput.value !== '') payload.discNumber = Number(discNumInput.value);
              try {
                await api.updateTrack(track.id, payload);
                closeModal();
                toast(`Updated "${payload.title}".`, 'ok');
                await loadTracks();
              } catch (err) {
                errEl.textContent = err.message;
                errEl.classList.remove('hidden');
              }
            });
          },
        },
        el('label', { className: 'field' }, el('span', { text: 'Title' }), titleInput),
        el('label', { className: 'field' }, el('span', { text: 'Artist' }), artistInput),
        el('label', { className: 'field' }, el('span', { text: 'Album' }), albumInput),
        el(
          'div',
          { className: 'field-grid' },
          el('label', { className: 'field' }, el('span', { text: 'Genre' }), genreInput),
          el('label', { className: 'field' }, el('span', { text: 'Year' }), yearInput),
          el('label', { className: 'field' }, el('span', { text: 'Track #' }), trackNumInput),
          el('label', { className: 'field' }, el('span', { text: 'Disc #' }), discNumInput)
        ),
        track.relPath ? el('p', { className: 'muted-xs mono wrap-anywhere', text: track.relPath }) : null,
        errEl
      );

      saveBtn.setAttribute('form', 'edit-track-form');
      openModal({
        title: 'Edit Track Metadata',
        subtitle: 'Updates database tags, FTS5 search index, and sync timestamp',
        body: form,
        footer: [cancelBtn, saveBtn],
      });
    }

    function renderTracks(items) {
      if (!tracksBodyEl || !tracksSummaryEl) return;
      const start = totalTracks === 0 ? 0 : offset + 1;
      const end = Math.min(totalTracks, offset + items.length);
      tracksSummaryEl.textContent = totalTracks === 0
        ? 'No matching tracks'
        : `Showing ${formatNumber(start)}–${formatNumber(end)} of ${formatNumber(totalTracks)}`;

      if (prevBtn) prevBtn.disabled = offset <= 0;
      if (nextBtn) nextBtn.disabled = offset + PAGE_SIZE >= totalTracks;

      if (!items.length) {
        tracksBodyEl.replaceChildren(
          el('tr', null, el('td', { colspan: '7', className: 'muted', text: unavailableOnly ? 'No unavailable tracks found.' : 'No tracks match your filter.' }))
        );
        return;
      }

      tracksBodyEl.replaceChildren(
        ...items.map((track) => {
          const ext = fileExt(track.relPath || track.mimeType || '').replace('.', '').toUpperCase() ||
            String(track.mimeType || '').split('/').pop()?.toUpperCase() || '—';

          return el(
            'tr',
            null,
            el(
              'td',
              null,
              el('div', { className: 'cell-primary truncate', text: track.title || 'Untitled' }),
              el('div', { className: 'cell-sub truncate', text: track.artistName || 'Unknown artist' })
            ),
            el('td', { className: 'cell-sub truncate', text: track.albumTitle || '—' }),
            el('td', null, badge(ext)),
            el('td', { className: 'col-num mono-sm', text: formatDuration(track.durationSec) }),
            el('td', { className: 'col-num mono-sm', text: formatBytes(track.fileSize) }),
            el('td', null, badge(track.isAvailable ? 'available' : 'missing', track.isAvailable ? 'ok' : 'bad')),
            el(
              'td',
              { className: 'col-actions' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  title: 'Edit metadata',
                  onClick: () => openTrackEditor(track),
                },
                icon('edit', 14),
                el('span', { text: 'Edit' })
              )
            )
          );
        })
      );
    }

    async function loadRoots() {
      roots = await api.listRoots();
      if (!unmounted) renderRoots();
    }

    async function loadTracks() {
      const data = await api.listTracks({
        q: tracksQuery.trim() || undefined,
        unavailableOnly: unavailableOnly ? 'true' : 'false',
        limit: PAGE_SIZE,
        offset,
      });
      if (unmounted) return;
      totalTracks = Number(data?.total) || 0;
      const items = Array.isArray(data?.tracks) ? data.tracks : Array.isArray(data?.items) ? data.items : [];
      renderTracks(items);
    }

    function buildUI() {
      // Roots card
      const labelInput = el('input', { type: 'text', placeholder: 'Primary Music', required: true });
      const pathInput = el('input', { type: 'text', placeholder: 'D:\\Music or /srv/music', required: true });
      const addRootBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Add Root' });

      const handleRootSubmit = (e) => {
        e.preventDefault();
        withBusy(addRootBtn, async () => {
          try {
            await api.createRoot({ label: labelInput.value.trim(), path: pathInput.value.trim() });
            labelInput.value = '';
            pathInput.value = '';
            toast('Library root added.', 'ok');
            await loadRoots();
          } catch (err) {
            toast(err.message, 'error');
          }
        });
      };

      const rootFormWrap = el(
        'form',
        {
          className: 'stack',
          onSubmit: handleRootSubmit,
        },
        el(
          'div',
          { className: 'field-grid' },
          el('label', { className: 'field' }, el('span', { text: 'Label' }), labelInput),
          el('label', { className: 'field' }, el('span', { text: 'Server Directory Path' }), pathInput)
        ),
        el('div', { className: 'row' }, addRootBtn)
      );

      rootsListEl = el('div', { className: 'list' });
      const rootsCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Library Roots' }),
            el('p', { className: 'card-subtitle', text: 'Configure music directories indexed by the scanner' })
          )
        ),
        rootFormWrap,
        rootsListEl
      );

      // Uploader card
      uploadRootSelect = el('select', { id: 'upload-root-select' }, el('option', { value: '', text: 'Default enabled root' }));
      const fileInput = el('input', {
        type: 'file',
        className: 'sr-only',
        multiple: true,
        accept: '.mp3,.flac,.m4a,.ogg,.opus,.wav,.aac,.webm',
        onChange: (e) => {
          enqueueFiles(e.target.files);
          e.target.value = '';
        },
      });
      const dropzone = el(
        'div',
        {
          className: 'dropzone',
          role: 'button',
          tabindex: '0',
          'aria-label': 'Drop audio files here or click to browse',
          onClick: () => fileInput.click(),
          onKeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInput.click();
            }
          },
          onDragover: (e) => {
            e.preventDefault();
            dropzone.classList.add('dragover');
          },
          onDragleave: () => dropzone.classList.remove('dragover'),
          onDrop: (e) => {
            e.preventDefault();
            dropzone.classList.remove('dragover');
            enqueueFiles(e.dataTransfer?.files);
          },
        },
        el('div', { className: 'dropzone-icon' }, icon('upload', 20)),
        el('strong', { text: 'Drag & drop audio files here' }),
        el('span', { className: 'muted-xs', text: 'MP3, FLAC, M4A, OGG, OPUS, WAV, AAC, WEBM · streams directly to server & triggers scan' }),
        fileInput
      );

      uploadQueueEl = el('div', { className: 'list' });
      const clearQueueBtn = el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        text: 'Clear finished',
        onClick: () => {
          uploadQueue = uploadQueue.filter((i) => i.status === 'queued' || i.status === 'uploading');
          renderUploadQueue();
        },
      });

      const uploaderCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Direct Track Upload' }),
            el('p', { className: 'card-subtitle', text: 'Raw binary stream upload into a library root' })
          ),
          clearQueueBtn
        ),
        el('label', { className: 'field' }, el('span', { text: 'Target Library Root' }), uploadRootSelect),
        dropzone,
        uploadQueueEl
      );

      // Tracks browser card
      searchInput = el('input', {
        type: 'search',
        placeholder: 'Search title, artist, album...',
        value: tracksQuery,
        onInput: (e) => {
          tracksQuery = e.target.value;
          offset = 0;
          clearTimeout(searchDebounce);
          searchDebounce = setTimeout(() => {
            loadTracks().catch((err) => toast(err.message, 'error'));
          }, 260);
        },
      });

      const unavailableToggle = el('input', {
        type: 'checkbox',
        checked: unavailableOnly,
        onChange: (e) => {
          unavailableOnly = e.target.checked;
          offset = 0;
          loadTracks().catch((err) => toast(err.message, 'error'));
        },
      });

      purgeBtn = el('button', {
        type: 'button',
        className: 'btn btn-danger btn-sm',
        text: 'Purge Unavailable',
        onClick: (e) => {
          withBusy(e.currentTarget, async () => {
            const ok = await confirmDialog({
              title: 'Purge unavailable tracks?',
              message: 'Permanently removes all indexed tracks marked unavailable (missing on disk) from the catalog, FTS5 index, and playlists.',
              confirmLabel: 'Purge Tracks',
              danger: true,
            });
            if (!ok) return;
            try {
              const res = await api.purgeUnavailable();
              toast(`Purged ${formatNumber(res?.deletedCount || 0)} unavailable track(s).`, 'ok');
              offset = 0;
              await loadTracks();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        },
      });

      tracksSummaryEl = el('span', { className: 'muted-xs', text: 'Loading...' });
      prevBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Prev',
        disabled: true,
        onClick: () => {
          offset = Math.max(0, offset - PAGE_SIZE);
          loadTracks().catch((err) => toast(err.message, 'error'));
        },
      });
      nextBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Next',
        disabled: true,
        onClick: () => {
          offset += PAGE_SIZE;
          loadTracks().catch((err) => toast(err.message, 'error'));
        },
      });

      tracksBodyEl = el('tbody');
      const table = el(
        'table',
        { className: 'data-table' },
        el(
          'thead',
          null,
          el(
            'tr',
            null,
            el('th', null, 'Track / Artist'),
            el('th', null, 'Album'),
            el('th', null, 'Format'),
            el('th', { className: 'col-num' }, 'Duration'),
            el('th', { className: 'col-num' }, 'Size'),
            el('th', null, 'Status'),
            el('th', { className: 'col-actions' }, 'Actions')
          )
        ),
        tracksBodyEl
      );

      const tracksCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Tracks Browser' }),
            el('p', { className: 'card-subtitle', text: 'Search, inspect, edit tags, or clean up missing files' })
          ),
          purgeBtn
        ),
        el(
          'div',
          { className: 'row-between' },
          el('div', { className: 'input-with-icon grow' }, el('span', { className: 'input-icon' }, icon('search', 15)), searchInput),
          el('label', { className: 'checkbox-row' }, unavailableToggle, el('span', { text: 'Unavailable only' }))
        ),
        el('div', { className: 'table-wrap' }, table),
        el(
          'div',
          { className: 'row-between' },
          tracksSummaryEl,
          el('div', { className: 'row' }, prevBtn, nextBtn)
        )
      );

      container.replaceChildren(
        el('div', { className: 'grid-2' }, rootsCard, uploaderCard),
        tracksCard
      );
    }

    async function refresh() {
      const results = await Promise.allSettled([loadRoots(), loadTracks()]);
      for (const r of results) {
        if (r.status === 'rejected' && !unmounted) {
          toast(r.reason?.message || 'Failed to refresh library', 'error');
        }
      }
    }

    return {
      id: 'library',
      title: 'Library & Tracks',
      subtitle: 'Manage storage roots, upload audio files, and edit indexed metadata',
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
        clearTimeout(searchDebounce);
      },
    };
  }

  window.MWL_VIEWS = window.MWL_VIEWS || {};
  window.MWL_VIEWS.library = createLibraryView;
})();
