/* Kubo Pure SVG Chart Helpers (zero dependencies) */

import { escapeHtml } from '../core/format.js';

const DEFAULT_COLORS = [
  '#0d9488',
  '#7c3aed',
  '#0284c7',
  '#f97316',
  '#059669',
  '#ec4899',
  '#eab308',
  '#64748b',
];

/**
 * Render an inline SVG donut chart with legend.
 * @param {{ items: Array<{ label: string, value: number, color?: string, formattedValue?: string }>, centerLabel?: string, centerValue?: string, size?: number, showLegend?: boolean }} opts
 */
export function renderDonutChart({
  items = [],
  centerLabel = '',
  centerValue = '',
  size = 180,
  showLegend = true,
} = {}) {
  const safeSize = Math.max(110, Number(size) || 180);
  const stroke = Math.round(safeSize * 0.145);
  const radius = (safeSize - stroke) / 2;
  const cx = safeSize / 2;
  const cy = safeSize / 2;
  const circumference = 2 * Math.PI * radius;

  const valid = (items || []).filter((it) => Number(it?.value) > 0);
  const total = valid.reduce((acc, it) => acc + Number(it.value), 0);

  if (total <= 0) {
    return `
      <div class="chart-donut-wrap">
        <svg width="${safeSize}" height="${safeSize}" viewBox="0 0 ${safeSize} ${safeSize}" role="img" aria-label="Sin datos">
          <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="var(--bg-subtle)" stroke-width="${stroke}" />
          <text x="${cx}" y="${cy - 4}" text-anchor="middle" fill="var(--text-muted)" font-size="12" font-weight="600">${escapeHtml(centerLabel || 'Total')}</text>
          <text x="${cx}" y="${cy + 16}" text-anchor="middle" fill="var(--text)" font-size="15" font-weight="700">${escapeHtml(centerValue || '$0')}</text>
        </svg>
      </div>
    `;
  }

  let offset = 0;
  const circles = valid
    .map((it, idx) => {
      const value = Number(it.value);
      const frac = value / total;
      const seg = Math.max(0, frac * circumference - (valid.length > 1 ? 2 : 0));
      const color = it.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
      const svg = `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${stroke}" stroke-dasharray="${seg.toFixed(2)} ${circumference.toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" stroke-linecap="butt" transform="rotate(-90 ${cx} ${cy})"><title>${escapeHtml(it.label)}: ${Math.round(frac * 100)}%</title></circle>`;
      offset += frac * circumference;
      return svg;
    })
    .join('');

  const legend = valid
    .map((it, idx) => {
      const pct = Math.round((Number(it.value) / total) * 100);
      const color = it.color || DEFAULT_COLORS[idx % DEFAULT_COLORS.length];
      return `
        <div class="chart-legend-item">
          <div class="row" style="gap:8px;min-width:0;flex:1;">
            <span class="chart-legend-dot" style="background:${escapeHtml(color)}"></span>
            <span class="truncate" style="color:var(--text-secondary);font-weight:550;">${escapeHtml(it.label)}</span>
          </div>
          <span class="tabular font-semibold" style="font-size:0.82rem;white-space:nowrap;">${it.formattedValue ? escapeHtml(it.formattedValue) + ' · ' : ''}${pct}%</span>
        </div>
      `;
    })
    .join('');

  return `
    <div class="chart-donut-wrap">
      <svg width="${safeSize}" height="${safeSize}" viewBox="0 0 ${safeSize} ${safeSize}" role="img" aria-label="Gráfico de distribución">
        <circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="var(--bg-subtle)" stroke-width="${stroke}" />
        ${circles}
        ${centerLabel ? `<text x="${cx}" y="${cy - 8}" text-anchor="middle" fill="var(--text-muted)" font-size="11" font-weight="600">${escapeHtml(centerLabel)}</text>` : ''}
        ${centerValue ? `<text x="${cx}" y="${centerLabel ? cy + 12 : cy + 5}" text-anchor="middle" fill="var(--text)" font-size="15" font-weight="800">${escapeHtml(centerValue)}</text>` : ''}
      </svg>
      ${showLegend ? `<div class="chart-legend">${legend}</div>` : ''}
    </div>
  `;
}

