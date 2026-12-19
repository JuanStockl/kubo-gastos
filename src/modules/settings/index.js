/**
 * Módulo de Ajustes, Plugins, Categorías, Backup Cifrado (AES-256-GCM)
 * y sincronización con Google Drive para Kubo.
 */

import { encryptBackup, decryptBackup } from './cryptoBackup.js';
import { pullCloudSync, pushCloudSync, getOrCreateDeviceId } from './cloudSync.js';

const CURRENCY_PRESETS = [
  { code: 'ARS', symbol: '$', locale: 'es-AR', decimals: 2, label: 'ARS $ (Argentina)' },
  { code: 'USD', symbol: 'US$', locale: 'en-US', decimals: 2, label: 'USD US$' },
  { code: 'EUR', symbol: '€', locale: 'es-ES', decimals: 2, label: 'EUR €' },
  { code: 'MXN', symbol: '$', locale: 'es-MX', decimals: 2, label: 'MXN $ (México)' },
  { code: 'CLP', symbol: '$', locale: 'es-CL', decimals: 0, label: 'CLP $ (Chile)' },
  { code: 'COP', symbol: '$', locale: 'es-CO', decimals: 0, label: 'COP $ (Colombia)' },
  { code: 'UYU', symbol: '$', locale: 'es-UY', decimals: 2, label: 'UYU $ (Uruguay)' },
  { code: 'PEN', symbol: 'S/', locale: 'es-PE', decimals: 2, label: 'PEN S/ (Perú)' },
];

