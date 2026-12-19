import * as db from '../src/core/db.js';
import * as ledger from '../src/core/ledger.js';
import { encryptBackup, decryptBackup } from '../src/modules/settings/cryptoBackup.js';

export async function runTests(t) {
  await t.test('getStatementPeriod: before, on, after closing & Dec->Jan rollover', (a) => {
    a.equal(ledger.getStatementPeriod('2025-05-10', 20), '2025-05');
    a.equal(ledger.getStatementPeriod('2025-05-20', 20), '2025-05');
    a.equal(ledger.getStatementPeriod('2025-05-21', 20), '2025-06');
    a.equal(ledger.getStatementPeriod('2025-12-20', 20), '2025-12');
    a.equal(ledger.getStatementPeriod('2025-12-21', 20), '2026-01');
    a.equal(ledger.getStatementPeriod('2025-12-31', 15), '2026-01');
    a.equal(ledger.getStatementPeriod('2025-02-28', 28), '2025-02');
  });

  await t.test('computeImportHash: deterministic & normalized (case, extra spaces)', (a) => {
    const h1 = ledger.computeImportHash({
      date: '2025-05-10',
      amount: 150000,
      accountId: 'acc_visa',
      merchant: '  Supermercado   COTO  ',
      kind: 'expense',
    });
    const h2 = ledger.computeImportHash({
      date: '2025-05-10',
      amount: 150000,
      accountId: 'acc_visa',
      merchant: 'supermercado coto',
      kind: 'expense',
    });
    const h3 = ledger.computeImportHash({
      date: '2025-05-10',
      amount: 150001,
      accountId: 'acc_visa',
      merchant: 'supermercado coto',
      kind: 'expense',
    });
    a.ok(typeof h1 === 'string' && h1.length >= 6, 'hash should be non-empty string');
    a.equal(h1, h2, 'normalized merchants should produce identical hash');
    a.notEqual(h1, h3, 'different amounts must produce different hash');
  });

  await t.test('computeAccountBalance: bank, debit_card (no double count), credit_card', (a) => {
    const accounts = [
      { id: 'bank_1', name: 'Galicia', type: 'bank', initialBalance: 100000 },
      { id: 'cash_1', name: 'Efectivo', type: 'cash', initialBalance: 20000 },
      { id: 'debit_1', name: 'Visa Débito', type: 'debit_card', initialBalance: 0, linkedAccountId: 'bank_1' },
      { id: 'debit_orphan', name: 'Débito Suelta', type: 'debit_card', initialBalance: 0 },
      { id: 'cc_1', name: 'Visa Crédito', type: 'credit_card', initialBalance: 5000, closingDay: 20, dueDay: 5, creditLimit: 500000 },
    ];
    const txs = [
      // Salary into bank
      { id: 't1', kind: 'income', paymentMethod: 'transfer', accountId: 'bank_1', amount: 200000, date: '2025-05-01' },
      // Bank expense
      { id: 't2', kind: 'expense', paymentMethod: 'transfer', accountId: 'bank_1', amount: 30000, date: '2025-05-02' },
      // Debit card purchase linked to bank_1
      { id: 't3', kind: 'expense', paymentMethod: 'debit_card', accountId: 'debit_1', amount: 15000, date: '2025-05-03' },
      // Debit card refund linked to bank_1
      { id: 't4', kind: 'income', paymentMethod: 'debit_card', accountId: 'debit_1', amount: 5000, date: '2025-05-04' },
      // Internal transfer bank -> cash
      { id: 't5', kind: 'transfer', paymentMethod: 'transfer', accountId: 'bank_1', toAccountId: 'cash_1', amount: 10000, date: '2025-05-05' },
      // Credit card purchase
      { id: 't6', kind: 'expense', paymentMethod: 'credit_card', accountId: 'cc_1', amount: 40000, date: '2025-05-06', statementPeriod: '2025-05' },
      // Credit card refund
      { id: 't7', kind: 'income', paymentMethod: 'credit_card', accountId: 'cc_1', amount: 5000, date: '2025-05-07', statementPeriod: '2025-05' },
      // Card payment from bank_1 -> cc_1
      { id: 't8', kind: 'card_payment', paymentMethod: 'transfer', accountId: 'bank_1', toAccountId: 'cc_1', amount: 20000, date: '2025-05-08' },
      // Orphan debit card purchase
      { id: 't9', kind: 'expense', paymentMethod: 'debit_card', accountId: 'debit_orphan', amount: 7000, date: '2025-05-09' },
    ];

    // bank_1 = 100000 + 200000 - 30000 - 15000 + 5000 - 10000 - 20000 = 230000
    a.equal(ledger.computeAccountBalance(accounts[0], txs, accounts), 230000);
    // cash_1 = 20000 + 10000 = 30000
    a.equal(ledger.computeAccountBalance(accounts[1], txs, accounts), 30000);
    // debit_1 mirrors linked bank_1 balance (no double count!)
    a.equal(ledger.computeAccountBalance(accounts[2], txs, accounts), 230000);
    // unlinked debit card returns -spentTotal
    a.equal(ledger.computeAccountBalance(accounts[3], txs, accounts), -7000);
    // cc_1 debt = 5000 + 40000 - 5000 - 20000 = 20000
    a.equal(ledger.computeAccountBalance(accounts[4], txs, accounts), 20000);

    const stats = ledger.computeDebitCardStats(accounts[2], txs, accounts, '2025-05');
    // Net spend on debit_1: 15000 expense - 5000 refund = 10000
    a.equal(stats.spentTotal, 10000);
    a.equal(stats.spentMonth, 10000);
    a.equal(stats.linkedBalance, 230000);
  });

  await t.test('computeMonthlySummary: transfers & card_payments excluded from totals', (a) => {
    const txs = [
      { id: '1', kind: 'income', paymentMethod: 'transfer', categoryId: 'cat_sal', amount: 500000, date: '2025-05-01' },
      { id: '2', kind: 'expense', paymentMethod: 'credit_card', categoryId: 'cat_food', amount: 80000, date: '2025-05-03' },
      { id: '3', kind: 'expense', paymentMethod: 'debit_card', categoryId: 'cat_food', amount: 20000, date: '2025-05-04' },
      { id: '4', kind: 'expense', paymentMethod: 'transfer', categoryId: 'cat_rent', amount: 150000, date: '2025-05-05' },
      { id: '5', kind: 'expense', paymentMethod: 'cash', categoryId: 'cat_trans', amount: 10000, date: '2025-05-06' },
      { id: '6', kind: 'expense', paymentMethod: 'other', categoryId: 'cat_other', amount: 5000, date: '2025-05-07' },
      // MUST NOT pollute totalExpense or totalIncome:
      { id: '7', kind: 'transfer', paymentMethod: 'transfer', accountId: 'b1', toAccountId: 'w1', amount: 90000, date: '2025-05-08' },
      { id: '8', kind: 'card_payment', paymentMethod: 'transfer', accountId: 'b1', toAccountId: 'cc1', amount: 120000, date: '2025-05-09' },
      // Different month (must be ignored)
      { id: '9', kind: 'expense', paymentMethod: 'credit_card', categoryId: 'cat_food', amount: 99999, date: '2025-04-28' },
    ];

    const summary = ledger.computeMonthlySummary(txs, '2025-05');
    a.equal(summary.totalIncome, 500000);
    a.equal(summary.totalExpense, 265000);
    a.equal(summary.netCashflow, 235000);
    a.equal(summary.transfersInternal, 90000);
    a.equal(summary.cardPayments, 120000);
    a.equal(summary.byMethod.credit_card, 80000);
    a.equal(summary.byMethod.debit_card, 20000);
    a.equal(summary.byMethod.transfer, 150000);
    a.equal(summary.byMethod.cash, 10000);
    a.equal(summary.byMethod.other, 5000);
    a.equal(summary.byCategory.cat_food, 100000);
  });

  await t.test('computeSafeToSpend: liquid minus card & recurring commitments', (a) => {
    const accounts = [
      { id: 'b1', name: 'Banco', type: 'bank', initialBalance: 300000 },
      { id: 'w1', name: 'Wallet', type: 'wallet', initialBalance: 50000 },
      { id: 'd1', name: 'Debito', type: 'debit_card', initialBalance: 0, linkedAccountId: 'b1' },
      { id: 'cc1', name: 'Visa', type: 'credit_card', initialBalance: 0, closingDay: 20, dueDay: 5 },
    ];
    const transactions = [
      { id: 't1', kind: 'expense', paymentMethod: 'credit_card', accountId: 'cc1', amount: 100000, date: '2025-05-05', statementPeriod: '2025-05' },
      { id: 't2', kind: 'card_payment', paymentMethod: 'transfer', accountId: 'b1', toAccountId: 'cc1', amount: 30000, date: '2025-05-10' },
    ];
    const recurring = [
      { id: 'r1', name: 'Internet', amount: 25000, kind: 'expense', active: true, nextDueDate: '2025-05-20', lastPostedDate: null },
      { id: 'r2', name: 'Netflix', amount: 10000, kind: 'expense', active: true, nextDueDate: '2025-05-02', lastPostedDate: '2025-05-02' }, // already posted in month
      { id: 'r3', name: 'Inactiva', amount: 99000, kind: 'expense', active: false, nextDueDate: '2025-05-15' },
      { id: 'r4', name: 'Ingreso fijo', amount: 50000, kind: 'income', active: true, nextDueDate: '2025-05-18' },
      { id: 'r5', name: 'Mes siguiente', amount: 80000, kind: 'expense', active: true, nextDueDate: '2025-06-05' },
    ];

    const res = ledger.computeSafeToSpend({ accounts, transactions, recurring, monthYM: '2025-05' });
    // Liquid = b1 (300000 - 30000 = 270000) + w1 (50000) = 320000 (debit card NOT double-counted)
    a.equal(res.liquidTotal, 320000);
    // Card debt = 100000 - 30000 = 70000
    a.equal(res.cardCommitments, 70000);
    // Recurring due in 2025-05 not yet posted = Internet (25000)
    a.equal(res.recurringCommitments, 25000);
    // Safe to spend = 320000 - 70000 - 25000 = 225000
    a.equal(res.safeToSpend, 225000);
  });

  await t.test('createTransaction: installment splitting sum invariant & consecutive statementPeriods', async (a) => {
    await db.clearStore('transactions');
    const accounts = [
      { id: 'cc_inst', name: 'Visa Test', type: 'credit_card', initialBalance: 0, closingDay: 20, dueDay: 5 },
    ];
    const saved = await ledger.createTransaction({
      kind: 'expense',
      paymentMethod: 'credit_card',
      accountId: 'cc_inst',
      merchant: 'Notebook Store',
      amount: 10000,
      date: '2025-11-25', // after closingDay 20 -> starts 2025-12
      installmentTotal: 3,
      source: 'manual',
    }, { accounts, skipRules: true });

    a.equal(saved.length, 3, 'should create 3 installment rows');
    const sum = saved.reduce((acc, r) => acc + r.amount, 0);
    a.equal(sum, 10000, 'installments must sum exactly to total amount');
    a.deepEqual(saved.map((r) => r.amount), [3334, 3333, 3333], 'remainder goes to installment 1');
    a.deepEqual(saved.map((r) => r.installmentNumber), [1, 2, 3]);
    a.deepEqual(saved.map((r) => r.statementPeriod), ['2025-12', '2026-01', '2026-02']);
    a.equal(saved[0].installmentGroupId, saved[1].installmentGroupId);
    a.equal(saved[1].installmentGroupId, saved[2].installmentGroupId);

    // Verify updateTransaction
    const updated = await ledger.updateTransaction({ ...saved[0], merchant: 'Notebook Pro' });
    a.equal(updated.merchant, 'Notebook Pro');
    const reloaded = await db.getById('transactions', saved[0].id);
    a.equal(reloaded.merchant, 'Notebook Pro');

    // Verify deleteInstallmentGroup
    await ledger.deleteTransaction(saved[0].id, { deleteInstallmentGroup: true });
    const remaining = await db.getAll('transactions');
    a.equal(remaining.length, 0, 'deleting installment group should remove all 3 rows');
  });

  await t.test('cryptoBackup: AES-256-GCM roundtrip & wrong password rejection', async (a) => {
    const payload = {
      app: 'kubo',
      version: 1,
      accounts: [{ id: 'a1', name: 'Banco Galicia — Principal', initialBalance: 123456 }],
      notes: 'Año 2025 · cafés & más €$',
    };
    const envelopeStr = await encryptBackup(payload, 'MiClaveSegura#2025');
    const env = JSON.parse(envelopeStr);
    a.equal(env.format, 'kubo-backup');
    a.equal(env.version, 1);
    a.equal(env.cipher, 'AES-256-GCM');
    a.equal(env.kdf, 'PBKDF2-SHA256');
    a.ok(env.iterations >= 100000, 'PBKDF2 iterations should be strong');
    a.ok(env.salt && env.iv && env.ciphertext, 'envelope fields present');

    const decrypted = await decryptBackup(envelopeStr, 'MiClaveSegura#2025');
    a.deepEqual(decrypted, payload);

    await a.rejects(() => decryptBackup(envelopeStr, 'clave-incorrecta'), 'wrong password must reject');
    await a.rejects(() => decryptBackup('{"format":"other"}', 'MiClaveSegura#2025'), 'invalid envelope must reject');
  });
}
