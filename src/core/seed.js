/* Kubo Demo Dataset & Default Categories */

import * as db from './db.js';
import { eventBus } from './eventBus.js';
import { addMonths, currentMonthISO, todayISO } from './format.js';
import { computeImportHash, getStatementPeriod } from './ledger.js';

export const DEFAULT_CATEGORIES = [
  // Expense categories
  { id: 'cat_food', name: 'Alimentación', type: 'expense', icon: 'shopping-cart', color: '#0d9488', order: 1 },
  { id: 'cat_dining', name: 'Salidas y Delivery', type: 'expense', icon: 'utensils', color: '#f97316', order: 2 },
  { id: 'cat_transport', name: 'Transporte', type: 'expense', icon: 'car', color: '#3b82f6', order: 3 },
  { id: 'cat_housing', name: 'Vivienda y Servicios', type: 'expense', icon: 'home', color: '#6366f1', order: 4 },
  { id: 'cat_subs', name: 'Suscripciones', type: 'expense', icon: 'repeat', color: '#8b5cf6', order: 5 },
  { id: 'cat_health', name: 'Salud y Deporte', type: 'expense', icon: 'heart-pulse', color: '#ec4899', order: 6 },
  { id: 'cat_shopping', name: 'Compras y Hogar', type: 'expense', icon: 'shopping-bag', color: '#eab308', order: 7 },
  { id: 'cat_tech', name: 'Tecnología', type: 'expense', icon: 'laptop', color: '#06b6d4', order: 8 },
  { id: 'cat_leisure', name: 'Ocio y Viajes', type: 'expense', icon: 'plane', color: '#14b8a6', order: 9 },
  { id: 'cat_other_exp', name: 'Otros Gastos', type: 'expense', icon: 'tag', color: '#64748b', order: 10 },
  // Income categories
  { id: 'cat_salary', name: 'Sueldo', type: 'income', icon: 'briefcase', color: '#059669', order: 20 },
  { id: 'cat_freelance', name: 'Honorarios / Extra', type: 'income', icon: 'sparkles', color: '#10b981', order: 21 },
  { id: 'cat_refund', name: 'Reintegros', type: 'income', icon: 'rotate-ccw', color: '#34d399', order: 22 },
];

/**
 * Ensure default categories exist (used on first clean boot).
 */
export async function ensureDefaultCategories() {
  const existing = await db.getAll('categories');
  if (existing.length > 0) return existing;
  await db.putMany('categories', DEFAULT_CATEGORIES);
  return DEFAULT_CATEGORIES;
}

function clampDate(ym, day) {
  const [y, m] = ym.split('-').map(Number);
  const maxDay = new Date(y, m, 0).getDate();
  return `${ym}-${String(Math.min(day, maxDay)).padStart(2, '0')}`;
}

function makeTx(spec, accountsMap) {
  const acc = accountsMap.get(spec.accountId);
  const isCard = acc?.type === 'credit_card' || spec.paymentMethod === 'credit_card';
  const row = {
    id: spec.id,
    kind: spec.kind,
    paymentMethod: spec.paymentMethod,
    accountId: spec.accountId,
    toAccountId: spec.toAccountId || undefined,
    categoryId: spec.categoryId || undefined,
    merchant: spec.merchant,
    notes: spec.notes || '',
    amount: spec.amount,
    date: spec.date,
    tags: spec.tags || [],
    installmentGroupId: spec.installmentGroupId || undefined,
    installmentNumber: spec.installmentNumber || undefined,
    installmentTotal: spec.installmentTotal || undefined,
    statementPeriod: isCard
      ? spec.statementPeriod || getStatementPeriod(spec.date, acc?.closingDay || 25)
      : undefined,
    source: spec.source || 'manual',
    reconciled: Boolean(spec.reconciled),
    createdAt: `${spec.date}T12:00:00.000Z`,
    updatedAt: `${spec.date}T12:00:00.000Z`,
  };
  row.importHash = computeImportHash(row);
  return row;
}

