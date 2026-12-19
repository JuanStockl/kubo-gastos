/**
 * Módulo de Reglas Automáticas para Kubo.
 * CRUD completo, reordenamiento de prioridad, switch activar/desactivar,
 * probador en vivo contra texto o historial y aplicación masiva al historial.
 */

import { applyRules, evaluateRule } from './engine.js';

const FIELD_OPTIONS = [
  { id: 'merchant', label: 'Comercio' },
  { id: 'notes', label: 'Notas' },
  { id: 'amount', label: 'Monto (centavos)' },
  { id: 'paymentMethod', label: 'Medio de pago' },
  { id: 'accountId', label: 'Cuenta' },
  { id: 'source', label: 'Origen' },
];

const OP_OPTIONS = [
  { id: 'contains', label: 'contiene' },
  { id: 'equals', label: 'es igual a' },
  { id: 'regex', label: 'regex' },
  { id: 'gt', label: 'mayor que (>)' },
  { id: 'lt', label: 'menor que (<)' },
];

const SOURCE_OPTIONS = [
  { id: 'manual', label: 'Manual' },
  { id: 'csv', label: 'CSV' },
  { id: 'excel', label: 'Excel' },
  { id: 'pdf', label: 'PDF' },
  { id: 'android', label: 'Android' },
  { id: 'email', label: 'Email' },
  { id: 'recurring', label: 'Recurrente' },
];

function summarizeCondition(cond, accounts, esc) {
  const fieldLabel = FIELD_OPTIONS.find((f) => f.id === cond.field)?.label || cond.field;
  const opLabel = OP_OPTIONS.find((o) => o.id === cond.op)?.label || cond.op;
  let valDisplay = String(cond.value ?? '');
  if (cond.field === 'accountId') {
    const acc = accounts.find((a) => a.id === cond.value);
    if (acc) valDisplay = acc.name;
  } else if (cond.field === 'amount' && /^\d+$/.test(valDisplay)) {
    valDisplay = `${(Number(valDisplay) / 100).toFixed(2)}`;
  }
  return `<span class="badge">${esc(fieldLabel)} ${esc(opLabel)} <strong>${esc(valDisplay)}</strong></span>`;
}

