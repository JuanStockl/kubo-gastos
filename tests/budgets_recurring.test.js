import * as format from '../src/core/format.js';
import { createEventBus } from '../src/core/eventBus.js';
import { createModuleRegistry } from '../src/core/moduleRegistry.js';
import * as db from '../src/core/db.js';
import { loadDemoData } from '../src/core/seed.js';

export async function runTests(t) {
  await t.test('format helpers: formatMoney, parseMoneyToCents, addMonths, escapeHtml', (a) => {
    const ars = { symbol: '$', code: 'ARS', locale: 'es-AR', decimals: 2 };
    const formatted = format.formatMoney(123456, ars);
    a.includes(formatted, '$');
    a.ok(/1\.?234/.test(formatted), `expected formatted 1234, got ${formatted}`);

    a.equal(format.parseMoneyToCents('1.234,56'), 123456);
    a.equal(format.parseMoneyToCents('$ 12.500,50'), 1250050);
    a.equal(format.parseMoneyToCents('1,234.56'), 123456);
    a.equal(format.parseMoneyToCents('12500.50'), 1250050);
    a.equal(format.parseMoneyToCents('1500'), 150000);

    a.equal(format.addMonths('2025-11', 2), '2026-01');
    a.equal(format.addMonths('2025-01', -1), '2024-12');
    a.equal(format.addMonths('2025-05', 0), '2025-05');

    const escaped = format.escapeHtml('<script>"alert&\'x\'</script>');
    a.ok(!escaped.includes('<script>'), 'script tags must be escaped');
    a.includes(escaped, '&lt;script&gt;');
    a.includes(escaped, '&amp;');

    a.ok(format.PAYMENT_METHODS.credit_card && format.PAYMENT_METHODS.debit_card);
    a.ok(format.TRANSACTION_KINDS.expense && format.TRANSACTION_KINDS.card_payment);
  });

  await t.test('eventBus: on, unsubscribe, off, emit', (a) => {
    const bus = createEventBus();
    const seen = [];
    const unsub = bus.on('data:changed', (p) => seen.push(p));
    bus.emit('data:changed', 1);
    unsub();
    bus.emit('data:changed', 2);
    a.deepEqual(seen, [1]);

    const handler = (p) => seen.push(p);
    bus.on('data:changed', handler);
    bus.emit('data:changed', 3);
    bus.off('data:changed', handler);
    bus.emit('data:changed', 4);
    a.deepEqual(seen, [1, 3]);
  });

  await t.test('moduleRegistry: register, enable/disable, core protection, getDashboardWidgets', (a) => {
    const registry = createModuleRegistry({ enabledModules: {} });
    registry.register({
      id: 'core_mod',
      name: 'Core',
      core: true,
      enabledByDefault: true,
      nav: { label: 'Core', order: 1, location: 'primary' },
      render() {},
    });
    registry.register({
      id: 'opt_mod',
      name: 'Optional',
      core: false,
      enabledByDefault: true,
      nav: { label: 'Opt', order: 2, location: 'more' },
      dashboardWidgets: [{ id: 'w1', title: 'Widget 1', order: 10, render: () => '<div>ok</div>' }],
      render() {},
    });

    a.equal(registry.isEnabled('core_mod'), true);
    a.equal(registry.isEnabled('opt_mod'), true);
    a.equal(registry.getDashboardWidgets().length, 1);

    // Core modules cannot be disabled
    registry.setEnabled('core_mod', false);
    a.equal(registry.isEnabled('core_mod'), true, 'core module must stay enabled');

    // Optional module can be disabled & its widgets disappear
    registry.setEnabled('opt_mod', false);
    a.equal(registry.isEnabled('opt_mod'), false);
    a.equal(registry.getDashboardWidgets().length, 0);

    registry.setEnabled('opt_mod', true);
    a.equal(registry.getDashboardWidgets().length, 1);
  });

  await t.test('seed data integrity: valid refs, positive integer amounts, counts & totals', async (a) => {
    await loadDemoData({ replace: true });
    const accounts = await db.getAll('accounts');
    const categories = await db.getAll('categories');
    const transactions = await db.getAll('transactions');
    const budgets = await db.getAll('budgets');
    const recurring = await db.getAll('recurring');
    const rules = await db.getAll('rules');
    const inbox = await db.getAll('captureInbox');
    const seeded = await db.getSetting('seeded');

    a.equal(seeded, true, 'seeded setting should be true');
    a.ok(accounts.length >= 5, `expected >=5 accounts, got ${accounts.length}`);
    a.ok(categories.length >= 10, `expected >=10 categories, got ${categories.length}`);
    a.ok(transactions.length >= 25, `expected >=25 transactions, got ${transactions.length}`);
    a.ok(budgets.length >= 2, `expected >=2 budgets, got ${budgets.length}`);
    a.ok(recurring.length >= 5, `expected >=5 recurring, got ${recurring.length}`);
    a.ok(rules.length >= 4, `expected >=4 rules, got ${rules.length}`);
    a.ok(inbox.filter((i) => i.status === 'pending').length >= 2, 'expected >=2 pending capture items');

    const accIds = new Set(accounts.map((x) => x.id));
    const catIds = new Set(categories.map((x) => x.id));

    for (const tx of transactions) {
      a.ok(accIds.has(tx.accountId), `tx ${tx.id} references valid accountId ${tx.accountId}`);
      if (tx.toAccountId) {
        a.ok(accIds.has(tx.toAccountId), `tx ${tx.id} references valid toAccountId ${tx.toAccountId}`);
      }
      if (tx.categoryId) {
        a.ok(catIds.has(tx.categoryId), `tx ${tx.id} references valid categoryId ${tx.categoryId}`);
      }
      a.ok(Number.isInteger(tx.amount) && tx.amount > 0, `tx ${tx.id} amount must be positive integer cents`);
      a.match(tx.date, /^\d{4}-\d{2}-\d{2}$/, `tx ${tx.id} date must be YYYY-MM-DD`);
    }

    // Verify installment groups are coherent
    const groups = new Map();
    for (const tx of transactions) {
      if (tx.installmentGroupId) {
        if (!groups.has(tx.installmentGroupId)) groups.set(tx.installmentGroupId, []);
        groups.get(tx.installmentGroupId).push(tx);
      }
    }
    a.ok(groups.size >= 1, 'seed data should contain at least one installment group');
    for (const [gid, rows] of groups.entries()) {
      a.equal(rows.length, rows[0].installmentTotal, `group ${gid} row count matches installmentTotal`);
    }
  });
}
