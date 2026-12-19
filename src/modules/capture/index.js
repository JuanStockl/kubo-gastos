/**
 * Módulo de Captura Automática (Android / Gmail / Share Target) para Kubo.
 * Incluye widget en dashboard para ítems pendientes, bandeja de aprobación,
 * probador de texto en vivo y sincronización con Google Apps Script Bridge.
 */

import { parseBankText } from './textParser.js';
import { applyRules } from '../rules/engine.js';

const STATUS_BADGE = {
  pending: { label: 'Pendiente', cls: 'badge-warning' },
  approved: { label: 'Aprobado', cls: 'badge-income' },
  dismissed: { label: 'Descartado', cls: '' },
};

const pendingCapturesWidget = {
  id: 'pending-captures',
  title: 'Capturas pendientes',
  order: 15,
  async render(container, ctx) {
    const inbox = await ctx.db.getAll('captureInbox');
    const pending = inbox.filter((i) => i.status === 'pending');
    if (pending.length === 0) {
      container.innerHTML = '';
      return;
    }

    const esc = ctx.format.escapeHtml;
    const latest = pending.slice(0, 2);
    container.innerHTML = `
      <div class="alert-banner warning" style="flex-direction:column; gap:10px;">
        <div class="space-between" style="width:100%;">
          <div class="row" style="gap:8px;">
            ${ctx.ui.iconSvg('inbox', 18)}
            <strong>${pending.length} captura(s) pendiente(s) de revisión</strong>
          </div>
          <button type="button" class="btn btn-sm btn-primary" data-go-capture>Revisar</button>
        </div>
        <div class="stack-sm" style="width:100%; gap:4px;">
          ${latest.map((item) => `
            <div class="text-xs muted truncate">
              • ${esc(item.parsed?.merchant || item.rawText)}
              ${item.parsed?.amount ? ` (${esc(ctx.format.formatMoney(item.parsed.amount, ctx.state?.currency))})` : ''}
            </div>
          `).join('')}
        </div>
      </div>
    `;
    container.querySelector('[data-go-capture]')?.addEventListener('click', () => ctx.navigate('capture'));
  },
};

