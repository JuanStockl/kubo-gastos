/**
 * Mapeo de columnas, autodetección de encabezados bancarios y transformación
 * de filas a transacciones de Kubo con deduplicación y reglas.
 */

import { computeImportHash } from '../../core/ledger.js';
import { normalizeDate, parseAmount } from './csvParser.js';

/**
 * Normaliza un texto de encabezado para comparar sin acentos ni signos.
 * @param {string} s
 * @returns {string}
 */
function normHeader(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Detecta automáticamente el mapeo de columnas según encabezados comunes en español e inglés.
 * @param {string[]} headers
 * @returns {{ date: string, merchant: string, amount: string, debit: string, credit: string, kind: string, notes: string, paymentMethod: string, category: string, installment: string }}
 */
export function autoDetectMapping(headers = []) {
  const mapping = {
    date: '',
    merchant: '',
    amount: '',
    debit: '',
    credit: '',
    kind: '',
    notes: '',
    paymentMethod: '',
    category: '',
    installment: '',
  };

  const normalized = headers.map((raw) => ({ raw, key: normHeader(raw) }));

  const find = (patterns) => {
    for (const pat of patterns) {
      const hit = normalized.find((h) => pat.test(h.key));
      if (hit) return hit.raw;
    }
    return '';
  };

  mapping.date = find([/^fecha$/, /fecha (operacion|valor|movimiento|compra|tx)/, /\bfecha\b/, /\bdate\b/]);
  mapping.merchant = find([
    /^(comercio|descripcion|detalle|concepto|merchant|description|establecimiento)$/,
    /(comercio|descripcion|detalle|concepto|merchant|beneficiario|movimiento)/,
  ]);
  mapping.debit = find([/^(debito|cargo|egreso|salida|debit|retiro)$/, /(debito|egreso|cargo|debit|gasto)/]);
  mapping.credit = find([/^(credito|abono|ingreso|entrada|credit|deposito)$/, /(credito|abono|ingreso|credit|deposito)/]);
  mapping.amount = find([/^(importe|monto|total|valor|amount|pesos|ars)$/, /(importe|monto|amount|valor|precio)/]);
  mapping.kind = find([/^(tipo|kind|naturaleza|operacion)$/, /(tipo movimiento|tipo operacion)/]);
  mapping.notes = find([/^(notas|observaciones|comentario|referencia|memo|notes|comprobante)$/, /(nota|observ|referenc)/]);
  mapping.paymentMethod = find([/(medio.*pago|metodo.*pago|forma.*pago|payment.*method)/]);
  mapping.category = find([/^(categoria|rubro|category)$/, /(categoria|rubro)/]);
  mapping.installment = find([/^(cuota|cuotas|installment)$/, /(cuota|installment)/]);

  return mapping;
}

/**
 * Extrae datos de cuota de un texto como "02/06", "C.03/12" o "3 de 6".
 * @param {unknown} raw
 * @returns {{ installmentNumber: number, installmentTotal: number } | null}
 */
function parseInstallmentField(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})/i);
  if (!m) return null;
  const n = Number(m[1]);
  const total = Number(m[2]);
  if (n >= 1 && total >= 2 && total <= 60 && n <= total) {
    return { installmentNumber: n, installmentTotal: total };
  }
  return null;
}

/**
 * Normaliza un set de hashes existentes (Set, Array u objeto).
 * @param {Set<string>|string[]|object|undefined} existingHashes
 * @returns {Set<string>}
 */
function toHashSet(existingHashes) {
  if (existingHashes instanceof Set) return new Set(existingHashes);
  if (Array.isArray(existingHashes)) return new Set(existingHashes.filter(Boolean));
  return new Set();
}

/**
 * Mapea filas crudas a una vista previa de transacciones con detección de duplicados y reglas.
 * @param {Array<Record<string, unknown>>} rows
 * @param {object} mapping
 * @param {object} [options]
 * @returns {Array<{ tx: object, isDuplicate: boolean, matchedRuleIds: string[], errors: string[], selected: boolean }>}
 */
