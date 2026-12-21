/**
 * Auto-sincronización y deduplicación multi-fuente para Kubo.
 * Permite que notificaciones de Google Wallet y correos de aviso de transferencia bancaria
 * se anoten automáticamente en Kubo descartando promos y fuentes no permitidas.
 */

import { parseBankText } from './textParser.js';
import { evaluateCaptureEligibility } from './sourceFilter.js';
import { applyRules } from '../rules/engine.js';

function dayNumber(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return NaN;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

/**
 * Normaliza `receivedAt` a una fecha ISO 'YYYY-MM-DD' segura.
 * Soporta ISO estándar, fechas sin zero-padding de MacroDroid (ej. `2026-5-7T9:5:3Z`)
 * y fechas parseables por `new Date()`, con fallback a `fallbackISO`.
 * @param {string|Date|null|undefined} receivedAt
 * @param {string} fallbackISO
 * @returns {string}
 */
function normalizeReceivedDate(receivedAt, fallbackISO) {
  if (!receivedAt) return fallbackISO;
  if (receivedAt instanceof Date && !Number.isNaN(receivedAt.getTime())) {
    return receivedAt.toISOString().slice(0, 10);
  }
  const s = String(receivedAt).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
    return s.slice(0, 10);
  }
  const unpadded = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]|$)/);
  if (unpadded) {
    const y = Number(unpadded[1]);
    const mo = Number(unpadded[2]);
    const d = Number(unpadded[3]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) {
    return dt.toISOString().slice(0, 10);
  }
  return fallbackISO;
}

/**
 * Detecta si un movimiento capturado ya existe en otra fuente (ej. Google Wallet + correo).
 * Coincide si tiene el mismo `kind`, el mismo `amount` exacto y fecha dentro de ±1 día.
 * No descarta como duplicado dos compras distintas de Android (Google Wallet) del mismo día y monto.
 * @param {{ amount?: number|null, kind?: string, date?: string, source?: string }} parsed
 * @param {Array<object>} existingTransactions
 * @returns {object|null}
 */
export function findCrossSourceDuplicate(parsed, existingTransactions = []) {
  if (!parsed || !parsed.amount || parsed.amount <= 0) return null;
  const pKind = parsed.kind || 'expense';
  const pAmt = Number(parsed.amount);
  const pDay = dayNumber(parsed.date);
  if (!Number.isFinite(pDay)) return null;

  for (const tx of existingTransactions || []) {
    if (!tx) continue;
    if (parsed.source === 'android' && tx.source === 'android') continue;
    if ((tx.kind || 'expense') !== pKind) continue;
    if (Number(tx.amount) !== pAmt) continue;
    const tDay = dayNumber(tx.date);
    if (!Number.isFinite(tDay)) continue;
    if (Math.abs(tDay - pDay) <= 1) {
      return tx;
    }
  }
  return null;
}

/**
 * Selecciona la cuenta activa por defecto para una captura según su medio de pago.
 * Prioriza cuentas bancarias (o tarjetas de débito vinculadas a un banco activo)
 * para que gastos de Google Wallet y transferencias actualicen el saldo real del banco.
 * @param {object} parsed
 * @param {Array<object>} accounts
 * @returns {string|null}
 */
export function pickDefaultAccount(parsed, accounts = []) {
  const active = (accounts || []).filter((a) => a && !a.archived);
  if (active.length === 0) return null;

  if (parsed?.accountId && active.some((a) => a.id === parsed.accountId)) {
    return parsed.accountId;
  }

  const activeBankIds = new Set(active.filter((a) => a.type === 'bank').map((a) => a.id));
  const linkedDebit = active.find(
    (a) => a.type === 'debit_card' && a.linkedAccountId && activeBankIds.has(a.linkedAccountId)
  );
  const activeBank = active.find((a) => a.type === 'bank');
  const anyDebit = active.find((a) => a.type === 'debit_card');

  if (parsed?.paymentMethod === 'transfer') {
    if (activeBank) return activeBank.id;
    const wallet = active.find((a) => a.type === 'wallet');
    if (wallet) return wallet.id;
  }

  if (parsed?.paymentMethod === 'debit_card') {
    if (linkedDebit) return linkedDebit.id;
    if (activeBank) return activeBank.id;
    if (anyDebit) return anyDebit.id;
  }

  if (parsed?.paymentMethod === 'credit_card') {
    const cc = active.find((a) => a.type === 'credit_card');
    if (cc) return cc.id;
  }

  return linkedDebit?.id || activeBank?.id || anyDebit?.id || active[0]?.id || null;
}

let inFlight = false;

/**
 * Sincroniza la bandeja remota (Google Apps Script Bridge), aplica filtro estricto de fuentes
 * (solo Google Wallet + correos de transferencia), parser + reglas + dedup multi-fuente
 * y anota automáticamente los movimientos cuando `bridge.autoApprove !== false`.
 */