function openEditCaptureSheet(item, snapshot, ctx, onApproved) {
  const esc = ctx.format.escapeHtml;
  const parsed = item.parsed || {};
  const accounts = snapshot.accounts.filter((a) => !a.archived);
  const categories = snapshot.categories;

  const body = document.createElement('div');
  body.className = 'stack';
  body.innerHTML = `
    <div class="card-subtle text-xs muted" style="white-space:pre-wrap;">${esc(item.rawText)}</div>
    <div class="grid-2">
      <div class="field">
        <label class="label" for="cap-merchant">Comercio</label>
        <input class="input" id="cap-merchant" type="text" value="${esc(parsed.merchant || '')}" />
      </div>
      <div class="field">
        <label class="label" for="cap-amount">Monto</label>
        <input class="input" id="cap-amount" type="text" value="${parsed.amount ? (parsed.amount / 100).toFixed(2) : ''}" />
      </div>
      <div class="field">
        <label class="label" for="cap-date">Fecha</label>
        <input class="input" id="cap-date" type="date" value="${esc(parsed.date || ctx.format.todayISO())}" />
      </div>
      <div class="field">
        <label class="label" for="cap-kind">Tipo</label>
        <select class="select" id="cap-kind">
          ${Object.values(ctx.format.TRANSACTION_KINDS).map((tk) => `<option value="${esc(tk.id)}" ${parsed.kind === tk.id ? 'selected' : ''}>${esc(tk.label)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="label" for="cap-account">Cuenta</label>
        <select class="select" id="cap-account">
          ${accounts.map((a) => `<option value="${esc(a.id)}" ${parsed.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="label" for="cap-method">Medio de pago</label>
        <select class="select" id="cap-method">
          ${Object.values(ctx.format.PAYMENT_METHODS).map((pm) => `<option value="${esc(pm.id)}" ${parsed.paymentMethod === pm.id ? 'selected' : ''}>${esc(pm.label)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="label" for="cap-category">Categoría</label>
        <select class="select" id="cap-category">
          <option value="">(Sin categoría)</option>
          ${categories.map((c) => `<option value="${esc(c.id)}" ${parsed.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
      </div>
      <div class="field">
        <label class="label" for="cap-installments">Cuotas</label>
        <input class="input" id="cap-installments" type="number" min="1" max="60" value="${esc(parsed.installmentTotal || 1)}" />
      </div>
    </div>
  `;

  const footer = document.createElement('div');
  footer.className = 'row';
  footer.innerHTML = `
    <button type="button" class="btn btn-ghost" data-cancel>Cancelar</button>
    <button type="button" class="btn btn-primary" data-approve>Aprobar y guardar</button>
  `;

  const sheet = ctx.modal.openSheet({ title: 'Revisar captura', body, footer });
  footer.querySelector('[data-cancel]').addEventListener('click', () => sheet.close());
  footer.querySelector('[data-approve]').addEventListener('click', async () => {
    const amount = ctx.format.parseMoneyToCents(body.querySelector('#cap-amount').value);
    const merchant = body.querySelector('#cap-merchant').value.trim();
    const accountId = body.querySelector('#cap-account').value;
    if (!amount || amount <= 0 || !merchant || !accountId) {
      ctx.modal.showToast('Completá comercio, monto válido y cuenta.', 'warning');
      return;
    }

    const txInput = {
      kind: body.querySelector('#cap-kind').value,
      paymentMethod: body.querySelector('#cap-method').value,
      accountId,
      categoryId: body.querySelector('#cap-category').value || null,
      merchant,
      amount,
      date: body.querySelector('#cap-date').value || ctx.format.todayISO(),
      installmentTotal: Math.max(1, Number(body.querySelector('#cap-installments').value) || 1),
      source: item.source === 'email' ? 'email' : 'android',
      notes: item.sourceApp ? `Capturado de ${item.sourceApp}` : 'Capturado automáticamente',
      tags: Array.isArray(parsed.tags) ? parsed.tags : [],
    };

    await ctx.ledger.createTransaction(txInput, {
      accounts: snapshot.accounts,
      rules: snapshot.rules,
      applyRulesFn: applyRules,
    });
    await ctx.db.put('captureInbox', { ...item, status: 'approved', parsed: { ...parsed, ...txInput } });
    ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
    ctx.modal.showToast('Movimiento aprobado y guardado', 'success');
    sheet.close();
    onApproved();
  });
}

export default {
  id: 'capture',
  name: 'Captura Automática',
  description: 'Recibí y aprobá notificaciones de bancos/billeteras desde Android, Gmail o compartir.',
  icon: 'inbox',
  core: false,
  enabledByDefault: true,
  nav: { label: 'Captura', order: 8, location: 'more' },
  dashboardWidgets: [pendingCapturesWidget],

  async render(container, ctx) {
    const esc = ctx.format.escapeHtml;
    let activeTab = 'inbox'; // 'inbox' | 'sandbox' | 'connect'
    let statusFilter = 'pending'; // 'pending' | 'approved' | 'dismissed' | 'all'
    let sandboxText = 'Compra aprobada por $ 18.450,00 en FARMACITY con tu Visa terminada en 4512 en 3 cuotas sin interés';

    async function approveItem(item, snapshot) {
      const p = item.parsed || {};
      const accounts = snapshot.accounts.filter((a) => !a.archived);
      const accountId = p.accountId || accounts[0]?.id;
      if (!p.amount || p.amount <= 0 || !accountId) {
        openEditCaptureSheet(item, snapshot, ctx, draw);
        return false;
      }

      await ctx.ledger.createTransaction(
        {
          kind: p.kind || 'expense',
          paymentMethod: p.paymentMethod || 'other',
          accountId,
          categoryId: p.categoryId || null,
          merchant: p.merchant || 'Movimiento capturado',
          amount: p.amount,
          date: p.date || ctx.format.todayISO(),
          installmentTotal: p.installmentTotal || 1,
          source: item.source === 'email' ? 'email' : 'android',
          notes: item.sourceApp ? `Capturado de ${item.sourceApp}` : 'Capturado automáticamente',
          tags: Array.isArray(p.tags) ? p.tags : [],
        },
        {
          accounts: snapshot.accounts,
          rules: snapshot.rules,
          applyRulesFn: applyRules,
        }
      );

      await ctx.db.put('captureInbox', { ...item, status: 'approved' });
      return true;
    }

    async function draw() {
      const snapshot = await ctx.state.loadSnapshot();
      const { captureInbox, accounts, categories, currency } = snapshot;
      const bridge = snapshot.settings?.bridge || { url: '', token: '', lastSyncAt: null };

      const sortedInbox = [...captureInbox].sort((a, b) =>
        String(b.receivedAt || '').localeCompare(String(a.receivedAt || ''))
      );
      const pendingItems = sortedInbox.filter((i) => i.status === 'pending');
      const filteredItems = statusFilter === 'all'
        ? sortedInbox
        : sortedInbox.filter((i) => i.status === statusFilter);

      const sandboxParsed = parseBankText(sandboxText, {
        accounts,
        defaultDate: ctx.format.todayISO(),
      });
      const sandboxRuled = applyRules(
        {
          merchant: sandboxParsed.merchant,
          amount: sandboxParsed.amount || 0,
          paymentMethod: sandboxParsed.paymentMethod,
          accountId: sandboxParsed.accountId || '',
          source: 'android',
          kind: sandboxParsed.kind,
          tags: [],
        },
        snapshot.rules
      );

      container.innerHTML = `
        <div class="stack">
          <div class="page-header">
            <div>
              <h1>Captura automática</h1>
              <p class="muted text-sm">${pendingItems.length} pendiente(s) de revisión desde Android, Gmail o compartir.</p>
            </div>
            ${bridge.url ? `
              <button type="button" class="btn btn-primary btn-sm" id="btn-sync-bridge-top">
                ${ctx.ui.iconSvg('rotate-ccw', 15)} Sincronizar ahora
              </button>
            ` : ''}
          </div>

          <div class="tabs">
            <button type="button" class="tab ${activeTab === 'inbox' ? 'active' : ''}" data-cap-tab="inbox">Bandeja (${pendingItems.length})</button>
            <button type="button" class="tab ${activeTab === 'sandbox' ? 'active' : ''}" data-cap-tab="sandbox">Probar Texto</button>
            <button type="button" class="tab ${activeTab === 'connect' ? 'active' : ''}" data-cap-tab="connect">Conectar</button>
          </div>

          ${activeTab === 'inbox' ? `
            <div class="space-between" style="flex-wrap:wrap;">
              <div class="filter-bar" style="margin:0;">
                ${[
                  { id: 'pending', label: `Pendientes (${pendingItems.length})` },
                  { id: 'approved', label: 'Aprobados' },
                  { id: 'dismissed', label: 'Descartados' },
                  { id: 'all', label: 'Todos' },
                ].map((f) => `<button type="button" class="pill ${statusFilter === f.id ? 'active' : ''}" data-status-filter="${f.id}">${esc(f.label)}</button>`).join('')}
              </div>
              ${statusFilter === 'pending' && pendingItems.length > 1 ? `
                <button type="button" class="btn btn-sm btn-primary" id="btn-approve-all">Aprobar todos (${pendingItems.length})</button>
              ` : ''}
            </div>

            ${filteredItems.length === 0 ? ctx.ui.renderEmptyState({
              icon: 'inbox',
              title: 'No hay capturas en esta vista',
              message: 'Probá pegar una notificación bancaria en "Probar Texto" o conectá tu puente Android/Gmail.',
              actionHtml: `<button type="button" class="btn btn-primary" id="btn-go-sandbox">Probar Texto</button>`,
            }) : `
              <div class="stack-sm">
                ${filteredItems.map((item) => {
                  const p = item.parsed || {};
                  const st = STATUS_BADGE[item.status] || STATUS_BADGE.pending;
                  const acc = accounts.find((a) => a.id === p.accountId);
                  return `
                    <div class="card stack-sm">
                      <div class="space-between" style="align-items:flex-start;">
                        <div class="stack-sm" style="gap:4px; min-width:0; flex:1;">
                          <div class="row-wrap" style="gap:6px;">
                            <span class="badge ${st.cls}">${esc(st.label)}</span>
                            <span class="badge">${esc(item.sourceApp || item.source || 'android')}</span>
                            ${p.installmentTotal ? `<span class="badge badge-credit">${p.installmentTotal} cuotas</span>` : ''}
                          </div>
                          <strong class="truncate">${esc(p.merchant || 'Sin comercio')}</strong>
                          <p class="muted text-xs" style="white-space:pre-wrap; word-break:break-word;">${esc(item.rawText)}</p>
                          <div class="row-wrap text-xs muted" style="gap:8px;">
                            ${acc ? `<span>Cuenta: <strong>${esc(acc.name)}</strong></span>` : `<span style="color:var(--warning);">Sin cuenta asignada</span>`}
                            <span>${esc(ctx.format.formatDate(p.date || ctx.format.todayISO()))}</span>
                          </div>
                        </div>
                        <div class="movement-amount tabular ${p.kind === 'income' ? 'amount-pos' : 'amount-neg'}">
                          ${p.amount ? `${p.kind === 'income' ? '+' : '-'}${esc(ctx.format.formatMoney(p.amount, currency))}` : '—'}
                        </div>
                      </div>
                      ${item.status === 'pending' ? `
                        <div class="row-wrap" style="justify-content:flex-end; gap:6px;">
                          <button type="button" class="btn btn-sm btn-danger-soft" data-dismiss="${esc(item.id)}">Descartar</button>
                          <button type="button" class="btn btn-sm" data-edit-cap="${esc(item.id)}">Editar</button>
                          <button type="button" class="btn btn-sm btn-primary" data-approve-one="${esc(item.id)}">Aprobar</button>
                        </div>
                      ` : ''}
                    </div>
                  `;
                }).join('')}
              </div>
            `}
          ` : ''}

          ${activeTab === 'sandbox' ? `
            <div class="card stack">
              <div class="field">
                <label class="label" for="sandbox-raw-text">Pegá una notificación bancaria o email de compra</label>
                <textarea class="textarea" id="sandbox-raw-text" rows="4">${esc(sandboxText)}</textarea>
              </div>
              <div class="row-wrap">
                <button type="button" class="btn btn-sm" data-sample="credit">Ej: Crédito cuotas</button>
                <button type="button" class="btn btn-sm" data-sample="debit">Ej: Débito</button>
                <button type="button" class="btn btn-sm" data-sample="mp-in">Ej: Transfer. recibida</button>
                <button type="button" class="btn btn-sm" data-sample="mp-out">Ej: Transfer. enviada</button>
              </div>
              <div class="card-subtle stack-sm" id="sandbox-preview">
                <div class="space-between">
                  <strong>Resultado extraído</strong>
                  <span class="badge ${sandboxParsed.confidence >= 0.7 ? 'badge-income' : 'badge-warning'}">Confianza ${Math.round(sandboxParsed.confidence * 100)}%</span>
                </div>
                <div class="grid-2 text-sm">
                  <div><span class="muted">Monto:</span> <strong class="tabular">${sandboxParsed.amount ? esc(ctx.format.formatMoney(sandboxParsed.amount, currency)) : 'No detectado'}</strong></div>
                  <div><span class="muted">Comercio:</span> <strong>${esc(sandboxRuled.transaction.merchant)}</strong></div>
                  <div><span class="muted">Tipo:</span> <strong>${esc(ctx.format.TRANSACTION_KINDS[sandboxParsed.kind]?.label || sandboxParsed.kind)}</strong></div>
                  <div><span class="muted">Medio:</span> <strong>${esc(ctx.format.PAYMENT_METHODS[sandboxParsed.paymentMethod]?.label || sandboxParsed.paymentMethod)}</strong></div>
                  <div><span class="muted">Fecha:</span> <strong class="tabular">${esc(sandboxParsed.date)}</strong></div>
                  <div><span class="muted">Cuenta:</span> <strong>${esc(accounts.find((a) => a.id === sandboxParsed.accountId)?.name || (sandboxParsed.last4 ? `Terminación ${sandboxParsed.last4}` : 'Sin coincidencia'))}</strong></div>
                  <div><span class="muted">Cuotas:</span> <strong>${sandboxParsed.installmentTotal || 1}</strong></div>
                  <div><span class="muted">Categoría (regla):</span> <strong>${esc(categories.find((c) => c.id === sandboxRuled.transaction.categoryId)?.name || '—')}</strong></div>
                </div>
              </div>
              <div class="row-wrap" style="justify-content:flex-end;">
                <button type="button" class="btn" id="btn-queue-sandbox">Enviar a Bandeja</button>
                <button type="button" class="btn btn-primary" id="btn-save-sandbox">Guardar movimiento ya</button>
              </div>
            </div>
          ` : ''}

          ${activeTab === 'connect' ? `
            <div class="card stack">
              <div>
                <h2>Puente Google Apps Script ($0)</h2>
                <p class="muted text-sm">Conectá tu Web App personal de Google Apps Script para sincronizar alertas de Gmail y notificaciones Android (MacroDroid/Tasker) sin servidores ni costos.</p>
              </div>
              <div class="grid-2">
                <div class="field">
                  <label class="label" for="bridge-url">URL de la Web App (Apps Script)</label>
                  <input class="input" id="bridge-url" type="url" value="${esc(bridge.url || '')}" placeholder="https://script.google.com/macros/s/.../exec" />
                </div>
                <div class="field">
                  <label class="label" for="bridge-token">Token secreto</label>
                  <input class="input" id="bridge-token" type="password" value="${esc(bridge.token || '')}" placeholder="Tu clave secreta" />
                </div>
              </div>
              <div class="space-between" style="flex-wrap:wrap;">
                <span class="muted text-xs">${bridge.lastSyncAt ? `Última sincronización: ${esc(new Date(bridge.lastSyncAt).toLocaleString('es-AR'))}` : 'Todavía no se sincronizó.'}</span>
                <div class="row-wrap">
                  <button type="button" class="btn" id="btn-save-bridge">Guardar conexión</button>
                  <button type="button" class="btn btn-primary" id="btn-sync-bridge">${ctx.ui.iconSvg('rotate-ccw', 15)} Sincronizar ahora</button>
                </div>
              </div>
            </div>

            <div class="card stack-sm">
              <h3>Guías de configuración rápida</h3>
              <p class="muted text-sm">Encontrarás los archivos listos para copiar dentro del proyecto:</p>
              <div class="list">
                <div class="list-item" style="flex-direction:column; align-items:flex-start; gap:2px;">
                  <strong class="text-sm">Gmail + Google Drive ($0)</strong>
                  <span class="muted text-xs"><code>automations/google-apps-script/inbox_bridge.gs</code> y <code>README.md</code></span>
                </div>
                <div class="list-item" style="flex-direction:column; align-items:flex-start; gap:2px;">
                  <strong class="text-sm">Android MacroDroid / Tasker</strong>
                  <span class="muted text-xs"><code>automations/android/macrodroid_guide.md</code> y <code>macrodroid_webhook_payload.json</code></span>
                </div>
              </div>
            </div>
          ` : ''}
        </div>
      `;

      // Handlers
      container.querySelectorAll('[data-cap-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          activeTab = btn.dataset.capTab;
          draw();
        });
      });

      container.querySelectorAll('[data-status-filter]').forEach((btn) => {
        btn.addEventListener('click', () => {
          statusFilter = btn.dataset.statusFilter;
          draw();
        });
      });

      container.querySelector('#btn-go-sandbox')?.addEventListener('click', () => {
        activeTab = 'sandbox';
        draw();
      });

      container.querySelectorAll('[data-dismiss]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = captureInbox.find((i) => i.id === btn.dataset.dismiss);
          if (!item) return;
          await ctx.db.put('captureInbox', { ...item, status: 'dismissed' });
          ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
          ctx.modal.showToast('Captura descartada', 'info');
          draw();
        });
      });

      container.querySelectorAll('[data-edit-cap]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = captureInbox.find((i) => i.id === btn.dataset.editCap);
          if (item) openEditCaptureSheet(item, snapshot, ctx, draw);
        });
      });

      container.querySelectorAll('[data-approve-one]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const item = captureInbox.find((i) => i.id === btn.dataset.approveOne);
          if (!item) return;
          const ok = await approveItem(item, snapshot);
          if (ok) {
            ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
            ctx.modal.showToast('Movimiento aprobado', 'success');
            draw();
          }
        });
      });

      container.querySelector('#btn-approve-all')?.addEventListener('click', async () => {
        let approved = 0;
        let skipped = 0;
        for (const item of pendingItems) {
          const p = item.parsed || {};
          const accId = p.accountId || accounts[0]?.id;
          if (!p.amount || !accId) {
            skipped++;
            continue;
          }
          await ctx.ledger.createTransaction(
            {
              kind: p.kind || 'expense',
              paymentMethod: p.paymentMethod || 'other',
              accountId: accId,
              categoryId: p.categoryId || null,
              merchant: p.merchant || 'Movimiento capturado',
              amount: p.amount,
              date: p.date || ctx.format.todayISO(),
              installmentTotal: p.installmentTotal || 1,
              source: item.source === 'email' ? 'email' : 'android',
              notes: item.sourceApp ? `Capturado de ${item.sourceApp}` : 'Capturado automáticamente',
              tags: Array.isArray(p.tags) ? p.tags : [],
            },
            { accounts: snapshot.accounts, rules: snapshot.rules, applyRulesFn: applyRules }
          );
          await ctx.db.put('captureInbox', { ...item, status: 'approved' });
          approved++;
        }
        ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
        ctx.modal.showToast(
          `Aprobados: ${approved}${skipped ? ` · Pendientes de editar: ${skipped}` : ''}`,
          approved ? 'success' : 'warning'
        );
        draw();
      });

      // Sandbox
      const SAMPLES = {
        credit: 'Compra aprobada por $ 18.450,00 en FARMACITY con tu Visa terminada en 4512 en 3 cuotas sin interés',
        debit: 'Compra con débito por $ 9.200,50 en YPF ESTACION con tarjeta Galicia ****1122',
        'mp-in': 'Mercado Pago: ¡Recibiste una transferencia de Juan Pérez por $ 25.000!',
        'mp-out': 'Transferiste $ 12.500,00 a Panadería Don José desde tu cuenta Mercado Pago',
      };
      container.querySelectorAll('[data-sample]').forEach((btn) => {
        btn.addEventListener('click', () => {
          sandboxText = SAMPLES[btn.dataset.sample] || '';
          draw();
        });
      });

      container.querySelector('#sandbox-raw-text')?.addEventListener('input', (e) => {
        sandboxText = e.target.value;
        const p = parseBankText(sandboxText, { accounts, defaultDate: ctx.format.todayISO() });
        const r = applyRules(
          { merchant: p.merchant, amount: p.amount || 0, paymentMethod: p.paymentMethod, accountId: p.accountId || '', source: 'android', kind: p.kind, tags: [] },
          snapshot.rules
        );
        const box = container.querySelector('#sandbox-preview');
        if (box) {
          box.innerHTML = `
            <div class="space-between">
              <strong>Resultado extraído</strong>
              <span class="badge ${p.confidence >= 0.7 ? 'badge-income' : 'badge-warning'}">Confianza ${Math.round(p.confidence * 100)}%</span>
            </div>
            <div class="grid-2 text-sm">
              <div><span class="muted">Monto:</span> <strong class="tabular">${p.amount ? esc(ctx.format.formatMoney(p.amount, currency)) : 'No detectado'}</strong></div>
              <div><span class="muted">Comercio:</span> <strong>${esc(r.transaction.merchant)}</strong></div>
              <div><span class="muted">Tipo:</span> <strong>${esc(ctx.format.TRANSACTION_KINDS[p.kind]?.label || p.kind)}</strong></div>
              <div><span class="muted">Medio:</span> <strong>${esc(ctx.format.PAYMENT_METHODS[p.paymentMethod]?.label || p.paymentMethod)}</strong></div>
              <div><span class="muted">Fecha:</span> <strong class="tabular">${esc(p.date)}</strong></div>
              <div><span class="muted">Cuenta:</span> <strong>${esc(accounts.find((a) => a.id === p.accountId)?.name || (p.last4 ? `Terminación ${p.last4}` : 'Sin coincidencia'))}</strong></div>
              <div><span class="muted">Cuotas:</span> <strong>${p.installmentTotal || 1}</strong></div>
              <div><span class="muted">Categoría (regla):</span> <strong>${esc(categories.find((c) => c.id === r.transaction.categoryId)?.name || '—')}</strong></div>
            </div>
          `;
        }
      });

      container.querySelector('#btn-queue-sandbox')?.addEventListener('click', async () => {
        const parsed = parseBankText(sandboxText, { accounts, defaultDate: ctx.format.todayISO() });
        const item = {
          id: ctx.db.uid('cap'),
          rawText: sandboxText,
          source: 'share',
          sourceApp: 'Prueba manual',
          receivedAt: new Date().toISOString(),
          status: 'pending',
          parsed,
        };
        await ctx.db.put('captureInbox', item);
        ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
        ctx.modal.showToast('Enviado a la bandeja', 'success');
        activeTab = 'inbox';
        statusFilter = 'pending';
        draw();
      });

      container.querySelector('#btn-save-sandbox')?.addEventListener('click', async () => {
        const parsed = parseBankText(sandboxText, { accounts, defaultDate: ctx.format.todayISO() });
        const accountId = parsed.accountId || accounts[0]?.id;
        if (!parsed.amount || !accountId) {
          ctx.modal.showToast('No se detectó monto o no hay cuentas activas.', 'warning');
          return;
        }
        await ctx.ledger.createTransaction(
          {
            kind: parsed.kind,
            paymentMethod: parsed.paymentMethod,
            accountId,
            merchant: parsed.merchant,
            amount: parsed.amount,
            date: parsed.date,
            installmentTotal: parsed.installmentTotal || 1,
            source: 'android',
            tags: [],
          },
          { accounts: snapshot.accounts, rules: snapshot.rules, applyRulesFn: applyRules }
        );
        ctx.modal.showToast('Movimiento guardado desde texto', 'success');
        draw();
      });

      // Bridge connect & sync
      const syncBridge = async (url, token) => {
        if (!url || !token) {
          ctx.modal.showToast('Configurá la URL y el token secreto primero.', 'warning');
          return;
        }
        try {
          const sep = url.includes('?') ? '&' : '?';
          const res = await fetch(`${url}${sep}action=inbox&token=${encodeURIComponent(token)}`);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = await res.json();
          const remoteItems = Array.isArray(data?.items) ? data.items : [];

          if (remoteItems.length === 0) {
            await ctx.db.setSetting('bridge', { url, token, lastSyncAt: new Date().toISOString() });
            ctx.modal.showToast('No hay capturas nuevas para sincronizar.', 'info');
            draw();
            return;
          }

          const existingIds = new Set(captureInbox.map((i) => i.id));
          const toInsert = [];
          const syncedIds = [];

          for (const ri of remoteItems) {
            const id = String(ri.id || ctx.db.uid('cap'));
            syncedIds.push(id);
            if (existingIds.has(id)) continue;
            const parsed = parseBankText(ri.rawText || ri.text || '', {
              accounts,
              defaultDate: ri.receivedAt ? String(ri.receivedAt).slice(0, 10) : ctx.format.todayISO(),
            });
            toInsert.push({
              id,
              rawText: String(ri.rawText || ri.text || ''),
              source: ri.source === 'email' ? 'email' : 'android',
              sourceApp: ri.sourceApp || '',
              receivedAt: ri.receivedAt || new Date().toISOString(),
              status: 'pending',
              parsed,
            });
          }

          if (toInsert.length > 0) {
            await ctx.db.putMany('captureInbox', toInsert);
          }

          // Marcar como sincronizadas en Google Sheets
          await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify({ action: 'mark_synced', token, ids: syncedIds }),
          }).catch(() => {});

          await ctx.db.setSetting('bridge', { url, token, lastSyncAt: new Date().toISOString() });
          ctx.eventBus.emit('capture:synced', { count: toInsert.length });
          ctx.eventBus.emit('data:changed', { store: 'captureInbox' });
          ctx.modal.showToast(`Se sincronizaron ${toInsert.length} captura(s) nueva(s).`, 'success');
          draw();
        } catch (err) {
          ctx.modal.showToast(`Error al sincronizar: ${err.message}`, 'error', 4500);
        }
      };

      container.querySelector('#btn-save-bridge')?.addEventListener('click', async () => {
        const url = container.querySelector('#bridge-url').value.trim();
        const token = container.querySelector('#bridge-token').value.trim();
        await ctx.db.setSetting('bridge', { url, token, lastSyncAt: bridge.lastSyncAt || null });
        ctx.eventBus.emit('settings:changed', { key: 'bridge' });
        ctx.modal.showToast('Conexión guardada', 'success');
        draw();
      });

      container.querySelector('#btn-sync-bridge')?.addEventListener('click', () => {
        const url = container.querySelector('#bridge-url').value.trim();
        const token = container.querySelector('#bridge-token').value.trim();
        syncBridge(url, token);
      });

      container.querySelector('#btn-sync-bridge-top')?.addEventListener('click', () => {
        syncBridge(bridge.url, bridge.token);
      });
    }

    await draw();
  },
};