export function mapRowsToTransactions(rows, mapping, options = {}) {
  const {
    defaultAccountId = '',
    defaultPaymentMethod = 'credit_card',
    existingHashes,
    rules = [],
    applyRulesFn = null,
    source = 'csv',
    categories = [],
  } = options;

  const knownHashes = toHashSet(existingHashes);
  const categoryByName = new Map(
    (categories || []).map((c) => [normHeader(c.name), c.id])
  );

  const preview = [];

  for (const row of rows || []) {
    const errors = [];
    const getVal = (key) => {
      const col = mapping?.[key];
      if (!col) return '';
      return row?.[col] ?? '';
    };

    const rawDate = getVal('date');
    const date = normalizeDate(rawDate);
    if (!date) {
      errors.push(`Fecha inválida: "${rawDate}"`);
    }

    let merchant = String(getVal('merchant') ?? '').trim();
    if (!merchant) {
      merchant = 'Sin comercio';
      errors.push('Comercio vacío');
    }

    let amountCents = null;
    let kind = 'expense';

    const rawDebit = getVal('debit');
    const rawCredit = getVal('credit');
    const hasSplitColumns = Boolean(mapping?.debit || mapping?.credit);

    if (hasSplitColumns) {
      const debitVal = parseAmount(rawDebit);
      const creditVal = parseAmount(rawCredit);
      if (debitVal !== null && debitVal !== 0) {
        amountCents = Math.abs(debitVal);
        kind = 'expense';
      } else if (creditVal !== null && creditVal !== 0) {
        amountCents = Math.abs(creditVal);
        kind = 'income';
      }
    }

    if (amountCents === null) {
      const rawAmt = getVal('amount');
      const parsed = parseAmount(rawAmt);
      if (parsed !== null && parsed !== 0) {
        amountCents = Math.abs(parsed);
        kind = parsed < 0 ? 'expense' : 'income';
        // En resúmenes de tarjeta o extractos donde montos positivos son gastos,
        // permitir que la columna 'kind' decida o asumir gasto si no hay indicador claro.
        if (parsed > 0 && !mapping?.debit && !mapping?.credit) {
          kind = 'expense';
        }
      }
    }

    // Revisar columna 'kind' explícita si existe
    const rawKind = normHeader(getVal('kind'));
    if (rawKind) {
      if (/(ingreso|income|credito|abono|deposito|refund|devolucion)/.test(rawKind)) {
        kind = 'income';
      } else if (/(transferencia|transfer)/.test(rawKind)) {
        kind = 'transfer';
      } else if (/(pago.*tarjeta|card.*payment)/.test(rawKind)) {
        kind = 'card_payment';
      } else if (/(gasto|expense|debito|cargo|compra|egreso)/.test(rawKind)) {
        kind = 'expense';
      }
    } else if (!hasSplitColumns && mapping?.amount) {
      const rawAmt = parseAmount(getVal('amount'));
      if (rawAmt !== null && rawAmt < 0) {
        // Heurística estándar: negativo = gasto, salvo que venga marcado como crédito
        kind = 'expense';
      }
    }

    if (amountCents === null || amountCents <= 0) {
      errors.push('Monto inválido o cero');
    }

    const notes = String(getVal('notes') ?? '').trim();
    const rawMethod = normHeader(getVal('paymentMethod'));
    let paymentMethod = defaultPaymentMethod;
    if (rawMethod) {
      if (/credit/.test(rawMethod)) paymentMethod = 'credit_card';
      else if (/debit/.test(rawMethod)) paymentMethod = 'debit_card';
      else if (/transfer/.test(rawMethod)) paymentMethod = 'transfer';
      else if (/(efectivo|cash)/.test(rawMethod)) paymentMethod = 'cash';
      else if (/(otro|other)/.test(rawMethod)) paymentMethod = 'other';
    }

    const rawCategory = normHeader(getVal('category'));
    const categoryId = (rawCategory && categoryByName.get(rawCategory)) || null;

    // Detectar cuotas desde columna explícita o desde el texto del comercio
    const installmentInfo =
      parseInstallmentField(getVal('installment')) ||
      parseInstallmentField(row?.installmentText) ||
      (row?.installmentNumber && row?.installmentTotal
        ? { installmentNumber: Number(row.installmentNumber), installmentTotal: Number(row.installmentTotal) }
        : null);

    let tx = {
      kind,
      paymentMethod,
      accountId: defaultAccountId,
      categoryId,
      merchant,
      notes,
      amount: amountCents || 0,
      date: date || '',
      tags: [],
      source,
      reconciled: false,
    };

    if (installmentInfo) {
      tx.installmentNumber = installmentInfo.installmentNumber;
      tx.installmentTotal = installmentInfo.installmentTotal;
    }

    let matchedRuleIds = [];
    if (typeof applyRulesFn === 'function' && Array.isArray(rules) && rules.length > 0) {
      const res = applyRulesFn(tx, rules);
      if (res && res.transaction) {
        tx = res.transaction;
        matchedRuleIds = res.matchedRuleIds || [];
      }
    }

    const importHash = tx.date && tx.amount > 0
      ? computeImportHash({
          date: tx.date,
          amount: tx.amount,
          accountId: tx.accountId,
          merchant: tx.merchant,
          kind: tx.kind,
        })
      : '';

    tx.importHash = importHash;

    const isDuplicate = Boolean(importHash && knownHashes.has(importHash));
    if (importHash) {
      knownHashes.add(importHash);
    }

    preview.push({
      tx,
      isDuplicate,
      matchedRuleIds,
      errors,
      selected: !isDuplicate && errors.length === 0,
    });
  }

  return preview;
}
