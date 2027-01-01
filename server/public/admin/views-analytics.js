(() => {
  'use strict';

  const {
    el,
    badge,
    formatNumber,
    formatListeningTime,
    isSafeImageSrc,
    toast,
  } = window.MWL_DOM;
  const { api } = window.MWL_API;
  const { renderAreaChart, renderHistogramChart } = window.MWL_CHARTS;

  function createAnalyticsView() {
    let container = null;
    let ctx = null;
    let unmounted = false;
    let days = 30;
    let metric = 'plays';
    let chartMode = 'area';
    let data = null;

    let kpiRoot = null;
    let recHealthRoot = null;
    let trendRoot = null;
    let histRoot = null;
    let topTracksRoot = null;
    let topArtistsRoot = null;
    let topUsersRoot = null;

    function formatPct(raw) {
      const n = Number(raw);
      if (!Number.isFinite(n)) return '—';
      const pct = n <= 1 ? n * 100 : n;
      return `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    }

    function renderRecommendationHealth() {
      if (!recHealthRoot) return;
      const health = data?.recommendationHealth || null;
      const hasMetrics =
        health &&
        (Number.isFinite(Number(health.completionRate)) ||
          Number.isFinite(Number(health.skipRate)) ||
          Number.isFinite(Number(health.fastSkipRate)));

      const compRate = hasMetrics ? Number(health.completionRate) : null;
      const skipRate = hasMetrics ? Number(health.skipRate) : null;
      const fastSkipRate = hasMetrics ? Number(health.fastSkipRate) : null;

      const compVariant = compRate === null ? '' : compRate >= 0.65 ? 'ok' : compRate >= 0.45 ? 'warn' : 'bad';
      const skipVariant = skipRate === null ? '' : skipRate <= 0.2 ? 'ok' : skipRate <= 0.35 ? 'warn' : 'bad';
      const fastVariant = fastSkipRate === null ? '' : fastSkipRate <= 0.1 ? 'ok' : fastSkipRate <= 0.2 ? 'warn' : 'bad';

      recHealthRoot.replaceChildren(
        el(
          'div',
          { className: 'rec-health-strip' },
          el(
            'div',
            { className: 'rec-health-title' },
            el('strong', { text: 'Recommendation Quality' }),
            el('span', { className: 'muted-xs', text: `Last ${days}d playback quality signals` })
          ),
          el(
            'div',
            { className: 'rec-health-metrics' },
            el(
              'div',
              { className: 'rec-health-item' },
              el('span', { className: 'muted-xs', text: 'Completion' }),
              badge(formatPct(compRate), compVariant)
            ),
            el(
              'div',
              { className: 'rec-health-item' },
              el('span', { className: 'muted-xs', text: 'Early Skips' }),
              badge(formatPct(skipRate), skipVariant)
            ),
            el(
              'div',
              { className: 'rec-health-item' },
              el('span', { className: 'muted-xs', text: 'Fast Skips' }),
              badge(formatPct(fastSkipRate), fastVariant)
            )
          ),
          el('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            text: 'Recommendations →',
            onClick: () => ctx?.navigate('recommendations'),
          })
        )
      );
    }

    function makeThumb(url, fallbackChar, round = false) {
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

    function renderAll() {
      if (!data) return;
      const daily = Array.isArray(data.dailyPlays) ? data.dailyPlays : [];
      const hourly = Array.isArray(data.hourlyDistribution) ? data.hourlyDistribution : [];

      const totalPlays = daily.reduce((s, d) => s + (Number(d.plays) || 0), 0);
      const totalSec = daily.reduce((s, d) => s + (Number(d.listenedSec) || 0), 0);
      const avgPerDay = days > 0 ? totalPlays / days : 0;
      const peakHourRow = hourly.reduce((best, r) => ((Number(r.plays) || 0) > (Number(best?.plays) || 0) ? r : best), null);
      const peakLabel = peakHourRow && Number(peakHourRow.plays) > 0
        ? `${String(peakHourRow.hour).padStart(2, '0')}:00`
        : '—';

      kpiRoot.replaceChildren(
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: `Plays (${days}d)` }),
          el('div', { className: 'kpi-value', text: formatNumber(totalPlays) }),
          el('div', { className: 'kpi-sub', text: 'Recorded play events' })
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: `Listening Time (${days}d)` }),
          el('div', { className: 'kpi-value', text: formatListeningTime(totalSec) }),
          el('div', { className: 'kpi-sub', text: 'Cumulative playback duration' })
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: 'Daily Average' }),
          el('div', { className: 'kpi-value', text: avgPerDay.toFixed(1) }),
          el('div', { className: 'kpi-sub', text: 'Plays per day' })
        ),
        el(
          'div',
          { className: 'kpi-card' },
          el('div', { className: 'kpi-label', text: 'Peak Listening Hour' }),
          el('div', { className: 'kpi-value', text: peakLabel }),
          el('div', {
            className: 'kpi-sub',
            text: peakHourRow && peakHourRow.plays > 0 ? `${formatNumber(peakHourRow.plays)} plays in peak hour` : 'No plays yet',
          })
        )
      );

      renderRecommendationHealth();

      trendRoot.replaceChildren(
        renderAreaChart({
          data: daily,
          labelKey: 'date',
          valueKey: metric === 'time' ? 'listenedSec' : 'plays',
          secondaryKey: metric === 'time' ? 'plays' : 'listenedSec',
          mode: chartMode,
          color: metric === 'time' ? '#60a5fa' : '#1ed760',
          formatValue: metric === 'time'
            ? (v) => formatListeningTime(v)
            : (v) => `${formatNumber(v)} plays`,
          formatAxis: metric === 'time'
            ? (v) => (v >= 3600 ? `${(v / 3600).toFixed(1)}h` : v >= 60 ? `${Math.round(v / 60)}m` : `${Math.round(v)}s`)
            : null,
          formatSecondary: metric === 'time'
            ? (v) => `${formatNumber(v)} plays`
            : (v) => `${formatListeningTime(v)} listened`,
          emptyText: `No playback activity in the last ${days} days.`,
        })
      );

      histRoot.replaceChildren(
        renderHistogramChart({
          data: hourly,
          labelKey: 'hour',
          valueKey: 'plays',
        })
      );

      const tracks = Array.isArray(data.topTracks) ? data.topTracks : [];
      topTracksRoot.replaceChildren(
        tracks.length
          ? el(
              'div',
              { className: 'stack-sm' },
              ...tracks.slice(0, 10).map((t, i) =>
                el(
                  'div',
                  { className: 'leader-row' },
                  el('span', { className: `leader-rank ${i < 3 ? 'top' : ''}`, text: String(i + 1) }),
                  makeThumb(t.coverHash && t.id ? `/api/v1/tracks/${encodeURIComponent(t.id)}/cover?size=thumb` : null, '♪', false),
                  el(
                    'div',
                    { className: 'grow' },
                    el('div', { className: 'cell-primary truncate', text: t.title || 'Untitled' }),
                    el('div', { className: 'cell-sub truncate', text: t.artistName || 'Unknown' })
                  ),
                  el(
                    'div',
                    { className: 'leader-stat' },
                    el('div', { className: 'cell-primary', text: `${formatNumber(t.plays)} plays` }),
                    el('div', { className: 'muted-xs', text: formatListeningTime(t.listenedSec) })
                  )
                )
              )
            )
          : el('div', { className: 'empty-state', text: 'No top tracks yet.' })
      );

      const artists = Array.isArray(data.topArtists) ? data.topArtists : [];
      topArtistsRoot.replaceChildren(
        artists.length
          ? el(
              'div',
              { className: 'stack-sm' },
              ...artists.slice(0, 10).map((a, i) =>
                el(
                  'div',
                  { className: 'leader-row' },
                  el('span', { className: `leader-rank ${i < 3 ? 'top' : ''}`, text: String(i + 1) }),
                  makeThumb(isSafeImageSrc(a.thumbUrl) ? a.thumbUrl : null, (a.name || 'A')[0].toUpperCase(), true),
                  el('div', { className: 'grow cell-primary truncate', text: a.name || 'Unknown artist' }),
                  el(
                    'div',
                    { className: 'leader-stat' },
                    el('div', { className: 'cell-primary', text: `${formatNumber(a.plays)} plays` }),
                    el('div', { className: 'muted-xs', text: formatListeningTime(a.listenedSec) })
                  )
                )
              )
            )
          : el('div', { className: 'empty-state', text: 'No top artists yet.' })
      );

      const users = Array.isArray(data.topUsers) ? data.topUsers : [];
      topUsersRoot.replaceChildren(
        users.length
          ? el(
              'div',
              { className: 'stack-sm' },
              ...users.slice(0, 10).map((u, i) =>
                el(
                  'div',
                  { className: 'leader-row' },
                  el('span', { className: `leader-rank ${i < 3 ? 'top' : ''}`, text: String(i + 1) }),
                  el('div', { className: 'avatar-sm', text: (u.username || '?')[0] }),
                  el(
                    'div',
                    { className: 'grow' },
                    el(
                      'div',
                      { className: 'row' },
                      el('span', { className: 'cell-primary truncate', text: u.username || 'user' }),
                      badge(u.role || 'member', u.role === 'admin' ? 'ok' : '')
                    )
                  ),
                  el(
                    'div',
                    { className: 'leader-stat' },
                    el('div', { className: 'cell-primary', text: `${formatNumber(u.plays)} plays` }),
                    el('div', { className: 'muted-xs', text: formatListeningTime(u.listenedSec) })
                  )
                )
              )
            )
          : el('div', { className: 'empty-state', text: 'No listener activity yet.' })
      );
    }

    function buildUI() {
      const rangeBtns = [7, 30, 90].map((d) => {
        const b = el('button', {
          type: 'button',
          className: `pill-btn ${days === d ? 'active' : ''}`,
          text: `${d}d`,
          onClick: () => {
            if (days === d) return;
            days = d;
            for (const x of rangeBtns) x.classList.toggle('active', x.textContent === `${d}d`);
            refresh();
          },
        });
        return b;
      });

      const playsBtn = el('button', { type: 'button', className: 'pill-btn active', text: 'Plays' });
      const timeBtn = el('button', { type: 'button', className: 'pill-btn', text: 'Time' });
      playsBtn.addEventListener('click', () => {
        metric = 'plays';
        playsBtn.classList.add('active');
        timeBtn.classList.remove('active');
        renderAll();
      });
      timeBtn.addEventListener('click', () => {
        metric = 'time';
        timeBtn.classList.add('active');
        playsBtn.classList.remove('active');
        renderAll();
      });

      const areaBtn = el('button', { type: 'button', className: 'pill-btn active', text: 'Area' });
      const barBtn = el('button', { type: 'button', className: 'pill-btn', text: 'Bars' });
      areaBtn.addEventListener('click', () => {
        chartMode = 'area';
        areaBtn.classList.add('active');
        barBtn.classList.remove('active');
        renderAll();
      });
      barBtn.addEventListener('click', () => {
        chartMode = 'bar';
        barBtn.classList.add('active');
        areaBtn.classList.remove('active');
        renderAll();
      });

      kpiRoot = el('div', { className: 'kpi-grid' });
      recHealthRoot = el('div');
      trendRoot = el('div', { className: 'chart-box' }, el('div', { className: 'skeleton' }));
      histRoot = el('div', { className: 'chart-box' }, el('div', { className: 'skeleton' }));
      topTracksRoot = el('div');
      topArtistsRoot = el('div');
      topUsersRoot = el('div');

      const toolbar = el(
        'div',
        { className: 'row-between' },
        el('div', { className: 'row' }, el('span', { className: 'muted', text: 'Date range:' }), el('div', { className: 'pill-group' }, ...rangeBtns)),
        el('div', { className: 'pill-group' }, playsBtn, timeBtn)
      );

      const trendCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Daily Plays & Listening Time' }),
            el('p', { className: 'card-subtitle', text: 'Hover any data point for exact counts and duration' })
          ),
          el('div', { className: 'pill-group' }, areaBtn, barBtn)
        ),
        trendRoot
      );

      const histCard = el(
        'section',
        { className: 'card' },
        el(
          'div',
          { className: 'card-header' },
          el(
            'div',
            null,
            el('h2', { className: 'card-title', text: 'Hourly Activity Histogram' }),
            el('p', { className: 'card-subtitle', text: 'Peak hour highlighted in emerald' })
          )
        ),
        histRoot
      );

      const leaderboards = el(
        'div',
        { className: 'grid-3' },
        el('section', { className: 'card' }, el('h2', { className: 'card-title', text: 'Top Tracks' }), topTracksRoot),
        el('section', { className: 'card' }, el('h2', { className: 'card-title', text: 'Top Artists' }), topArtistsRoot),
        el('section', { className: 'card' }, el('h2', { className: 'card-title', text: 'Top Users' }), topUsersRoot)
      );

      container.replaceChildren(toolbar, kpiRoot, recHealthRoot, trendCard, histCard, leaderboards);
    }

    async function refresh() {
      try {
        data = await api.analytics(days);
        if (!unmounted) renderAll();
      } catch (err) {
        if (!unmounted) toast(`Failed to load analytics: ${err.message}`, 'error');
      }
    }

    return {
      id: 'analytics',
      title: 'Analytics',
      subtitle: 'Listening trends, peak hours, and leaderboards',
      async mount(target, context) {
        container = target;
        ctx = context || null;
        unmounted = false;
        buildUI();
        await refresh();
      },
      refresh,
      unmount() {
        unmounted = true;
      },
    };
  }

  window.MWL_VIEWS = window.MWL_VIEWS || {};
  window.MWL_VIEWS.analytics = createAnalyticsView;
})();
