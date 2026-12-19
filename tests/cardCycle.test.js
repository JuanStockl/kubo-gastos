import {
  getCardCycleWindow,
  getCardStatementSummary,
  projectCardStatements,
} from '../src/modules/accounts/cardCycle.js';

export async function runTests(t) {
  await t.test('getCardCycleWindow: normal month before and after closing', (a) => {
    const before = getCardCycleWindow(20, 5, '2025-05-10');
    a.equal(before.currentPeriod, '2025-05');
    a.equal(before.closingDate, '2025-05-20');
    a.equal(before.daysUntilClosing, 10);
    a.ok(typeof before.dueDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(before.dueDate));
    a.ok(typeof before.daysUntilDue === 'number');

    const after = getCardCycleWindow(20, 5, '2025-05-22');
    a.equal(after.currentPeriod, '2025-06');
    a.equal(after.closingDate, '2025-06-20');
  });

  await t.test('getCardCycleWindow: Feb 28/29 edge & Dec->Jan rollover', (a) => {
    // Non-leap Feb 2025 clamped from 31 -> 28
    const feb2025 = getCardCycleWindow(31, 10, '2025-02-15');
    a.equal(feb2025.currentPeriod, '2025-02');
    a.equal(feb2025.closingDate, '2025-02-28');

    // Leap Feb 2024 clamped from 31 -> 29
    const feb2024 = getCardCycleWindow(31, 10, '2024-02-15');
    a.equal(feb2024.currentPeriod, '2024-02');
    a.equal(feb2024.closingDate, '2024-02-29');

    // Dec -> Jan rollover
    const dec = getCardCycleWindow(20, 5, '2025-12-25');
    a.equal(dec.currentPeriod, '2026-01');
    a.equal(dec.closingDate, '2026-01-20');
  });

  await t.test('getCardStatementSummary: charges, credits, payments, netBalance', (a) => {
    const card = { id: 'cc1', name: 'Visa', type: 'credit_card', closingDay: 20, dueDay: 5 };
    const txs = [
      { id: '1', kind: 'expense', accountId: 'cc1', amount: 50000, date: '2025-05-02', statementPeriod: '2025-05', installmentTotal: 3, installmentNumber: 1 },
      { id: '2', kind: 'expense', accountId: 'cc1', amount: 25000, date: '2025-05-10', statementPeriod: '2025-05' },
      { id: '3', kind: 'income', accountId: 'cc1', amount: 5000, date: '2025-05-12', statementPeriod: '2025-05' },
      { id: '4', kind: 'card_payment', accountId: 'bank1', toAccountId: 'cc1', amount: 30000, date: '2025-05-15', statementPeriod: '2025-05' },
      // Different statement period
      { id: '5', kind: 'expense', accountId: 'cc1', amount: 99000, date: '2025-05-25', statementPeriod: '2025-06' },
      // Different card
      { id: '6', kind: 'expense', accountId: 'cc2', amount: 88000, date: '2025-05-03', statementPeriod: '2025-05' },
    ];

    const summary = getCardStatementSummary(card, txs, '2025-05');
    a.equal(summary.period, '2025-05');
    a.equal(summary.totalCharges, 75000);
    a.equal(summary.totalCredits, 5000);
    a.equal(summary.totalPayments, 30000);
    a.equal(summary.netBalance, 40000);
    a.equal(summary.installmentCount, 1);
    a.ok(Array.isArray(summary.items) && summary.items.length >= 3);
  });

  await t.test('projectCardStatements: 6-month runoff with installments + recurring', (a) => {
    const card = { id: 'cc1', name: 'Visa', type: 'credit_card', closingDay: 20, dueDay: 5 };
    const txs = [
      { id: 'i1', kind: 'expense', accountId: 'cc1', merchant: 'TV', amount: 10000, date: '2025-05-01', statementPeriod: '2025-05', installmentGroupId: 'g1', installmentNumber: 1, installmentTotal: 3 },
      { id: 'i2', kind: 'expense', accountId: 'cc1', merchant: 'TV', amount: 10000, date: '2025-05-01', statementPeriod: '2025-06', installmentGroupId: 'g1', installmentNumber: 2, installmentTotal: 3 },
      { id: 'i3', kind: 'expense', accountId: 'cc1', merchant: 'TV', amount: 10000, date: '2025-05-01', statementPeriod: '2025-07', installmentGroupId: 'g1', installmentNumber: 3, installmentTotal: 3 },
    ];
    const recurring = [
      { id: 'r1', name: 'Netflix', amount: 5000, kind: 'expense', frequency: 'monthly', accountId: 'cc1', active: true },
      { id: 'r2', name: 'Alquiler', amount: 200000, kind: 'expense', frequency: 'monthly', accountId: 'bank1', active: true }, // different account
      { id: 'r3', name: 'Vieja', amount: 9000, kind: 'expense', frequency: 'monthly', accountId: 'cc1', active: false }, // inactive
    ];

    const proj = projectCardStatements(card, txs, recurring, '2025-05', 6);
    a.equal(proj.length, 6);
    a.deepEqual(proj.map((p) => p.period), ['2025-05', '2025-06', '2025-07', '2025-08', '2025-09', '2025-10']);

    a.equal(proj[0].charges, 10000);
    a.equal(proj[0].recurringEstimate, 5000);
    a.equal(proj[0].total, 15000);

    a.equal(proj[2].charges, 10000);
    a.equal(proj[2].total, 15000);

    // After installment runoff in month 4+
    a.equal(proj[3].charges, 0);
    a.equal(proj[3].recurringEstimate, 5000);
    a.equal(proj[3].total, 5000);
  });
}