export async function syncBridgeNow(ctx, { silent = false, urlOverride, tokenOverride } = {}) {
  if (inFlight) return { ok: false, busy: true };
  inFlight = true;

  try {
    const storedBridge = (await ctx.db.getSetting('bridge', {})) || {};
    const url = String(urlOverride ?? storedBridge.url ?? '').trim();
    const token = String(tokenOverride ?? storedBridge.token ?? '').trim();
    const autoApprove = storedBridge.autoApprove !== false;

    if (!url || !token) {
      if (!silent) {
        ctx.modal?.showToast?.('Configurá la URL y el token secreto primero.', 'warning');
      }
      return { ok: false, skipped: true };
    }

    const sep = url.includes('?') ? '&' : '?';
    const res = await fetch(`${url}${sep}action=inbox&token=${encodeURIComponent(token)}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const remoteItems = Array.isArray(data?.items) ? data.items : [];

    if (remoteItems.length === 0) {
      await ctx.db.setSetting('bridge', {
        ...storedBridge,
        url,
        token,
        autoApprove,
        lastSyncAt: new Date().toISOString(),
      });
      if (!silent) {
        ctx.modal?.showToast?.('No hay capturas nuevas para sincronizar.', 'info');
      }
      return { ok: true, fetched: 0, autoApproved: 0, pending: 0, duplicates: 0, dismissed: 0 };
    }

    const [accounts, captureInbox, existingTx, rules] = await Promise.all([
      ctx.db.getAll('accounts'),
      ctx.db.getAll('captureInbox'),
      ctx.db.getAll('transactions'),
      ctx.db.getAll('rules').catch(() => []),
    ]);

    const existingIds = new Set(captureInbox.map((i) => i.id));
    const localTxPool = [...existingTx];
    const inboxToSave = [];
    const syncedIds = [];

    let autoApproved = 0;
    let pending = 0;
    let duplicates = 0;
    let dismissed = 0;

    for (const ri of remoteItems) {
      const id = String(ri.id || ctx.db.uid('cap'));
      syncedIds.push(id);
      if (existingIds.has(id)) continue;

      const rawText = String(ri.rawText || ri.text || '').trim();
      const sourceApp = String(ri.sourceApp || '');
      const source = ri.source === 'email' ? 'email' : 'android';
      const defaultDate = normalizeReceivedDate(ri.receivedAt, ctx.format.todayISO());

      const parsed = parseBankText(rawText, { accounts, defaultDate, sourceApp, source });
      const eligibility = evaluateCaptureEligibility({ source, sourceApp, rawText, parsed });

      if (!eligibility.allowed) {
        dismissed++;
        inboxToSave.push({
          id,
          rawText,
          source,
          sourceApp,
          receivedAt: ri.receivedAt || new Date().toISOString(),
          status: 'dismissed',
          dismissReason: eligibility.reason,
          parsed,
        });
        continue;
      }

      if (eligibility.transferDirection) {
        parsed.kind = eligibility.transferDirection;
        parsed.paymentMethod = 'transfer';
      }

      const dup = findCrossSourceDuplicate({ ...parsed, source }, localTxPool);

      if (dup) {
        duplicates++;
        inboxToSave.push({
          id,
          rawText,
          source,
          sourceApp,
          receivedAt: ri.receivedAt || new Date().toISOString(),
          status: 'dismissed',
          dismissReason: 'duplicate',
          duplicateOf: dup.id,
          parsed,
        });
        continue;
      }

      const targetAccountId = pickDefaultAccount(parsed, accounts);
      if (autoApprove && parsed.amount > 0 && targetAccountId) {
        const created = await ctx.ledger.createTransaction(
          {
            kind: parsed.kind || 'expense',
            paymentMethod: parsed.paymentMethod || 'other',
            accountId: targetAccountId,
            categoryId: parsed.categoryId || null,
            merchant: parsed.merchant || sourceApp || 'Movimiento automático',
            amount: parsed.amount,
            date: parsed.date || defaultDate,
            installmentTotal: parsed.installmentTotal || 1,
            source,
            notes: sourceApp ? `Auto-capturado de ${sourceApp}` : 'Auto-capturado',
            tags: ['auto', source],
          },
          { accounts, rules, applyRulesFn: applyRules }
        );
        if (Array.isArray(created)) {
          localTxPool.push(...created);
        }
        autoApproved++;
        inboxToSave.push({
          id,
          rawText,
          source,
          sourceApp,
          receivedAt: ri.receivedAt || new Date().toISOString(),
          status: 'approved',
          parsed: { ...parsed, accountId: targetAccountId },
        });
      } else {
        pending++;
        inboxToSave.push({
          id,
          rawText,
          source,
          sourceApp,
          receivedAt: ri.receivedAt || new Date().toISOString(),
          status: 'pending',
          parsed,
        });
      }
    }

    if (inboxToSave.length > 0) {
      await ctx.db.putMany('captureInbox', inboxToSave);
    }

    // Marcar como sincronizadas en Google Sheets (incluyendo descartadas para no re-descargarlas)
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'mark_synced', token, ids: syncedIds }),
    }).catch(() => {});

    await ctx.db.setSetting('bridge', {
      ...storedBridge,
      url,
      token,
      autoApprove,
      lastSyncAt: new Date().toISOString(),
    });

    if (autoApproved > 0 || pending > 0 || duplicates > 0 || dismissed > 0) {
      ctx.eventBus.emit('capture:synced', { autoApproved, pending, duplicates, dismissed });
      ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
    }

    if (!silent || autoApproved > 0 || pending > 0) {
      const parts = [];
      if (autoApproved > 0) parts.push(`${autoApproved} anotado(s) automáticamente`);
      if (pending > 0) parts.push(`${pending} para revisar`);
      if (duplicates > 0) parts.push(`${duplicates} duplicado(s) omitido(s)`);
      if (!silent && dismissed > 0) parts.push(`${dismissed} descartado(s) por filtro`);
      ctx.modal?.showToast?.(
        parts.length > 0 ? parts.join(' · ') : 'Todo al día',
        autoApproved > 0 ? 'success' : 'info'
      );
    }

    return { ok: true, fetched: remoteItems.length, autoApproved, pending, duplicates, dismissed };
  } catch (err) {
    if (!silent) {
      ctx.modal?.showToast?.(`Error al sincronizar: ${err.message}`, 'error', 4500);
    }
    return { ok: false, error: err.message };
  } finally {
    inFlight = false;
  }
}
