(() => {
  'use strict';

  const {
    el,
    svgEl,
    icon,
    badge,
    progressBar,
    formatNumber,
    formatDuration,
    formatDate,
    isSafeImageSrc,
    withBusy,
    toast,
    confirmDialog,
    openModal,
    closeModal,
  } = window.MWL_DOM;
  const { api } = window.MWL_API;
  const { renderAreaChart } = window.MWL_CHARTS;

  const PRESETS = {
    balanced: {
      label: 'Balanced',
      desc: 'Default blend of personal taste, CF, content tags, and fresh discovery.',
      values: {
        recExplorationWeight: 0.35,
        recDiversityStrength: 0.45,
        recCfWeight: 0.35,
        recContentWeight: 0.30,
        recGraphWeight: 0.20,
        recAudioWeight: 0.15,
        recCooldownHours: 6,
        recExternalSlotRatio: 0.20,
      },
    },
    discovery: {
      label: 'Discovery',
      desc: 'Higher novelty, artist graph expansion, longer repeat cooldown, and more external tracks.',
      values: {
        recExplorationWeight: 0.65,
        recDiversityStrength: 0.65,
        recCfWeight: 0.25,
        recContentWeight: 0.30,
        recGraphWeight: 0.30,
        recAudioWeight: 0.15,
        recCooldownHours: 24,
        recExternalSlotRatio: 0.35,
      },
    },
    familiar: {
      label: 'Familiar',
      desc: 'Leans on favorites, high-affinity library tracks, and shorter repeat cooldown.',
      values: {
        recExplorationWeight: 0.15,
        recDiversityStrength: 0.25,
        recCfWeight: 0.40,
        recContentWeight: 0.35,
        recGraphWeight: 0.10,
        recAudioWeight: 0.15,
        recCooldownHours: 2,
        recExternalSlotRatio: 0.10,
      },
    },
    community: {
      label: 'Community',
      desc: 'Boosts multi-user collaborative filtering and shared playlist/session patterns.',
      values: {
        recExplorationWeight: 0.40,
        recDiversityStrength: 0.50,
        recCfWeight: 0.55,
        recContentWeight: 0.20,
        recGraphWeight: 0.15,
        recAudioWeight: 0.10,
        recCooldownHours: 8,
        recExternalSlotRatio: 0.15,
      },
    },
  };

  const SLIDER_SPECS = [
    { key: 'recExplorationWeight', label: 'Exploration Weight', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'recDiversityStrength', label: 'Diversity (MMR)', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'recCfWeight', label: 'CF Weight', min: 0, max: 1, step: 0.05, fmt: (v) => Number(v).toFixed(2) },
    { key: 'recContentWeight', label: 'Content Weight', min: 0, max: 1, step: 0.05, fmt: (v) => Number(v).toFixed(2) },
    { key: 'recGraphWeight', label: 'Artist Graph Weight', min: 0, max: 1, step: 0.05, fmt: (v) => Number(v).toFixed(2) },
    { key: 'recAudioWeight', label: 'Audio / Mood Weight', min: 0, max: 1, step: 0.05, fmt: (v) => Number(v).toFixed(2) },
    { key: 'recCooldownHours', label: 'Cooldown Hours', min: 0, max: 168, step: 1, fmt: (v) => `${Math.round(v)}h` },
    { key: 'recExternalSlotRatio', label: 'External Slot Ratio', min: 0, max: 0.5, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
    { key: 'recDailyMixCount', label: 'Daily Mix Count', min: 1, max: 6, step: 1, fmt: (v) => `${Math.round(v)} mixes` },
  ];

  const SURFACE_LABELS = {
    home: 'Home Feed',
    mix: 'Made For You Mixes',
    radio: 'Radio',
    because_you_listened: 'Because You Listened',
    search: 'Search',
    library: 'Library',
    trending: 'Trending',
    autoplay: 'Autoplay',
    unknown: 'Unspecified / Legacy',
  };

  const JOB_KIND_LABELS = {
    rebuild_index: 'Rebuild CF & Graph',
    enrich_metadata: 'Enrich Metadata & Graph',
    audio_analysis: 'Audio Analysis (FFmpeg)',
  };

  const BREAKDOWN_FIELDS = [
    { key: 'userAffinity', label: 'Personal Affinity', kind: 'pos', color: '#1ed760' },
    { key: 'cfScore', label: 'Item-Item CF', kind: 'pos', color: '#60a5fa' },
    { key: 'contentScore', label: 'Content / Tags', kind: 'pos', color: '#a78bfa' },
    { key: 'graphScore', label: 'Artist Graph', kind: 'pos', color: '#2dd4bf' },
    { key: 'audioScore', label: 'Audio / Mood', kind: 'pos', color: '#f472b6' },
    { key: 'timeContextBoost', label: 'Time Context', kind: 'pos', color: '#38bdf8' },
    { key: 'noveltyBoost', label: 'Novelty / Rediscovery', kind: 'pos', color: '#fbbf24' },
    { key: 'popularityPrior', label: 'Popularity Prior', kind: 'pos', color: '#94a3b8' },
    { key: 'explorationJitter', label: 'Exploration', kind: 'signed', color: '#818cf8' },
    { key: 'cooldownPenalty', label: 'Cooldown', kind: 'neg', color: '#f59e0b' },
    { key: 'skipPenalty', label: 'Skip Penalty', kind: 'neg', color: '#fb923c' },
    { key: 'feedbackPenalty', label: 'Feedback Penalty', kind: 'neg', color: '#f15e6c' },
    { key: 'diversityPenalty', label: 'Diversity (MMR)', kind: 'neg', color: '#e879f9' },
  ];

  const MOOD_OPTIONS = [
    { value: '', label: 'Any mood' },
    { value: 'chill', label: 'Chill' },
    { value: 'energetic', label: 'Energetic' },
    { value: 'focus', label: 'Focus' },
    { value: 'workout', label: 'Workout' },
    { value: 'melancholic', label: 'Melancholic' },
    { value: 'upbeat', label: 'Upbeat' },
    { value: 'late_night', label: 'Late Night' },
  ];

  function toRatePct(val) {
    const n = Number(val);
    if (!Number.isFinite(n)) return 0;
    const pct = n <= 1 ? n * 100 : n;
    return Math.max(0, Math.min(100, pct));
  }

  function formatPct(val, decimals = 1) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '—';
    return `${toRatePct(n).toFixed(decimals)}%`;
  }

  function safeRatioPct(part, total) {
    const p = Number(part) || 0;
    const t = Number(total) || 0;
    if (t <= 0) return 0;
    return Math.max(0, Math.min(100, (p / t) * 100));
  }

  function jobStatusVariant(status) {
    if (status === 'completed') return 'ok';
    if (status === 'failed') return 'bad';
    if (status === 'cancelled') return '';
    return 'warn';
  }

  function formatReasonCode(code) {
    if (!code) return 'match';
    return String(code).replace(/_/g, ' ');
  }

  function formatSurfaceLabel(surface) {
    const key = String(surface || 'unknown');
    return SURFACE_LABELS[key] || key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function formatSigned(val) {
    const n = Number(val);
    if (!Number.isFinite(n) || Math.abs(n) < 0.0005) return '0.000';
    return `${n > 0 ? '+' : ''}${n.toFixed(3)}`;
  }

  function makeMiniBreakdownSvg(breakdown) {
    const b = breakdown || {};
    const width = 148;
    const height = 14;
    const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      width,
      height,
      className: 'rec-mini-svg',
      role: 'img',
      'aria-label': 'Score contribution summary',
    });

    svg.appendChild(svgEl('rect', { x: 0, y: 2, width, height: 10, rx: 5, fill: '#232323' }));

    const positiveParts = [];
    let posSum = 0;
    let negSum = 0;
    for (const f of BREAKDOWN_FIELDS) {
      const raw = Number(b[f.key]) || 0;
      if (f.kind === 'neg') {
        const mag = Math.abs(raw);
        if (mag > 0.001) negSum += mag;
      } else if (raw > 0.001) {
        positiveParts.push({ color: f.color, val: raw, label: f.label });
        posSum += raw;
      } else if (raw < -0.001) {
        negSum += Math.abs(raw);
      }
    }

    const totalMag = posSum + negSum;
    if (totalMag <= 0.001) return svg;

    let x = 0;
    for (const p of positiveParts) {
      const segW = (p.val / totalMag) * width;
      if (segW >= 0.8) {
        svg.appendChild(
          svgEl('rect', {
            x: x.toFixed(1),
            y: 2,
            width: Math.max(1.5, segW).toFixed(1),
            height: 10,
            fill: p.color,
          })
        );
      }
      x += segW;
    }

    if (negSum > 0.001) {
      const negW = Math.max(2, (negSum / totalMag) * width);
      svg.appendChild(
        svgEl('rect', {
          x: Math.max(0, width - negW).toFixed(1),
          y: 2,
          width: Math.min(width, negW).toFixed(1),
          height: 10,
          fill: '#f15e6c',
          opacity: '0.88',
        })
      );
    }

    return svg;
  }

  function createRecommendationsView() {
    let container = null;
    let ctx = null;
    let unmounted = false;
    let activeTab = 'overview';

    // Data cache
    let overview = null;
    let analytics = null;
    let analyticsDays = 30;
    let analyticsTrendMetric = 'completionRate';
    let settings = {};
    let jobs = [];
    let jobsKindFilter = '';
    let forceReprocess = false;
    let users = [];

    // Polling
    let jobsPollTimer = null;

    // Inspector state
    let inspectUserId = '';
    let inspectMode = 'home';
    let inspectSeedTrackId = '';
    let inspectSeedArtistId = '';
    let inspectMood = '';
    let inspectLocalHour = '';
    let inspectLimit = 20;
    let inspectIncludeExternal = true;
    let inspectUseExplorationOverride = false;
    let inspectExplorationOverride = 0.35;
    let inspectResult = null;
    let inspectSimilarResult = null;
    let expandedRanks = new Set();

    // DOM anchors
    let tabsBarEl = null;
    let overviewPanelEl = null;
    let analyticsPanelEl = null;
    let tuningPanelEl = null;
    let inspectorPanelEl = null;

    let overviewKpiRoot = null;
    let coverageRoot = null;
    let providersRoot = null;

    let analyticsKpiRoot = null;
    let analyticsSurfacesRoot = null;
    let analyticsTrendRoot = null;
    let analyticsTagsRoot = null;
    let analyticsAudioRoot = null;

    let tuningFormRoot = null;
    let jobsBodyEl = null;
    let jobsActiveBadgeEl = null;

    let inspectorFormRoot = null;
    let inspectorOutputRoot = null;
    let inspectorTrackInput = null;
    let inspectorArtistInput = null;

    function stopPolling() {
      if (jobsPollTimer !== null) {
        clearInterval(jobsPollTimer);
        jobsPollTimer = null;
      }
    }

    function ensurePolling(hasActive) {
      if (unmounted) {
        stopPolling();
        return;
      }
      if (hasActive && jobsPollTimer === null) {
        jobsPollTimer = setInterval(() => {
          pollJobs().catch(() => {});
        }, 2500);
      } else if (!hasActive) {
        stopPolling();
      }
    }

    async function pollJobs() {
      const latest = await api.getRecJobs(jobsKindFilter || undefined, 25);
      if (unmounted) return;
      const hadActive = jobs.some((j) => j.status === 'queued' || j.status === 'running');
      jobs = latest;
      renderJobsTable();
      const stillActive = jobs.some((j) => j.status === 'queued' || j.status === 'running');
      if (hadActive && !stillActive) {
        const ov = await api.getRecOverview().catch(() => null);
        if (ov && !unmounted) {
          overview = ov;
          renderOverview();
        }
      }
    }

    function updateTabVisibility() {
      if (!tabsBarEl) return;
      const btns = tabsBarEl.querySelectorAll('.rec-tab-btn');
      for (const b of btns) {
        b.classList.toggle('active', b.dataset.tab === activeTab);
      }
      overviewPanelEl?.classList.toggle('hidden', activeTab !== 'overview');
      analyticsPanelEl?.classList.toggle('hidden', activeTab !== 'analytics');
      tuningPanelEl?.classList.toggle('hidden', activeTab !== 'tuning');
      inspectorPanelEl?.classList.toggle('hidden', activeTab !== 'inspector');
    }

    function switchTab(tabId) {
      activeTab = tabId;
      updateTabVisibility();
    }

    function makeThumb(url, fallbackChar = '♪', round = false) {
      if (isSafeImageSrc(url)) {
        const img = el('img', {
          className: `thumb-sm ${round ? 'round' : ''}`,
          src: url,
          alt: '',
          loading: 'lazy',
        });
        img.addEventListener('error', () => {
          img.replaceWith(el('div', { className: `thumb-fallback ${round ? 'round' : ''}`, text: fallbackChar }));
        });
        return img;
      }
      return el('div', { className: `thumb-fallback ${round ? 'round' : ''}`, text: fallbackChar });
    }

    // ===== Section A: Engine Overview & Metadata Coverage =====
    function renderOverview() {
      if (!overviewKpiRoot || !coverageRoot || !providersRoot) return;
      if (!overview) {
        overviewKpiRoot.replaceChildren(
          el('div', { className: 'empty-state', text: 'Recommendation overview unavailable. Ensure v2 recommendation endpoints are online.' })
        );
        coverageRoot.replaceChildren();
        providersRoot.replaceChildren();
        return;
      }

      const cov = overview.coverage || {};
      const graph = overview.graph || {};
      const enr = overview.enrichment || {};
      const totalTracks = Number(cov.totalAvailableTracks) || 0;
      const totalArtists = Number(cov.totalActiveArtists) || 0;

      const kpis = [
        {
          label: 'Indexed Tracks',
          value: formatNumber(totalTracks),
          sub: `${formatNumber(graph.trackStatsRows)} with global stats · ${formatNumber(totalArtists)} active artists`,
        },
        {
          label: 'Item-Item CF Pairs',
          value: formatNumber(graph.itemSimilarityEdges),
          sub: `${formatNumber(graph.userTrackStatsRows)} user-track affinity rows`,
        },
        {
          label: 'Artist Graph Edges',
          value: formatNumber(graph.artistSimilarityEdges),
          sub: `${formatNumber(cov.artistsWithLocalRelations)} local external links`,
        },
        {
          label: 'Active Taste Profiles',
          value: formatNumber(graph.userProfilesCount),
          sub:
            (Number(graph.dirtyProfilesCount) || 0) > 0
              ? `${formatNumber(graph.dirtyProfilesCount)} pending rebuild`
              : 'All profiles up to date',
        },
        {
          label: 'Home Cache Entries',
          value: formatNumber(graph.cachedHomesCount),
          sub: `TTL ${formatNumber(enr.homeCacheTtlSec)}s · Auto-rebuild ${formatNumber(enr.rebuildIntervalMinutes)}m`,
        },
        {
          label: 'Negative Feedback Rules',
          value: formatNumber(graph.activeFeedbackCount),
          sub: 'Dislikes, hides & less-like-this',
        },
      ];

      overviewKpiRoot.replaceChildren(
        ...kpis.map((k) =>
          el(
            'div',
            { className: 'kpi-card' },
            el('div', { className: 'kpi-label', text: k.label }),
            el('div', { className: 'kpi-value', text: k.value }),
            el('div', { className: 'kpi-sub', title: k.sub, text: k.sub })
          )
        )
      );

      const meters = [
        {
          label: 'Genre Coverage',
          count: cov.tracksWithGenre,
          total: totalTracks,
          detail: `${formatNumber(cov.tracksWithGenre)} / ${formatNumber(totalTracks)} tracks`,
          variant: '',
        },
        {
          label: 'Multi-Genre Tags',
          count: cov.tracksWithMultiGenre,
          total: totalTracks,
          detail: `${formatNumber(cov.tracksWithMultiGenre)} / ${formatNumber(totalTracks)} tracks`,
          variant: 'info',
        },
        {
          label: 'BPM Tags',
          count: cov.tracksWithBpm,
          total: totalTracks,
          detail: `${formatNumber(cov.tracksWithBpm)} / ${formatNumber(totalTracks)} tracks`,
          variant: 'purple',
        },
        {
          label: 'FFmpeg Audio Features (LUFS / Energy)',
          count: cov.tracksWithAudioFeatures,
          total: totalTracks,
          detail: `${formatNumber(cov.tracksWithAudioFeatures)} / ${formatNumber(totalTracks)} tracks`,
          variant: 'teal',
        },
        {
          label: 'Artist Relations Graph',
          count: cov.artistsWithRelations,
          total: totalArtists,
          detail: `${formatNumber(cov.artistsWithRelations)} / ${formatNumber(totalArtists)} artists (${formatNumber(cov.artistsWithLocalRelations)} local)`,
          variant: '',
        },
        {
          label: 'MusicBrainz IDs',
          count: cov.tracksWithMbid,
          total: totalTracks,
          detail: `${formatNumber(cov.tracksWithMbid)} / ${formatNumber(totalTracks)} tracks`,
          variant: 'warn',
        },
      ];

      coverageRoot.replaceChildren(
        el(
          'div',
          { className: 'coverage-grid' },
          ...meters.map((m) => {
            const pct = safeRatioPct(m.count, m.total);
            return el(
              'div',
              { className: 'coverage-item' },
              el(
                'div',
                { className: 'coverage-head' },
                el('span', { className: 'cell-primary', text: m.label }),
                el('span', { className: 'mono-sm', text: `${pct.toFixed(1)}%` })
              ),
              progressBar(pct, 100, m.variant),
              el('span', { className: 'muted-xs', text: m.detail })
            );
          })
        ),
        el(
          'div',
          { className: 'row' },
          badge(`Release Year: ${safeRatioPct(cov.tracksWithYear, totalTracks).toFixed(1)}% (${formatNumber(cov.tracksWithYear)})`, ''),
          badge(`Track Tags: ${safeRatioPct(cov.tracksWithTags, totalTracks).toFixed(1)}% (${formatNumber(cov.tracksWithTags)})`, ''),
          badge(`Artist Tags: ${safeRatioPct(cov.artistsWithTags, totalArtists).toFixed(1)}% (${formatNumber(cov.artistsWithTags)})`, '')
        )
      );

      const extOn = Boolean(enr.externalMetadataEnabled);
      const discoverOn = Boolean(settings.discoverEnabled ?? true);
      const lastfmConfigured = Boolean(enr.lastfmConfigured ?? settings.lastfmConfigured);

      const providerBadges = [
        badge(
          enr.ffmpegAvailable
            ? enr.audioAnalysisEnabled
              ? 'FFmpeg Audio Analysis: Ready'
              : 'FFmpeg Available (Disabled)'
            : 'FFmpeg Not Found (Tag Fallback)',
          enr.ffmpegAvailable && enr.audioAnalysisEnabled ? 'ok' : enr.ffmpegAvailable ? '' : 'warn'
        ),
        badge(
          extOn && discoverOn
            ? 'Deezer: Enabled'
            : discoverOn
              ? 'Deezer: Discover Only'
              : 'Deezer: Offline',
          extOn && discoverOn ? 'ok' : discoverOn ? 'info' : ''
        ),
        badge(extOn ? 'TheAudioDB: Enabled' : 'TheAudioDB: Disabled', extOn ? 'ok' : ''),
        badge(
          extOn && enr.listenBrainzEnabled
            ? 'MusicBrainz / ListenBrainz: Enabled'
            : 'MusicBrainz / ListenBrainz: Disabled',
          extOn && enr.listenBrainzEnabled ? 'ok' : ''
        ),
        badge(
          !lastfmConfigured
            ? 'Last.fm: Set LASTFM_API_KEY in .env'
            : extOn && enr.lastfmEnabled
              ? 'Last.fm: Configured & Enabled'
              : 'Last.fm: Configured (Disabled)',
          !lastfmConfigured ? 'warn' : extOn && enr.lastfmEnabled ? 'ok' : ''
        ),
      ];

      providersRoot.replaceChildren(
        el('div', { className: 'row' }, ...providerBadges),
        el(
          'div',
          { className: 'grid-3' },
          el(
            'div',
            { className: 'subcard' },
            el('span', { className: 'muted-xs', text: 'Last Index Rebuild' }),
            el('strong', { className: 'mono', text: formatDate(overview.lastIndexRebuildAt) })
          ),
          el(
            'div',
            { className: 'subcard' },
            el('span', { className: 'muted-xs', text: 'Last Metadata Enrichment' }),
            el('strong', { className: 'mono', text: formatDate(overview.lastEnrichmentAt) })
          ),
          el(
            'div',
            { className: 'subcard' },
            el('span', { className: 'muted-xs', text: 'Last Audio Analysis' }),
            el('strong', { className: 'mono', text: formatDate(overview.lastAudioAnalysisAt) })
          )
        )
      );
    }

    // ===== Section B: Quality Analytics =====
    function renderAnalytics() {
      if (!analyticsKpiRoot || !analyticsSurfacesRoot || !analyticsTrendRoot) return;
      if (!analytics) {
        analyticsKpiRoot.replaceChildren(
          el('div', { className: 'empty-state', text: 'Recommendation quality analytics unavailable.' })
        );
        analyticsSurfacesRoot.replaceChildren();
        analyticsTrendRoot.replaceChildren();
        analyticsTagsRoot?.replaceChildren();
        analyticsAudioRoot?.replaceChildren();
        return;
      }

      const totals = analytics.totals || {};
      const feedbackRows = Array.isArray(analytics.feedbackBreakdown) ? analytics.feedbackBreakdown : [];
      const feedbackTotal = feedbackRows.reduce((sum, r) => sum + (Number(r.count) || 0), 0);
      const dislikeCount = feedbackRows.filter((r) => r.feedback === 'dislike').reduce((s, r) => s + (Number(r.count) || 0), 0);
      const hideCount = feedbackRows.filter((r) => r.feedback === 'hide').reduce((s, r) => s + (Number(r.count) || 0), 0);
      const lessCount = feedbackRows.filter((r) => r.feedback === 'less_like_this').reduce((s, r) => s + (Number(r.count) || 0), 0);

      analyticsKpiRoot.replaceChildren(
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: `Completion Rate (${analyticsDays}d)` }),
          el('div', { className: 'kpi-value text-accent', text: formatPct(totals.completionRate) }),
          el('div', { className: 'kpi-sub', text: `${formatNumber(totals.completed)} / ${formatNumber(totals.plays)} plays completed` })
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: 'Early Skip Rate' }),
          el('div', { className: 'kpi-value', text: formatPct(totals.skipRate) }),
          el('div', { className: 'kpi-sub', text: `${formatNumber(totals.skipped)} early skips` })
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: 'Fast Skip Rate (<10s)' }),
          el('div', { className: 'kpi-value', text: formatPct(totals.fastSkipRate) }),
          el('div', { className: 'kpi-sub', text: `${formatNumber(totals.fastSkipped)} immediate skips` })
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: 'Active Listeners' }),
          el('div', { className: 'kpi-value', text: formatNumber(totals.activeUsers) }),
          el('div', {
            className: 'kpi-sub',
            text: `${formatNumber(totals.uniqueTracksPlayed)} tracks · ${formatPct(totals.catalogCoverageRatio)} catalog · ${formatNumber(totals.externalPlays)} ext`,
          })
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: 'Negative Feedback' }),
          el('div', { className: 'kpi-value', text: formatNumber(feedbackTotal) }),
          el('div', {
            className: 'kpi-sub',
            text: `${formatNumber(dislikeCount)} dislikes · ${formatNumber(hideCount)} hides · ${formatNumber(lessCount)} less-like`,
          })
        )
      );

      // Surface breakdown
      const surfaces = Array.isArray(analytics.bySurface) ? analytics.bySurface : [];
      if (!surfaces.length) {
        analyticsSurfacesRoot.replaceChildren(
          el('div', { className: 'empty-state', text: `No attributed playback events in the last ${analyticsDays} days.` })
        );
      } else {
        const tbody = el(
          'tbody',
          null,
          ...surfaces.map((s) => {
            const compPct = toRatePct(s.completionRate);
            const skipPct = toRatePct(s.skipRate);
            const fastPct = toRatePct(s.fastSkipRate);
            return el(
              'tr',
              null,
              el(
                'td',
                null,
                el('div', { className: 'cell-primary', text: formatSurfaceLabel(s.surface) }),
                el('div', { className: 'mono-sm', text: s.surface || 'unknown' })
              ),
              el('td', { className: 'col-num mono', text: formatNumber(s.plays) }),
              el('td', { className: 'col-num' }, badge(`${compPct.toFixed(1)}%`, compPct >= 65 ? 'ok' : compPct >= 45 ? 'warn' : 'bad')),
              el('td', { className: 'col-num' }, badge(`${skipPct.toFixed(1)}%`, skipPct <= 20 ? 'ok' : skipPct <= 35 ? 'warn' : 'bad')),
              el('td', { className: 'col-num mono-sm', text: `${fastPct.toFixed(1)}%` }),
              el('td', { className: 'col-num mono-sm', text: formatDuration(s.avgListenedSec) }),
              el(
                'td',
                { className: 'col-surface-bars' },
                el(
                  'div',
                  { className: 'surface-bar-pair' },
                  el(
                    'div',
                    { className: 'surface-bar-row' },
                    el('span', { className: 'muted-xs', text: 'Comp' }),
                    progressBar(compPct, 100, '')
                  ),
                  el(
                    'div',
                    { className: 'surface-bar-row' },
                    el('span', { className: 'muted-xs', text: 'Skip' }),
                    progressBar(skipPct, 100, 'error')
                  )
                )
              )
            );
          })
        );

        analyticsSurfacesRoot.replaceChildren(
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
                  el('th', null, 'Surface'),
                  el('th', { className: 'col-num' }, 'Plays'),
                  el('th', { className: 'col-num' }, 'Completion'),
                  el('th', { className: 'col-num' }, 'Early Skip'),
                  el('th', { className: 'col-num' }, 'Fast Skip'),
                  el('th', { className: 'col-num' }, 'Avg Listen'),
                  el('th', null, 'Completion vs Skip')
                )
              ),
              tbody
            )
          )
        );
      }

      // Daily quality chart
      const dailyRaw = Array.isArray(analytics.dailyQuality) ? analytics.dailyQuality : [];
      const dailyNormalized = dailyRaw.map((d) => ({
        date: d.date,
        plays: Number(d.plays) || 0,
        completionPct: Number(toRatePct(d.completionRate).toFixed(1)),
        skipPct: Number(toRatePct(d.skipRate).toFixed(1)),
      }));
      const isCompletion = analyticsTrendMetric === 'completionRate';
      analyticsTrendRoot.replaceChildren(
        renderAreaChart({
          data: dailyNormalized,
          labelKey: 'date',
          valueKey: isCompletion ? 'completionPct' : 'skipPct',
          secondaryKey: 'plays',
          mode: 'area',
          color: isCompletion ? '#1ed760' : '#f15e6c',
          formatValue: (v) => `${Number(v).toFixed(1)}% ${isCompletion ? 'completed' : 'skipped'}`,
          formatAxis: (v) => `${Math.round(v)}%`,
          formatSecondary: (v) => `${formatNumber(v)} plays`,
          emptyText: `No daily quality metrics recorded in the last ${analyticsDays} days.`,
        })
      );

      // Top enriched tags
      const topTags = Array.isArray(analytics.topEnrichedTags) ? analytics.topEnrichedTags : [];
      if (analyticsTagsRoot) {
        analyticsTagsRoot.replaceChildren(
          topTags.length
            ? el(
                'div',
                { className: 'chip-list' },
                ...topTags.slice(0, 24).map((t) =>
                  el(
                    'span',
                    { className: 'chip', title: `${t.trackCount} tracks · ${t.artistCount} artists` },
                    el('span', { text: t.tag }),
                    el('span', { className: 'mono-sm', text: `${formatNumber(t.trackCount)}t / ${formatNumber(t.artistCount)}a` })
                  )
                )
              )
            : el('div', { className: 'empty-state', text: 'No enriched genre or mood tags indexed yet.' })
        );
      }

      // Audio feature distributions
      const dist = analytics.audioFeatureDistributions || {};
      const tempoBuckets = Array.isArray(dist.tempoBuckets) ? dist.tempoBuckets : [];
      const energyHist = Array.isArray(dist.energyHistogram) ? dist.energyHistogram : [];
      if (analyticsAudioRoot) {
        const blocks = [];
        if (tempoBuckets.length) {
          const maxTempo = Math.max(1, ...tempoBuckets.map((b) => Number(b.count) || 0));
          blocks.push(
            el(
              'div',
              { className: 'stack-sm' },
              el('span', { className: 'cell-primary', text: 'Tempo Buckets' }),
              ...tempoBuckets.map((b) =>
                el(
                  'div',
                  { className: 'dist-row' },
                  el('span', { className: 'dist-label', text: b.bucket }),
                  progressBar(Number(b.count) || 0, maxTempo, 'purple'),
                  el('span', { className: 'mono-sm dist-count', text: formatNumber(b.count) })
                )
              )
            )
          );
        }
        if (energyHist.length) {
          const maxEnergy = Math.max(1, ...energyHist.map((b) => Number(b.count) || 0));
          blocks.push(
            el(
              'div',
              { className: 'stack-sm' },
              el('span', { className: 'cell-primary', text: 'Energy Histogram' }),
              ...energyHist.map((b) =>
                el(
                  'div',
                  { className: 'dist-row' },
                  el('span', { className: 'dist-label mono-sm', text: b.bucket }),
                  progressBar(Number(b.count) || 0, maxEnergy, 'teal'),
                  el('span', { className: 'mono-sm dist-count', text: formatNumber(b.count) })
                )
              )
            )
          );
        }
        analyticsAudioRoot.replaceChildren(
          blocks.length
            ? el('div', { className: 'stack' }, ...blocks)
            : el('div', { className: 'empty-state', text: 'Run Audio Analysis to populate tempo and energy distributions.' })
        );
      }
    }

    // ===== Section C: Algorithm Tuning & Background Jobs =====
    function renderTuningForm() {
      if (!tuningFormRoot) return;
      const enr = overview?.enrichment || {};
      const lastfmConfigured = Boolean(settings.lastfmConfigured ?? enr.lastfmConfigured);
      const ffmpegAvailable = enr.ffmpegAvailable !== undefined ? Boolean(enr.ffmpegAvailable) : true;

      let selectedPreset = PRESETS[settings.recPreset] ? settings.recPreset : 'balanced';
      const sliderInputs = new Map();
      const sliderLabels = new Map();
      const presetBtns = new Map();

      const customBadge = badge('Custom weights', 'warn');

      function matchesPreset(presetKey) {
        const spec = PRESETS[presetKey]?.values;
        if (!spec) return false;
        for (const [k, target] of Object.entries(spec)) {
          const inp = sliderInputs.get(k);
          if (!inp) continue;
          if (Math.abs(Number(inp.value) - Number(target)) > 0.005) return false;
        }
        return true;
      }

      function syncPresetHighlight() {
        for (const [key, btn] of presetBtns.entries()) {
          btn.classList.toggle('active', key === selectedPreset);
        }
        customBadge.classList.toggle('hidden', matchesPreset(selectedPreset));
      }

      const presetGrid = el('div', { className: 'preset-grid' });
      for (const [key, meta] of Object.entries(PRESETS)) {
        const btn = el(
          'button',
          {
            type: 'button',
            className: `preset-btn ${selectedPreset === key ? 'active' : ''}`,
            onClick: () => {
              selectedPreset = key;
              for (const [sk, sval] of Object.entries(meta.values)) {
                const inp = sliderInputs.get(sk);
                const valEl = sliderLabels.get(sk);
                const spec = SLIDER_SPECS.find((s) => s.key === sk);
                if (inp) inp.value = String(sval);
                if (valEl && spec) valEl.textContent = spec.fmt(sval);
              }
              syncPresetHighlight();
            },
          },
          el('strong', { text: meta.label }),
          el('span', { className: 'muted-xs', text: meta.desc })
        );
        presetBtns.set(key, btn);
        presetGrid.appendChild(btn);
      }

      const sliderGrid = el('div', { className: 'slider-grid' });
      for (const spec of SLIDER_SPECS) {
        const fallback = PRESETS.balanced.values[spec.key] ?? (spec.key === 'recDailyMixCount' ? 4 : spec.min);
        const curVal = Number.isFinite(Number(settings[spec.key])) ? Number(settings[spec.key]) : fallback;
        const valSpan = el('span', { className: 'slider-val mono-sm', text: spec.fmt(curVal) });
        const input = el('input', {
          type: 'range',
          className: 'range-slider slider-input',
          min: String(spec.min),
          max: String(spec.max),
          step: String(spec.step),
          value: String(curVal),
          'aria-label': spec.label,
          onInput: () => {
            valSpan.textContent = spec.fmt(Number(input.value));
            syncPresetHighlight();
          },
        });
        sliderInputs.set(spec.key, input);
        sliderLabels.set(spec.key, valSpan);

        sliderGrid.appendChild(
          el(
            'div',
            { className: 'slider-field' },
            el('div', { className: 'slider-header' }, el('span', { text: spec.label }), valSpan),
            input
          )
        );
      }

      const extMetaCb = el('input', {
        type: 'checkbox',
        checked: Boolean(settings.externalMetadataEnabled ?? true),
      });
      const listenBrainzCb = el('input', {
        type: 'checkbox',
        checked: Boolean(settings.listenBrainzEnabled ?? true),
      });
      const lastfmCb = el('input', {
        type: 'checkbox',
        checked: lastfmConfigured ? Boolean(settings.lastfmEnabled ?? false) : false,
        disabled: !lastfmConfigured,
      });
      const audioAnalysisCb = el('input', {
        type: 'checkbox',
        checked: Boolean(settings.audioAnalysisEnabled ?? true),
      });

      const lbItem = el(
        'div',
        { className: 'toggle-item' },
        el(
          'label',
          { className: 'checkbox-row' },
          listenBrainzCb,
          el('span', { text: 'MusicBrainz / ListenBrainz' })
        ),
        el('span', { className: 'muted-xs', text: 'Anonymous public MBID/tag & artist similarity enrichment.' })
      );
      const lfmItem = el(
        'div',
        { className: `toggle-item ${!lastfmConfigured ? 'is-disabled' : ''}` },
        el(
          'label',
          { className: 'checkbox-row' },
          lastfmCb,
          el('span', { text: 'Last.fm Metadata & Similar Artists' })
        ),
        el('span', {
          className: 'muted-xs',
          text: lastfmConfigured
            ? 'Read-only tag and similarity lookups using LASTFM_API_KEY.'
            : 'Disabled — set LASTFM_API_KEY in .env to enable Last.fm enrichment.',
        })
      );

      const syncExternalDeps = () => {
        const masterOn = extMetaCb.checked;
        lbItem.classList.toggle('is-disabled', !masterOn);
        listenBrainzCb.disabled = !masterOn;
        lfmItem.classList.toggle('is-disabled', !masterOn || !lastfmConfigured);
        lastfmCb.disabled = !masterOn || !lastfmConfigured;
      };
      extMetaCb.addEventListener('change', syncExternalDeps);
      syncExternalDeps();
      syncPresetHighlight();

      const saveBtn = el('button', {
        type: 'submit',
        className: 'btn btn-primary btn-sm',
        text: 'Save Tuning & Privacy Settings',
      });

      const form = el(
        'form',
        {
          className: 'stack',
          onSubmit: (e) => {
            e.preventDefault();
            withBusy(saveBtn, async () => {
              const payload = {
                recPreset: selectedPreset,
                recExplorationWeight: Number(sliderInputs.get('recExplorationWeight').value),
                recDiversityStrength: Number(sliderInputs.get('recDiversityStrength').value),
                recCfWeight: Number(sliderInputs.get('recCfWeight').value),
                recContentWeight: Number(sliderInputs.get('recContentWeight').value),
                recGraphWeight: Number(sliderInputs.get('recGraphWeight').value),
                recAudioWeight: Number(sliderInputs.get('recAudioWeight').value),
                recCooldownHours: Number(sliderInputs.get('recCooldownHours').value),
                recExternalSlotRatio: Number(sliderInputs.get('recExternalSlotRatio').value),
                recDailyMixCount: Math.round(Number(sliderInputs.get('recDailyMixCount').value)),
                externalMetadataEnabled: extMetaCb.checked,
                listenBrainzEnabled: listenBrainzCb.checked,
                lastfmEnabled: lastfmConfigured ? lastfmCb.checked : false,
                audioAnalysisEnabled: audioAnalysisCb.checked,
              };
              try {
                const updated = await api.updateSettings(payload);
                settings = updated?.settings || updated || { ...settings, ...payload };
                toast('Recommendation settings saved and home cache invalidated.', 'ok');
                const ov = await api.getRecOverview().catch(() => null);
                if (ov && !unmounted) {
                  overview = ov;
                  renderOverview();
                }
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        },
        el(
          'div',
          { className: 'row-between' },
          el('strong', { text: 'Quick Presets' }),
          customBadge
        ),
        presetGrid,
        el('strong', { text: 'Ranking Weights & Quotas' }),
        sliderGrid,
        el('strong', { text: 'Privacy & Enrichment Controls' }),
        el(
          'div',
          { className: 'toggle-list' },
          el(
            'div',
            { className: 'toggle-item' },
            el(
              'label',
              { className: 'checkbox-row' },
              extMetaCb,
              el('span', { text: 'External Metadata Enrichment (Master Switch)' })
            ),
            el('span', {
              className: 'muted-xs',
              text: 'Turn off for strictly offline / air-gapped operation (disables outbound TheAudioDB, Deezer graph, MusicBrainz, and Last.fm calls).',
            })
          ),
          lbItem,
          lfmItem,
          el(
            'div',
            { className: 'toggle-item' },
            el(
              'label',
              { className: 'checkbox-row' },
              audioAnalysisCb,
              el('span', { text: 'FFmpeg Local Audio Analysis (LUFS / LRA / Energy)' })
            ),
            el('span', {
              className: 'muted-xs',
              text: ffmpegAvailable
                ? '100% local offline loudness and energy derivation via FFmpeg EBU R128.'
                : 'FFmpeg binary not detected — falls back cleanly to ID3/Vorbis tag derivation.',
            })
          )
        ),
        el('div', { className: 'row-between' }, el('span', { className: 'muted-xs', text: 'Changes apply immediately to new Home & Radio responses.' }), saveBtn)
      );

      tuningFormRoot.replaceChildren(form);
    }

    function renderJobsTable() {
      if (!jobsBodyEl) return;
      const items = Array.isArray(jobs) ? jobs : [];
      const activeCount = items.filter((j) => j.status === 'queued' || j.status === 'running').length;
      ctx?.setRecJobBadge?.(activeCount);
      if (jobsActiveBadgeEl) {
        jobsActiveBadgeEl.textContent = String(activeCount);
        jobsActiveBadgeEl.classList.toggle('hidden', activeCount === 0);
      }
      ensurePolling(activeCount > 0);

      if (!items.length) {
        jobsBodyEl.replaceChildren(
          el('tr', null, el('td', { colspan: '7', className: 'muted', text: 'No recommendation background jobs recorded yet.' }))
        );
        return;
      }

      jobsBodyEl.replaceChildren(
        ...items.map((job) => {
          const isActive = job.status === 'queued' || job.status === 'running';
          const total = Math.max(0, Number(job.totalItems) || 0);
          const processed = Math.max(0, Number(job.processedItems) || 0);
          const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : job.status === 'completed' ? 100 : 0;

          return el(
            'tr',
            null,
            el(
              'td',
              null,
              el('div', { className: 'cell-primary', text: JOB_KIND_LABELS[job.kind] || job.kind }),
              el('div', { className: 'mono-sm', text: String(job.id || '').slice(0, 8) })
            ),
            el('td', null, badge(job.status, jobStatusVariant(job.status))),
            el(
              'td',
              null,
              el(
                'div',
                { className: 'stack-sm' },
                progressBar(job.status === 'completed' ? Math.max(1, total) : processed, Math.max(1, total), job.status === 'failed' ? 'error' : isActive ? 'warn' : ''),
                el('span', { className: 'mono-sm', text: total > 0 ? `${formatNumber(processed)} / ${formatNumber(total)} (${pct}%)` : `${pct}%` })
              )
            ),
            el(
              'td',
              { className: 'col-num mono-sm' },
              el('span', { className: 'text-accent', text: `${formatNumber(job.succeededItems)} ok` }),
              ' · ',
              el('span', { className: (Number(job.failedItems) || 0) > 0 ? 'text-danger' : 'muted-xs', text: `${formatNumber(job.failedItems)} fail` })
            ),
            el(
              'td',
              { className: 'cell-sub wrap-anywhere', title: job.errorText || job.message || '' },
              job.errorText
                ? el('span', { className: 'text-danger', text: job.errorText })
                : el('span', { text: job.message || '—' })
            ),
            el('td', { className: 'cell-sub', text: formatDate(job.finishedAt || job.startedAt || job.createdAt) }),
            el(
              'td',
              { className: 'col-actions' },
              isActive
                ? el('button', {
                    type: 'button',
                    className: 'btn btn-danger btn-sm',
                    text: 'Cancel',
                    onClick: (e) => {
                      withBusy(e.currentTarget, async () => {
                        try {
                          await api.cancelRecJob(job.id);
                          toast('Cancellation requested.', 'warn');
                          await pollJobs();
                        } catch (err) {
                          toast(err.message, 'error');
                        }
                      });
                    },
                  })
                : el('span', { className: 'muted-xs', text: '—' })
            )
          );
        })
      );
    }

    // ===== Section D: Recommendation Inspector =====
    function openSeedPickerModal() {
      let query = '';
      const searchInput = el('input', {
        type: 'search',
        placeholder: 'Search local tracks by title, artist, or album...',
        onInput: (e) => { query = e.target.value; },
      });
      const resultsBox = el('div', { className: 'stack-sm' }, el('div', { className: 'muted-xs', text: 'Enter a query to find track & artist IDs.' }));

      const runLookup = async (btn) => {
        const task = async () => {
          try {
            const res = await api.listTracks({ q: query.trim() || undefined, limit: 15, offset: 0 });
            const list = Array.isArray(res?.tracks) ? res.tracks : [];
            if (!list.length) {
              resultsBox.replaceChildren(el('div', { className: 'empty-state', text: 'No matching tracks found.' }));
              return;
            }
            resultsBox.replaceChildren(
              ...list.map((t) =>
                el(
                  'div',
                  { className: 'list-item' },
                  el(
                    'div',
                    { className: 'list-item-meta' },
                    el('div', { className: 'list-item-title', text: t.title || 'Untitled' }),
                    el('div', { className: 'list-item-sub', text: `${t.artistName || 'Unknown'} · ${t.albumTitle || ''}` })
                  ),
                  el(
                    'div',
                    { className: 'row' },
                    el('button', {
                      type: 'button',
                      className: 'btn btn-secondary btn-sm',
                      text: 'Use Track',
                      onClick: () => {
                        inspectSeedTrackId = t.id;
                        if (inspectorTrackInput) inspectorTrackInput.value = t.id;
                        closeModal();
                      },
                    }),
                    t.artistId
                      ? el('button', {
                          type: 'button',
                          className: 'btn btn-ghost btn-sm',
                          text: 'Use Artist',
                          onClick: () => {
                            inspectSeedArtistId = t.artistId;
                            if (inspectorArtistInput) inspectorArtistInput.value = t.artistId;
                            closeModal();
                          },
                        })
                      : null
                  )
                )
              )
            );
          } catch (err) {
            toast(err.message, 'error');
          }
        };
        if (btn) await withBusy(btn, task);
        else await task();
      };

      const searchBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm', text: 'Find' });
      const form = el(
        'form',
        {
          className: 'row',
          onSubmit: (e) => {
            e.preventDefault();
            runLookup(searchBtn);
          },
        },
        el('div', { className: 'grow' }, searchInput),
        searchBtn
      );

      openModal({
        title: 'Pick Seed Track or Artist',
        subtitle: 'Select a track or artist from the local library to populate Inspector IDs',
        size: 'lg',
        body: el('div', { className: 'stack' }, form, resultsBox),
      });
      runLookup();
    }

    function renderInspectorForm() {
      if (!inspectorFormRoot) return;
      const userList = Array.isArray(users) ? users : [];
      if (!inspectUserId && userList.length > 0) {
        const cur = ctx?.getCurrentUser?.();
        inspectUserId = userList.find((u) => u.id === cur?.id)?.id || userList[0].id;
      }

      const userSel = el('select', {
        onChange: (e) => { inspectUserId = e.target.value; },
      });
      if (!userList.length) {
        userSel.appendChild(el('option', { value: '', text: 'No users found' }));
      } else {
        for (const u of userList) {
          userSel.appendChild(
            el('option', {
              value: u.id,
              text: `${u.username} (${u.role}${u.playCount !== undefined ? ` · ${formatNumber(u.playCount)} plays` : ''})`,
            })
          );
        }
        userSel.value = inspectUserId;
      }

      const modeSel = el(
        'select',
        {
          onChange: (e) => {
            inspectMode = e.target.value;
            syncModeVisibility();
          },
        },
        el('option', { value: 'home', text: 'Home Feed (home)' }),
        el('option', { value: 'radio', text: 'Radio Queue (radio)' }),
        el('option', { value: 'similar_artists', text: 'Similar Artists (similar_artists)' })
      );
      modeSel.value = inspectMode;

      inspectorTrackInput = el('input', {
        type: 'text',
        placeholder: 'Optional seedTrackId (radio)',
        value: inspectSeedTrackId,
        onInput: (e) => { inspectSeedTrackId = e.target.value; },
      });

      inspectorArtistInput = el('input', {
        type: 'text',
        placeholder: 'Optional seedArtistId (required for similar_artists)',
        value: inspectSeedArtistId,
        onInput: (e) => { inspectSeedArtistId = e.target.value; },
      });

      const moodSel = el(
        'select',
        {
          onChange: (e) => { inspectMood = e.target.value; },
        },
        ...MOOD_OPTIONS.map((m) => el('option', { value: m.value, text: m.label }))
      );
      moodSel.value = inspectMood;

      const hourSel = el(
        'select',
        {
          onChange: (e) => { inspectLocalHour = e.target.value; },
        },
        el('option', { value: '', text: 'Auto (current hour)' }),
        ...Array.from({ length: 24 }, (_, h) =>
          el('option', { value: String(h), text: `${String(h).padStart(2, '0')}:00` })
        )
      );
      hourSel.value = inspectLocalHour;

      const limitInput = el('input', {
        type: 'number',
        min: '5',
        max: '50',
        value: String(inspectLimit),
        onInput: (e) => { inspectLimit = Math.max(5, Math.min(50, Number(e.target.value) || 20)); },
      });

      const expOverrideCb = el('input', {
        type: 'checkbox',
        checked: inspectUseExplorationOverride,
      });
      const expValLabel = el('span', { className: 'mono-sm', text: `${Math.round(inspectExplorationOverride * 100)}%` });
      const expSlider = el('input', {
        type: 'range',
        className: 'range-slider',
        min: '0',
        max: '1',
        step: '0.05',
        value: String(inspectExplorationOverride),
        disabled: !inspectUseExplorationOverride,
        onInput: () => {
          inspectExplorationOverride = Number(expSlider.value);
          expValLabel.textContent = `${Math.round(inspectExplorationOverride * 100)}%`;
        },
      });
      expOverrideCb.addEventListener('change', () => {
        inspectUseExplorationOverride = expOverrideCb.checked;
        expSlider.disabled = !inspectUseExplorationOverride;
      });

      const includeExtCb = el('input', {
        type: 'checkbox',
        checked: inspectIncludeExternal,
        onChange: (e) => { inspectIncludeExternal = e.target.checked; },
      });

      const userField = el('label', { className: 'field' }, el('span', { text: 'Target User' }), userSel);
      const trackField = el('label', { className: 'field' }, el('span', { text: 'Seed Track ID' }), inspectorTrackInput);
      const artistField = el('label', { className: 'field' }, el('span', { text: 'Seed Artist ID' }), inspectorArtistInput);
      const moodField = el('label', { className: 'field' }, el('span', { text: 'Mood Filter' }), moodSel);
      const hourField = el('label', { className: 'field' }, el('span', { text: 'Local Hour' }), hourSel);

      function syncModeVisibility() {
        const isSim = inspectMode === 'similar_artists';
        const isRadio = inspectMode === 'radio';
        userField.classList.toggle('hidden', isSim);
        trackField.classList.toggle('hidden', !isRadio);
        moodField.classList.toggle('hidden', isSim);
        hourField.classList.toggle('hidden', isSim);
      }
      syncModeVisibility();

      const pickSeedBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          onClick: openSeedPickerModal,
        },
        icon('search', 13),
        el('span', { text: 'Pick Track / Artist' })
      );

      const runBtn = el('button', {
        type: 'submit',
        className: 'btn btn-primary btn-sm',
        text: 'Run Inspector',
      });

      const form = el(
        'form',
        {
          className: 'stack',
          onSubmit: (e) => {
            e.preventDefault();
            withBusy(runBtn, async () => {
              try {
                expandedRanks = new Set();
                if (inspectMode === 'similar_artists') {
                  const aid = inspectSeedArtistId.trim();
                  if (!aid) {
                    toast('Provide or pick a Seed Artist ID for Similar Artists mode.', 'warn');
                    return;
                  }
                  inspectResult = null;
                  inspectSimilarResult = await api.getSimilarArtists(aid, {
                    limit: inspectLimit,
                    includeExternal: inspectIncludeExternal ? 'true' : 'false',
                  });
                } else {
                  if (!inspectUserId) {
                    toast('Select a user to inspect.', 'warn');
                    return;
                  }
                  const payload = {
                    userId: inspectUserId,
                    mode: inspectMode,
                    limit: inspectLimit,
                    includeExternal: inspectIncludeExternal,
                  };
                  if (inspectMode === 'radio' && inspectSeedTrackId.trim()) {
                    payload.seedTrackId = inspectSeedTrackId.trim();
                  }
                  if (inspectSeedArtistId.trim()) {
                    payload.seedArtistId = inspectSeedArtistId.trim();
                  }
                  if (inspectMood) {
                    payload.mood = inspectMood;
                  }
                  if (inspectLocalHour !== '') {
                    payload.localHour = Number(inspectLocalHour);
                  }
                  if (inspectUseExplorationOverride) {
                    payload.explorationWeight = inspectExplorationOverride;
                  }
                  inspectSimilarResult = null;
                  inspectResult = await api.inspectRecommendations(payload);
                }
                if (!unmounted) renderInspectorOutput();
              } catch (err) {
                toast(err.message, 'error');
              }
            });
          },
        },
        el(
          'div',
          { className: 'field-grid' },
          userField,
          el('label', { className: 'field' }, el('span', { text: 'Mode' }), modeSel),
          trackField,
          artistField,
          moodField,
          hourField,
          el('label', { className: 'field' }, el('span', { text: 'Result Limit' }), limitInput)
        ),
        el(
          'div',
          { className: 'row-between' },
          el(
            'div',
            { className: 'row' },
            el('label', { className: 'checkbox-row' }, includeExtCb, el('span', { text: 'Include External' })),
            el(
              'div',
              { className: 'inspector-override-box' },
              el('label', { className: 'checkbox-row' }, expOverrideCb, el('span', { text: 'Exploration override' })),
              expSlider,
              expValLabel
            )
          ),
          el('div', { className: 'row' }, pickSeedBtn, runBtn)
        )
      );

      inspectorFormRoot.replaceChildren(form);
    }

    function renderScoreBreakdownDetail(entry) {
      const b = entry.breakdown || {};
      const maxAbs = Math.max(
        0.1,
        ...BREAKDOWN_FIELDS.map((f) => Math.abs(Number(b[f.key]) || 0))
      );

      const items = BREAKDOWN_FIELDS.map((f) => {
        const val = Number(b[f.key]) || 0;
        const mag = Math.abs(val);
        const isPenalty = f.kind === 'neg' || val < 0;
        const displayVal = f.kind === 'neg' && val > 0 ? -val : val;
        const barVariant = isPenalty ? 'error' : f.key === 'cfScore' ? 'info' : f.key === 'contentScore' ? 'purple' : f.key === 'graphScore' ? 'teal' : '';
        return el(
          'div',
          { className: 'breakdown-item' },
          el(
            'div',
            { className: 'row-between' },
            el('span', { className: 'muted-xs', text: f.label }),
            el('span', {
              className: `mono-sm ${displayVal > 0.0005 ? 'breakdown-val-pos' : displayVal < -0.0005 ? 'breakdown-val-neg' : ''}`,
              text: formatSigned(displayVal),
            })
          ),
          progressBar(mag, maxAbs, barVariant)
        );
      });

      const af = entry.audioFeatures || null;
      const tags = Array.isArray(entry.tags) ? entry.tags : [];

      return el(
        'div',
        { className: 'breakdown-panel' },
        el(
          'div',
          { className: 'row-between' },
          el('strong', { text: `Score Breakdown · Total ${Number(b.total || 0).toFixed(3)}` }),
          af
            ? el(
                'div',
                { className: 'row' },
                af.bpm != null ? badge(`${Math.round(af.bpm)} BPM`, 'info') : null,
                af.energy != null ? badge(`Energy ${(Number(af.energy) * 100).toFixed(0)}%`, 'ok') : null,
                af.chill != null ? badge(`Chill ${(Number(af.chill) * 100).toFixed(0)}%`, '') : null,
                af.lufs != null ? badge(`${Number(af.lufs).toFixed(1)} LUFS`, '') : null,
                af.musicalKey ? badge(`Key ${af.musicalKey}`, '') : null,
                af.tempoBucket ? badge(af.tempoBucket, '') : null
              )
            : el('span', { className: 'muted-xs', text: 'No audio features stored for this track' })
        ),
        el('div', { className: 'breakdown-grid' }, ...items),
        tags.length
          ? el(
              'div',
              { className: 'row' },
              el('span', { className: 'muted-xs', text: 'Tags:' }),
              ...tags.slice(0, 12).map((tg) => badge(tg, ''))
            )
          : null
      );
    }

    function renderInspectorOutput() {
      if (!inspectorOutputRoot) return;

      if (inspectSimilarResult) {
        const local = Array.isArray(inspectSimilarResult.local) ? inspectSimilarResult.local : [];
        const external = Array.isArray(inspectSimilarResult.external) ? inspectSimilarResult.external : [];
        const meta = inspectSimilarResult.meta || {};

        inspectorOutputRoot.replaceChildren(
          el(
            'div',
            { className: 'subcard' },
            el(
              'div',
              { className: 'row-between' },
              el('strong', { text: `Similar Artists for ${meta.artistName || inspectSeedArtistId}` }),
              el(
                'div',
                { className: 'row' },
                badge(`${local.length} local`, 'ok'),
                badge(`${external.length} external`, 'info')
              )
            )
          ),
          local.length
            ? el(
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
                      el('th', null, 'Local Artist'),
                      el('th', null, 'Reason'),
                      el('th', { className: 'col-num' }, 'Similarity'),
                      el('th', null, 'Shared Tags'),
                      el('th', { className: 'col-num' }, 'Tracks')
                    )
                  ),
                  el(
                    'tbody',
                    null,
                    ...local.map((a) =>
                      el(
                        'tr',
                        null,
                        el(
                          'td',
                          null,
                          el(
                            'div',
                            { className: 'row-nowrap' },
                            makeThumb(a.coverHash ? `/api/v1/artists/${encodeURIComponent(a.id)}/cover?size=thumb` : null, (a.name || 'A')[0].toUpperCase(), true),
                            el(
                              'div',
                              { className: 'grow' },
                              el('div', { className: 'cell-primary', text: a.name }),
                              el('div', { className: 'muted-xs', text: a.genre || a.id })
                            )
                          )
                        ),
                        el(
                          'td',
                          null,
                          el(
                            'div',
                            { className: 'stack-sm' },
                            a.reasonCode ? badge(formatReasonCode(a.reasonCode), 'info') : null,
                            el('span', { className: 'cell-sub', text: a.reason || '—' })
                          )
                        ),
                        el('td', { className: 'col-num mono', text: a.similarityScore != null ? Number(a.similarityScore).toFixed(3) : '—' }),
                        el(
                          'td',
                          null,
                          Array.isArray(a.sharedTags) && a.sharedTags.length
                            ? el('div', { className: 'row' }, ...a.sharedTags.slice(0, 5).map((t) => badge(t, '')))
                            : el('span', { className: 'muted-xs', text: '—' })
                        ),
                        el('td', { className: 'col-num mono-sm', text: formatNumber(a.trackCount) })
                      )
                    )
                  )
                )
              )
            : el('div', { className: 'empty-state', text: 'No local similar artists found for this seed.' }),
          external.length
            ? el(
                'div',
                { className: 'stack-sm' },
                el('strong', { text: 'External Related Artists' }),
                el(
                  'div',
                  { className: 'chip-list' },
                  ...external.map((ea) =>
                    el(
                      'span',
                      { className: 'chip' },
                      el('span', { text: ea.name }),
                      badge(ea.inLibrary ? 'In Library' : String(ea.provider || ea.source || 'ext').toUpperCase(), ea.inLibrary ? 'ok' : 'info')
                    )
                  )
                )
              )
            : null
        );
        return;
      }

      if (!inspectResult) {
        inspectorOutputRoot.replaceChildren(
          el('div', { className: 'empty-state', text: 'Select a user and click "Run Inspector" to view taste profiles and per-track score breakdowns.' })
        );
        return;
      }

      const res = inspectResult;
      const profile = res.profile || {};
      const energy = profile.energyPreference || {};
      const topArtists = Array.isArray(profile.topArtists) ? profile.topArtists : [];
      const topGenres = Array.isArray(profile.topGenres) ? profile.topGenres : [];
      const topMoods = Array.isArray(profile.topMoods) ? profile.topMoods : [];
      const clusters = Array.isArray(profile.tasteClusters) ? profile.tasteClusters : [];
      const mixSummaries = Array.isArray(res.mixSummaries) ? res.mixSummaries : [];
      const items = Array.isArray(res.items) ? res.items : [];
      const weights = res.effectiveWeights || {};

      const profileCard = el(
        'div',
        { className: 'subcard' },
        el(
          'div',
          { className: 'row-between' },
          el(
            'div',
            { className: 'row' },
            el('strong', { text: `Taste Profile · ${res.username || res.userId}` }),
            badge(profile.isColdStart ? 'Cold Start' : 'Active Profile', profile.isColdStart ? 'warn' : 'ok'),
            weights.preset ? badge(`Preset: ${weights.preset}`, 'info') : null,
            badge(`Mode: ${res.mode}`, '')
          ),
          el('span', { className: 'muted-xs', text: `Generated ${formatDate(res.generatedAt)}` })
        ),
        el(
          'div',
          { className: 'row' },
          badge(`${formatNumber(profile.totalPlays)} plays`, ''),
          badge(`${formatNumber(profile.totalLikes)} likes`, ''),
          badge(`${formatNumber(profile.totalPlaylists)} playlists`, ''),
          badge(`${formatNumber(res.candidateCount)} candidates`, 'info'),
          badge(`${formatNumber(res.filteredByFeedbackCount)} filtered by feedback`, (Number(res.filteredByFeedbackCount) || 0) > 0 ? 'warn' : ''),
          energy.mean != null ? badge(`Avg Energy ${(Number(energy.mean) * 100).toFixed(0)}%`, 'ok') : null,
          energy.chillMean != null ? badge(`Avg Chill ${(Number(energy.chillMean) * 100).toFixed(0)}%`, '') : null,
          energy.bpmMean != null ? badge(`Avg ${Math.round(energy.bpmMean)} BPM`, 'info') : null
        ),
        topArtists.length
          ? el(
              'div',
              { className: 'stack-sm' },
              el('span', { className: 'muted-xs', text: 'Top Artists' }),
              el(
                'div',
                { className: 'chip-list' },
                ...topArtists.slice(0, 8).map((a) =>
                  el(
                    'span',
                    { className: 'chip' },
                    el('span', { text: a.label || a.id }),
                    el('span', { className: 'mono-sm', text: Number(a.weight || 0).toFixed(2) })
                  )
                )
              )
            )
          : null,
        topGenres.length || topMoods.length
          ? el(
              'div',
              { className: 'stack-sm' },
              el('span', { className: 'muted-xs', text: 'Top Genres & Moods' }),
              el(
                'div',
                { className: 'chip-list' },
                ...topGenres.slice(0, 8).map((g) =>
                  el(
                    'span',
                    { className: 'chip' },
                    el('span', { text: g.label || g.id }),
                    el('span', { className: 'mono-sm', text: Number(g.weight || 0).toFixed(2) })
                  )
                ),
                ...topMoods.slice(0, 6).map((m) =>
                  el('span', { className: 'chip chip-accent', text: m.label || m.id })
                )
              )
            )
          : null,
        clusters.length
          ? el(
              'div',
              { className: 'stack-sm' },
              el('span', { className: 'muted-xs', text: 'Taste Clusters' }),
              el(
                'div',
                { className: 'cluster-grid' },
                ...clusters.map((c) =>
                  el(
                    'div',
                    { className: 'cluster-card' },
                    el(
                      'div',
                      { className: 'row-between' },
                      el('strong', { className: 'truncate', text: c.label || c.id }),
                      el('span', { className: 'mono-sm', text: `w ${Number(c.weight || 0).toFixed(2)}` })
                    ),
                    el(
                      'div',
                      { className: 'muted-xs', text: `${(c.seedTags || []).slice(0, 4).join(' · ') || 'Library cluster'}${c.centroidEnergy != null ? ` · Energy ${(c.centroidEnergy * 100).toFixed(0)}%` : ''}` }
                    )
                  )
                )
              )
            )
          : null,
        mixSummaries.length
          ? el(
              'div',
              { className: 'stack-sm' },
              el('span', { className: 'muted-xs', text: 'Generated Mixes' }),
              el(
                'div',
                { className: 'chip-list' },
                ...mixSummaries.map((m) =>
                  el(
                    'span',
                    { className: 'chip', title: m.reason || '' },
                    el('span', { text: m.title }),
                    badge(`${m.trackCount} tracks`, 'info')
                  )
                )
              )
            )
          : null
      );

      if (!items.length) {
        inspectorOutputRoot.replaceChildren(
          profileCard,
          el('div', { className: 'empty-state', text: 'Inspector returned 0 candidate tracks for these parameters.' })
        );
        return;
      }

      const tbody = el('tbody');
      for (const entry of items) {
        const t = entry.track || {};
        const rank = entry.rank ?? 0;
        const isExpanded = expandedRanks.has(rank);

        const toggleRow = () => {
          if (expandedRanks.has(rank)) expandedRanks.delete(rank);
          else expandedRanks.add(rank);
          renderInspectorOutput();
        };

        const coverSrc = t.coverHash && t.id ? `/api/v1/tracks/${encodeURIComponent(t.id)}/cover?size=thumb` : null;
        const af = entry.audioFeatures || null;

        tbody.appendChild(
          el(
            'tr',
            { className: isExpanded ? 'inspector-row-open' : '' },
            el('td', { className: 'col-num mono', text: String(rank) }),
            el(
              'td',
              null,
              el(
                'div',
                { className: 'row-nowrap' },
                makeThumb(coverSrc, '♪', false),
                el(
                  'div',
                  { className: 'grow' },
                  el('div', { className: 'cell-primary truncate', title: t.title || '', text: t.title || 'Untitled' }),
                  el('div', { className: 'cell-sub truncate', text: `${t.artistName || 'Unknown'}${t.albumTitle ? ` · ${t.albumTitle}` : ''}` }),
                  af && (af.bpm != null || af.energy != null)
                    ? el('div', {
                        className: 'muted-xs',
                        text: [
                          af.bpm != null ? `${Math.round(af.bpm)} BPM` : null,
                          af.energy != null ? `Energy ${(af.energy * 100).toFixed(0)}%` : null,
                          t.genre || null,
                        ].filter(Boolean).join(' · '),
                      })
                    : null
                )
              )
            ),
            el(
              'td',
              null,
              el(
                'div',
                { className: 'stack-sm' },
                badge(formatReasonCode(entry.reasonCode), 'info'),
                el('span', { className: 'cell-sub', text: entry.reason || '—' })
              )
            ),
            el('td', { className: 'col-num mono cell-primary', text: Number(entry.breakdown?.total ?? t.recScore ?? 0).toFixed(3) }),
            el(
              'td',
              { className: 'col-actions' },
              el(
                'div',
                { className: 'row-nowrap inspector-breakdown-cell' },
                makeMiniBreakdownSvg(entry.breakdown),
                el('button', {
                  type: 'button',
                  className: 'btn btn-ghost btn-sm',
                  text: isExpanded ? 'Hide' : 'Details',
                  onClick: toggleRow,
                })
              )
            )
          )
        );

        if (isExpanded) {
          tbody.appendChild(
            el(
              'tr',
              { className: 'breakdown-row' },
              el('td', { colspan: '5' }, renderScoreBreakdownDetail(entry))
            )
          );
        }
      }

      inspectorOutputRoot.replaceChildren(
        profileCard,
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
                el('th', { className: 'col-num' }, '#'),
                el('th', null, 'Track'),
                el('th', null, 'Reason'),
                el('th', { className: 'col-num' }, 'Score'),
                el('th', { className: 'col-actions' }, 'Score Breakdown')
              )
            ),
            tbody
          )
        )
      );
    }

    // ===== UI Skeleton Construction =====
    function buildUI() {
      jobsActiveBadgeEl = el('span', { className: 'nav-badge hidden', text: '0' });

      const tabs = [
        { id: 'overview', label: 'Overview & Coverage' },
        { id: 'analytics', label: 'Quality Analytics' },
        { id: 'tuning', label: 'Tuning & Jobs', badgeEl: jobsActiveBadgeEl },
        { id: 'inspector', label: 'Inspector' },
      ];

      tabsBarEl = el(
        'div',
        { className: 'rec-tabs', role: 'tablist', 'aria-label': 'Recommendations sections' },
        ...tabs.map((t) =>
          el(
            'button',
            {
              type: 'button',
              role: 'tab',
              className: `rec-tab-btn ${activeTab === t.id ? 'active' : ''}`,
              dataset: { tab: t.id },
              onClick: () => switchTab(t.id),
            },
            el('span', { text: t.label }),
            t.badgeEl || null
          )
        )
      );

      // Panel A: Overview
      overviewKpiRoot = el('div', { className: 'kpi-grid' }, el('div', { className: 'kpi-card' }, el('div', { className: 'skeleton' })));
      coverageRoot = el('div', { className: 'stack' }, el('div', { className: 'skeleton' }));
      providersRoot = el('div', { className: 'stack' }, el('div', { className: 'skeleton' }));

      overviewPanelEl = el(
        'div',
        { className: 'stack' },
        overviewKpiRoot,
        el(
          'section',
          { className: 'card' },
          el(
            'div',
            { className: 'card-header' },
            el(
              'div',
              null,
              el('h2', { className: 'card-title', text: 'Metadata & Signal Coverage' }),
              el('p', { className: 'card-subtitle', text: 'Fraction of available library tracks and active artists enriched with recommendation signals' })
            ),
            el('button', {
              type: 'button',
              className: 'btn btn-secondary btn-sm',
              text: 'Run Enrichment / Jobs →',
              onClick: () => switchTab('tuning'),
            })
          ),
          coverageRoot
        ),
        el(
          'section',
          { className: 'card' },
          el(
            'div',
            { className: 'card-header' },
            el(
              'div',
              null,
              el('h2', { className: 'card-title', text: 'Enrichment Providers & Pipeline Timestamps' }),
              el('p', { className: 'card-subtitle', text: 'Offline-first local analyzers and optional external metadata providers' })
            ),
            el('button', {
              type: 'button',
              className: 'btn btn-ghost btn-sm',
              text: 'Inspect Rankings →',
              onClick: () => switchTab('inspector'),
            })
          ),
          providersRoot
        )
      );

      // Panel B: Quality Analytics
      const rangeBtns = [7, 30, 90].map((d) =>
        el('button', {
          type: 'button',
          className: `pill-btn ${analyticsDays === d ? 'active' : ''}`,
          text: `${d}d`,
          onClick: async () => {
            if (analyticsDays === d) return;
            analyticsDays = d;
            for (const b of rangeBtns) b.classList.toggle('active', b.textContent === `${d}d`);
            try {
              analytics = await api.getRecAnalytics(analyticsDays);
              if (!unmounted) renderAnalytics();
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        })
      );

      const compTrendBtn = el('button', { type: 'button', className: 'pill-btn active', text: 'Completion %' });
      const skipTrendBtn = el('button', { type: 'button', className: 'pill-btn', text: 'Skip %' });
      compTrendBtn.addEventListener('click', () => {
        analyticsTrendMetric = 'completionRate';
        compTrendBtn.classList.add('active');
        skipTrendBtn.classList.remove('active');
        renderAnalytics();
      });
      skipTrendBtn.addEventListener('click', () => {
        analyticsTrendMetric = 'skipRate';
        skipTrendBtn.classList.add('active');
        compTrendBtn.classList.remove('active');
        renderAnalytics();
      });

      analyticsKpiRoot = el('div', { className: 'kpi-grid' });
      analyticsSurfacesRoot = el('div');
      analyticsTrendRoot = el('div', { className: 'chart-box' }, el('div', { className: 'skeleton' }));
      analyticsTagsRoot = el('div');
      analyticsAudioRoot = el('div');

      analyticsPanelEl = el(
        'div',
        { className: 'stack hidden' },
        el(
          'div',
          { className: 'row-between' },
          el('div', { className: 'row' }, el('span', { className: 'muted', text: 'Window:' }), el('div', { className: 'pill-group' }, ...rangeBtns)),
          el('span', { className: 'muted-xs', text: 'Computed from play_events, external_play_events & user_feedback' })
        ),
        analyticsKpiRoot,
        el(
          'section',
          { className: 'card' },
          el(
            'div',
            { className: 'card-header' },
            el(
              'div',
              null,
              el('h2', { className: 'card-title', text: 'Performance by Recommendation Surface' }),
              el('p', { className: 'card-subtitle', text: 'Completion and skip breakdown across home, mixes, radio, search, and autoplay' })
            )
          ),
          analyticsSurfacesRoot
        ),
        el(
          'section',
          { className: 'card' },
          el(
            'div',
            { className: 'card-header' },
            el(
              'div',
              null,
              el('h2', { className: 'card-title', text: 'Daily Recommendation Quality Trend' }),
              el('p', { className: 'card-subtitle', text: 'Daily completion and early skip ratios across all users' })
            ),
            el('div', { className: 'pill-group' }, compTrendBtn, skipTrendBtn)
          ),
          analyticsTrendRoot
        ),
        el(
          'div',
          { className: 'grid-2' },
          el(
            'section',
            { className: 'card' },
            el('h2', { className: 'card-title', text: 'Top Enriched Tags' }),
            analyticsTagsRoot
          ),
          el(
            'section',
            { className: 'card' },
            el('h2', { className: 'card-title', text: 'Audio Feature Distributions' }),
            analyticsAudioRoot
          )
        )
      );

      // Panel C: Tuning & Background Jobs
      tuningFormRoot = el('div', null, el('div', { className: 'skeleton' }));
      jobsBodyEl = el('tbody');

      const forceCb = el('input', {
        type: 'checkbox',
        checked: forceReprocess,
        onChange: (e) => { forceReprocess = e.target.checked; },
      });

      const rebuildBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        text: 'Rebuild CF & Graph Index',
        onClick: () => {
          withBusy(rebuildBtn, async () => {
            try {
              await api.triggerRecRebuild({ force: forceReprocess });
              toast('Recommendation index rebuild queued.', 'ok');
              await pollJobs();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        },
      });

      const enrichBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Enrich Metadata & Graph',
        onClick: () => {
          withBusy(enrichBtn, async () => {
            try {
              await api.triggerRecEnrich({ force: forceReprocess });
              toast('Metadata & artist graph enrichment job started.', 'ok');
              await pollJobs();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        },
      });

      const audioBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: 'Analyze Audio (FFmpeg)',
        onClick: () => {
          withBusy(audioBtn, async () => {
            try {
              await api.triggerAudioAnalysis({ force: forceReprocess });
              toast('FFmpeg audio analysis job started.', 'ok');
              await pollJobs();
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        },
      });

      const clearHomeBtn = el('button', {
        type: 'button',
        className: 'btn btn-ghost btn-sm',
        text: 'Clear Home Cache',
        onClick: () => {
          withBusy(clearHomeBtn, async () => {
            try {
              const r = await api.clearRecCache({ includeExternalCache: false });
              toast(`Cleared ${formatNumber(r?.deletedHomeCacheRows ?? 0)} cached home payloads.`, 'ok');
              const ov = await api.getRecOverview().catch(() => null);
              if (ov && !unmounted) {
                overview = ov;
                renderOverview();
              }
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        },
      });

      const clearExtBtn = el('button', {
        type: 'button',
        className: 'btn btn-danger btn-sm',
        text: 'Clear External Cache',
        onClick: () => {
          withBusy(clearExtBtn, async () => {
            const ok = await confirmDialog({
              title: 'Clear home & external metadata cache?',
              message: 'This clears cached recommendation Home responses and external API lookup caches (Deezer/iTunes/enrichment misses).',
              confirmLabel: 'Clear Caches',
              danger: true,
            });
            if (!ok) return;
            try {
              const r = await api.clearRecCache({ includeExternalCache: true });
              toast(
                `Cleared ${formatNumber(r?.deletedHomeCacheRows ?? 0)} home and ${formatNumber(r?.deletedExternalCacheRows ?? 0)} external cache rows.`,
                'ok'
              );
              const ov = await api.getRecOverview().catch(() => null);
              if (ov && !unmounted) {
                overview = ov;
                renderOverview();
              }
            } catch (err) {
              toast(err.message, 'error');
            }
          });
        },
      });

      const kindFilterBtns = [
        { val: '', label: 'All' },
        { val: 'rebuild_index', label: 'Rebuild' },
        { val: 'enrich_metadata', label: 'Enrich' },
        { val: 'audio_analysis', label: 'Audio' },
      ].map((opt) =>
        el('button', {
          type: 'button',
          className: `pill-btn ${jobsKindFilter === opt.val ? 'active' : ''}`,
          text: opt.label,
          onClick: async () => {
            jobsKindFilter = opt.val;
            for (const b of kindFilterBtns) b.classList.toggle('active', b.textContent === opt.label);
            await pollJobs().catch((err) => toast(err.message, 'error'));
          },
        })
      );

      tuningPanelEl = el(
        'div',
        { className: 'stack hidden' },
        el(
          'section',
          { className: 'card' },
          el(
            'div',
            { className: 'card-header' },
            el(
              'div',
              null,
              el('h2', { className: 'card-title', text: 'Algorithm Tuning & Privacy' }),
              el('p', { className: 'card-subtitle', text: 'Adjust ranking signal weights, preset profiles, and external/local enrichment switches' })
            )
          ),
          tuningFormRoot
        ),
        el(
          'section',
          { className: 'card' },
          el(
            'div',
            { className: 'card-header' },
            el(
              'div',
              null,
              el('h2', { className: 'card-title', text: 'Operations & Background Jobs' }),
              el('p', { className: 'card-subtitle', text: 'Trigger index rebuilds, metadata enrichment, audio analysis, and cache resets; live-polls while active' })
            ),
            el('label', { className: 'checkbox-row' }, forceCb, el('span', { text: 'Force reprocess' }))
          ),
          el('div', { className: 'row' }, rebuildBtn, enrichBtn, audioBtn, clearHomeBtn, clearExtBtn),
          el(
            'div',
            { className: 'row-between' },
            el('strong', { text: 'Recent Jobs' }),
            el('div', { className: 'pill-group' }, ...kindFilterBtns)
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
                  el('th', null, 'Job'),
                  el('th', null, 'Status'),
                  el('th', null, 'Progress'),
                  el('th', { className: 'col-num' }, 'Outcomes'),
                  el('th', null, 'Message / Error'),
                  el('th', null, 'Updated'),
                  el('th', { className: 'col-actions' }, 'Actions')
                )
              ),
              jobsBodyEl
            )
          )
        )
      );

      // Panel D: Inspector
      inspectorFormRoot = el('div');
      inspectorOutputRoot = el('div', { className: 'stack' });

      inspectorPanelEl = el(
        'div',
        { className: 'stack hidden' },
        el(
          'section',
          { className: 'card' },
          el(
            'div',
            { className: 'card-header' },
            el(
              'div',
              null,
              el('h2', { className: 'card-title', text: 'Recommendation Inspector' }),
              el('p', { className: 'card-subtitle', text: 'Debug user taste profiles, test seed/mood/exploration overrides, and inspect exact score breakdowns' })
            )
          ),
          inspectorFormRoot
        ),
        inspectorOutputRoot
      );

      container.replaceChildren(tabsBarEl, overviewPanelEl, analyticsPanelEl, tuningPanelEl, inspectorPanelEl);
      updateTabVisibility();
    }

    async function refresh() {
      const [ovRes, anRes, setRes, jobsRes, usersRes] = await Promise.allSettled([
        api.getRecOverview(),
        api.getRecAnalytics(analyticsDays),
        api.getSettings(),
        api.getRecJobs(jobsKindFilter || undefined, 25),
        api.listUsers(),
      ]);
      if (unmounted) return;

      if (ovRes.status === 'fulfilled') overview = ovRes.value;
      if (anRes.status === 'fulfilled') analytics = anRes.value;
      if (setRes.status === 'fulfilled') {
        settings = setRes.value?.settings || setRes.value || {};
      }
      if (jobsRes.status === 'fulfilled') {
        jobs = jobsRes.value;
      } else if (overview && Array.isArray(overview.recentJobs)) {
        jobs = overview.recentJobs;
      }
      if (usersRes.status === 'fulfilled') users = usersRes.value;

      renderOverview();
      renderAnalytics();
      renderTuningForm();
      renderJobsTable();
      renderInspectorForm();
      renderInspectorOutput();
    }

    return {
      id: 'recommendations',
      title: 'Recommendations',
      subtitle: 'Engine coverage, quality analytics, tuning weights, background jobs, and ranking inspector',
      async mount(target, context) {
        container = target;
        ctx = context || null;
        unmounted = false;
        buildUI();
        await refresh();
      },
      refresh,
      focusSearch() {
        if (activeTab === 'inspector') {
          inspectorTrackInput?.focus();
        } else {
          switchTab('inspector');
          inspectorTrackInput?.focus();
        }
      },
      unmount() {
        unmounted = true;
        stopPolling();
      },
    };
  }

  window.MWL_VIEWS = window.MWL_VIEWS || {};
  window.MWL_VIEWS.recommendations = createRecommendationsView;
})();