function summarizeActions(actions = {}, categories, accounts, format) {
  const esc = format.escapeHtml;
  const parts = [];
  if (actions.setCategoryId) {
    const cat = categories.find((c) => c.id === actions.setCategoryId);
    parts.push(`<span class="badge badge-primary">Cat: ${esc(cat ? cat.name : actions.setCategoryId)}</span>`);
  }
  if (actions.setMerchant) {
    parts.push(`<span class="badge">Renombrar: ${esc(actions.setMerchant)}</span>`);
  }
  if (actions.setPaymentMethod) {
    const pm = format.PAYMENT_METHODS[actions.setPaymentMethod];
    parts.push(`<span class="badge badge-info">Medio: ${esc(pm ? pm.shortLabel : actions.setPaymentMethod)}</span>`);
  }
  if (actions.setKind) {
    const tk = format.TRANSACTION_KINDS[actions.setKind];
    parts.push(`<span class="badge badge-warning">Tipo: ${esc(tk ? tk.label : actions.setKind)}</span>`);
  }
  if (actions.setAccountId) {
    const acc = accounts.find((a) => a.id === actions.setAccountId);
    parts.push(`<span class="badge">Cuenta: ${esc(acc ? acc.name : actions.setAccountId)}</span>`);
  }
  if (Array.isArray(actions.addTags) && actions.addTags.length > 0) {
    parts.push(`<span class="badge">${esc(actions.addTags.map((t) => `#${t}`).join(' '))}</span>`);
  }
  return parts.join(' ');
}

function txDiffSummary(before, after, categories, format) {
  const diffs = [];
  if (before.merchant !== after.merchant) {
    diffs.push(`Comercio: "${before.merchant}" → "${after.merchant}"`);
  }
  if (before.categoryId !== after.categoryId) {
    const oldCat = categories.find((c) => c.id === before.categoryId)?.name || 'Sin cat.';
    const newCat = categories.find((c) => c.id === after.categoryId)?.name || 'Sin cat.';
    diffs.push(`Categoría: ${oldCat} → ${newCat}`);
  }
  if (before.paymentMethod !== after.paymentMethod) {
    const oldPm = format.PAYMENT_METHODS[before.paymentMethod]?.shortLabel || before.paymentMethod;
    const newPm = format.PAYMENT_METHODS[after.paymentMethod]?.shortLabel || after.paymentMethod;
    diffs.push(`Medio: ${oldPm} → ${newPm}`);
  }
  if (before.kind !== after.kind) {
    const oldK = format.TRANSACTION_KINDS[before.kind]?.label || before.kind;
    const newK = format.TRANSACTION_KINDS[after.kind]?.label || after.kind;
    diffs.push(`Tipo: ${oldK} → ${newK}`);
  }
  if (before.accountId !== after.accountId) {
    diffs.push('Cuenta reasignada');
  }
  const beforeTags = (before.tags || []).join(',');
  const afterTags = (after.tags || []).join(',');
  if (beforeTags !== afterTags) {
    const added = (after.tags || []).filter((t) => !(before.tags || []).includes(t));
    if (added.length) diffs.push(`Etiquetas: +${added.map((t) => `#${t}`).join(' ')}`);
  }
  return diffs;
}

function openRuleEditor(existing, { categories, accounts, nextPriority }, ctx, onSaved) {
  const esc = ctx.format.escapeHtml;
  const isEdit = Boolean(existing);
  let draftConditions = isEdit && Array.isArray(existing.conditions) && existing.conditions.length
    ? existing.conditions.map((c) => ({ ...c }))
    : [{ field: 'merchant', op: 'contains', value: '' }];

  const body = document.createElement('form');
  body.className = 'stack';
  body.id = 'rule-editor-form';

  const renderConditionRows = () => {
    const listEl = body.querySelector('#rule-conditions-list');
    if (!listEl) return;
    listEl.innerHTML = draftConditions.map((cond, idx) => `
      <div class="card-subtle stack-sm" data-cond-row="${idx}">
        <div class="grid-2" style="gap:8px;">
          <select class="select" data-cond-field="${idx}" aria-label="Campo">
            ${FIELD_OPTIONS.map((f) => `<option value="${f.id}" ${cond.field === f.id ? 'selected' : ''}>${esc(f.label)}</option>`).join('')}
          </select>
          <select class="select" data-cond-op="${idx}" aria-label="Operador">
            ${OP_OPTIONS.map((o) => `<option value="${o.id}" ${cond.op === o.id ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
          </select>
        </div>
        <div class="row">
          <input class="input" type="text" data-cond-value="${idx}" value="${esc(cond.value ?? '')}" placeholder="${cond.field === 'amount' ? 'Ej: 5000 (centavos) o 50.00' : cond.field === 'paymentMethod' ? 'credit_card | debit_card | transfer | cash' : 'Valor a comparar'}" />
          ${draftConditions.length > 1 ? `<button type="button" class="btn btn-danger-soft btn-icon" data-remove-cond="${idx}" aria-label="Quitar condición">${ctx.ui.iconSvg('trash', 16)}</button>` : ''}
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('[data-cond-field]').forEach((el) => {
      el.addEventListener('change', () => {
        draftConditions[Number(el.dataset.condField)].field = el.value;
        renderConditionRows();
      });
    });
    listEl.querySelectorAll('[data-cond-op]').forEach((el) => {
      el.addEventListener('change', () => {
        draftConditions[Number(el.dataset.condOp)].op = el.value;
      });
    });
    listEl.querySelectorAll('[data-cond-value]').forEach((el) => {
      el.addEventListener('input', () => {
        draftConditions[Number(el.dataset.condValue)].value = el.value;
      });
    });
    listEl.querySelectorAll('[data-remove-cond]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draftConditions.splice(Number(btn.dataset.removeCond), 1);
        renderConditionRows();
      });
    });
  };

  body.innerHTML = `
    <div class="grid-2">
      <div class="field">
        <label class="label" for="rule-name">Nombre de la regla</label>
        <input class="input" id="rule-name" type="text" required value="${esc(existing?.name || '')}" placeholder="Ej: Supermercados" />
      </div>
      <div class="field">
        <label class="label" for="rule-priority">Prioridad (menor corre primero)</label>
        <input class="input" id="rule-priority" type="number" min="1" step="1" value="${esc(existing?.priority ?? nextPriority)}" />
      </div>
    </div>

    <div class="row space-between card-subtle">
      <div>
        <div class="font-semibold text-sm">Regla activa</div>
        <div class="muted text-xs">Se aplica al crear, importar o probar movimientos.</div>
      </div>
      <label class="switch">
        <input type="checkbox" id="rule-enabled" ${existing?.enabled !== false ? 'checked' : ''} />
        <span class="switch-slider"></span>
      </label>
    </div>

    <div class="stack-sm">
      <div class="space-between">
        <span class="label">Condiciones</span>
        <select class="select" id="rule-match-all" style="width:auto; min-height:36px; padding:4px 10px; font-size:0.8rem;">
          <option value="true" ${existing?.matchAll !== false ? 'selected' : ''}>Cumplir TODAS (Y)</option>
          <option value="false" ${existing?.matchAll === false ? 'selected' : ''}>Cumplir CUALQUIERA (O)</option>
        </select>
      </div>
      <div id="rule-conditions-list" class="stack-sm"></div>
      <button type="button" class="btn btn-sm" id="btn-add-cond">${ctx.ui.iconSvg('plus', 15)} Agregar condición</button>
    </div>

    <div class="divider"></div>

    <div class="stack-sm">
      <span class="label">Acciones al coincidir</span>
      <div class="grid-2">
        <div class="field">
          <label class="label" for="act-category">Asignar categoría</label>
          <select class="select" id="act-category">
            <option value="">(Sin cambios)</option>
            ${categories.map((c) => `<option value="${esc(c.id)}" ${existing?.actions?.setCategoryId === c.id ? 'selected' : ''}>${esc(c.name)} (${c.type === 'income' ? 'Ingreso' : 'Gasto'})</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label" for="act-merchant">Renombrar comercio</label>
          <input class="input" id="act-merchant" type="text" value="${esc(existing?.actions?.setMerchant || '')}" placeholder="Ej: Netflix" />
        </div>
        <div class="field">
          <label class="label" for="act-method">Medio de pago</label>
          <select class="select" id="act-method">
            <option value="">(Sin cambios)</option>
            ${Object.values(ctx.format.PAYMENT_METHODS).map((pm) => `<option value="${esc(pm.id)}" ${existing?.actions?.setPaymentMethod === pm.id ? 'selected' : ''}>${esc(pm.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label" for="act-kind">Tipo de movimiento</label>
          <select class="select" id="act-kind">
            <option value="">(Sin cambios)</option>
            ${Object.values(ctx.format.TRANSACTION_KINDS).map((tk) => `<option value="${esc(tk.id)}" ${existing?.actions?.setKind === tk.id ? 'selected' : ''}>${esc(tk.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label" for="act-account">Reasignar cuenta</label>
          <select class="select" id="act-account">
            <option value="">(Sin cambios)</option>
            ${accounts.map((a) => `<option value="${esc(a.id)}" ${existing?.actions?.setAccountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label" for="act-tags">Agregar etiquetas (coma)</label>
          <input class="input" id="act-tags" type="text" value="${esc((existing?.actions?.addTags || []).join(', '))}" placeholder="super, recurrente" />
        </div>
      </div>
    </div>
  `;

  renderConditionRows();
  body.querySelector('#btn-add-cond')?.addEventListener('click', () => {
    draftConditions.push({ field: 'merchant', op: 'contains', value: '' });
    renderConditionRows();
  });

  const footer = document.createElement('div');
  footer.className = 'row';
  footer.style.width = '100%';
  footer.style.justifyContent = 'flex-end';
  footer.innerHTML = `
    <button type="button" class="btn btn-ghost" data-cancel>Cancelar</button>
    <button type="button" class="btn btn-primary" data-save>${isEdit ? 'Guardar cambios' : 'Crear regla'}</button>
  `;

  const sheet = ctx.modal.openSheet({
    title: isEdit ? 'Editar regla' : 'Nueva regla automática',
    body,
    footer,
    className: 'sheet-wide',
  });

  footer.querySelector('[data-cancel]').addEventListener('click', () => sheet.close());
  footer.querySelector('[data-save]').addEventListener('click', async () => {
    const name = body.querySelector('#rule-name').value.trim();
    if (!name) {
      ctx.modal.showToast('Ingresá un nombre para la regla.', 'warning');
      return;
    }

    const conditions = draftConditions
      .map((c) => {
        let value = String(c.value ?? '').trim();
        if (c.field === 'amount' && (c.op === 'gt' || c.op === 'lt' || c.op === 'equals')) {
          if (/^-?\d+$/.test(value)) {
            value = Number(value);
          } else {
            value = ctx.format.parseMoneyToCents(value);
          }
        }
        return { field: c.field, op: c.op, value };
      })
      .filter((c) => c.value !== '' && c.value !== null && !Number.isNaN(c.value));

    if (conditions.length === 0) {
      ctx.modal.showToast('Agregá al menos una condición con valor.', 'warning');
      return;
    }

    const actions = {};
    const catId = body.querySelector('#act-category').value;
    const merch = body.querySelector('#act-merchant').value.trim();
    const pm = body.querySelector('#act-method').value;
    const kind = body.querySelector('#act-kind').value;
    const accId = body.querySelector('#act-account').value;
    const tagsRaw = body.querySelector('#act-tags').value.trim();

    if (catId) actions.setCategoryId = catId;
    if (merch) actions.setMerchant = merch;
    if (pm) actions.setPaymentMethod = pm;
    if (kind) actions.setKind = kind;
    if (accId) actions.setAccountId = accId;
    if (tagsRaw) {
      actions.addTags = tagsRaw
        .split(',')
        .map((t) => t.trim().replace(/^#/, ''))
        .filter(Boolean);
    }

    if (Object.keys(actions).length === 0) {
      ctx.modal.showToast('Definí al menos una acción para la regla.', 'warning');
      return;
    }

    const rule = {
      id: existing?.id || ctx.db.uid('rule'),
      name,
      priority: Number(body.querySelector('#rule-priority').value) || nextPriority,
      enabled: body.querySelector('#rule-enabled').checked,
      matchAll: body.querySelector('#rule-match-all').value === 'true',
      conditions,
      actions,
    };

    await ctx.db.put('rules', rule);
    ctx.eventBus.emit('data:changed', { store: 'rules' });
    ctx.modal.showToast(isEdit ? 'Regla actualizada' : 'Regla creada', 'success');
    sheet.close();
    onSaved();
  });
}

export default {
  id: 'rules',
  name: 'Reglas Automáticas',
  description: 'Categorizá, renombrá y etiquetá movimientos automáticamente según condiciones y prioridad.',
  icon: 'zap',
  core: false,
  enabledByDefault: true,
  nav: { label: 'Reglas', order: 6, location: 'more' },

  async render(container, ctx) {
    const esc = ctx.format.escapeHtml;
    let testerMode = 'sample';
    let testerSample = {
      merchant: 'CARREFOUR EXPRESS',
      amountText: '15400',
      paymentMethod: 'debit_card',
      source: 'csv',
      notes: '',
    };
    let historyTestResult = null;

    async function draw() {
      const snapshot = await ctx.state.loadSnapshot();
      const rules = [...snapshot.rules].sort((a, b) => (a.priority ?? 100) - (b.priority ?? 100));
      const { categories, accounts, transactions } = snapshot;

      const sampleTx = {
        merchant: testerSample.merchant,
        amount: Math.max(0, ctx.format.parseMoneyToCents(testerSample.amountText)),
        paymentMethod: testerSample.paymentMethod,
        source: testerSample.source,
        notes: testerSample.notes,
        kind: 'expense',
        tags: [],
      };
      const sampleRes = applyRules(sampleTx, rules);
      const sampleDiffs = txDiffSummary(sampleTx, sampleRes.transaction, categories, ctx.format);

      container.innerHTML = `
        <div class="stack">
          <div class="page-header">
            <div>
              <h1>Reglas automáticas</h1>
              <p class="muted text-sm">${rules.filter((r) => r.enabled !== false).length} activas de ${rules.length} reglas. Se ejecutan por prioridad ascendente.</p>
            </div>
            <div class="row-wrap">
              <button type="button" class="btn" id="btn-apply-history">
                ${ctx.ui.iconSvg('rotate-ccw', 16)} Aplicar al historial
              </button>
              <button type="button" class="btn btn-primary" id="btn-new-rule">
                ${ctx.ui.iconSvg('plus', 16)} Nueva regla
              </button>
            </div>
          </div>

          <!-- Lista de reglas -->
          ${rules.length === 0 ? ctx.ui.renderEmptyState({
            icon: 'zap',
            title: 'Todavía no tenés reglas',
            message: 'Automatizá categorías, nombres limpios y etiquetas para tus compras e importaciones.',
            actionHtml: `<button type="button" class="btn btn-primary" id="btn-empty-new-rule">${ctx.ui.iconSvg('plus', 16)} Crear primera regla</button>`,
          }) : `
            <div class="stack-sm">
              ${rules.map((rule, idx) => `
                <div class="card stack-sm" data-rule-card="${esc(rule.id)}" style="${rule.enabled === false ? 'opacity:0.65;' : ''}">
                  <div class="space-between" style="align-items:flex-start;">
                    <div class="stack-sm" style="gap:4px; min-width:0; flex:1;">
                      <div class="row-wrap" style="gap:6px;">
                        <span class="badge badge-info tabular">#${esc(rule.priority ?? (idx + 1) * 10)}</span>
                        <strong class="truncate">${esc(rule.name)}</strong>
                        <span class="badge">${rule.matchAll !== false ? 'TODAS (Y)' : 'CUALQUIERA (O)'}</span>
                      </div>
                      <div class="row-wrap" style="gap:6px;">
                        ${(rule.conditions || []).map((c) => summarizeCondition(c, accounts, esc)).join('')}
                      </div>
                      <div class="row-wrap" style="gap:6px;">
                        <span class="muted text-xs">→</span>
                        ${summarizeActions(rule.actions, categories, accounts, ctx.format)}
                      </div>
                    </div>
                    <label class="switch" title="${rule.enabled !== false ? 'Desactivar' : 'Activar'}">
                      <input type="checkbox" data-toggle-rule="${esc(rule.id)}" ${rule.enabled !== false ? 'checked' : ''} />
                      <span class="switch-slider"></span>
                    </label>
                  </div>
                  <div class="row-wrap" style="justify-content:flex-end; gap:6px;">
                    <button type="button" class="btn btn-sm btn-ghost" data-move-up="${esc(rule.id)}" ${idx === 0 ? 'disabled' : ''} title="Subir prioridad">↑</button>
                    <button type="button" class="btn btn-sm btn-ghost" data-move-down="${esc(rule.id)}" ${idx === rules.length - 1 ? 'disabled' : ''} title="Bajar prioridad">↓</button>
                    <button type="button" class="btn btn-sm" data-edit-rule="${esc(rule.id)}">Editar</button>
                    <button type="button" class="btn btn-sm btn-danger-soft" data-del-rule="${esc(rule.id)}">Eliminar</button>
                  </div>
                </div>
              `).join('')}
            </div>
          `}

          <!-- Probador en vivo -->
          <div class="card stack">
            <div class="space-between" style="flex-wrap:wrap;">
              <h2>Probador en vivo</h2>
              <div class="tabs" style="max-width:300px;">
                <button type="button" class="tab ${testerMode === 'sample' ? 'active' : ''}" data-tester-tab="sample">Muestra</button>
                <button type="button" class="tab ${testerMode === 'history' ? 'active' : ''}" data-tester-tab="history">Historial (${transactions.length})</button>
              </div>
            </div>

            ${testerMode === 'sample' ? `
              <div class="grid-2">
                <div class="field">
                  <label class="label" for="test-merchant">Comercio de prueba</label>
                  <input class="input" id="test-merchant" type="text" value="${esc(testerSample.merchant)}" />
                </div>
                <div class="field">
                  <label class="label" for="test-amount">Monto</label>
                  <input class="input" id="test-amount" type="text" value="${esc(testerSample.amountText)}" />
                </div>
                <div class="field">
                  <label class="label" for="test-method">Medio de pago</label>
                  <select class="select" id="test-method">
                    ${Object.values(ctx.format.PAYMENT_METHODS).map((pm) => `<option value="${esc(pm.id)}" ${testerSample.paymentMethod === pm.id ? 'selected' : ''}>${esc(pm.label)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="label" for="test-source">Origen</label>
                  <select class="select" id="test-source">
                    ${SOURCE_OPTIONS.map((s) => `<option value="${esc(s.id)}" ${testerSample.source === s.id ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
                  </select>
                </div>
              </div>
              <div class="field">
                <label class="label" for="test-notes">Notas</label>
                <input class="input" id="test-notes" type="text" value="${esc(testerSample.notes)}" placeholder="Texto opcional en notas..." />
              </div>
              <div class="alert-banner ${sampleRes.matchedRuleIds.length ? 'success' : ''}" id="sample-test-output">
                <div class="stack-sm" style="gap:4px;">
                  <strong>${sampleRes.matchedRuleIds.length ? `Coincidieron ${sampleRes.matchedRuleIds.length} regla(s)` : 'No coincidió ninguna regla activa'}</strong>
                  ${sampleRes.matchedRuleIds.length ? `
                    <div class="text-sm">${sampleRes.matchedRuleIds.map((id) => esc(rules.find((r) => r.id === id)?.name || id)).join(' → ')}</div>
                    <div class="muted text-xs">${sampleDiffs.length ? sampleDiffs.map(esc).join(' · ') : 'Las reglas coincidieron pero los campos ya tenían esos valores.'}</div>
                  ` : `<span class="muted text-xs">Ajustá el comercio, monto o las condiciones de una regla para ver el resultado.</span>`}
                </div>
              </div>
            ` : `
              <div class="row-wrap">
                <button type="button" class="btn btn-primary" id="btn-run-history-test">Simular contra historial</button>
                <span class="muted text-sm">Muestra qué movimientos cambiarían sin modificar la base de datos.</span>
              </div>
              ${historyTestResult ? `
                <div class="alert-banner ${historyTestResult.changed.length ? 'warning' : 'success'}">
                  <div>
                    <strong>${historyTestResult.matched}</strong> movimientos coinciden con reglas activas ·
                    <strong>${historyTestResult.changed.length}</strong> tendrían cambios nuevos.
                  </div>
                </div>
                ${historyTestResult.changed.length ? `
                  <div class="list">
                    ${historyTestResult.changed.slice(0, 12).map((item) => `
                      <div class="list-item" style="flex-direction:column; align-items:flex-start; gap:4px;">
                        <div class="space-between" style="width:100%;">
                          <strong class="text-sm truncate">${esc(item.before.merchant)}</strong>
                          <span class="muted text-xs tabular">${esc(ctx.format.formatDate(item.before.date))}</span>
                        </div>
                        <div class="text-xs muted">${item.diffs.map(esc).join(' · ')}</div>
                      </div>
                    `).join('')}
                  </div>
                ` : ''}
              ` : ''}
            `}
          </div>
        </div>
      `;

      // Bind actions
      const openNew = () => {
        const nextPriority = rules.length ? Math.max(...rules.map((r) => Number(r.priority) || 0)) + 10 : 10;
        openRuleEditor(null, { categories, accounts, nextPriority }, ctx, draw);
      };
      container.querySelector('#btn-new-rule')?.addEventListener('click', openNew);
      container.querySelector('#btn-empty-new-rule')?.addEventListener('click', openNew);

      container.querySelector('#btn-apply-history')?.addEventListener('click', async () => {
        if (rules.filter((r) => r.enabled !== false).length === 0) {
          ctx.modal.showToast('Activá al menos una regla primero.', 'warning');
          return;
        }
        const ok = await ctx.modal.confirmDialog({
          title: 'Aplicar reglas al historial',
          message: `Se evaluarán ${transactions.length} movimientos con tus reglas activas y se guardarán los cambios encontrados.`,
          confirmText: 'Aplicar ahora',
        });
        if (!ok) return;

        const changed = [];
        for (const tx of transactions) {
          const { transaction: nextTx, matchedRuleIds } = applyRules(tx, rules);
          if (matchedRuleIds.length === 0) continue;
          if (txDiffSummary(tx, nextTx, categories, ctx.format).length > 0) {
            changed.push({
              ...nextTx,
              importHash: ctx.ledger.computeImportHash({
                date: nextTx.date,
                amount: nextTx.amount,
                accountId: nextTx.accountId,
                merchant: nextTx.merchant,
                kind: nextTx.kind,
              }),
              updatedAt: new Date().toISOString(),
            });
          }
        }

        if (changed.length > 0) {
          await ctx.db.putMany('transactions', changed);
          ctx.eventBus.emit('data:changed', { store: 'transactions' });
        }
        ctx.modal.showToast(
          changed.length
            ? `Se actualizaron ${changed.length} movimiento(s).`
            : 'Ningún movimiento requirió cambios.',
          changed.length ? 'success' : 'info'
        );
        draw();
      });

      container.querySelectorAll('[data-toggle-rule]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const rule = rules.find((r) => r.id === chk.dataset.toggleRule);
          if (!rule) return;
          await ctx.db.put('rules', { ...rule, enabled: chk.checked });
          ctx.eventBus.emit('data:changed', { store: 'rules' });
          draw();
        });
      });

      const swapPriority = async (idxA, idxB) => {
        const a = { ...rules[idxA] };
        const b = { ...rules[idxB] };
        const pA = Number.isFinite(Number(a.priority)) ? Number(a.priority) : (idxA + 1) * 10;
        const pB = Number.isFinite(Number(b.priority)) ? Number(b.priority) : (idxB + 1) * 10;
        if (pA === pB) {
          a.priority = (idxB + 1) * 10;
          b.priority = (idxA + 1) * 10;
        } else {
          a.priority = pB;
          b.priority = pA;
        }
        await ctx.db.putMany('rules', [a, b]);
        ctx.eventBus.emit('data:changed', { store: 'rules' });
        draw();
      };

      container.querySelectorAll('[data-move-up]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = rules.findIndex((r) => r.id === btn.dataset.moveUp);
          if (idx > 0) swapPriority(idx, idx - 1);
        });
      });
      container.querySelectorAll('[data-move-down]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = rules.findIndex((r) => r.id === btn.dataset.moveDown);
          if (idx >= 0 && idx < rules.length - 1) swapPriority(idx, idx + 1);
        });
      });

      container.querySelectorAll('[data-edit-rule]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const rule = rules.find((r) => r.id === btn.dataset.editRule);
          if (!rule) return;
          openRuleEditor(rule, { categories, accounts, nextPriority: rule.priority || 10 }, ctx, draw);
        });
      });

      container.querySelectorAll('[data-del-rule]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const rule = rules.find((r) => r.id === btn.dataset.delRule);
          if (!rule) return;
          const ok = await ctx.modal.confirmDialog({
            title: 'Eliminar regla',
            message: `¿Querés eliminar la regla "${rule.name}"?`,
            confirmText: 'Eliminar',
            danger: true,
          });
          if (!ok) return;
          await ctx.db.remove('rules', rule.id);
          ctx.eventBus.emit('data:changed', { store: 'rules' });
          ctx.modal.showToast('Regla eliminada', 'info');
          draw();
        });
      });

      // Tester tabs & live inputs
      container.querySelectorAll('[data-tester-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          testerMode = btn.dataset.testerTab;
          draw();
        });
      });

      const updateSamplePreview = () => {
        const tx = {
          merchant: testerSample.merchant,
          amount: Math.max(0, ctx.format.parseMoneyToCents(testerSample.amountText)),
          paymentMethod: testerSample.paymentMethod,
          source: testerSample.source,
          notes: testerSample.notes,
          kind: 'expense',
          tags: [],
        };
        const res = applyRules(tx, rules);
        const diffs = txDiffSummary(tx, res.transaction, categories, ctx.format);
        const out = container.querySelector('#sample-test-output');
        if (!out) return;
        out.className = `alert-banner ${res.matchedRuleIds.length ? 'success' : ''}`;
        out.innerHTML = `
          <div class="stack-sm" style="gap:4px;">
            <strong>${res.matchedRuleIds.length ? `Coincidieron ${res.matchedRuleIds.length} regla(s)` : 'No coincidió ninguna regla activa'}</strong>
            ${res.matchedRuleIds.length ? `
              <div class="text-sm">${res.matchedRuleIds.map((id) => esc(rules.find((r) => r.id === id)?.name || id)).join(' → ')}</div>
              <div class="muted text-xs">${diffs.length ? diffs.map(esc).join(' · ') : 'Las reglas coincidieron pero los campos ya tenían esos valores.'}</div>
            ` : `<span class="muted text-xs">Ajustá el comercio, monto o las condiciones de una regla para ver el resultado.</span>`}
          </div>
        `;
      };

      container.querySelector('#test-merchant')?.addEventListener('input', (e) => {
        testerSample.merchant = e.target.value;
        updateSamplePreview();
      });
      container.querySelector('#test-amount')?.addEventListener('input', (e) => {
        testerSample.amountText = e.target.value;
        updateSamplePreview();
      });
      container.querySelector('#test-method')?.addEventListener('change', (e) => {
        testerSample.paymentMethod = e.target.value;
        updateSamplePreview();
      });
      container.querySelector('#test-source')?.addEventListener('change', (e) => {
        testerSample.source = e.target.value;
        updateSamplePreview();
      });
      container.querySelector('#test-notes')?.addEventListener('input', (e) => {
        testerSample.notes = e.target.value;
        updateSamplePreview();
      });

      container.querySelector('#btn-run-history-test')?.addEventListener('click', () => {
        let matched = 0;
        const changed = [];
        for (const tx of transactions) {
          if (rules.some((r) => evaluateRule(tx, r))) matched++;
          const res = applyRules(tx, rules);
          const diffs = txDiffSummary(tx, res.transaction, categories, ctx.format);
          if (diffs.length > 0) {
            changed.push({ before: tx, after: res.transaction, diffs });
          }
        }
        historyTestResult = { matched, changed };
        draw();
      });
    }

    await draw();
  },
};
