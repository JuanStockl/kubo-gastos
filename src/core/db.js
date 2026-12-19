/* Kubo Local-First IndexedDB Layer ('kubo-finance' v2) */

export const DB_NAME = 'kubo-finance';
export const DB_VERSION = 2;

export const STORES = [
  'accounts',
  'transactions',
  'categories',
  'budgets',
  'recurring',
  'debts',
  'rules',
  'captureInbox',
  'settings',
];

let dbPromise = null;

/**
 * Generate a collision-resistant short unique ID.
 */
export function uid(prefix = '') {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  return prefix ? `${prefix}_${rand}` : rand;
}

/**
 * Open (and upgrade if needed) the Kubo IndexedDB database.
 * @returns {Promise<IDBDatabase>}
 */
export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;

      if (!db.objectStoreNames.contains('accounts')) {
        db.createObjectStore('accounts', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('transactions')) {
        const txStore = db.createObjectStore('transactions', { keyPath: 'id' });
        txStore.createIndex('by_date', 'date', { unique: false });
        txStore.createIndex('by_account', 'accountId', { unique: false });
        txStore.createIndex('by_category', 'categoryId', { unique: false });
        txStore.createIndex('by_method', 'paymentMethod', { unique: false });
        txStore.createIndex('by_importHash', 'importHash', { unique: false });
        txStore.createIndex('by_statement', 'statementPeriod', { unique: false });
      }

      if (!db.objectStoreNames.contains('categories')) {
        db.createObjectStore('categories', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('budgets')) {
        const bStore = db.createObjectStore('budgets', { keyPath: 'id' });
        bStore.createIndex('by_month', 'month', { unique: false });
      }

      if (!db.objectStoreNames.contains('recurring')) {
        db.createObjectStore('recurring', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('debts')) {
        db.createObjectStore('debts', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('rules')) {
        db.createObjectStore('rules', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('captureInbox')) {
        db.createObjectStore('captureInbox', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('No se pudo abrir IndexedDB'));
    };
  });

  return dbPromise;
}

function wrapReq(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function wrapTx(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transacción IndexedDB abortada'));
  });
}

export async function getAll(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  const result = await wrapReq(tx.objectStore(storeName).getAll());
  return Array.isArray(result) ? result : [];
}

export async function getById(storeName, id) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readonly');
  const result = await wrapReq(tx.objectStore(storeName).get(id));
  return result ?? null;
}

export async function put(storeName, record) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).put(record);
  await wrapTx(tx);
  return record;
}

export async function putMany(storeName, records) {
  if (!Array.isArray(records) || records.length === 0) return [];
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  const store = tx.objectStore(storeName);
  for (const record of records) {
    store.put(record);
  }
  await wrapTx(tx);
  return records;
}

export async function remove(storeName, id) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).delete(id);
  await wrapTx(tx);
}

export async function clearStore(storeName) {
  const db = await openDB();
  const tx = db.transaction(storeName, 'readwrite');
  tx.objectStore(storeName).clear();
  await wrapTx(tx);
}

export async function clearAllData() {
  const db = await openDB();
  const tx = db.transaction(STORES, 'readwrite');
  for (const name of STORES) {
    tx.objectStore(name).clear();
  }
  await wrapTx(tx);
}

export async function getSetting(key, fallback = null) {
  const row = await getById('settings', key);
  return row ? row.value : fallback;
}

export async function setSetting(key, value) {
  await put('settings', { key, value });
  return value;
}

export async function exportAllData() {
  const data = {};
  for (const name of STORES) {
    data[name] = await getAll(name);
  }
  return {
    app: 'kubo',
    schemaVersion: DB_VERSION,
    exportedAt: new Date().toISOString(),
    data,
  };
}

export async function importAllData(payload, { replace = true } = {}) {
  const source = payload && payload.data ? payload.data : payload;
  if (!source || typeof source !== 'object') {
    throw new Error('Formato de backup inválido');
  }

  const db = await openDB();
  const tx = db.transaction(STORES, 'readwrite');

  for (const name of STORES) {
    const store = tx.objectStore(name);
    if (replace) {
      store.clear();
    }
    const items = source[name];
    if (Array.isArray(items)) {
      for (const item of items) {
        if (item && typeof item === 'object') {
          store.put(item);
        }
      }
    }
  }

  await wrapTx(tx);
}
