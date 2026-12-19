/* Kubo Shared UI Component Renderers & Inline Lucide-style Icon Library */

import { escapeHtml, formatDate, formatMoney, PAYMENT_METHODS } from '../core/format.js';

const ICON_PATHS = {
  home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
  dashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
  list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
  'credit-card': '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/>',
  'debit-card': '<rect width="20" height="14" x="2" y="5" rx="2"/><line x1="2" x2="22" y1="10" y2="10"/><line x1="6" x2="10" y1="15" y2="15"/>',
  wallet: '<path d="M21 12V7H5a2 2 0 0 1 0-4h14v4"/><path d="M3 5v14a2 2 0 0 0 2 2h16v-5"/><path d="M18 12a2 2 0 0 0 0 4h4v-4Z"/>',
  landmark: '<line x1="3" x2="21" y1="22" y2="22"/><line x1="6" x2="6" y1="18" y2="11"/><line x1="10" x2="10" y1="18" y2="11"/><line x1="14" x2="14" y1="18" y2="11"/><line x1="18" x2="18" y1="18" y2="11"/><polygon points="12 2 20 7 4 7"/>',
  banknote: '<rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
  'arrow-left-right': '<path d="M8 3 4 7l4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
  'pie-chart': '<path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>',
  repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
  sparkles: '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  menu: '<line x1="4" x2="20" y1="12" y2="12"/><line x1="4" x2="20" y1="6" y2="6"/><line x1="4" x2="20" y1="18" y2="18"/>',
  grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
  tag: '<path d="M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2Z"/><path d="M7 7h.01"/>',
  'shopping-cart': '<circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/>',
  'shopping-bag': '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
  utensils: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2v0a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/>',
  car: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/><circle cx="7" cy="17" r="2"/><path d="M9 17h6"/><circle cx="17" cy="17" r="2"/>',
  'heart-pulse': '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/><path d="M3.22 12H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27"/>',
  laptop: '<rect width="18" height="12" x="3" y="4" rx="2" ry="2"/><line x1="2" x2="22" y1="20" y2="20"/>',
  plane: '<path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z"/>',
  briefcase: '<rect width="20" height="14" x="2" y="7" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/>',
  'rotate-ccw': '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  'trending-up': '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>',
  'trending-down': '<polyline points="22 17 13.5 8.5 8.5 13.5 2 7"/><polyline points="16 17 22 17 22 11"/>',
  'alert-triangle': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  edit: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
  calendar: '<rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/>',
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  'chevron-right': '<path d="m9 18 6-6-6-6"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  smartphone: '<rect width="14" height="20" x="5" y="2" rx="2" ry="2"/><path d="M12 18h.01"/>',
  'circle-dot': '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="3"/>',
  sliders: '<line x1="4" x2="4" y1="21" y2="14"/><line x1="4" x2="4" y1="10" y2="3"/><line x1="12" x2="12" y1="21" y2="12"/><line x1="12" x2="12" y1="8" y2="3"/><line x1="20" x2="20" y1="21" y2="16"/><line x1="20" x2="20" y1="12" y2="3"/>',
  'file-spreadsheet': '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><polyline points="14 2 14 8 20 8"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
};

/**
 * Render an inline Lucide-style SVG icon.
 */
