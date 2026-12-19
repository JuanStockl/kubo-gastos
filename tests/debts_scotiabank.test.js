import * as format from '../src/core/format.js';
import {
  computeDebtMetrics,
  computeDebtTotals,
  computeLiberationSchedule,
} from '../src/modules/debts/liberation.js';
import { extractTransactionsFromPdfText } from '../src/modules/importer/pdfParser.js';

export async function runTests(t) {
  await t.test('CLP currency formatting with 0 decimals', (a) => {
    const clp = { symbol: '$', code: 'CLP', locale: 'es-CL', decimals: 0 };
    const out = format.formatMoney(35600000, clp);
    a.includes(out, '$');
    a.ok(/356\.?000/.test(out), `expected CLP 356.000, got ${out}`);
    a.ok(!out.includes(',00'), `CLP decimals=0 must not show ,00: ${out}`);
    a.equal(format.DEFAULT_CURRENCY.code, 'CLP');
    a.equal(format.DEFAULT_CURRENCY.decimals, 0);
  });

  await t.test('debts metrics, totals and cumulative liberation schedule', (a) => {
    const debts = [
      {
        id: 'd1',
        name: 'Préstamo Corto',
        scope: 'hogar',
        totalAmount: 120000000,
        paidAmount: 90000000,
        balanceOverride: null,
        monthlyInstallment: 15000000,
        remainingInstallmentsOverride: null,
        endMonth: '2027-02',
        active: true,
      },
      {
        id: 'd2',
        name: 'Préstamo Largo',
        scope: 'hogar',
        totalAmount: 100000000,
        paidAmount: 50000000,
        balanceOverride: null,
        monthlyInstallment: 10000000,
        remainingInstallmentsOverride: null,
        endMonth: '2027-06',
        active: true,
      },
      {
        id: 'd3',
        name: 'Personal',
        scope: 'personal',
        totalAmount: 60000000,
        paidAmount: 20000000,
        balanceOverride: null,
        monthlyInstallment: 5000000,
        remainingInstallmentsOverride: null,
        endMonth: '2027-04',
        active: true,
      },
    ];

    const m1 = computeDebtMetrics(debts[0]);
    a.equal(m1.balance, 30000000);
    a.equal(m1.remainingInstallments, 2);
    a.equal(m1.progressPct, 75);

    const totals = computeDebtTotals(debts);
    a.equal(totals.totalDebt, 280000000);
    a.equal(totals.totalPaid, 160000000);
    a.equal(totals.totalBalance, 120000000);
    a.equal(totals.totalMonthly, 30000000);
    a.equal(totals.totalMonthlyShared, 25000000);
    a.equal(totals.totalMonthlyPersonal, 5000000);

    const sched = computeLiberationSchedule(debts, 16000000, '2026-12');
    a.equal(sched.length, 4);
    a.equal(sched[0].surplusCents, 16000000);
    a.equal(sched[1].month, '2027-02');
    a.equal(sched[1].surplusCents, 31000000);
    a.equal(sched[2].month, '2027-04');
    a.equal(sched[2].surplusCents, 36000000);
    a.equal(sched[3].month, '2027-06');
    a.equal(sched[3].surplusCents, 46000000);
  });

  await t.test('Scotiabank Chile PDF text parser detects running balance Cargo/Abono & paymentMethod', (a) => {
    const sample = `
      ESTADO DE CUENTA CORRIENTE
      DESDE 02/NOV/2026 HASTA 30/NOV/2026
      SALDO ANTERIOR 2.906
      02 / NOV REMUNERACI EMPRESA DEMO SA 00000000 743.006 745.912
      02 / NOV REDCOMPRA Red Movilidad San 07230731 1.710 744.202
      02 / NOV TEF 12345678-9 Persona Ejemplo 00000000 312.000 432.202
    `;
    const items = extractTransactionsFromPdfText(sample);
    a.equal(items.length, 3, `expected 3 Scotiabank rows, got ${items.length}`);

    a.equal(items[0].date, '2026-11-02');
    a.equal(items[0].kind, 'income');
    a.equal(items[0].amount, 74300600);
    a.equal(items[0].paymentMethod, 'transfer');

    a.equal(items[1].date, '2026-11-02');
    a.equal(items[1].kind, 'expense');
    a.equal(items[1].amount, 171000);
    a.equal(items[1].paymentMethod, 'debit_card');

    a.equal(items[2].date, '2026-11-02');
    a.equal(items[2].kind, 'expense');
    a.equal(items[2].amount, 31200000);
    a.equal(items[2].paymentMethod, 'transfer');
  });
}
