/**
 * Auto-sincronización y deduplicación multi-fuente para Kubo.
 * Permite que notificaciones de Google Wallet, apps bancarias y correos Gmail
 * se anoten automáticamente en Kubo sin duplicar un mismo gasto.
 */

import { parseBankText } from './textParser.js';
import { applyRules } from '../rules/engine.js';

function dayNumber(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return NaN;
  return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000);
}

/**
 * Detecta si un movimiento capturado ya existe en otra fuente (ej. Google Wallet + push del banco + Gmail).
 * Coincide si tiene el mismo `kind`, el mismo `amount` exacto y fecha dentro de ±1 día.
 * @param {{ amount?: number|null, kind?: string, date?: string }} parsed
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

function pickDefaultAccount(parsed, accounts = []) {
  if (parsed?.accountId && accounts.some((a) => a.id === parsed.accountId && !a.archived)) {
    return parsed.accountId;
  }
  const active = accounts.filter((a) => !a.archived);
  if (parsed?.paymentMethod === 'debit_card') {
    const deb = active.find((a) => a.type === 'debit_card');
    if (deb) return deb.id;
  }
  if (parsed?.paymentMethod === 'credit_card') {
    const cc = active.find((a) => a.type === 'credit_card');
    if (cc) return cc.id;
  }
  if (parsed?.paymentMethod === 'transfer') {
    const bank = active.find((a) => a.type === 'bank' || a.type === 'wallet');
    if (bank) return bank.id;
  }
  return active.find((a) => a.type === 'debit_card')?.id
    || active.find((a) => a.type === 'bank')?.id
    || active[0]?.id
    || null;
}

let inFlight = false;

/**
 * Sincroniza la bandeja remota (Google Apps Script Bridge), aplica parser + reglas + dedup
 * multi-fuente y anota automáticamente los movimientos cuando `bridge.autoApprove !== false`.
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
      return { ok: true, fetched: 0, autoApproved: 0, pending: 0, duplicates: 0 };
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

    for (const ri of remoteItems) {
      const id = String(ri.id || ctx.db.uid('cap'));
      syncedIds.push(id);
      if (existingIds.has(id)) continue;

      const rawText = String(ri.rawText || ri.text || '').trim();
      const sourceApp = String(ri.sourceApp || '');
      const source = ri.source === 'email' ? 'email' : 'android';
      const defaultDate = ri.receivedAt ? String(ri.receivedAt).slice(0, 10) : ctx.format.todayISO();

      const parsed = parseBankText(rawText, { accounts, defaultDate, sourceApp });
      const dup = findCrossSourceDuplicate(parsed, localTxPool);

      if (dup) {
        duplicates++;
        inboxToSave.push({
          id,
          rawText,
          source,
          sourceApp,
          receivedAt: ri.receivedAt || new Date().toISOString(),
          status: 'dismissed',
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

    // Marcar como sincronizadas en Google Sheets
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

    if (autoApproved > 0 || pending > 0 || duplicates > 0) {
      ctx.eventBus.emit('capture:synced', { autoApproved, pending, duplicates });
      ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
    }

    if (!silent || autoApproved > 0 || pending > 0) {
      const parts = [];
      if (autoApproved > 0) parts.push(`${autoApproved} anotado(s) automáticamente`);
      if (pending > 0) parts.push(`${pending} para revisar`);
      if (duplicates > 0) parts.push(`${duplicates} duplicado(s) omitido(s)`);
      ctx.modal?.showToast?.(
        parts.length > 0 ? parts.join(' · ') : 'Todo al día',
        autoApproved > 0 ? 'success' : 'info'
      );
    }

    return { ok: true, fetched: remoteItems.length, autoApproved, pending, duplicates };
  } catch (err) {
    if (!silent) {
      ctx.modal?.showToast?.(`Error al sincronizar: ${err.message}`, 'error', 4500);
    }
    return { ok: false, error: err.message };
  } finally {
    inFlight = false;
  }
}