/**
 * Render a responsive inline SVG vertical bar chart.
 * @param {{ items: Array<{ label: string, value: number, color?: string, sublabel?: string }>, height?: number }} opts
 */
export function renderBarChart({ items = [], height = 190 } = {}) {
  const safeH = Math.max(120, Number(height) || 190);
  const safeItems = Array.isArray(items) ? items : [];

  if (safeItems.length === 0) {
    return `
      <div class="chart-bar-wrap" style="text-align:center;padding:24px 8px;color:var(--text-muted);font-size:var(--text-sm);">
        Sin datos para graficar todavía.
      </div>
    `;
  }

  const maxVal = Math.max(1, ...safeItems.map((it) => Math.max(0, Number(it.value) || 0)));
  const colW = 68;
  const width = Math.max(300, safeItems.length * colW + 24);
  const topPad = 24;
  const bottomPad = 40;
  const plotH = safeH - topPad - bottomPad;
  const barW = Math.min(38, Math.max(18, Math.floor((width - 24) / safeItems.length - 16)));
  const step = (width - 24) / safeItems.length;

  const bars = safeItems
    .map((it, idx) => {
      const val = Math.max(0, Number(it.value) || 0);
      const h = val > 0 ? Math.max(4, Math.round((val / maxVal) * plotH)) : 2;
      const x = 12 + idx * step + (step - barW) / 2;
      const y = topPad + plotH - h;
      const cx = x + barW / 2;
      const color = it.color || 'var(--primary)';
      return `
        <g>
          <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${h}" rx="6" fill="${escapeHtml(color)}" opacity="${val > 0 ? '0.92' : '0.28'}">
            <title>${escapeHtml(it.label)}${it.sublabel ? ' — ' + escapeHtml(it.sublabel) : ''}</title>
          </rect>
          ${it.sublabel ? `<text x="${cx.toFixed(1)}" y="${Math.max(12, y - 6).toFixed(1)}" text-anchor="middle" fill="var(--text-muted)" font-size="10" font-weight="650">${escapeHtml(it.sublabel)}</text>` : ''}
          <text x="${cx.toFixed(1)}" y="${(safeH - 18).toFixed(1)}" text-anchor="middle" fill="var(--text-secondary)" font-size="11" font-weight="650">${escapeHtml(it.label)}</text>
        </g>
      `;
    })
    .join('');

  return `
    <div class="chart-bar-wrap">
      <svg viewBox="0 0 ${width} ${safeH}" width="100%" style="max-height:${safeH}px;min-width:${Math.min(width, 280)}px;" role="img" aria-label="Gráfico de barras">
        <line x1="12" y1="${topPad + plotH}" x2="${width - 12}" y2="${topPad + plotH}" stroke="var(--border)" stroke-width="1" />
        ${bars}
      </svg>
    </div>
  `;
}

/**
 * Render a semantic progress bar with warning/danger thresholds.
 */
export function renderProgressBar({
  value = 0,
  max = 100,
  color = null,
  warningAt = 80,
  dangerAt = 100,
} = {}) {
  const safeMax = Number(max) > 0 ? Number(max) : 0;
  const pctRaw = safeMax > 0 ? (Number(value) / safeMax) * 100 : 0;
  const pctClamped = Math.max(0, Math.min(100, pctRaw));

  let stateClass = '';
  if (pctRaw >= dangerAt) stateClass = 'danger';
  else if (pctRaw >= warningAt) stateClass = 'warning';

  const customStyle = color && !stateClass ? `background:${escapeHtml(color)};` : '';
  return `
    <div class="progress-track" role="progressbar" aria-valuenow="${Math.round(pctRaw)}" aria-valuemin="0" aria-valuemax="100">
      <div class="progress-fill ${stateClass}" style="width:${pctClamped.toFixed(1)}%;${customStyle}"></div>
    </div>
  `;
}
