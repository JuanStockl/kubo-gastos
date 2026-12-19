// Funciones puras para ciclos de facturación y proyección de tarjetas de crédito.
// Sin dependencias de DOM para permitir pruebas unitarias directas.

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function getDaysInMonth(year, month1Based) {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

export function clampDay(year, month1Based, day) {
  const num = Number.isFinite(Number(day)) ? Math.floor(Number(day)) : 1;
  const max = getDaysInMonth(year, month1Based);
  return Math.min(Math.max(1, num), max);
}

export function parseYM(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  }
  return { year: y, month: m };
}

export function formatYM(year, month1Based) {
  return `${year}-${pad2(month1Based)}`;
}

export function formatISODate(year, month1Based, day) {
  return `${year}-${pad2(month1Based)}-${pad2(clampDay(year, month1Based, day))}`;
}

export function shiftYM(ym, delta) {
  const { year, month } = parseYM(ym);
  const total = year * 12 + (month - 1) + Number(delta || 0);
  const nextYear = Math.floor(total / 12);
  const nextMonth = ((total % 12) + 12) % 12 + 1;
  return formatYM(nextYear, nextMonth);
}

export function getLocalTodayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function diffDaysISO(fromISO, toISO) {
  const [fy, fm, fd] = String(fromISO).slice(0, 10).split('-').map(Number);
  const [ty, tm, td] = String(toISO).slice(0, 10).split('-').map(Number);
  const a = Date.UTC(fy, fm - 1, fd);
  const b = Date.UTC(ty, tm - 1, td);
  return Math.round((b - a) / 86400000);
}

export function getPeriodForDate(isoDate, closingDay = 25) {
  const raw = String(isoDate || getLocalTodayISO()).slice(0, 10);
  const [y, m, d] = raw.split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    return formatYM(new Date().getFullYear(), new Date().getMonth() + 1);
  }
  const safeClosing = Number(closingDay) || 25;
  const effectiveClosing = clampDay(y, m, safeClosing);
  if (d <= effectiveClosing) {
    return formatYM(y, m);
  }
  return shiftYM(formatYM(y, m), 1);
}

export function getDueDateForPeriod(periodYM, closingDay = 25, dueDay = 5) {
  const safeClosing = Number(closingDay) || 25;
  const safeDue = Number(dueDay) || 5;
  const dueYM = safeDue > safeClosing ? periodYM : shiftYM(periodYM, 1);
  const { year, month } = parseYM(dueYM);
  return formatISODate(year, month, safeDue);
}

export function getClosingDateForPeriod(periodYM, closingDay = 25) {
  const { year, month } = parseYM(periodYM);
  return formatISODate(year, month, Number(closingDay) || 25);
}

/**
 * Calcula la ventana del ciclo actual de una tarjeta de crédito.
 * @returns {{ currentPeriod: string, closingDate: string, nextClosingDate: string, dueDate: string, daysUntilClosing: number, daysUntilDue: number }}
 */
export function getCardCycleWindow(closingDay = 25, dueDay = 5, refDateISO = null) {
  const ref = (refDateISO || getLocalTodayISO()).slice(0, 10);
  const safeClosing = Number(closingDay) || 25;
  const safeDue = Number(dueDay) || 5;

  const currentPeriod = getPeriodForDate(ref, safeClosing);
  const closingDate = getClosingDateForPeriod(currentPeriod, safeClosing);
  const nextPeriod = shiftYM(currentPeriod, 1);
  const nextClosingDate = getClosingDateForPeriod(nextPeriod, safeClosing);
  const dueDate = getDueDateForPeriod(currentPeriod, safeClosing, safeDue);

  return {
    currentPeriod,
    closingDate,
    nextClosingDate,
    dueDate,
    daysUntilClosing: diffDaysISO(ref, closingDate),
    daysUntilDue: diffDaysISO(ref, dueDate),
  };
}

/**
 * Resume un período/resumen específico de una tarjeta de crédito.
 */
