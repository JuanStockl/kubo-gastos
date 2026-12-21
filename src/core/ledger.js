/* Kubo Core Ledger Engine — Accounting invariants, statements & installments */

import * as db from './db.js';
import { eventBus } from './eventBus.js';
import { addMonths, addMonthsToDate, todayISO } from './format.js';

/**
 * Compute credit card statement period ('YYYY-MM') for a purchase date.
 * Day <= closingDay => same month; day > closingDay => next month.
 * @param {string} isoDate 'YYYY-MM-DD'
 * @param {number} closingDay 1..31
 * @returns {string} 'YYYY-MM'
 */
export function getStatementPeriod(isoDate, closingDay = 25) {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoDate || todayISO()));
  if (!match) return todayISO().slice(0, 7);
  const ym = `${match[1]}-${match[2]}`;
  const day = Number(match[3]);
  const close = Math.max(1, Math.min(31, Number(closingDay) || 25));
  return day <= close ? ym : addMonths(ym, 1);
}

/**
 * Deterministic lightweight hash for duplicate import detection.
 * Normalizes merchant text (lowercase, trim, collapse whitespace).
 */
export function computeImportHash({ date, amount, accountId, merchant, kind }) {
  const normMerchant = String(merchant || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
  const key = [
    String(date || '').slice(0, 10),
    Math.abs(Math.round(Number(amount) || 0)),
    String(accountId || ''),
    normMerchant,
    String(kind || 'expense'),
  ].join('|');

  // FNV-1a 64-bit style dual 32-bit hash for low collision & sync determinism
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < key.length; i++) {
    const ch = key.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((h1 >>> 0) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `k_${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Compute debit card spending stats and linked account balance.
 */
export function computeDebitCardStats(card, transactions = [], allAccounts = [], monthYM = null) {
  if (!card) return { spentTotal: 0, spentMonth: 0, linkedBalance: 0 };

  let spentTotal = 0;
  let spentMonth = 0;
  for (const tx of transactions) {
    if (tx.accountId !== card.id) continue;
    const amt = Number(tx.amount) || 0;
    if (tx.kind === 'expense') {
      spentTotal += amt;
      if (monthYM && String(tx.date || '').startsWith(monthYM)) {
        spentMonth += amt;
      }
    } else if (tx.kind === 'income') {
      spentTotal -= amt;
      if (monthYM && String(tx.date || '').startsWith(monthYM)) {
        spentMonth -= amt;
      }
    }
  }

  let linkedBalance = -spentTotal;
  if (card.linkedAccountId) {
    const linked = allAccounts.find((a) => a.id === card.linkedAccountId);
    if (linked && linked.type !== 'debit_card') {
      linkedBalance = computeAccountBalance(linked, transactions, allAccounts);
    }
  }

  return { spentTotal, spentMonth, linkedBalance };
}

/**
 * Compute account balance according to strict Kubo ledger invariants:
 * - bank|wallet|cash: initial + income + incoming transfer/card_payment
 *   - outgoing expense/transfer/card_payment - linked debit_card expenses + linked debit_card refunds
 * - debit_card: linked account's balance if linkedAccountId resolves, else -spentTotal
 * - credit_card: unpaid balance/debt in positive cents:
 *   initial + expense - income - card_payment(toAccountId===card.id)
 */
export function computeAccountBalance(account, transactions = [], allAccounts = []) {
  if (!account) return 0;
  const init = Number(account.initialBalance) || 0;

  if (account.type === 'debit_card') {
    if (account.linkedAccountId) {
      const linked = allAccounts.find((a) => a.id === account.linkedAccountId);
      if (linked && linked.id !== account.id && linked.type !== 'debit_card') {
        return computeAccountBalance(linked, transactions, allAccounts);
      }
    }
    return computeDebitCardStats(account, transactions, allAccounts).linkedBalance;
  }

  if (account.type === 'credit_card') {
    let debt = init;
    for (const tx of transactions) {
      const amt = Number(tx.amount) || 0;
      if (tx.accountId === account.id) {
        if (tx.kind === 'expense') debt += amt;
        else if (tx.kind === 'income') debt -= amt;
      }
      if (tx.kind === 'card_payment' && tx.toAccountId === account.id) {
        debt -= amt;
      }
    }
    return debt;
  }

  // bank | wallet | cash
  const linkedDebitIds = new Set(
    allAccounts
      .filter((a) => a.type === 'debit_card' && a.linkedAccountId === account.id)
      .map((a) => a.id)
  );

  let balance = init;
  for (const tx of transactions) {
    const amt = Number(tx.amount) || 0;

    if (tx.accountId === account.id) {
      if (tx.kind === 'income') {
        balance += amt;
      } else if (
        tx.kind === 'expense' ||
        tx.kind === 'transfer' ||
        tx.kind === 'card_payment'
      ) {
        balance -= amt;
      }
    }

    if (
      tx.toAccountId === account.id &&
      (tx.kind === 'transfer' || tx.kind === 'card_payment')
    ) {
      balance += amt;
    }

    if (linkedDebitIds.has(tx.accountId)) {
      if (tx.kind === 'expense') balance -= amt;
      else if (tx.kind === 'income') balance += amt;
    }
  }

  return balance;
}

/**
 * Compute monthly summary for a 'YYYY-MM' period.
 * Invariant: internal 'transfer' and 'card_payment' NEVER inflate totalExpense or totalIncome.
 */
export function computeMonthlySummary(transactions = [], monthYM) {
  const byMethod = {
    credit_card: 0,
    debit_card: 0,
    transfer: 0,
    cash: 0,
    other: 0,
  };
  const byCategory = {};
  let totalExpense = 0;
  let totalIncome = 0;
  let transfersInternal = 0;
  let cardPayments = 0;

  const prefix = String(monthYM || todayISO().slice(0, 7));

  for (const tx of transactions) {
    if (!tx || !String(tx.date || '').startsWith(prefix)) continue;
    const amt = Math.abs(Number(tx.amount) || 0);

    if (tx.kind === 'expense') {
      totalExpense += amt;
      const method = Object.prototype.hasOwnProperty.call(byMethod, tx.paymentMethod)
        ? tx.paymentMethod
        : 'other';
      byMethod[method] += amt;
      if (tx.categoryId) {
        byCategory[tx.categoryId] = (byCategory[tx.categoryId] || 0) + amt;
      }
    } else if (tx.kind === 'income') {
      totalIncome += amt;
    } else if (tx.kind === 'transfer') {
      transfersInternal += amt;
    } else if (tx.kind === 'card_payment') {
      cardPayments += amt;
    }
  }

  return {
    totalExpense,
    totalIncome,
    netCashflow: totalIncome - totalExpense,
    byMethod,
    transfersInternal,
    cardPayments,
    byCategory,
  };
}

/**
 * Compute "Disponible Real" / Safe-to-Spend for a month.
 * liquidTotal: sum of active bank, wallet, cash balances.
 * cardCommitments: unpaid credit card statement debt due up through monthYM (capped sensibly >= 0).
 * recurringCommitments: remaining active recurring expenses due in monthYM not yet posted.
 */
export function computeSafeToSpend({
  accounts = [],
  transactions = [],
  recurring = [],
  monthYM = todayISO().slice(0, 7),
} = {}) {
  const activeAccounts = accounts.filter((a) => !a.archived);

  let liquidTotal = 0;
  for (const acc of activeAccounts) {
    if (acc.type === 'bank' || acc.type === 'wallet' || acc.type === 'cash') {
      liquidTotal += computeAccountBalance(acc, transactions, accounts);
    }
  }

  // Credit card commitments: unpaid debt for periods <= monthYM (or total debt if smaller)
  let cardCommitments = 0;
  const creditCards = activeAccounts.filter((a) => a.type === 'credit_card');
  for (const card of creditCards) {
    const totalDebt = Math.max(0, computeAccountBalance(card, transactions, accounts));
    let dueUpToMonth = Math.max(0, Number(card.initialBalance) || 0);
    for (const tx of transactions) {
      const amt = Math.abs(Number(tx.amount) || 0);
      if (tx.accountId === card.id) {
        const period =
          tx.statementPeriod || getStatementPeriod(tx.date, card.closingDay || 25);
        if (period <= monthYM) {
          if (tx.kind === 'expense') dueUpToMonth += amt;
          else if (tx.kind === 'income') dueUpToMonth -= amt;
        }
      }
      if (tx.kind === 'card_payment' && tx.toAccountId === card.id) {
        dueUpToMonth -= amt;
      }
    }
    cardCommitments += Math.max(0, Math.min(totalDebt, dueUpToMonth));
  }

  // Remaining recurring expenses due in monthYM not already posted this month
  let recurringCommitments = 0;
  for (const rec of recurring || []) {
    if (!rec || !rec.active || rec.kind !== 'expense') continue;
    const dueYM = String(rec.nextDueDate || '').slice(0, 7);
    const alreadyPosted =
      rec.lastPostedDate && String(rec.lastPostedDate).startsWith(monthYM);
    if (dueYM === monthYM && !alreadyPosted) {
      recurringCommitments += Math.abs(Number(rec.amount) || 0);
    }
  }

  return {
    liquidTotal,
    cardCommitments,
    recurringCommitments,
    safeToSpend: liquidTotal - cardCommitments - recurringCommitments,
  };
}

/**
 * Compute real live bank balance from active bank accounts (with fallback if none exist).
 * Primary: all active accounts with type === 'bank'.
 * Fallback ONLY if zero active bank accounts exist:
 * active 'wallet' -> active unlinked 'debit_card' -> active 'cash' -> empty.
 */
export function computeBankBalance(accounts = [], transactions = []) {
  const allAccounts = Array.isArray(accounts) ? accounts : [];
  const txs = Array.isArray(transactions) ? transactions : [];
  const activeAccounts = allAccounts.filter((a) => a && !a.archived);

  let selected = activeAccounts.filter((a) => a.type === 'bank');
  let sourceType = 'bank';

  if (selected.length === 0) {
    selected = activeAccounts.filter((a) => a.type === 'wallet');
    sourceType = 'wallet';
  }
  if (selected.length === 0) {
    selected = activeAccounts.filter((a) => a.type === 'debit_card' && !a.linkedAccountId);
    sourceType = 'debit_card';
  }
  if (selected.length === 0) {
    selected = activeAccounts.filter((a) => a.type === 'cash');
    sourceType = 'cash';
  }
  if (selected.length === 0) {
    sourceType = 'none';
  }

  const bankAccounts = selected.map((acc) => ({
    id: acc.id,
    name: acc.name || '',
    balance: computeAccountBalance(acc, txs, allAccounts),
    last4: acc.last4 || '',
  }));

  const total = bankAccounts.reduce((sum, item) => sum + item.balance, 0);

  return {
    total,
    bankAccounts,
    primaryAccount: bankAccounts[0] || null,
    sourceType,
  };
}

/**
 * Create a transaction (or split across installments if installmentTotal > 1).
 * Applies rules engine if provided and not skipped.
 */
export async function createTransaction(
  txInput,
  { accounts = [], rules = [], applyRulesFn = null, skipRules = false } = {}
) {
  let working = {
    ...txInput,
    amount: Math.abs(Math.round(Number(txInput.amount) || 0)),
    date: String(txInput.date || todayISO()).slice(0, 10),
    tags: Array.isArray(txInput.tags) ? [...txInput.tags] : [],
    kind: txInput.kind || 'expense',
    source: txInput.source || 'manual',
    reconciled: Boolean(txInput.reconciled),
  };

  if (!working.paymentMethod) {
    const acc = accounts.find((a) => a.id === working.accountId);
    if (acc?.type === 'credit_card') working.paymentMethod = 'credit_card';
    else if (acc?.type === 'debit_card') working.paymentMethod = 'debit_card';
    else if (acc?.type === 'cash') working.paymentMethod = 'cash';
    else working.paymentMethod = 'transfer';
  }

  if (!skipRules && typeof applyRulesFn === 'function' && Array.isArray(rules) && rules.length > 0) {
    try {
      const result = applyRulesFn(working, rules);
      if (result && result.transaction) {
        working = { ...working, ...result.transaction };
      }
    } catch (err) {
      console.warn('[ledger] Error applying rules:', err);
    }
  }

  const allAccounts = accounts.length ? accounts : await db.getAll('accounts');
  const account = allAccounts.find((a) => a.id === working.accountId);
  const isCreditCard =
    account?.type === 'credit_card' || working.paymentMethod === 'credit_card';
  const closingDay = account?.closingDay || 25;

  const totalInstallments =
    working.kind === 'expense' &&
    isCreditCard &&
    Number(working.installmentTotal) > 1
      ? Math.round(Number(working.installmentTotal))
      : 1;

  const nowIso = new Date().toISOString();
  const rows = [];

  if (totalInstallments > 1) {
    const groupId = working.installmentGroupId || db.uid('inst');
    const baseAmt = Math.floor(working.amount / totalInstallments);
    const remainder = working.amount - baseAmt * totalInstallments;
    const basePeriod =
      working.statementPeriod || getStatementPeriod(working.date, closingDay);

    for (let i = 0; i < totalInstallments; i++) {
      const instAmount = i === 0 ? baseAmt + remainder : baseAmt;
      const instDate = addMonthsToDate(working.date, i);
      const instPeriod = addMonths(basePeriod, i);

      const row = {
        id: db.uid('tx'),
        kind: working.kind,
        paymentMethod: working.paymentMethod,
        accountId: working.accountId,
        toAccountId: working.toAccountId || undefined,
        categoryId: working.categoryId || undefined,
        merchant: working.merchant || 'Sin descripción',
        notes: working.notes || '',
        amount: instAmount,
        date: instDate,
        tags: [...(working.tags || [])],
        installmentGroupId: groupId,
        installmentNumber: i + 1,
        installmentTotal: totalInstallments,
        statementPeriod: instPeriod,
        source: working.source,
        reconciled: working.reconciled,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      row.importHash = working.importHash && i === 0
        ? working.importHash
        : computeImportHash(row);
      rows.push(row);
    }
  } else {
    const row = {
      id: working.id || db.uid('tx'),
      kind: working.kind,
      paymentMethod: working.paymentMethod,
      accountId: working.accountId,
      toAccountId: working.toAccountId || undefined,
      categoryId: working.categoryId || undefined,
      merchant: working.merchant || 'Sin descripción',
      notes: working.notes || '',
      amount: working.amount,
      date: working.date,
      tags: [...(working.tags || [])],
      installmentGroupId: working.installmentGroupId || undefined,
      installmentNumber: working.installmentNumber || undefined,
      installmentTotal: working.installmentTotal || undefined,
      statementPeriod: isCreditCard
        ? working.statementPeriod || getStatementPeriod(working.date, closingDay)
        : working.statementPeriod || undefined,
      source: working.source,
      reconciled: working.reconciled,
      createdAt: working.createdAt || nowIso,
      updatedAt: nowIso,
    };
    row.importHash = working.importHash || computeImportHash(row);
    rows.push(row);
  }

  await db.putMany('transactions', rows);
  eventBus.emit('transaction:saved', rows);
  eventBus.emit('data:changed', { store: 'transactions', action: 'create', count: rows.length });
  return rows;
}

/**
 * Update an existing transaction record.
 */
export async function updateTransaction(tx) {
  if (!tx || !tx.id) throw new Error('Transacción inválida para actualizar');
  const updated = {
    ...tx,
    amount: Math.abs(Math.round(Number(tx.amount) || 0)),
    date: String(tx.date || todayISO()).slice(0, 10),
    tags: Array.isArray(tx.tags) ? [...tx.tags] : [],
    updatedAt: new Date().toISOString(),
  };
  updated.importHash = computeImportHash(updated);
  await db.put('transactions', updated);
  eventBus.emit('transaction:saved', [updated]);
  eventBus.emit('data:changed', { store: 'transactions', action: 'update', id: updated.id });
  return updated;
}

/**
 * Delete a single transaction or an entire installment group.
 */
export async function deleteTransaction(id, { deleteInstallmentGroup = false } = {}) {
  const existing = await db.getById('transactions', id);
  if (!existing) return [];

  const deletedIds = [];
  if (deleteInstallmentGroup && existing.installmentGroupId) {
    const all = await db.getAll('transactions');
    const groupRows = all.filter(
      (t) => t.installmentGroupId === existing.installmentGroupId
    );
    for (const row of groupRows) {
      await db.remove('transactions', row.id);
      deletedIds.push(row.id);
    }
  } else {
    await db.remove('transactions', id);
    deletedIds.push(id);
  }

  eventBus.emit('transaction:deleted', { ids: deletedIds, group: Boolean(deleteInstallmentGroup) });
  eventBus.emit('data:changed', { store: 'transactions', action: 'delete', ids: deletedIds });
  return deletedIds;
}