function downloadTextFile(filename, content, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function askPasswordSheet(title, description, ctx) {
  return new Promise((resolve) => {
    const body = document.createElement('div');
    body.className = 'stack-sm';
    body.innerHTML = `
      <p class="muted text-sm">${ctx.format.escapeHtml(description)}</p>
      <div class="field">
        <label class="label" for="backup-pwd">Contraseña</label>
        <input class="input" id="backup-pwd" type="password" autocomplete="current-password" placeholder="Mínimo 4 caracteres" />
      </div>
    `;
    const footer = document.createElement('div');
    footer.className = 'row';
    footer.innerHTML = `
      <button type="button" class="btn btn-ghost" data-cancel>Cancelar</button>
      <button type="button" class="btn btn-primary" data-ok>Continuar</button>
    `;
    let resolved = false;
    const sheet = ctx.modal.openSheet({
      title,
      body,
      footer,
      onClose: () => {
        if (!resolved) resolve(null);
      },
    });
    const finish = (val) => {
      resolved = true;
      sheet.close();
      resolve(val);
    };
    footer.querySelector('[data-cancel]').addEventListener('click', () => finish(null));
    footer.querySelector('[data-ok]').addEventListener('click', () => {
      const pwd = body.querySelector('#backup-pwd').value;
      if (!pwd || pwd.length < 4) {
        ctx.modal.showToast('Ingresá al menos 4 caracteres.', 'warning');
        return;
      }
      finish(pwd);
    });
  });
}

export default {
  id: 'settings',
  name: 'Ajustes',
  description: 'Activá módulos, personalizá moneda y tema, gestioná categorías y respaldos cifrados.',
  icon: 'settings',
  core: true,
  enabledByDefault: true,
  nav: { label: 'Ajustes', order: 99, location: 'more' },

  async render(container, ctx) {
    const esc = ctx.format.escapeHtml;

    async function draw() {
      const snapshot = await ctx.state.loadSnapshot();
      const allModules = ctx.registry.getAll();
      const pluginModules = allModules.filter((m) => !m.core);
      const currency = snapshot.currency || { symbol: '$', code: 'ARS', locale: 'es-AR', decimals: 2 };
      const theme = snapshot.theme || 'system';
      const bridge = snapshot.settings?.bridge || { url: '', token: '' };
      const cloudSync = snapshot.settings?.cloudSync || { enabled: false, passphrase: '', lastPushedAt: null, lastPulledAt: null };
      const categories = [...snapshot.categories].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));

      container.innerHTML = `
        <div class="stack">
          <div class="page-header">
            <div>
              <h1>Ajustes</h1>
              <p class="muted text-sm">Kubo guarda todos tus datos de forma local en este dispositivo.</p>
            </div>
          </div>

          <!-- Módulos / Plugins -->
          <section class="card stack-sm">
            <h2>Módulos (Plugins)</h2>
            <p class="muted text-xs">Activá o desactivá secciones sin perder tus datos guardados.</p>
            <div class="list">
              ${pluginModules.map((mod) => {
                const enabled = ctx.registry.isEnabled(mod.id);
                return `
                  <div class="list-item space-between">
                    <div class="row" style="min-width:0; flex:1;">
                      <span class="movement-icon" style="background:var(--primary-soft); color:var(--primary-text);">${ctx.ui.iconSvg(mod.icon || 'grid', 18)}</span>
                      <div style="min-width:0;">
                        <div class="font-semibold text-sm truncate">${esc(mod.name)}</div>
                        <div class="muted text-xs">${esc(mod.description || '')}</div>
                      </div>
                    </div>
                    <label class="switch">
                      <input type="checkbox" data-toggle-mod="${esc(mod.id)}" ${enabled ? 'checked' : ''} aria-label="Activar ${esc(mod.name)}" />
                      <span class="switch-slider"></span>
                    </label>
                  </div>
                `;
              }).join('')}
            </div>
          </section>

          <!-- Moneda y Tema -->
          <section class="card stack">
            <h2>Moneda y Apariencia</h2>
            <div class="grid-2">
              <div class="field">
                <label class="label" for="set-currency-preset">Preset de moneda</label>
                <select class="select" id="set-currency-preset">
                  ${CURRENCY_PRESETS.map((p) => `<option value="${p.code}" ${currency.code === p.code ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}
                  <option value="CUSTOM" ${!CURRENCY_PRESETS.some((p) => p.code === currency.code) ? 'selected' : ''}>Personalizada</option>
                </select>
              </div>
              <div class="field">
                <label class="label" for="set-theme">Tema</label>
                <select class="select" id="set-theme">
                  <option value="system" ${theme === 'system' ? 'selected' : ''}>Sistema</option>
                  <option value="dark" ${theme === 'dark' ? 'selected' : ''}>Oscuro</option>
                  <option value="light" ${theme === 'light' ? 'selected' : ''}>Claro</option>
                </select>
              </div>
              <div class="field">
                <label class="label" for="set-cur-symbol">Símbolo</label>
                <input class="input" id="set-cur-symbol" type="text" value="${esc(currency.symbol)}" maxlength="6" />
              </div>
              <div class="field">
                <label class="label" for="set-cur-decimals">Decimales</label>
                <select class="select" id="set-cur-decimals">
                  <option value="2" ${Number(currency.decimals) === 2 ? 'selected' : ''}>2 decimales</option>
                  <option value="0" ${Number(currency.decimals) === 0 ? 'selected' : ''}>Sin decimales</option>
                </select>
              </div>
            </div>
            <div class="row-wrap" style="justify-content:flex-end;">
              <button type="button" class="btn btn-primary" id="btn-save-appearance">Guardar preferencias</button>
            </div>
          </section>

          <!-- Categorías -->
          <section class="card stack">
            <h2>Categorías</h2>
            <form class="row-wrap" id="form-add-cat" style="align-items:flex-end;">
              <div class="field" style="flex:1; min-width:160px;">
                <label class="label" for="cat-name">Nueva categoría</label>
                <input class="input" id="cat-name" type="text" placeholder="Ej: Mascotas" required />
              </div>
              <div class="field" style="width:130px;">
                <label class="label" for="cat-type">Tipo</label>
                <select class="select" id="cat-type">
                  <option value="expense">Gasto</option>
                  <option value="income">Ingreso</option>
                </select>
              </div>
              <div class="field" style="width:68px;">
                <label class="label" for="cat-color">Color</label>
                <input class="input" id="cat-color" type="color" value="#0d9488" style="padding:4px; height:44px;" />
              </div>
              <button type="submit" class="btn btn-primary">Agregar</button>
            </form>
            <div class="row-wrap" style="gap:8px;">
              ${categories.map((c) => `
                <span class="badge" style="gap:6px; padding:6px 10px;">
                  <span style="width:9px; height:9px; border-radius:50%; background:${esc(c.color || '#0d9488')}; display:inline-block;"></span>
                  ${esc(c.name)} <span class="muted">(${c.type === 'income' ? '+' : '-'})</span>
                  <button type="button" data-del-cat="${esc(c.id)}" aria-label="Eliminar ${esc(c.name)}" style="border:0; background:transparent; color:var(--text-muted); padding:0 0 0 4px; font-weight:700;">×</button>
                </span>
              `).join('')}
            </div>
          </section>

          <!-- Backup Cifrado y Drive -->
          <section class="card stack">
            <div>
              <h2>Backup Cifrado y Sincronización</h2>
              <p class="muted text-xs">Cifrado real en tu navegador con <strong>AES-256-GCM</strong> y PBKDF2-SHA256 (150.000 iteraciones).</p>
            </div>
            <div class="grid-2">
              <button type="button" class="btn btn-primary" id="btn-export-enc">${ctx.ui.iconSvg('shield', 16)} Exportar backup cifrado (.kubo.enc)</button>
              <label class="btn" for="input-import-enc" style="cursor:pointer;">
                ${ctx.ui.iconSvg('upload', 16)} Restaurar backup cifrado
                <input type="file" id="input-import-enc" accept=".enc,.json" class="sr-only" />
              </label>
              <button type="button" class="btn" id="btn-export-json">${ctx.ui.iconSvg('download', 16)} Exportar JSON plano</button>
              <label class="btn" for="input-import-json" style="cursor:pointer;">
                ${ctx.ui.iconSvg('upload', 16)} Importar JSON plano
                <input type="file" id="input-import-json" accept=".json" class="sr-only" />
              </label>
            </div>
            <div class="divider"></div>
            <div class="stack-sm">
              <div class="space-between" style="flex-wrap:wrap; gap:10px;">
                <div>
                  <div class="font-semibold text-sm">Google Drive (vía Apps Script Bridge)</div>
                  <div class="muted text-xs">${bridge.url ? 'Puente configurado. Se sube siempre cifrado con tu contraseña.' : 'Configurá primero tu URL y token en el módulo Captura.'}</div>
                </div>
                <div class="row-wrap">
                  <button type="button" class="btn btn-sm" id="btn-drive-push" ${!bridge.url ? 'disabled' : ''}>Subir cifrado a Drive</button>
                  <button type="button" class="btn btn-sm" id="btn-drive-pull" ${!bridge.url ? 'disabled' : ''}>Restaurar desde Drive</button>
                </div>
              </div>

              <div class="card-subtle stack-sm" style="margin-top:8px;">
                <label class="row" style="gap:8px; align-items:center; font-size:0.86rem; cursor:pointer;">
                  <input id="chk-cloud-autosync" type="checkbox" ${cloudSync.enabled ? 'checked' : ''} ${!bridge.url ? 'disabled' : ''} />
                  <span><strong>Sincronización automática PC ↔ Celular</strong> (Google Drive cifrado)</span>
                </label>
                <div class="row-wrap" style="align-items:flex-end; gap:8px;">
                  <div class="field" style="flex:1; min-width:160px;">
                    <label class="label" for="input-cloud-pass">Clave de cifrado compartida</label>
                    <input class="input" id="input-cloud-pass" type="password" value="${esc(cloudSync.passphrase || '')}" placeholder="Mínimo 4 caracteres" ${!bridge.url ? 'disabled' : ''} />
                  </div>
                  <button type="button" class="btn btn-sm" id="btn-save-autosync" ${!bridge.url ? 'disabled' : ''}>Guardar Auto-Sync</button>
                  <button type="button" class="btn btn-sm btn-primary" id="btn-run-autosync" ${!bridge.url ? 'disabled' : ''}>Sincronizar ahora</button>
                </div>
                <div class="muted text-xs">
                  ${cloudSync.lastPushedAt ? `Última subida: ${esc(new Date(cloudSync.lastPushedAt).toLocaleString('es-CL'))}` : 'Sin subida reciente'}
                  ·
                  ${cloudSync.lastPulledAt ? `Última descarga: ${esc(new Date(cloudSync.lastPulledAt).toLocaleString('es-CL'))}` : 'Sin descarga reciente'}
                </div>
              </div>
            </div>
          </section>

          <!-- Datos -->
          <section class="card stack-sm">
            <h2>Datos locales</h2>
            <p class="muted text-xs">Cargá un conjunto realista de ejemplo para probar todas las funciones o borrá todo para empezar desde cero.</p>
            <div class="row-wrap">
              <button type="button" class="btn" id="btn-load-demo">Cargar datos demo</button>
              <button type="button" class="btn btn-danger-soft" id="btn-wipe-all">Borrar todos los datos</button>
            </div>
          </section>
        </div>
      `;

      // Toggle módulos
      container.querySelectorAll('[data-toggle-mod]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const id = chk.dataset.toggleMod;
          await ctx.registry.setEnabled(id, chk.checked);
          ctx.eventBus.emit('module:toggled', { id, enabled: chk.checked });
          ctx.modal.showToast(`${chk.checked ? 'Activado' : 'Desactivado'}: ${id}`, 'info');
          ctx.refresh?.();
        });
      });

      // Currency preset selector
      const presetSel = container.querySelector('#set-currency-preset');
      presetSel?.addEventListener('change', () => {
        const p = CURRENCY_PRESETS.find((x) => x.code === presetSel.value);
        if (!p) return;
        container.querySelector('#set-cur-symbol').value = p.symbol;
        container.querySelector('#set-cur-decimals').value = String(p.decimals);
      });

      container.querySelector('#btn-save-appearance')?.addEventListener('click', async () => {
        const code = container.querySelector('#set-currency-preset').value;
        const preset = CURRENCY_PRESETS.find((x) => x.code === code);
        const nextCurrency = {
          code: code === 'CUSTOM' ? (currency.code || 'ARS') : code,
          symbol: container.querySelector('#set-cur-symbol').value.trim() || '$',
          locale: preset?.locale || currency.locale || 'es-AR',
          decimals: Number(container.querySelector('#set-cur-decimals').value) === 0 ? 0 : 2,
        };
        const nextTheme = container.querySelector('#set-theme').value;

        await ctx.db.setSetting('currency', nextCurrency);
        await ctx.db.setSetting('theme', nextTheme);
        ctx.state.applyTheme(nextTheme);
        ctx.eventBus.emit('settings:changed', { key: 'currency' });
        ctx.modal.showToast('Preferencias guardadas', 'success');
        ctx.refresh?.();
      });

      // Categorías
      container.querySelector('#form-add-cat')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = container.querySelector('#cat-name').value.trim();
        if (!name) return;
        const type = container.querySelector('#cat-type').value;
        const color = container.querySelector('#cat-color').value || '#0d9488';
        await ctx.db.put('categories', {
          id: ctx.db.uid('cat'),
          name,
          type,
          icon: 'tag',
          color,
          order: categories.length + 1,
        });
        ctx.eventBus.emit('data:changed', { store: 'categories' });
        ctx.modal.showToast('Categoría agregada', 'success');
        draw();
      });

      container.querySelectorAll('[data-del-cat]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const cat = categories.find((c) => c.id === btn.dataset.delCat);
          if (!cat) return;
          const ok = await ctx.modal.confirmDialog({
            title: 'Eliminar categoría',
            message: `¿Eliminar "${cat.name}"? Los movimientos existentes conservarán su monto.`,
            confirmText: 'Eliminar',
            danger: true,
          });
          if (!ok) return;
          await ctx.db.remove('categories', cat.id);
          ctx.eventBus.emit('data:changed', { store: 'categories' });
          draw();
        });
      });

      // Exports / Imports
      container.querySelector('#btn-export-enc')?.addEventListener('click', async () => {
        const pwd = await askPasswordSheet(
          'Exportar backup cifrado',
          'Elegí una contraseña segura. Sin ella no se podrá descifrar el archivo.',
          ctx
        );
        if (!pwd) return;
        const data = await ctx.db.exportAllData();
        const encrypted = await encryptBackup(data, pwd);
        const stamp = ctx.format.todayISO();
        downloadTextFile(`kubo-backup-${stamp}.kubo.enc`, encrypted, 'application/octet-stream');
        ctx.modal.showToast('Backup cifrado descargado', 'success');
      });

      container.querySelector('#input-import-enc')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const pwd = await askPasswordSheet(
          'Restaurar backup cifrado',
          `Ingresá la contraseña para descifrar "${file.name}".`,
          ctx
        );
        if (!pwd) return;
        try {
          const text = await file.text();
          const data = await decryptBackup(text, pwd);
          const ok = await ctx.modal.confirmDialog({
            title: 'Confirmar restauración',
            message: 'Esto reemplazará tus datos locales actuales con los del backup cifrado.',
            confirmText: 'Restaurar',
            danger: true,
          });
          if (!ok) return;
          await ctx.db.importAllData(data, { replace: true });
          ctx.eventBus.emit('data:changed', { store: 'all' });
          ctx.modal.showToast('Backup restaurado correctamente', 'success');
          ctx.refresh?.();
        } catch (err) {
          ctx.modal.showToast(err.message, 'error', 4500);
        } finally {
          e.target.value = '';
        }
      });

      container.querySelector('#btn-export-json')?.addEventListener('click', async () => {
        const data = await ctx.db.exportAllData();
        downloadTextFile(`kubo-backup-${ctx.format.todayISO()}.json`, JSON.stringify(data, null, 2));
        ctx.modal.showToast('JSON exportado', 'success');
      });

      container.querySelector('#input-import-json')?.addEventListener('change', async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const data = JSON.parse(await file.text());
          const ok = await ctx.modal.confirmDialog({
            title: 'Importar JSON',
            message: '¿Reemplazar tus datos actuales con este archivo JSON?',
            confirmText: 'Importar',
            danger: true,
          });
          if (!ok) return;
          await ctx.db.importAllData(data, { replace: true });
          ctx.eventBus.emit('data:changed', { store: 'all' });
          ctx.modal.showToast('Datos importados correctamente', 'success');
          ctx.refresh?.();
        } catch (err) {
          ctx.modal.showToast(`JSON inválido: ${err.message}`, 'error');
        } finally {
          e.target.value = '';
        }
      });

      // Google Drive Bridge Backup
      container.querySelector('#btn-drive-push')?.addEventListener('click', async () => {
        const pwd = await askPasswordSheet(
          'Subir backup cifrado a Drive',
          'Los datos se cifran localmente con AES-256-GCM antes de enviarse a tu Google Drive.',
          ctx
        );
        if (!pwd) return;
        try {
          const data = await ctx.db.exportAllData();
          const encrypted = await encryptBackup(data, pwd);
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
          ctx.modal.showToast('Backup cifrado guardado en Google Drive', 'success');
        } catch (err) {
          ctx.modal.showToast(`Error al subir: ${err.message}`, 'error', 4500);
        }
      });

      container.querySelector('#btn-drive-pull')?.addEventListener('click', async () => {
        try {
          const sep = bridge.url.includes('?') ? '&' : '?';
          const res = await fetch(
            `${bridge.url}${sep}action=download_backup&token=${encodeURIComponent(bridge.token)}`
          );
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const text = await res.text();
          let envelope = text;
          try {
            const wrapped = JSON.parse(text);
            if (wrapped && wrapped.payload) envelope = wrapped.payload;
          } catch {
            // texto directo
          }
          const pwd = await askPasswordSheet(
            'Restaurar desde Google Drive',
            'Ingresá la contraseña usada al subir el backup cifrado.',
            ctx
          );
          if (!pwd) return;
          const data = await decryptBackup(envelope, pwd);
          const ok = await ctx.modal.confirmDialog({
            title: 'Restaurar datos desde Drive',
            message: 'Esto reemplazará tus datos locales con el backup descargado.',
            confirmText: 'Restaurar',
            danger: true,
          });
          if (!ok) return;
          await ctx.db.importAllData(data, { replace: true });
          ctx.eventBus.emit('data:changed', { store: 'all' });
          ctx.modal.showToast('Backup restaurado desde Drive', 'success');
          ctx.refresh?.();
        } catch (err) {
          ctx.modal.showToast(`Error al restaurar: ${err.message}`, 'error', 4500);
        }
      });

      // Auto-Sync PC <-> Celular
      container.querySelector('#btn-save-autosync')?.addEventListener('click', async () => {
        const enabled = container.querySelector('#chk-cloud-autosync')?.checked === true;
        const passphrase = container.querySelector('#input-cloud-pass')?.value || '';
        if (enabled && passphrase.length < 4) {
          ctx.modal.showToast('Ingresá una clave de al menos 4 caracteres.', 'warning');
          return;
        }
        const deviceId = await getOrCreateDeviceId(ctx.db);
        await ctx.db.setSetting('cloudSync', {
          ...cloudSync,
          enabled,
          passphrase,
          deviceId,
        });
        ctx.modal.showToast(
          enabled ? 'Auto-Sync PC ↔ Celular activado' : 'Auto-Sync desactivado',
          'success'
        );
        draw();
      });

      container.querySelector('#btn-run-autosync')?.addEventListener('click', async () => {
        const passphrase = container.querySelector('#input-cloud-pass')?.value || cloudSync.passphrase || '';
        if (!passphrase || passphrase.length < 4) {
          ctx.modal.showToast('Ingresá la clave de cifrado compartida.', 'warning');
          return;
        }
        const pullRes = await pullCloudSync(ctx, { force: false, silent: false, passphraseOverride: passphrase });
        if (pullRes?.ok && pullRes.updated) {
          ctx.refresh?.();
          return;
        }
        if (pullRes?.empty || (pullRes?.ok && !pullRes.updated)) {
          await pushCloudSync(ctx, { silent: false, passphraseOverride: passphrase });
          draw();
        }
      });

      // Demo & Wipe
      container.querySelector('#btn-load-demo')?.addEventListener('click', async () => {
        const ok = await ctx.modal.confirmDialog({
          title: 'Cargar datos demo',
          message: 'Se reemplazarán los datos actuales por el conjunto de demostración en español.',
          confirmText: 'Cargar demo',
        });
        if (!ok) return;
        await ctx.seed.loadDemoData({ replace: true });
        ctx.eventBus.emit('data:changed', { store: 'all' });
        ctx.modal.showToast('Datos de demostración cargados', 'success');
        ctx.navigate('dashboard');
      });

      container.querySelector('#btn-wipe-all')?.addEventListener('click', async () => {
        const ok = await ctx.modal.confirmDialog({
          title: 'Borrar todos los datos',
          message: 'Esta acción eliminará todas tus cuentas, movimientos, presupuestos, reglas y capturas locales.',
          confirmText: 'Borrar todo',
          danger: true,
        });
        if (!ok) return;
        await ctx.db.clearAllData();
        await ctx.seed.ensureDefaultCategories();
        ctx.eventBus.emit('data:changed', { store: 'all' });
        ctx.modal.showToast('Todos los datos fueron borrados', 'info');
        ctx.refresh?.();
      });
    }

    await draw();
  },
};
