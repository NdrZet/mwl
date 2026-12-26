(() => {
  'use strict';

  const { el, svgEl, formatBytes, formatNumber, formatShortDate } = window.MWL_DOM;

  function renderAreaChart({
    data,
    labelKey = 'date',
    valueKey = 'plays',
    secondaryKey = null,
    height = 220,
    width = 760,
    mode = 'area',
    color = '#1ed760',
    formatValue = formatNumber,
    formatAxis = null,
    formatSecondary = null,
    emptyText = 'No activity recorded for this range.',
  }) {
    const items = Array.isArray(data) ? data : [];
    const wrap = el('div', { className: 'chart-box' });

    if (!items.length || items.every((d) => (Number(d[valueKey]) || 0) === 0)) {
      wrap.appendChild(el('div', { className: 'empty-state', text: emptyText }));
      return wrap;
    }

    const pad = { top: 18, right: 16, bottom: 32, left: 52 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;

    const maxVal = Math.max(1, ...items.map((d) => Number(d[valueKey]) || 0));
    const niceMax = computeNiceMax(maxVal);
    const gradId = `mwl-grad-${Math.random().toString(36).slice(2, 9)}`;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      className: 'chart-svg',
      role: 'img',
      'aria-label': 'Activity trend chart',
    });

    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': '0.34' }));
    grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': '0.01' }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Horizontal grid lines & Y labels
    const ticks = 4;
    for (let i = 0; i <= ticks; i += 1) {
      const ratio = i / ticks;
      const y = pad.top + innerH - ratio * innerH;
      const tickVal = niceMax * ratio;
      svg.appendChild(
        svgEl('line', {
          x1: pad.left,
          y1: y.toFixed(1),
          x2: width - pad.right,
          y2: y.toFixed(1),
          stroke: '#262626',
          'stroke-dasharray': i === 0 ? '' : '3 4',
        })
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: pad.left - 8,
            y: (y + 4).toFixed(1),
            fill: '#727272',
            'font-size': 11,
            'text-anchor': 'end',
            'font-family': 'ui-monospace, Menlo, monospace',
          },
          formatAxisValue(tickVal, formatAxis)
        )
      );
    }

    const stepX = items.length > 1 ? innerW / (items.length - 1) : innerW;
    const barSlot = innerW / Math.max(1, items.length);
    const barW = Math.max(3, Math.min(26, barSlot * 0.68));

    const points = items.map((d, idx) => {
      const val = Math.max(0, Number(d[valueKey]) || 0);
      const x = mode === 'bar'
        ? pad.left + idx * barSlot + barSlot / 2
        : items.length === 1
          ? pad.left + innerW / 2
          : pad.left + idx * stepX;
      const y = pad.top + innerH - (val / niceMax) * innerH;
      return { x, y, val, datum: d };
    });

    if (mode === 'bar') {
      for (const p of points) {
        const h = Math.max(0, pad.top + innerH - p.y);
        svg.appendChild(
          svgEl('rect', {
            x: (p.x - barW / 2).toFixed(1),
            y: p.y.toFixed(1),
            width: barW.toFixed(1),
            height: h.toFixed(1),
            rx: 3,
            fill: p.val > 0 ? color : '#262626',
            opacity: p.val > 0 ? '0.88' : '0.45',
          })
        );
      }
    } else {
      const lineD = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
      const firstX = points[0].x.toFixed(1);
      const lastX = points[points.length - 1].x.toFixed(1);
      const baseY = (pad.top + innerH).toFixed(1);
      const areaD = `${lineD} L${lastX},${baseY} L${firstX},${baseY} Z`;

      svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
      svg.appendChild(
        svgEl('path', {
          d: lineD,
          fill: 'none',
          stroke: color,
          'stroke-width': 2.2,
          'stroke-linejoin': 'round',
          'stroke-linecap': 'round',
        })
      );

      if (points.length <= 45) {
        for (const p of points) {
          if (p.val > 0) {
            svg.appendChild(svgEl('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: 2.8, fill: color }));
          }
        }
      }
    }

    // X-axis sparse labels
    const labelEvery = Math.max(1, Math.ceil(items.length / 7));
    for (let i = 0; i < points.length; i += 1) {
      if (i % labelEvery !== 0 && i !== points.length - 1) continue;
      if (i === points.length - 1 && points.length > 2 && (i % labelEvery) < labelEvery / 2 && (i % labelEvery) !== 0) {
        continue;
      }
      svg.appendChild(
        svgEl(
          'text',
          {
            x: points[i].x.toFixed(1),
            y: height - 10,
            fill: '#727272',
            'font-size': 11,
            'text-anchor': 'middle',
          },
          formatShortDate(points[i].datum[labelKey])
        )
      );
    }

    // Tooltip
    const tooltip = el('div', { className: 'chart-tooltip hidden' });
    const showTip = (p) => {
      tooltip.replaceChildren(
        el('div', { className: 'cell-primary', text: formatShortDate(p.datum[labelKey]) }),
        el('div', { className: 'text-accent', text: formatValue(p.val) }),
        secondaryKey && formatSecondary
          ? el('div', { className: 'cell-sub', text: formatSecondary(Number(p.datum[secondaryKey]) || 0) })
          : null
      );
      tooltip.style.left = `${(p.x / width) * 100}%`;
      tooltip.style.top = `${(p.y / height) * 100}%`;
      tooltip.classList.remove('hidden');
    };
    const hideTip = () => tooltip.classList.add('hidden');

    for (let i = 0; i < points.length; i += 1) {
      const p = points[i];
      const hitW = Math.max(10, barSlot);
      const hitX = Math.max(pad.left, p.x - hitW / 2);
      const rect = svgEl('rect', {
        x: hitX.toFixed(1),
        y: pad.top,
        width: hitW.toFixed(1),
        height: innerH,
        fill: 'transparent',
        tabindex: '0',
      });
      rect.addEventListener('mouseenter', () => showTip(p));
      rect.addEventListener('focus', () => showTip(p));
      rect.addEventListener('mouseleave', hideTip);
      rect.addEventListener('blur', hideTip);
      svg.appendChild(rect);
    }

    wrap.append(svg, tooltip);
    return wrap;
  }

  function renderHistogramChart({
    data,
    labelKey = 'hour',
    valueKey = 'plays',
    height = 200,
    width = 760,
    formatValue = (v) => `${formatNumber(v)} plays`,
  }) {
    const raw = Array.isArray(data) ? data : [];
    const byHour = new Map(raw.map((r) => [Number(r[labelKey]), Number(r[valueKey]) || 0]));
    const items = Array.from({ length: 24 }, (_, hour) => ({
      hour,
      label: String(hour).padStart(2, '0'),
      value: byHour.get(hour) || 0,
    }));

    const wrap = el('div', { className: 'chart-box' });
    const maxVal = Math.max(1, ...items.map((d) => d.value));
    const peak = Math.max(...items.map((d) => d.value));
    if (peak === 0) {
      wrap.appendChild(el('div', { className: 'empty-state', text: 'No hourly play activity yet.' }));
      return wrap;
    }

    const pad = { top: 18, right: 12, bottom: 28, left: 42 };
    const innerW = width - pad.left - pad.right;
    const innerH = height - pad.top - pad.bottom;
    const slotW = innerW / 24;
    const barW = Math.max(8, slotW * 0.68);
    const niceMax = computeNiceMax(maxVal);

    const svg = svgEl('svg', {
      viewBox: `0 0 ${width} ${height}`,
      className: 'chart-svg',
      role: 'img',
      'aria-label': 'Hourly listening histogram',
    });

    for (let i = 0; i <= 3; i += 1) {
      const ratio = i / 3;
      const y = pad.top + innerH - ratio * innerH;
      svg.appendChild(
        svgEl('line', {
          x1: pad.left,
          y1: y.toFixed(1),
          x2: width - pad.right,
          y2: y.toFixed(1),
          stroke: '#262626',
          'stroke-dasharray': i === 0 ? '' : '3 4',
        })
      );
      svg.appendChild(
        svgEl(
          'text',
          {
            x: pad.left - 7,
            y: (y + 4).toFixed(1),
            fill: '#727272',
            'font-size': 11,
            'text-anchor': 'end',
            'font-family': 'ui-monospace, Menlo, monospace',
          },
          String(Math.round(niceMax * ratio))
        )
      );
    }

    const tooltip = el('div', { className: 'chart-tooltip hidden' });

    for (const item of items) {
      const cx = pad.left + item.hour * slotW + slotW / 2;
      const h = (item.value / niceMax) * innerH;
      const y = pad.top + innerH - h;
      const isPeak = item.value === peak && peak > 0;

      svg.appendChild(
        svgEl('rect', {
          x: (cx - barW / 2).toFixed(1),
          y: (item.value > 0 ? y : pad.top + innerH - 2).toFixed(1),
          width: barW.toFixed(1),
          height: (item.value > 0 ? Math.max(2, h) : 2).toFixed(1),
          rx: 3,
          fill: isPeak ? '#1ed760' : item.value > 0 ? '#2f854e' : '#262626',
        })
      );

      if (item.hour % 2 === 0) {
        svg.appendChild(
          svgEl(
            'text',
            { x: cx.toFixed(1), y: height - 8, fill: '#727272', 'font-size': 10.5, 'text-anchor': 'middle' },
            `${item.label}:00`
          )
        );
      }

      const hit = svgEl('rect', {
        x: (pad.left + item.hour * slotW).toFixed(1),
        y: pad.top,
        width: slotW.toFixed(1),
        height: innerH,
        fill: 'transparent',
      });
      hit.addEventListener('mouseenter', () => {
        tooltip.replaceChildren(
          el('div', { className: 'cell-primary', text: `${item.label}:00 – ${item.label}:59` }),
          el('div', { className: 'text-accent', text: formatValue(item.value) })
        );
        tooltip.style.left = `${(cx / width) * 100}%`;
        tooltip.style.top = `${(y / height) * 100}%`;
        tooltip.classList.remove('hidden');
      });
      hit.addEventListener('mouseleave', () => tooltip.classList.add('hidden'));
      svg.appendChild(hit);
    }

    wrap.append(svg, tooltip);
    return wrap;
  }

  function renderFormatBreakdown(formats) {
    const items = Array.isArray(formats) ? formats.filter((f) => (Number(f.count) || 0) > 0) : [];
    const wrap = el('div', { className: 'stack' });
    if (!items.length) {
      wrap.appendChild(el('div', { className: 'empty-state', text: 'No indexed audio files yet.' }));
      return wrap;
    }

    const totalBytes = items.reduce((sum, f) => sum + (Number(f.bytes) || 0), 0);
    const totalCount = items.reduce((sum, f) => sum + (Number(f.count) || 0), 0);
    const useBytes = totalBytes > 0;
    const total = useBytes ? totalBytes : Math.max(1, totalCount);

    const bar = el('div', { className: 'format-bar', role: 'img', 'aria-label': 'Audio format storage breakdown' });
    const legend = el('div', { className: 'legend-grid' });

    items.forEach((f, idx) => {
      const share = ((useBytes ? Number(f.bytes) || 0 : Number(f.count) || 0) / total) * 100;
      const segClass = `format-seg-${idx % 7}`;
      const seg = el('div', {
        className: `format-seg ${segClass}`,
        title: `${String(f.format || 'unknown').toUpperCase()}: ${f.count} tracks · ${formatBytes(f.bytes)} (${share.toFixed(1)}%)`,
      });
      seg.style.flexGrow = String(Math.max(1, share));
      bar.appendChild(seg);

      legend.appendChild(
        el(
          'div',
          { className: 'legend-item' },
          el('span', { className: `legend-swatch ${segClass}` }),
          el('strong', { text: String(f.format || 'unknown').toUpperCase() }),
          el('span', {
            className: 'muted-xs',
            text: `${formatNumber(f.count)} · ${formatBytes(f.bytes)} (${share.toFixed(1)}%)`,
          })
        )
      );
    });

    wrap.append(bar, legend);
    return wrap;
  }

  function computeNiceMax(val) {
    if (val <= 5) return Math.max(1, Math.ceil(val));
    const pow = Math.pow(10, Math.floor(Math.log10(val)));
    const norm = val / pow;
    if (norm <= 1.5) return 1.5 * pow;
    if (norm <= 2) return 2 * pow;
    if (norm <= 3) return 3 * pow;
    if (norm <= 5) return 5 * pow;
    if (norm <= 8) return 8 * pow;
    return 10 * pow;
  }

  function formatAxisValue(v, formatter) {
    if (typeof formatter === 'function') return formatter(Math.round(v));
    if (v >= 1000000) return `${(v / 1000000).toFixed(1)}M`;
    if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
    return Number.isInteger(v) ? String(v) : v.toFixed(1);
  }

  window.MWL_CHARTS = {
    renderAreaChart,
    renderHistogramChart,
    renderFormatBreakdown,
  };
})();
