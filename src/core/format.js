/* Kubo Formatting, Parsing & Domain Metadata Helpers */

export const DEFAULT_CURRENCY = {
  symbol: '$',
  code: 'CLP',
  locale: 'es-CL',
  decimals: 0,
};

export const PAYMENT_METHODS = {
  credit_card: {
    id: 'credit_card',
    label: 'Tarjeta de Crédito',
    shortLabel: 'Crédito',
    icon: 'credit-card',
    color: '#7c3aed',
  },
  debit_card: {
    id: 'debit_card',
    label: 'Tarjeta de Débito',
    shortLabel: 'Débito',
    icon: 'debit-card',
    color: '#0284c7',
  },
  transfer: {
    id: 'transfer',
    label: 'Transferencia',
    shortLabel: 'Transf.',
    icon: 'arrow-left-right',
    color: '#4f46e5',
  },
  cash: {
    id: 'cash',
    label: 'Efectivo',
    shortLabel: 'Efectivo',
    icon: 'banknote',
    color: '#16a34a',
  },
  other: {
    id: 'other',
    label: 'Otro',
    shortLabel: 'Otro',
    icon: 'circle-dot',
    color: '#64748b',
  },
};

export const TRANSACTION_KINDS = {
  expense: { id: 'expense', label: 'Gasto', color: '#dc2626' },
  income: { id: 'income', label: 'Ingreso', color: '#059669' },
  transfer: { id: 'transfer', label: 'Transferencia', color: '#4f46e5' },
  card_payment: { id: 'card_payment', label: 'Pago Tarjeta', color: '#0d9488' },
};

/**
 * Format integer cents to localized money string.
 * @param {number} cents
 * @param {{ symbol?: string, code?: string, locale?: string, decimals?: number }} [currencySettings]
 */
export function formatMoney(cents, currencySettings = DEFAULT_CURRENCY) {
  const cfg = { ...DEFAULT_CURRENCY, ...(currencySettings || {}) };
  const safeCents = Number.isFinite(Number(cents)) ? Number(cents) : 0;
  const decimals = Number.isInteger(cfg.decimals) ? cfg.decimals : 2;
  const value = safeCents / 100;
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);

  let formattedNum;
  try {
    formattedNum = new Intl.NumberFormat(cfg.locale || 'es-AR', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(abs);
  } catch {
    formattedNum = abs.toFixed(decimals);
  }

  const space = cfg.symbol && cfg.symbol.length > 1 ? ' ' : '';
  return `${sign}${cfg.symbol}${space}${formattedNum}`;
}

/**
 * Parse a money string (LATAM, US, or plain integer) into integer cents.
 * Examples:
 *   "1.234,56"    -> 123456
 *   "$ 12.500,50" -> 1250050
 *   "1,234.56"    -> 123456
 *   "12500.50"    -> 1250050
 *   "1500"        -> 150000
 *   "-$5.000,00"  -> -500000
 *   "(100.50)"    -> -10050
 * @param {string|number} input
 * @returns {number} integer cents (0 if empty/invalid)
 */
export function parseMoneyToCents(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return 0;
    return Math.round(input * 100);
  }
  if (input == null) return 0;

  let raw = String(input).trim();
  if (!raw) return 0;

  // Detect accounting parentheses negative: (100.50)
  let negative = false;
  if (/^\(.*\)$/.test(raw)) {
    negative = true;
    raw = raw.slice(1, -1);
  }
  if (raw.includes('-') || raw.includes('−')) {
    negative = true;
  }

  // Keep only digits, comma and dot
  raw = raw.replace(/[^0-9.,]/g, '');
  if (!raw) return 0;

  const lastComma = raw.lastIndexOf(',');
  const lastDot = raw.lastIndexOf('.');
  let normalized = raw;

  if (lastComma !== -1 && lastDot !== -1) {
    // Both separators present: whichever comes last is the decimal separator
    if (lastComma > lastDot) {
      normalized = raw.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = raw.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const parts = raw.split(',');
    if (parts.length === 2 && parts[1].length !== 3) {
      // Standard decimal comma (e.g. 123,45 or 123,5 or 123,4567)
      normalized = parts[0] + '.' + parts[1];
    } else if (parts.length === 2 && parts[1].length === 3 && parts[0].length <= 3) {
      // Ambiguous: treat as thousands if 1,500 vs 1,250? If leading is 0 or >0:
      // In LATAM comma is decimal unless multiple commas; check common case: 1,500 is US thousands
      normalized = parts[0] + parts[1];
    } else if (parts.length > 2) {
      // Multiple commas: US thousands separators (e.g. 1,234,567)
      normalized = raw.replace(/,/g, '');
    } else {
      normalized = raw.replace(',', '.');
    }
  } else if (lastDot !== -1) {
    const parts = raw.split('.');
    if (parts.length > 2) {
      // Multiple dots: LATAM thousands separators (e.g. 1.234.567)
      normalized = raw.replace(/\./g, '');
    } else if (parts.length === 2 && parts[1].length === 3 && parts[0].length >= 1) {
      // Single dot with exactly 3 digits after: thousands separator (e.g. 12.500 -> 12500)
      normalized = parts[0] + parts[1];
    } else {
      normalized = raw;
    }
  }

  const parsed = parseFloat(normalized);
  if (!Number.isFinite(parsed)) return 0;
  const cents = Math.round(parsed * 100);
  return negative ? -Math.abs(cents) : cents;
}

/**
 * Current local date as YYYY-MM-DD.
 */
export function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Current local month as YYYY-MM.
 */
export function currentMonthISO() {
  return todayISO().slice(0, 7);
}

/**
 * Add delta months to a YYYY-MM string.
 * @param {string} ym
 * @param {number} delta
 * @returns {string} YYYY-MM
 */
export function addMonths(ym, delta) {
  const match = /^(\d{4})-(\d{2})/.exec(String(ym || currentMonthISO()));
  let year = match ? Number(match[1]) : new Date().getFullYear();
  let month = match ? Number(match[2]) : new Date().getMonth() + 1;
  const total = year * 12 + (month - 1) + Number(delta || 0);
  year = Math.floor(total / 12);
  month = ((total % 12) + 12) % 12 + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/**
 * Shift a full YYYY-MM-DD date by delta months, clamping day to month length.
 * @param {string} isoDate
 * @param {number} delta
 * @returns {string} YYYY-MM-DD
 */
export function addMonthsToDate(isoDate, delta) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || todayISO()));
  if (!m) return todayISO();
  const targetYM = addMonths(`${m[1]}-${m[2]}`, delta);
  const [ty, tm] = targetYM.split('-').map(Number);
  const maxDay = new Date(ty, tm, 0).getDate();
  const day = Math.min(Number(m[3]), maxDay);
  return `${targetYM}-${String(day).padStart(2, '0')}`;
}

/**
 * Format YYYY-MM-DD or YYYY-MM into localized readable Spanish date.
 */
export function formatDate(isoDate, locale = 'es-AR') {
  if (!isoDate) return '';
  const str = String(isoDate).trim();
  const ymMatch = /^(\d{4})-(\d{2})$/.exec(str);
  if (ymMatch) {
    const dt = new Date(Number(ymMatch[1]), Number(ymMatch[2]) - 1, 1);
    try {
      return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(dt);
    } catch {
      return str;
    }
  }
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
  if (!match) return str;
  const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  try {
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(dt);
  } catch {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
}

/**
 * Escape HTML special characters to prevent XSS in template strings.
 */
export function escapeHtml(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
