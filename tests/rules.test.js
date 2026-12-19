import { evaluateRule, applyRules } from '../src/modules/rules/engine.js';

export async function runTests(t) {
  await t.test('evaluateRule: matchAll true (AND) vs false (OR)', (a) => {
    const tx = {
      merchant: 'Coto Supermercado',
      notes: 'compra semanal',
      amount: 55000,
      paymentMethod: 'credit_card',
      accountId: 'acc_visa',
      source: 'csv',
      tags: [],
    };

    const ruleAndPass = {
      enabled: true,
      matchAll: true,
      conditions: [
        { field: 'merchant', op: 'contains', value: 'coto' },
        { field: 'amount', op: 'gt', value: 50000 },
      ],
    };
    const ruleAndFail = {
      enabled: true,
      matchAll: true,
      conditions: [
        { field: 'merchant', op: 'contains', value: 'coto' },
        { field: 'amount', op: 'lt', value: 10000 },
      ],
    };
    const ruleOrPass = {
      enabled: true,
      matchAll: false,
      conditions: [
        { field: 'merchant', op: 'contains', value: 'carrefour' },
        { field: 'notes', op: 'contains', value: 'semanal' },
      ],
    };

    a.equal(evaluateRule(tx, ruleAndPass), true);
    a.equal(evaluateRule(tx, ruleAndFail), false);
    a.equal(evaluateRule(tx, ruleOrPass), true);
  });

  await t.test('evaluateRule: contains, equals, regex (with invalid regex safety), gt, lt', (a) => {
    const tx = {
      merchant: 'NETFLIX.COM*123',
      notes: 'Suscripción mensual',
      amount: 12000,
      paymentMethod: 'credit_card',
      accountId: 'cc_1',
      source: 'email',
    };

    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'merchant', op: 'contains', value: 'netflix' }] }), true);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'paymentMethod', op: 'equals', value: 'CREDIT_CARD' }] }), true);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'source', op: 'equals', value: 'email' }] }), true);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'amount', op: 'equals', value: 12000 }] }), true);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'merchant', op: 'regex', value: '^netflix\\.com\\*\\d+$' }] }), true);
    // Invalid regex must NOT throw — safely return false
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'merchant', op: 'regex', value: '[unclosed(' }] }), false);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'amount', op: 'gt', value: 10000 }] }), true);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'amount', op: 'gt', value: 12000 }] }), false);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'amount', op: 'lt', value: 15000 }] }), true);
    a.equal(evaluateRule(tx, { matchAll: true, conditions: [{ field: 'amount', op: 'lt', value: 12000 }] }), false);
  });

  await t.test('applyRules: priority ordering, disabled skipped, all actions, deduped tags, immutability', (a) => {
    const originalTx = {
      merchant: 'MP *COTO DIGITAL',
      notes: 'pedido online',
      amount: 35000,
      paymentMethod: 'other',
      kind: 'expense',
      accountId: 'acc_old',
      categoryId: null,
      source: 'csv',
      tags: ['existente'],
    };
    const snapshot = JSON.parse(JSON.stringify(originalTx));

    const rules = [
      {
        id: 'r_high',
        name: 'Override late (priority 20)',
        priority: 20,
        enabled: true,
        matchAll: true,
        conditions: [{ field: 'notes', op: 'contains', value: 'online' }],
        actions: {
          setMerchant: 'Coto Supermercado',
          setCategoryId: 'cat_food',
          addTags: ['super', 'existente'],
        },
      },
      {
        id: 'r_disabled',
        name: 'Disabled rule (priority 1)',
        priority: 1,
        enabled: false,
        matchAll: true,
        conditions: [{ field: 'merchant', op: 'contains', value: 'coto' }],
        actions: { setCategoryId: 'cat_wrong' },
      },
      {
        id: 'r_low',
        name: 'First rule (priority 5)',
        priority: 5,
        enabled: true,
        matchAll: true,
        conditions: [{ field: 'merchant', op: 'contains', value: 'mp *' }],
        actions: {
          setMerchant: 'MercadoPago Compra',
          setCategoryId: 'cat_general',
          setPaymentMethod: 'debit_card',
          setKind: 'expense',
          setAccountId: 'acc_mp',
          addTags: ['mp', 'super'],
        },
      },
    ];

    const { transaction, matchedRuleIds } = applyRules(originalTx, rules);
    // Priority 5 runs before priority 20, disabled skipped
    a.deepEqual(matchedRuleIds, ['r_low', 'r_high']);
    // r_high (priority 20) overrides merchant & category set by r_low (priority 5)
    a.equal(transaction.merchant, 'Coto Supermercado');
    a.equal(transaction.categoryId, 'cat_food');
    a.equal(transaction.paymentMethod, 'debit_card');
    a.equal(transaction.kind, 'expense');
    a.equal(transaction.accountId, 'acc_mp');
    a.ok(transaction.tags.includes('existente'));
    a.ok(transaction.tags.includes('mp'));
    a.ok(transaction.tags.includes('super'));
    // Tags must be deduplicated
    a.equal(new Set(transaction.tags).size, transaction.tags.length, 'tags must be deduplicated');
    // Immutability check
    a.deepEqual(originalTx, snapshot, 'input transaction must not be mutated');
    a.notEqual(transaction, originalTx, 'output must be a new object');
  });
}
