/* Kubo Debts & Liberation Schedule — Pure calculation helpers (zero DOM) */

/**
 * Format YYYY-MM to short Spanish month label (e.g. "feb-2027").
 */
export function formatMonthShort(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return String(ym || '');
  const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return `${months[m - 1]}-${y}`;
}

/**
 * Compute derived metrics for a single debt record.
 * All monetary amounts are integer cents.
 */
export function computeDebtMetrics(debt) {
  const totalAmount = Math.max(0, Math.round(Number(debt?.totalAmount) || 0));
  const paidAmount = Math.max(0, Math.round(Number(debt?.paidAmount) || 0));
  const monthlyInstallment = Math.max(0, Math.round(Number(debt?.monthlyInstallment) || 0));

  const balance =
    debt?.balanceOverride !== undefined && debt?.balanceOverride !== null && debt?.balanceOverride !== ''
      ? Math.max(0, Math.round(Number(debt.balanceOverride) || 0))
      : Math.max(0, totalAmount - paidAmount);

  const remainingInstallments =
    debt?.remainingInstallmentsOverride !== undefined &&
    debt?.remainingInstallmentsOverride !== null &&
    debt?.remainingInstallmentsOverride !== ''
      ? Math.max(0, Math.round(Number(debt.remainingInstallmentsOverride) || 0))
      : monthlyInstallment > 0
        ? Math.ceil(balance / monthlyInstallment)
        : 0;

  const liberationAmount =
    debt?.liberationAmount !== undefined && debt?.liberationAmount !== null && debt?.liberationAmount !== ''
      ? Math.max(0, Math.round(Number(debt.liberationAmount) || 0))
      : monthlyInstallment;

  const denom = totalAmount > 0 ? totalAmount : paidAmount + balance;
  const progressPct = denom > 0 ? Math.min(100, Math.max(0, Math.round((paidAmount / denom) * 100))) : 0;

  return {
    totalAmount,
    paidAmount,
    balance,
    monthlyInstallment,
    remainingInstallments,
    progressPct,
    liberationAmount,
  };
}

/**
 * Compute aggregate totals across a list of debts.
 * Debts with a future `startMonth > currentYM` are included in totalDebt/totalBalance/activeCount,
 * while their monthly installment is tracked under `deferredMonthly` rather than current `totalMonthly`.
 */
export function computeDebtTotals(debts = [], currentYM = '') {
  const refYM = currentYM || new Date().toISOString().slice(0, 7);
  let totalDebt = 0;
  let totalPaid = 0;
  let totalBalance = 0;
  let totalMonthly = 0;
  let totalMonthlyShared = 0;
  let totalMonthlyPersonal = 0;
  let deferredMonthly = 0;
  let activeCount = 0;

  for (const debt of debts || []) {
    if (!debt) continue;
    const m = computeDebtMetrics(debt);
    totalDebt += m.totalAmount;
    totalPaid += m.paidAmount;
    totalBalance += m.balance;

    const isActive = debt.active !== false && m.balance > 0;
    if (isActive) {
      activeCount += 1;
      const isFuture = Boolean(debt.startMonth && String(debt.startMonth) > refYM);
      if (isFuture) {
        deferredMonthly += m.monthlyInstallment;
      } else {
        totalMonthly += m.monthlyInstallment;
        if (debt.scope === 'personal') {
          totalMonthlyPersonal += m.monthlyInstallment;
        } else {
          totalMonthlyShared += m.monthlyInstallment;
        }
      }
    }
  }

  const denom = totalDebt > 0 ? totalDebt : totalPaid + totalBalance;
  const overallProgressPct = denom > 0 ? Math.min(100, Math.max(0, Math.round((totalPaid / denom) * 100))) : 0;

  return {
    totalDebt,
    totalPaid,
    totalBalance,
    totalMonthly,
    totalMonthlyShared,
    totalMonthlyPersonal,
    deferredMonthly,
    activeCount,
    overallProgressPct,
  };
}

/**
 * Build chronological liberation schedule showing how available monthly surplus
 * changes each time a debt finishes (+) or a future-start debt begins (-).
 */
export function computeLiberationSchedule(debts = [], baseSurplusCents = 0, currentYM = '') {
  const startSurplus = Math.round(Number(baseSurplusCents) || 0);
  const startMonth = currentYM || new Date().toISOString().slice(0, 7);

  const schedule = [
    {
      month: startMonth,
      label: `Ahora (${formatMonthShort(startMonth)})`,
      debtId: null,
      debtName: '—',
      kind: 'base',
      freedCents: 0,
      surplusCents: startSurplus,
    },
  ];

  const events = [];
  for (const debt of debts || []) {
    if (!debt || debt.active === false) continue;
    const m = computeDebtMetrics(debt);
    if (m.balance <= 0) continue;

    if (debt.startMonth && String(debt.startMonth) > startMonth) {
      events.push({
        month: String(debt.startMonth),
        debtId: debt.id,
        debtName: `Inicia: ${debt.name || 'Deuda'}`,
        kind: 'start',
        freedCents: -m.monthlyInstallment,
      });
    }
    if (debt.endMonth) {
      events.push({
        month: String(debt.endMonth),
        debtId: debt.id,
        debtName: debt.name || 'Deuda',
        kind: 'end',
        freedCents: m.liberationAmount,
      });
    }
  }

  events.sort((a, b) => {
    const cmp = a.month.localeCompare(b.month);
    if (cmp !== 0) return cmp;
    if (a.kind !== b.kind) return a.kind === 'end' ? -1 : 1;
    return a.debtName.localeCompare(b.debtName);
  });

  let runningSurplus = startSurplus;
  for (const ev of events) {
    runningSurplus += ev.freedCents;
    schedule.push({
      month: ev.month,
      label: formatMonthShort(ev.month),
      debtId: ev.debtId,
      debtName: ev.debtName,
      kind: ev.kind,
      freedCents: ev.freedCents,
      surplusCents: runningSurplus,
    });
  }

  return schedule;
}