export function iconSvg(name = 'circle-dot', size = 20) {
  const s = Number(size) || 20;
  const path = ICON_PATHS[name] || ICON_PATHS['circle-dot'];
  return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

/**
 * Render a KPI metric card.
 */
export function renderKpiCard({
  label = '',
  value = '',
  sublabel = '',
  trend = null,
  accent = '',
  icon = '',
} = {}) {
  const accentClass = accent ? `accent-${escapeHtml(accent)}` : '';
  const trendHtml =
    trend && trend.label
      ? `<span class="kpi-trend ${trend.dir === 'up' ? 'up' : trend.dir === 'down' ? 'down' : ''}">${trend.dir === 'up' ? iconSvg('trending-up', 13) : trend.dir === 'down' ? iconSvg('trending-down', 13) : ''}${escapeHtml(trend.label)}</span>`
      : '';
  return `
    <div class="kpi-card ${accentClass}">
      <div class="kpi-head">
        <span class="truncate">${escapeHtml(label)}</span>
        ${icon ? iconSvg(icon, 16) : ''}
      </div>
      <div class="kpi-value">${escapeHtml(value)}</div>
      ${sublabel || trendHtml ? `<div class="row space-between" style="gap:6px;"><span class="kpi-sub">${escapeHtml(sublabel)}</span>${trendHtml}</div>` : ''}
    </div>
  `;
}

/**
 * Render a payment method badge pill.
 */
export function renderMethodBadge(method) {
  const meta = PAYMENT_METHODS[method] || PAYMENT_METHODS.other;
  return `<span class="method-badge" style="--m-color:${escapeHtml(meta.color)}">${iconSvg(meta.icon, 12)}${escapeHtml(meta.shortLabel)}</span>`;
}

/**
 * Render a single movement/transaction list row.
 */
export function renderMovementRow(
  tx,
  { accounts = [], categories = [], currency = null, onClickAttr = '' } = {}
) {
  const cat = categories.find((c) => c.id === tx.categoryId);
  const acc = accounts.find((a) => a.id === tx.accountId);
  const toAcc = tx.toAccountId ? accounts.find((a) => a.id === tx.toAccountId) : null;

  const isIncome = tx.kind === 'income';
  const isTransfer = tx.kind === 'transfer';
  const isPayment = tx.kind === 'card_payment';

  const iconName = isTransfer
    ? 'arrow-left-right'
    : isPayment
      ? 'credit-card'
      : cat?.icon || (isIncome ? 'trending-up' : 'tag');

  const iconColor = isTransfer
    ? '#4f46e5'
    : isPayment
      ? '#0d9488'
      : cat?.color || (isIncome ? '#059669' : '#64748b');

  const amountClass = isIncome
    ? 'amount-pos'
    : isTransfer || isPayment
      ? 'amount-neutral'
      : 'amount-neg';

  const sign = isIncome ? '+' : isTransfer || isPayment ? '' : '-';
  const formattedAmt = `${sign}${formatMoney(tx.amount, currency)}`;

  const instBadge =
    tx.installmentTotal && Number(tx.installmentTotal) > 1
      ? `<span class="badge badge-credit">${tx.installmentNumber || 1}/${tx.installmentTotal}</span>`
      : '';

  const paidByBadge = tx.paidBy
    ? `<span class="badge">${escapeHtml(tx.paidBy)}</span>`
    : '';

  const subParts = [];
  if (isTransfer && acc && toAcc) {
    subParts.push(`${acc.name} → ${toAcc.name}`);
  } else if (isPayment && toAcc) {
    subParts.push(`${acc ? acc.name + ' → ' : ''}${toAcc.name}`);
  } else if (acc) {
    subParts.push(acc.name);
  }
  if (cat && !isTransfer && !isPayment) {
    subParts.push(cat.name);
  }

  const clickAttr = onClickAttr ? ` ${onClickAttr}` : '';

  return `
    <button type="button" class="movement-row" data-tx-id="${escapeHtml(tx.id)}"${clickAttr}>
      <div class="movement-icon" style="background:${escapeHtml(iconColor)}1f;color:${escapeHtml(iconColor)};">
        ${iconSvg(iconName, 19)}
      </div>
      <div class="movement-body">
        <div class="movement-title">${escapeHtml(tx.merchant || 'Sin descripción')}</div>
        <div class="movement-meta">
          ${renderMethodBadge(tx.paymentMethod)}
          ${instBadge}
          ${paidByBadge}
          <span class="truncate">${escapeHtml(subParts.join(' · '))}</span>
        </div>
      </div>
      <div class="movement-amount-col">
        <span class="movement-amount ${amountClass}">${escapeHtml(formattedAmt)}</span>
        <span class="text-xs muted">${escapeHtml(formatDate(tx.date, currency?.locale))}</span>
      </div>
    </button>
  `;
}

/**
 * Render a friendly empty state panel.
 */
export function renderEmptyState({
  icon = 'inbox',
  title = 'Sin datos',
  message = '',
  actionHtml = '',
} = {}) {
  return `
    <div class="empty-state">
      <div class="empty-state-icon">${iconSvg(icon, 26)}</div>
      <h3>${escapeHtml(title)}</h3>
      ${message ? `<p class="text-sm" style="max-width:340px;">${escapeHtml(message)}</p>` : ''}
      ${actionHtml ? `<div style="margin-top:8px;">${actionHtml}</div>` : ''}
    </div>
  `;
}
