/**
 * Sincronización automática cifrada PC ↔ Celular vía Google Drive (Apps Script Bridge).
 * Todos los datos se cifran localmente con AES-256-GCM antes de salir del dispositivo.
 */

import { encryptBackup, decryptBackup } from './cryptoBackup.js';

let pushTimer = null;
let syncBusy = false;

export async function getOrCreateDeviceId(db) {
  const cfg = (await db.getSetting('cloudSync', null)) || {};
  if (cfg.deviceId && cfg.deviceId !== 'initial_seed') {
    return cfg.deviceId;
  }
  const nextId = `dev_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  await db.setSetting('cloudSync', { ...cfg, deviceId: nextId });
  return nextId;
}

/**
 * Sube el snapshot completo cifrado a Google Drive usando el puente existente.
 */
export async function pushCloudSync(ctx, { silent = true, passphraseOverride } = {}) {
  if (syncBusy) return { ok: false, busy: true };
  syncBusy = true;

  try {
    const [bridge, cloud] = await Promise.all([
      ctx.db.getSetting('bridge', null),
      ctx.db.getSetting('cloudSync', null),
    ]);
    const passphrase = passphraseOverride || cloud?.passphrase || '';
    if (!bridge?.url || !bridge?.token || !passphrase) {
      return { ok: false, skipped: true };
    }

    const deviceId = await getOrCreateDeviceId(ctx.db);
    const updatedAt = new Date().toISOString();
    const data = await ctx.db.exportAllData();
    data.meta = { updatedAt, deviceId };

    const encrypted = await encryptBackup(data, passphrase);
    const res = await fetch(bridge.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'upload_backup',
        token: bridge.token,
        payload: encrypted,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    await ctx.db.setSetting('cloudSync', {
      ...(cloud || {}),
      enabled: cloud?.enabled !== false,
      passphrase,
      deviceId,
      lastModifiedAt: updatedAt,
      lastPushedAt: updatedAt,
    });

    if (!silent) {
      ctx.modal?.showToast?.('Cambios sincronizados a Google Drive', 'success');
    }
    return { ok: true, updatedAt };
  } catch (err) {
    if (!silent) {
      ctx.modal?.showToast?.(`Error al sincronizar: ${err.message}`, 'error', 4500);
    }
    return { ok: false, error: err.message };
  } finally {
    syncBusy = false;
  }
}

/**
 * Descarga el snapshot cifrado desde Google Drive.
 * Si es más reciente que los datos locales (o `force === true`), actualiza IndexedDB
 * sin disparar bucle de subida.
 */
export async function pullCloudSync(ctx, { force = false, silent = true, passphraseOverride } = {}) {
  if (syncBusy) return { ok: false, busy: true };
  syncBusy = true;

  try {
    const [bridge, cloud] = await Promise.all([
      ctx.db.getSetting('bridge', null),
      ctx.db.getSetting('cloudSync', null),
    ]);
    const passphrase = passphraseOverride || cloud?.passphrase || '';
    if (!bridge?.url || !bridge?.token || !passphrase) {
      return { ok: false, skipped: true };
    }
    if (!force && cloud?.enabled === false) {
      return { ok: false, skipped: true };
    }

    const sep = bridge.url.includes('?') ? '&' : '?';
    const res = await fetch(
      `${bridge.url}${sep}action=download_backup&token=${encodeURIComponent(bridge.token)}`
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const text = await res.text();
    let envelope = text;
    try {
      const wrapped = JSON.parse(text);
      if (wrapped && wrapped.ok === false) {
        return { ok: false, empty: true, error: wrapped.error };
      }
      if (wrapped && wrapped.payload) envelope = wrapped.payload;
    } catch {
      // envelope directo
    }

    const remoteData = await decryptBackup(envelope, passphrase);
    const remoteUpdatedAt = remoteData?.meta?.updatedAt || remoteData?.exportedAt || null;
    const remoteDeviceId = remoteData?.meta?.deviceId || null;

    const localDeviceId = cloud?.deviceId || '';
    const localUpdatedAt = cloud?.lastModifiedAt || cloud?.lastPulledAt || null;

    const isSameDevice = Boolean(remoteDeviceId && localDeviceId && remoteDeviceId === localDeviceId);
    const isRemoteNewer = !localUpdatedAt || (remoteUpdatedAt && remoteUpdatedAt > localUpdatedAt);

    if (!force && (isSameDevice || !isRemoteNewer)) {
      return { ok: true, updated: false, remoteUpdatedAt };
    }

    await ctx.db.importAllData(remoteData, { replace: true });

    const keepDeviceId = localDeviceId && localDeviceId !== 'initial_seed'
      ? localDeviceId
      : `dev_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
    const nowIso = new Date().toISOString();

    await ctx.db.setSetting('cloudSync', {
      ...(cloud || {}),
      enabled: true,
      passphrase,
      deviceId: keepDeviceId,
      lastModifiedAt: remoteUpdatedAt || nowIso,
      lastPulledAt: nowIso,
    });

    ctx.state?.invalidateSnapshot?.();
    ctx.eventBus.emit('data:changed', { store: 'all', fromCloudSync: true });
    ctx.modal?.showToast?.('Datos sincronizados desde Google Drive', 'success');
    return { ok: true, updated: true, remoteUpdatedAt };
  } catch (err) {
    if (!silent) {
      ctx.modal?.showToast?.(`Error al descargar de Drive: ${err.message}`, 'error', 4500);
    }
    return { ok: false, error: err.message };
  } finally {
    syncBusy = false;
  }
}

/**
 * Programa una subida automática con debounce tras cambios locales.
 */
export function scheduleCloudPush(ctx, delayMs = 2500) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const [bridge, cloud] = await Promise.all([
        ctx.db.getSetting('bridge', null),
        ctx.db.getSetting('cloudSync', null),
      ]);
      if (!bridge?.url || !bridge?.token || !cloud?.enabled || !cloud?.passphrase) return;
      await pushCloudSync(ctx, { silent: true });
    } catch {
      // Silencioso en background
    }
  }, delayMs);
}