/**
 * Populate IndexedDB with a rich, realistic Spanish demo dataset.
 * Relative to today's date so dashboards, card cycles & budgets look alive immediately.
 */
export async function loadDemoData({ replace = false } = {}) {
  if (replace) {
    await db.clearAllData();
  }

  const nowYM = currentMonthISO();
  const prev1YM = addMonths(nowYM, -1);
  const prev2YM = addMonths(nowYM, -2);
  const next1YM = addMonths(nowYM, 1);
  const nowIso = new Date().toISOString();
  const today = todayISO();
  const todayDay = Number(today.slice(8, 10));

  // Accounts (6 accounts covering bank, wallet, cash, debit card, and 2 credit cards)
  const accounts = [
    {
      id: 'acc_bank_galicia',
      name: 'Banco Galicia CC',
      type: 'bank',
      initialBalance: 65000000, // $650.000
      color: '#f97316',
      icon: 'landmark',
      last4: '4821',
      archived: false,
      createdAt: nowIso,
    },
    {
      id: 'acc_mp',
      name: 'Mercado Pago',
      type: 'wallet',
      initialBalance: 24500000, // $245.000
      color: '#0ea5e9',
      icon: 'wallet',
      last4: '9012',
      archived: false,
      createdAt: nowIso,
    },
    {
      id: 'acc_cash',
      name: 'Efectivo',
      type: 'cash',
      initialBalance: 8500000, // $85.000
      color: '#16a34a',
      icon: 'banknote',
      archived: false,
      createdAt: nowIso,
    },
    {
      id: 'acc_debit_visa',
      name: 'Visa Débito Galicia',
      type: 'debit_card',
      initialBalance: 0,
      color: '#0284c7',
      icon: 'credit-card',
      linkedAccountId: 'acc_bank_galicia',
      last4: '3310',
      archived: false,
      createdAt: nowIso,
    },
    {
      id: 'acc_cc_visa',
      name: 'Visa Crédito',
      type: 'credit_card',
      initialBalance: 0,
      color: '#7c3aed',
      icon: 'credit-card',
      creditLimit: 250000000, // $2.500.000
      closingDay: 24,
      dueDay: 6,
      last4: '7742',
      archived: false,
      createdAt: nowIso,
    },
    {
      id: 'acc_cc_master',
      name: 'Mastercard Black',
      type: 'credit_card',
      initialBalance: 0,
      color: '#0f172a',
      icon: 'credit-card',
      creditLimit: 180000000, // $1.800.000
      closingDay: 18,
      dueDay: 2,
      last4: '5519',
      archived: false,
      createdAt: nowIso,
    },
  ];

  const accMap = new Map(accounts.map((a) => [a.id, a]));
  const txs = [];

  // Helper to push 3/6-month installment group
  const addInstallments = ({ groupId, merchant, categoryId, accountId, totalAmount, totalCount, startYM, day, notes }) => {
    const base = Math.floor(totalAmount / totalCount);
    const rem = totalAmount - base * totalCount;
    const acc = accMap.get(accountId);
    for (let i = 0; i < totalCount; i++) {
      const ym = addMonths(startYM, i);
      const date = clampDate(ym, day);
      txs.push(
        makeTx(
          {
            id: `${groupId}_${i + 1}`,
            kind: 'expense',
            paymentMethod: 'credit_card',
            accountId,
            categoryId,
            merchant,
            notes: notes || `Compra en ${totalCount} cuotas`,
            amount: i === 0 ? base + rem : base,
            date,
            tags: ['cuotas'],
            installmentGroupId: groupId,
            installmentNumber: i + 1,
            installmentTotal: totalCount,
            statementPeriod: addMonths(getStatementPeriod(clampDate(startYM, day), acc.closingDay), i),
            source: 'manual',
            reconciled: i === 0 && startYM < nowYM,
          },
          accMap
        )
      );
    }
  };

  // Multi-month installments (Visa + Mastercard)
  addInstallments({
    groupId: 'inst_notebook',
    merchant: 'Mercado Libre — Monitor 27"',
    categoryId: 'cat_tech',
    accountId: 'acc_cc_visa',
    totalAmount: 42000000, // $420.000 en 6 cuotas de $70.000
    totalCount: 6,
    startYM: prev2YM,
    day: 12,
    notes: 'Monitor QHD oficina en casa',
  });

  addInstallments({
    groupId: 'inst_zapatillas',
    merchant: 'Dexter Deportes',
    categoryId: 'cat_shopping',
    accountId: 'acc_cc_master',
    totalAmount: 13500000, // $135.000 en 3 cuotas de $45.000
    totalCount: 3,
    startYM: prev1YM,
    day: 10,
    notes: 'Zapatillas running',
  });

  addInstallments({
    groupId: 'inst_vuelos',
    merchant: 'Aerolíneas Argentinas',
    categoryId: 'cat_leisure',
    accountId: 'acc_cc_visa',
    totalAmount: 36000000, // $360.000 en 6 cuotas de $60.000
    totalCount: 6,
    startYM: prev1YM,
    day: 20,
    notes: 'Pasajes fin de semana largo',
  });

  // Income, recurring bills, debit, cash, transfers across 3 months
  const singles = [
    // Two months ago
    { id: 'tx_p2_sal', kind: 'income', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', categoryId: 'cat_salary', merchant: 'Acreditación Sueldo', amount: 145000000, date: clampDate(prev2YM, 1), source: 'csv', reconciled: true },
    { id: 'tx_p2_rent', kind: 'expense', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', categoryId: 'cat_housing', merchant: 'Alquiler Depto', amount: 42000000, date: clampDate(prev2YM, 5), source: 'recurring', reconciled: true },
    { id: 'tx_p2_super', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_food', merchant: 'Coto Supermercado', amount: 12800000, date: clampDate(prev2YM, 8), source: 'manual', reconciled: true },
    { id: 'tx_p2_fuel', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_transport', merchant: 'Estación YPF', amount: 5200000, date: clampDate(prev2YM, 14), source: 'manual', reconciled: true },
    { id: 'tx_p2_net', kind: 'expense', paymentMethod: 'credit_card', accountId: 'acc_cc_visa', categoryId: 'cat_subs', merchant: 'Netflix', amount: 1250000, date: clampDate(prev2YM, 11), source: 'recurring', reconciled: true },
    { id: 'tx_p2_din', kind: 'expense', paymentMethod: 'cash', accountId: 'acc_cash', categoryId: 'cat_dining', merchant: 'Café Martínez', amount: 1850000, date: clampDate(prev2YM, 19), source: 'manual', reconciled: true },
    { id: 'tx_p2_trf', kind: 'transfer', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', toAccountId: 'acc_mp', merchant: 'Fondeo Mercado Pago', amount: 15000000, date: clampDate(prev2YM, 3), source: 'manual', reconciled: true },

    // Previous month
    { id: 'tx_p1_sal', kind: 'income', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', categoryId: 'cat_salary', merchant: 'Acreditación Sueldo', amount: 152000000, date: clampDate(prev1YM, 1), source: 'csv', reconciled: true },
    { id: 'tx_p1_free', kind: 'income', paymentMethod: 'transfer', accountId: 'acc_mp', categoryId: 'cat_freelance', merchant: 'Consultoría Diseño Web', amount: 28000000, date: clampDate(prev1YM, 15), source: 'manual', reconciled: true },
    { id: 'tx_p1_rent', kind: 'expense', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', categoryId: 'cat_housing', merchant: 'Alquiler Depto', amount: 42000000, date: clampDate(prev1YM, 5), source: 'recurring', reconciled: true },
    { id: 'tx_p1_payvisa', kind: 'card_payment', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', toAccountId: 'acc_cc_visa', merchant: 'Pago Resumen Visa', amount: 8250000, date: clampDate(prev1YM, 6), source: 'manual', reconciled: true },
    { id: 'tx_p1_super1', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_food', merchant: 'Carrefour Express', amount: 9400000, date: clampDate(prev1YM, 9), source: 'manual', reconciled: true },
    { id: 'tx_p1_super2', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_food', merchant: 'Coto Supermercado', amount: 14100000, date: clampDate(prev1YM, 21), source: 'manual', reconciled: true },
    { id: 'tx_p1_uber', kind: 'expense', paymentMethod: 'credit_card', accountId: 'acc_cc_master', categoryId: 'cat_transport', merchant: 'Uber Viaje Centro', amount: 1420000, date: clampDate(prev1YM, 16), source: 'android', reconciled: true },
    { id: 'tx_p1_gym', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_health', merchant: 'Megatlon Gimnasio', amount: 4900000, date: clampDate(prev1YM, 7), source: 'recurring', reconciled: true },
    { id: 'tx_p1_net', kind: 'expense', paymentMethod: 'credit_card', accountId: 'acc_cc_visa', categoryId: 'cat_subs', merchant: 'Netflix', amount: 1250000, date: clampDate(prev1YM, 11), source: 'recurring', reconciled: true },
    { id: 'tx_p1_spot', kind: 'expense', paymentMethod: 'credit_card', accountId: 'acc_cc_visa', categoryId: 'cat_subs', merchant: 'Spotify Duo', amount: 690000, date: clampDate(prev1YM, 14), source: 'recurring', reconciled: true },
    { id: 'tx_p1_rappi', kind: 'expense', paymentMethod: 'credit_card', accountId: 'acc_cc_master', categoryId: 'cat_dining', merchant: 'PedidosYa Sushi', amount: 3450000, date: clampDate(prev1YM, 22), source: 'manual', reconciled: true },

    // Current month
    { id: 'tx_c_sal', kind: 'income', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', categoryId: 'cat_salary', merchant: 'Acreditación Sueldo', amount: 158000000, date: clampDate(nowYM, 1), source: 'csv', reconciled: true },
    { id: 'tx_c_trf_int', kind: 'transfer', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', toAccountId: 'acc_mp', merchant: 'Transferencia a Mercado Pago', amount: 22000000, date: clampDate(nowYM, 2), source: 'manual', reconciled: true },
    { id: 'tx_c_payvisa', kind: 'card_payment', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', toAccountId: 'acc_cc_visa', merchant: 'Pago Resumen Visa', amount: 14940000, date: clampDate(nowYM, Math.min(6, todayDay)), source: 'manual', reconciled: true },
    { id: 'tx_c_rent', kind: 'expense', paymentMethod: 'transfer', accountId: 'acc_bank_galicia', categoryId: 'cat_housing', merchant: 'Alquiler Depto', amount: 42000000, date: clampDate(nowYM, Math.min(5, todayDay)), source: 'recurring', reconciled: true },
    { id: 'tx_c_super1', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_food', merchant: 'Coto Supermercado', amount: 15600000, date: clampDate(nowYM, Math.min(4, todayDay)), source: 'manual', reconciled: true },
    { id: 'tx_c_super2', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_food', merchant: 'Carrefour Barrio', amount: 10900000, date: clampDate(nowYM, Math.min(11, todayDay)), source: 'manual', reconciled: false },
    { id: 'tx_c_din1', kind: 'expense', paymentMethod: 'transfer', accountId: 'acc_mp', categoryId: 'cat_dining', merchant: 'PedidosYa Hamburguesas', amount: 3850000, date: clampDate(nowYM, Math.min(8, todayDay)), source: 'android', reconciled: false },
    { id: 'tx_c_din2', kind: 'expense', paymentMethod: 'credit_card', accountId: 'acc_cc_master', categoryId: 'cat_dining', merchant: 'La Cabrera Parrilla', amount: 8900000, date: clampDate(nowYM, Math.min(13, todayDay)), source: 'manual', reconciled: false },
    { id: 'tx_c_din3', kind: 'expense', paymentMethod: 'cash', accountId: 'acc_cash', categoryId: 'cat_dining', merchant: 'Panadería Don Antonio', amount: 1650000, date: clampDate(nowYM, Math.min(15, todayDay)), source: 'manual', reconciled: false },
    { id: 'tx_c_fuel', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_transport', merchant: 'Estación Shell', amount: 6100000, date: clampDate(nowYM, Math.min(9, todayDay)), source: 'manual', reconciled: false },
    { id: 'tx_c_uber', kind: 'expense', paymentMethod: 'credit_card', accountId: 'acc_cc_visa', categoryId: 'cat_transport', merchant: 'Cabify Aeropuerto', amount: 2350000, date: clampDate(nowYM, Math.min(12, todayDay)), source: 'email', reconciled: false },
    { id: 'tx_c_farm', kind: 'expense', paymentMethod: 'debit_card', accountId: 'acc_debit_visa', categoryId: 'cat_health', merchant: 'Farmacity', amount: 3280000, date: clampDate(nowYM, Math.min(10, todayDay)), source: 'manual', reconciled: false },
    { id: 'tx_c_inet', kind: 'expense', paymentMethod: 'transfer', accountId: 'acc_mp', categoryId: 'cat_housing', merchant: 'Personal Fibra Internet', amount: 3400000, date: clampDate(nowYM, Math.min(7, todayDay)), source: 'recurring', reconciled: true },
    { id: 'tx_c_kiosco', kind: 'expense', paymentMethod: 'cash', accountId: 'acc_cash', categoryId: 'cat_food', merchant: 'Verdulería La Esquina', amount: 2400000, date: clampDate(nowYM, Math.min(16, todayDay)), source: 'manual', reconciled: false },
  ];

  for (const s of singles) {
    txs.push(makeTx(s, accMap));
  }

  // Budgets (current & previous month; includes 1 near 88% and 1 over 115% for alerts!)
  const budgets = [
    // Current month
    { id: `${nowYM}::cat_food`, month: nowYM, categoryId: 'cat_food', assignedAmount: 33000000, rolloverEnabled: true }, // spent 289k -> ~87.6% (warning!)
    { id: `${nowYM}::cat_dining`, month: nowYM, categoryId: 'cat_dining', assignedAmount: 12000000, rolloverEnabled: false }, // spent 144k -> 120% (danger!)
    { id: `${nowYM}::cat_transport`, month: nowYM, categoryId: 'cat_transport', assignedAmount: 15000000, rolloverEnabled: true }, // spent 84.5k -> 56%
    { id: `${nowYM}::cat_housing`, month: nowYM, categoryId: 'cat_housing', assignedAmount: 48000000, rolloverEnabled: false }, // spent 454k -> 94.5%
    { id: `${nowYM}::cat_health`, month: nowYM, categoryId: 'cat_health', assignedAmount: 10000000, rolloverEnabled: true },
    { id: `${nowYM}::cat_subs`, month: nowYM, categoryId: 'cat_subs', assignedAmount: 3000000, rolloverEnabled: false },
    // Previous month (leaves some positive rollover for cat_food & cat_transport)
    { id: `${prev1YM}::cat_food`, month: prev1YM, categoryId: 'cat_food', assignedAmount: 28000000, rolloverEnabled: true },
    { id: `${prev1YM}::cat_dining`, month: prev1YM, categoryId: 'cat_dining', assignedAmount: 10000000, rolloverEnabled: false },
    { id: `${prev1YM}::cat_transport`, month: prev1YM, categoryId: 'cat_transport', assignedAmount: 10000000, rolloverEnabled: true },
    { id: `${prev1YM}::cat_housing`, month: prev1YM, categoryId: 'cat_housing', assignedAmount: 48000000, rolloverEnabled: false },
  ];

  // Recurring subscriptions & fixed bills (5 realistic items)
  const recurring = [
    {
      id: 'rec_netflix',
      name: 'Netflix Estándar',
      amount: 1250000,
      kind: 'expense',
      frequency: 'monthly',
      dayOfMonth: 18,
      nextDueDate: todayDay <= 18 ? clampDate(nowYM, 18) : clampDate(next1YM, 18),
      accountId: 'acc_cc_visa',
      paymentMethod: 'credit_card',
      categoryId: 'cat_subs',
      reminderDaysBefore: 3,
      autoPost: false,
      active: true,
      lastPostedDate: clampDate(prev1YM, 11),
      notes: 'Debitado en Visa Crédito',
    },
    {
      id: 'rec_spotify',
      name: 'Spotify Duo',
      amount: 690000,
      kind: 'expense',
      frequency: 'monthly',
      dayOfMonth: 22,
      nextDueDate: todayDay <= 22 ? clampDate(nowYM, 22) : clampDate(next1YM, 22),
      accountId: 'acc_cc_visa',
      paymentMethod: 'credit_card',
      categoryId: 'cat_subs',
      reminderDaysBefore: 2,
      autoPost: false,
      active: true,
      lastPostedDate: clampDate(prev1YM, 14),
    },
    {
      id: 'rec_internet',
      name: 'Personal Fibra 300MB',
      amount: 3400000,
      kind: 'expense',
      frequency: 'monthly',
      dayOfMonth: 7,
      nextDueDate: clampDate(next1YM, 7),
      accountId: 'acc_mp',
      paymentMethod: 'transfer',
      categoryId: 'cat_housing',
      reminderDaysBefore: 4,
      autoPost: true,
      active: true,
      lastPostedDate: clampDate(nowYM, Math.min(7, todayDay)),
    },
    {
      id: 'rec_gym',
      name: 'Megatlon Gimnasio',
      amount: 4900000,
      kind: 'expense',
      frequency: 'monthly',
      dayOfMonth: 25,
      nextDueDate: todayDay <= 25 ? clampDate(nowYM, 25) : clampDate(next1YM, 25),
      accountId: 'acc_debit_visa',
      paymentMethod: 'debit_card',
      categoryId: 'cat_health',
      reminderDaysBefore: 3,
      autoPost: false,
      active: true,
      lastPostedDate: clampDate(prev1YM, 7),
    },
    {
      id: 'rec_rent',
      name: 'Alquiler Departamento',
      amount: 42000000,
      kind: 'expense',
      frequency: 'monthly',
      dayOfMonth: 5,
      nextDueDate: clampDate(next1YM, 5),
      accountId: 'acc_bank_galicia',
      paymentMethod: 'transfer',
      categoryId: 'cat_housing',
      reminderDaysBefore: 5,
      autoPost: false,
      active: true,
      lastPostedDate: clampDate(nowYM, Math.min(5, todayDay)),
    },
  ];

  // Automation rules (4 rules)
  const rules = [
    {
      id: 'rule_super',
      name: 'Supermercados -> Alimentación',
      priority: 1,
      enabled: true,
      matchAll: false,
      conditions: [
        { field: 'merchant', op: 'contains', value: 'coto' },
        { field: 'merchant', op: 'contains', value: 'carrefour' },
        { field: 'merchant', op: 'contains', value: 'jumbo' },
        { field: 'merchant', op: 'contains', value: 'dia ' },
      ],
      actions: { setCategoryId: 'cat_food', addTags: ['super'] },
    },
    {
      id: 'rule_streaming',
      name: 'Streaming -> Suscripciones',
      priority: 2,
      enabled: true,
      matchAll: false,
      conditions: [
        { field: 'merchant', op: 'regex', value: 'netflix|spotify|disney|hbo|max|prime video' },
      ],
      actions: { setCategoryId: 'cat_subs', addTags: ['streaming'] },
    },
    {
      id: 'rule_mp',
      name: 'Delivery -> Salidas y Delivery',
      priority: 3,
      enabled: true,
      matchAll: false,
      conditions: [
        { field: 'merchant', op: 'regex', value: 'pedidosya|rappi|starbucks|mcdonald' },
      ],
      actions: { setCategoryId: 'cat_dining', addTags: ['delivery'] },
    },
    {
      id: 'rule_transp',
      name: 'Transporte -> Uber/Cabify/YPF',
      priority: 4,
      enabled: true,
      matchAll: false,
      conditions: [
        { field: 'merchant', op: 'regex', value: 'uber|cabify|ypf|shell|axion|sube' },
      ],
      actions: { setCategoryId: 'cat_transport', addTags: ['movilidad'] },
    },
  ];

  // Pending capture inbox items (1 Android notification + 1 Gmail alert)
  const captureInbox = [
    {
      id: 'cap_android_1',
      rawText: 'Compra aprobada con Visa terminada en 7742 por $ 18.450,00 en FARMACITY PALERMO el ' + today,
      source: 'android',
      sourceApp: 'Galicia Móvil',
      receivedAt: new Date(Date.now() - 1000 * 60 * 45).toISOString(),
      status: 'pending',
      parsed: {
        amount: 1845000,
        merchant: 'FARMACITY PALERMO',
        date: today,
        paymentMethod: 'credit_card',
        kind: 'expense',
        last4: '7742',
        accountId: 'acc_cc_visa',
        categoryId: 'cat_health',
        tags: ['auto'],
      },
    },
    {
      id: 'cap_email_1',
      rawText: 'Transferiste $ 12.000,00 a Café Tortoni desde tu cuenta Mercado Pago.',
      source: 'email',
      sourceApp: 'Gmail Alertas',
      receivedAt: new Date(Date.now() - 1000 * 60 * 180).toISOString(),
      status: 'pending',
      parsed: {
        amount: 1200000,
        merchant: 'Café Tortoni',
        date: today,
        paymentMethod: 'transfer',
        kind: 'expense',
        accountId: 'acc_mp',
        categoryId: 'cat_dining',
        tags: ['email'],
      },
    },
  ];

  // Generic demo debts (zero PII) to showcase Debts & Liberation schedule
  const debts = [
    {
      id: 'debt_demo_1',
      name: 'Crédito Auto Demo',
      scope: 'hogar',
      totalAmount: 480000000,
      paidAmount: 240000000,
      balanceOverride: null,
      monthlyInstallment: 20000000,
      remainingInstallmentsOverride: null,
      endMonth: addMonths(nowYM, 12),
      active: true,
      notes: 'Ejemplo de deuda compartida',
      createdAt: nowIso,
    },
    {
      id: 'debt_demo_2',
      name: 'Compra Electrodoméstico',
      scope: 'hogar',
      totalAmount: 90000000,
      paidAmount: 60000000,
      balanceOverride: null,
      monthlyInstallment: 10000000,
      remainingInstallmentsOverride: null,
      endMonth: addMonths(nowYM, 3),
      active: true,
      notes: 'Cuotas sin interés',
      createdAt: nowIso,
    },
    {
      id: 'debt_demo_3',
      name: 'Tarjeta Personal Demo',
      scope: 'personal',
      totalAmount: 36000000,
      paidAmount: 12000000,
      balanceOverride: null,
      monthlyInstallment: 4000000,
      remainingInstallmentsOverride: null,
      endMonth: addMonths(nowYM, 6),
      active: true,
      notes: 'Ejemplo de deuda personal',
      createdAt: nowIso,
    },
  ];

  await Promise.all([
    db.putMany('categories', DEFAULT_CATEGORIES),
    db.putMany('accounts', accounts),
    db.putMany('transactions', txs),
    db.putMany('budgets', budgets),
    db.putMany('recurring', recurring),
    db.putMany('debts', debts),
    db.putMany('rules', rules),
    db.putMany('captureInbox', captureInbox),
    db.setSetting('seeded', true),
  ]);

  const cur = await db.getSetting('currency', null);
  if (!cur) {
    await db.setSetting('currency', {
      symbol: '$',
      code: 'CLP',
      locale: 'es-CL',
      decimals: 0,
    });
  }

  eventBus.emit('data:changed', { store: 'all', action: 'seed' });
  return {
    accounts: accounts.length,
    transactions: txs.length,
    categories: DEFAULT_CATEGORIES.length,
    budgets: budgets.length,
    recurring: recurring.length,
    rules: rules.length,
    captureInbox: captureInbox.length,
  };
}
