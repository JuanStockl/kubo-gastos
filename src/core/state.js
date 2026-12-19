/* Kubo Reactive App State Loader & Theme Manager */

import * as db from './db.js';
import { DEFAULT_CURRENCY } from './format.js';

let cachedSnapshot = null;

/**
 * Apply theme preference ('system' | 'light' | 'dark') to documentElement.
 */
export function applyTheme(theme = 'system') {
  const root = document.documentElement;
  if (theme === 'dark' || theme === 'light') {
    root.setAttribute('data-theme', theme);
  } else {
    root.removeAttribute('data-theme');
  }
}

/**
 * Load full snapshot from IndexedDB.
 */
export async function loadSnapshot() {
  const [
    accounts,
    transactions,
    categories,
    budgets,
    recurring,
    debts,
    rules,
    captureInbox,
    settingsRows,
  ] = await Promise.all([
    db.getAll('accounts'),
    db.getAll('transactions'),
    db.getAll('categories'),
    db.getAll('budgets'),
    db.getAll('recurring'),
    db.getAll('debts').catch(() => []),
    db.getAll('rules'),
    db.getAll('captureInbox'),
    db.getAll('settings'),
  ]);

  const settings = {};
  for (const row of settingsRows) {
    settings[row.key] = row.value;
  }

  const currency = { ...DEFAULT_CURRENCY, ...(settings.currency || {}) };
  const theme = settings.theme || 'system';

  cachedSnapshot = {
    accounts: accounts.sort((a, b) => (a.name || '').localeCompare(b.name || '')),
    transactions: transactions.sort((a, b) => {
      const dCmp = String(b.date || '').localeCompare(String(a.date || ''));
      if (dCmp !== 0) return dCmp;
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    }),
    categories: categories.sort((a, b) => (a.order ?? 99) - (b.order ?? 99)),
    budgets,
    recurring: recurring.sort((a, b) =>
      String(a.nextDueDate || '').localeCompare(String(b.nextDueDate || ''))
    ),
    debts: (debts || []).sort((a, b) =>
      String(a.endMonth || '9999-99').localeCompare(String(b.endMonth || '9999-99'))
    ),
    rules: rules.sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99)),
    captureInbox: captureInbox.sort((a, b) =>
      String(b.receivedAt || '').localeCompare(String(a.receivedAt || ''))
    ),
    settings,
    currency,
    theme,
  };

  return cachedSnapshot;
}

export function getCachedSnapshot() {
  return cachedSnapshot;
}

export function invalidateSnapshot() {
  cachedSnapshot = null;
}