export function getCardStatementSummary(card, transactions = [], statementPeriod) {
  if (!card) {
    return {
      period: statementPeriod,
      totalCharges: 0,
      totalPayments: 0,
      totalCredits: 0,
      netBalance: 0,
      items: [],
      installmentCount: 0,
    };
  }

  const closingDay = Number(card.closingDay) || 25;
  const items = [];
  let totalCharges = 0;
  let totalPayments = 0;
  let totalCredits = 0;
  let installmentCount = 0;

  for (const tx of transactions || []) {
    if (!tx) continue;
    const amount = Number(tx.amount) || 0;
    const txPeriod = tx.statementPeriod
      || (tx.kind === 'card_payment'
        ? String(tx.date || '').slice(0, 7)
        : getPeriodForDate(tx.date, closingDay));

    if (txPeriod !== statementPeriod) continue;

    if (tx.kind === 'expense' && tx.accountId === card.id) {
      totalCharges += amount;
      items.push(tx);
      if (Number(tx.installmentTotal) > 1) {
        installmentCount += 1;
      }
    } else if (tx.kind === 'income' && tx.accountId === card.id) {
      totalCredits += amount;
      items.push(tx);
    } else if (tx.kind === 'card_payment' && tx.toAccountId === card.id) {
      totalPayments += amount;
      items.push(tx);
    } else if (tx.kind === 'transfer' && tx.toAccountId === card.id) {
      // Soportar transferencias entrantes a la tarjeta como pagos si se registraron así
      totalPayments += amount;
      items.push(tx);
    }
  }

  items.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  return {
    period: statementPeriod,
    totalCharges,
    totalPayments,
    totalCredits,
    netBalance: totalCharges - totalCredits - totalPayments,
    items,
    installmentCount,
  };
}

function recurringAppliesToPeriod(rec, periodYM) {
  if (!rec || rec.active === false || rec.kind !== 'expense') return 0;
  const amount = Number(rec.amount) || 0;
  if (amount <= 0) return 0;

  const anchorYM = String(rec.nextDueDate || '').slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(anchorYM)) {
    return rec.frequency === 'monthly' ? amount : 0;
  }

  const { year: ay, month: am } = parseYM(anchorYM);
  const { year: py, month: pm } = parseYM(periodYM);
  const monthsDiff = (py - ay) * 12 + (pm - am);
  if (monthsDiff < 0) return 0;

  switch (rec.frequency) {
    case 'weekly':
      return amount * 4;
    case 'bimonthly':
      return monthsDiff % 2 === 0 ? amount : 0;
    case 'yearly':
      return monthsDiff % 12 === 0 ? amount : 0;
    case 'monthly':
    default:
      return amount;
  }
}

/**
 * Proyecta los próximos resúmenes de una tarjeta (cuotas existentes + fijos/suscripciones).
 */
export function projectCardStatements(card, transactions = [], recurring = [], startYM, monthsCount = 6) {
  if (!card) return [];
  const start = /^\d{4}-\d{2}$/.test(String(startYM || ''))
    ? startYM
    : getCardCycleWindow(card.closingDay, card.dueDay).currentPeriod;
  const count = Math.max(1, Number(monthsCount) || 6);
  const closingDay = Number(card.closingDay) || 25;

  const cardRecurring = (recurring || []).filter(
    (r) => r && r.active !== false && r.accountId === card.id && r.kind === 'expense',
  );

  const result = [];
  for (let i = 0; i < count; i += 1) {
    const period = shiftYM(start, i);
    let charges = 0;
    const installmentItems = [];
    const postedRecurringNames = new Set();

    for (const tx of transactions || []) {
      if (!tx || tx.kind !== 'expense' || tx.accountId !== card.id) continue;
      const txPeriod = tx.statementPeriod || getPeriodForDate(tx.date, closingDay);
      if (txPeriod !== period) continue;
      charges += Number(tx.amount) || 0;
      if (Number(tx.installmentTotal) > 1) {
        installmentItems.push(tx);
      }
      if (tx.source === 'recurring' && tx.merchant) {
        postedRecurringNames.add(String(tx.merchant).toLowerCase().trim());
      }
    }

    let recurringEstimate = 0;
    for (const rec of cardRecurring) {
      const est = recurringAppliesToPeriod(rec, period);
      if (est <= 0) continue;
      const alreadyPosted = postedRecurringNames.has(String(rec.name || '').toLowerCase().trim())
        || String(rec.lastPostedDate || '').slice(0, 7) === period;
      if (!alreadyPosted) {
        recurringEstimate += est;
      }
    }

    result.push({
      period,
      charges,
      recurringEstimate,
      total: charges + recurringEstimate,
      installmentItems,
    });
  }

  return result;
}
