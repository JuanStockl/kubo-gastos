/* Módulo de Deudas y Calendario de Liberación (Kubo) */

import {
  computeDebtMetrics,
  computeDebtTotals,
  computeLiberationSchedule,
  formatMonthShort,
} from './liberation.js';

function getBaseSurplusFromPlan(plan, debts) {
  if (plan && Array.isArray(plan.incomes) && plan.incomes.length > 0) {
    const incomeTotal = plan.incomes.reduce((s, i) => s + (Number(i.amount) || 0), 0);
    const fixedTotal = Number(plan.plannedFixedTotal) || 0;
    const personalDebt =
      plan.personalDebtMonthly !== undefined && plan.personalDebtMonthly !== null
        ? Number(plan.personalDebtMonthly) || 0
        : computeDebtTotals(debts).totalMonthlyPersonal;
    return incomeTotal - fixedTotal - personalDebt;
  }
  return 0;
}

function openDebtFormSheet(ctx, existingDebt, onSaved) {
  const esc = ctx.format.escapeHtml;
  const currency = ctx.state?.getCachedSnapshot?.()?.currency || undefined;
  const isEdit = Boolean(existingDebt);

  const d = existingDebt || {
    id: ctx.db.uid('debt'),
    name: '',
    scope: 'hogar',
    owner: '',
    totalAmount: 0,
    paidAmount: 0,
    balanceOverride: null,
    monthlyInstallment: 0,
    remainingInstallmentsOverride: null,
    startMonth: '',
    endMonth: ctx.format.addMonths(ctx.format.currentMonthISO(), 6),
    liberationAmount: null,
    active: true,
    notes: '',
    createdAt: new Date().toISOString(),
  };

  const toInput = (cents) => {
    if (cents === undefined || cents === null || cents === '') return '';
    const dec = currency?.decimals ?? 0;
    return (Number(cents) / 100).toFixed(dec);
  };

  const body = document.createElement('div');
  body.className = 'stack';
  body.style.gap = '10px';
  body.innerHTML = `
    <div class="field">
      <label class="label" for="debt-name">Nombre de la deuda</label>
      <input id="debt-name" class="input" type="text" value="${esc(d.name)}" placeholder="Ej: Crédito auto, préstamo familiar..." />
    </div>
    <div class="grid-2" style="gap:8px;">
      <div class="field">
        <label class="label" for="debt-scope">Ámbito</label>
        <select id="debt-scope" class="select">
          <option value="hogar" ${d.scope !== 'personal' ? 'selected' : ''}>Hogar / Compartida</option>
          <option value="personal" ${d.scope === 'personal' ? 'selected' : ''}>Personal</option>
        </select>
      </div>
      <div class="field">
        <label class="label" for="debt-start">Mes de inicio (opc.)</label>
        <input id="debt-start" class="input" type="month" value="${esc(d.startMonth || '')}" />
      </div>
    </div>
    <div class="field">
      <label class="label" for="debt-end">Mes de término</label>
      <input id="debt-end" class="input" type="month" value="${esc(d.endMonth || '')}" />
    </div>
    <div class="grid-2" style="gap:8px;">
      <div class="field">
        <label class="label" for="debt-total">Total deuda</label>
        <input id="debt-total" class="input" type="text" inputmode="decimal" value="${esc(toInput(d.totalAmount))}" />
      </div>
      <div class="field">
        <label class="label" for="debt-paid">Pagado a la fecha</label>
        <input id="debt-paid" class="input" type="text" inputmode="decimal" value="${esc(toInput(d.paidAmount))}" />
      </div>
    </div>
    <div class="grid-2" style="gap:8px;">
      <div class="field">
        <label class="label" for="debt-monthly">Cuota mensual</label>
        <input id="debt-monthly" class="input" type="text" inputmode="decimal" value="${esc(toInput(d.monthlyInstallment))}" />
      </div>
      <div class="field">
        <label class="label" for="debt-liberation">Se libera al terminar (opc.)</label>
        <input id="debt-liberation" class="input" type="text" inputmode="decimal" value="${esc(toInput(d.liberationAmount))}" placeholder="Igual a cuota" />
      </div>
    </div>
    <div class="grid-2" style="gap:8px;">
      <div class="field">
        <label class="label" for="debt-bal-ov">Saldo manual (opc.)</label>
        <input id="debt-bal-ov" class="input" type="text" inputmode="decimal" value="${esc(toInput(d.balanceOverride))}" placeholder="Auto: total - pagado" />
      </div>
      <div class="field">
        <label class="label" for="debt-rem-ov">Cuotas rest. (opc.)</label>
        <input id="debt-rem-ov" class="input" type="number" min="0" value="${d.remainingInstallmentsOverride ?? ''}" placeholder="Auto" />
      </div>
    </div>
    <div class="field">
      <label class="label" for="debt-notes">Notas (opcional)</label>
      <input id="debt-notes" class="input" type="text" value="${esc(d.notes || '')}" placeholder="Acreedor, día de pago..." />
    </div>
    <label class="row" style="gap:8px; align-items:center; font-size:0.86rem;">
      <input id="debt-active" type="checkbox" ${d.active !== false ? 'checked' : ''} />
      <span>Deuda activa</span>
    </label>
    <div data-role="debt-err" class="text-sm" style="color:var(--danger, #dc2626);"></div>
  `;

  let handle = null;
  const footer = document.createElement('div');
  footer.className = 'row space-between';
  footer.style.width = '100%';
  footer.style.gap = '8px';
  footer.innerHTML = `
    <button type="button" class="btn btn-ghost" data-cancel>Cancelar</button>
    <button type="button" class="btn btn-primary" data-save style="flex:1;">${isEdit ? 'Guardar cambios' : 'Crear deuda'}</button>
  `;

  footer.querySelector('[data-cancel]')?.addEventListener('click', () => handle?.close?.());
  footer.querySelector('[data-save]')?.addEventListener('click', async () => {
    const errEl = body.querySelector('[data-role="debt-err"]');
    const name = body.querySelector('#debt-name').value.trim();
    if (!name) {
      errEl.textContent = 'Ingresá un nombre para la deuda.';
      return;
    }

    const totalAmount = Math.max(0, ctx.format.parseMoneyToCents(body.querySelector('#debt-total').value));
    const paidAmount = Math.max(0, ctx.format.parseMoneyToCents(body.querySelector('#debt-paid').value));
    const monthlyInstallment = Math.max(0, ctx.format.parseMoneyToCents(body.querySelector('#debt-monthly').value));
    const balRaw = body.querySelector('#debt-bal-ov').value.trim();
    const libRaw = body.querySelector('#debt-liberation').value.trim();
    const remRaw = body.querySelector('#debt-rem-ov').value.trim();

    const startVal = body.querySelector('#debt-start').value.trim();
    const record = {
      ...d,
      name,
      scope: body.querySelector('#debt-scope').value,
      startMonth: startVal || null,
      endMonth: body.querySelector('#debt-end').value || ctx.format.currentMonthISO(),
      totalAmount,
      paidAmount,
      monthlyInstallment,
      balanceOverride: balRaw ? Math.max(0, ctx.format.parseMoneyToCents(balRaw)) : null,
      liberationAmount: libRaw ? Math.max(0, ctx.format.parseMoneyToCents(libRaw)) : null,
      remainingInstallmentsOverride: remRaw !== '' ? Math.max(0, Math.round(Number(remRaw) || 0)) : null,
      notes: body.querySelector('#debt-notes').value.trim(),
      active: body.querySelector('#debt-active').checked,
    };

    await ctx.db.put('debts', record);
    ctx.eventBus.emit('data:changed', { store: 'debts', action: isEdit ? 'update' : 'create' });
    ctx.modal.showToast(isEdit ? 'Deuda actualizada' : 'Deuda creada', 'success');
    handle?.close?.();
    await onSaved();
  });

  handle = ctx.modal.openSheet({
    title: isEdit ? 'Editar deuda' : 'Nueva deuda',
    body,
    footer,
  });
}

function openPayInstallmentSheet(ctx, debt, accounts, currency, onSaved) {
  const esc = ctx.format.escapeHtml;
  const fmt = (c) => ctx.format.formatMoney(c, currency);
  const metrics = computeDebtMetrics(debt);
  const funding = accounts.filter((a) => !a.archived && a.type !== 'credit_card');

  const body = document.createElement('div');
  body.className = 'stack';
  body.style.gap = '10px';
  body.innerHTML = `
    <p class="muted" style="margin:0; font-size:0.86rem;">
      Se sumará el pago a <strong>${esc(debt.name)}</strong> y se recalcularán el saldo y las cuotas restantes.
    </p>
    <div class="field">
      <label class="label" for="dp-amount">Monto de la cuota</label>
      <input id="dp-amount" class="input" type="text" inputmode="decimal" value="${esc((metrics.monthlyInstallment / 100).toFixed(currency?.decimals ?? 0))}" />
    </div>
    <label class="row" style="gap:8px; align-items:center; font-size:0.86rem;">
      <input id="dp-log-tx" type="checkbox" ${funding.length > 0 ? 'checked' : 'disabled'} />
      <span>Registrar también como gasto en Movimientos</span>
    </label>
    ${funding.length > 0 ? `
      <div class="field">
        <label class="label" for="dp-account">Cuenta desde la que pagaste</label>
        <select id="dp-account" class="select">
          ${funding.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
        </select>
      </div>
    ` : '<p class="muted text-xs" style="margin:0;">Creá una cuenta bancaria/billetera para registrar el egreso en Movimientos.</p>'}
  `;

  let handle = null;
  const footer = document.createElement('div');
  footer.className = 'row space-between';
  footer.style.width = '100%';
  footer.style.gap = '8px';
  footer.innerHTML = `
    <button type="button" class="btn btn-ghost" data-cancel>Cancelar</button>
    <button type="button" class="btn btn-primary" data-confirm style="flex:1;">Registrar pago</button>
  `;

  footer.querySelector('[data-cancel]')?.addEventListener('click', () => handle?.close?.());
  footer.querySelector('[data-confirm]')?.addEventListener('click', async () => {
    const payCents = Math.max(0, ctx.format.parseMoneyToCents(body.querySelector('#dp-amount').value));
    if (payCents <= 0) {
      ctx.modal.showToast('Ingresá un monto mayor a 0', 'error');
      return;
    }

    const updated = {
      ...debt,
      paidAmount: metrics.paidAmount + payCents,
    };
    if (debt.balanceOverride !== undefined && debt.balanceOverride !== null && debt.balanceOverride !== '') {
      updated.balanceOverride = Math.max(0, Number(debt.balanceOverride) - payCents);
    }
    if (
      debt.remainingInstallmentsOverride !== undefined &&
      debt.remainingInstallmentsOverride !== null &&
      debt.remainingInstallmentsOverride !== ''
    ) {
      updated.remainingInstallmentsOverride = Math.max(0, Number(debt.remainingInstallmentsOverride) - 1);
    }
    const afterMetrics = computeDebtMetrics(updated);
    if (afterMetrics.balance <= 0) {
      updated.active = false;
    }

    await ctx.db.put('debts', updated);

    const logTx = body.querySelector('#dp-log-tx')?.checked;
    if (logTx && funding.length > 0) {
      const accountId = body.querySelector('#dp-account').value;
      const acc = funding.find((a) => a.id === accountId) || funding[0];
      await ctx.ledger.createTransaction(
        {
          kind: 'expense',
          paymentMethod: acc.type === 'cash' ? 'cash' : 'transfer',
          accountId: acc.id,
          categoryId: 'cat_debts',
          merchant: `Cuota ${debt.name}`,
          amount: payCents,
          date: ctx.format.todayISO(),
          tags: ['deuda'],
          source: 'manual',
        },
        { accounts, skipRules: true }
      );
    }

    ctx.eventBus.emit('data:changed', { store: 'debts', action: 'payment' });
    ctx.modal.showToast(`Pago de ${fmt(payCents)} registrado`, 'success');
    handle?.close?.();
    await onSaved();
  });

  handle = ctx.modal.openSheet({
    title: `Pagar cuota · ${debt.name}`,
    body,
    footer,
  });
}

function renderDebtCard(debt, currency, esc, fmt, charts, currentYM) {
  const m = computeDebtMetrics(debt);
  const done = m.balance <= 0 || debt.active === false;
  const isFuture = !done && Boolean(debt.startMonth && String(debt.startMonth) > currentYM);
  return `
    <div class="card stack" style="gap:10px; ${done ? 'opacity:0.75;' : ''}">
      <div class="row space-between" style="align-items:flex-start; gap:8px;">
        <div class="stack" style="gap:2px; min-width:0;">
          <div class="row" style="gap:6px; align-items:center; flex-wrap:wrap;">
            <strong style="font-size:0.96rem;">${esc(debt.name)}</strong>
            <span class="badge">${debt.scope === 'personal' ? 'Personal' : 'Hogar'}</span>
            ${isFuture ? `<span class="badge badge-warning">Inicia ${esc(formatMonthShort(debt.startMonth))}</span>` : ''}
            ${done ? '<span class="badge badge-income">Pagada</span>' : ''}
          </div>
          <span class="muted text-xs">
            Término aprox.: ${esc(formatMonthShort(debt.endMonth))} · ${m.remainingInstallments} cuota${m.remainingInstallments === 1 ? '' : 's'} rest.
          </span>
        </div>
        <div style="text-align:right; flex-shrink:0;">
          <div class="muted text-xs">Saldo</div>
          <strong class="${done ? 'amount-pos' : 'amount-neg'}" style="font-size:1rem;">${esc(fmt(m.balance))}</strong>
        </div>
      </div>

      ${charts.renderProgressBar({
        value: m.paidAmount,
        max: m.totalAmount > 0 ? m.totalAmount : Math.max(1, m.paidAmount + m.balance),
        color: done ? '#16a34a' : '#2563eb',
        warningAt: 101,
        dangerAt: 101,
      })}

      <div class="row space-between muted text-xs" style="flex-wrap:wrap; gap:6px;">
        <span>Pagado: <strong>${esc(fmt(m.paidAmount))}</strong> / ${esc(fmt(m.totalAmount))} (${m.progressPct}%)</span>
        <span>Cuota/mes: <strong>${esc(fmt(m.monthlyInstallment))}</strong></span>
      </div>

      <div class="row" style="gap:6px; flex-wrap:wrap;">
        ${!done ? `<button type="button" class="btn btn-primary btn-sm" data-pay-id="${esc(debt.id)}">Registrar pago</button>` : ''}
        <button type="button" class="btn btn-ghost btn-sm" data-edit-id="${esc(debt.id)}">Editar</button>
        <button type="button" class="btn btn-ghost btn-sm" style="color:var(--danger, #dc2626);" data-del-id="${esc(debt.id)}">Eliminar</button>
      </div>
    </div>
  `;
}

export default {
  id: 'debts',
  name: 'Deudas y Liberación',
  description: 'Seguimiento de deudas, cuotas restantes y calendario de liberación mensual.',
  icon: 'trending-up',
  core: false,
  enabledByDefault: true,
  nav: { label: 'Deudas', order: 5, location: 'more' },

  dashboardWidgets: [
    {
      id: 'debts-liberation',
      title: 'Próxima liberación de deuda',
      order: 1,
      async render(slot, ctx) {
        const [debts, plan] = await Promise.all([
          ctx.db.getAll('debts').catch(() => []),
          ctx.db.getSetting('householdPlan', null),
        ]);
        const active = (debts || []).filter((d) => d && d.active !== false && computeDebtMetrics(d).balance > 0);
        if (active.length === 0) {
          slot.remove();
          return;
        }
        const snap = await ctx.state.loadSnapshot();
        const currency = snap.currency;
        const esc = ctx.format.escapeHtml;
        const fmt = (c) => ctx.format.formatMoney(c, currency);
        const totals = computeDebtTotals(debts);
        const baseSurplus = getBaseSurplusFromPlan(plan, debts);
        const schedule = computeLiberationSchedule(debts, baseSurplus, ctx.format.currentMonthISO());
        const nextMilestone = schedule[1];
        const finalMilestone = schedule[schedule.length - 1];

        slot.innerHTML = `
          <div class="card stack" style="gap:10px;">
            <div class="row space-between">
              <h3 style="margin:0; font-size:0.98rem;">Deudas y Liberación</h3>
              <button type="button" class="btn btn-ghost btn-sm" data-go-debts>Ver calendario ›</button>
            </div>
            <div class="grid-2" style="gap:8px;">
              <div>
                <div class="muted text-xs">Saldo total (${totals.activeCount} activas)</div>
                <strong class="amount-neg" style="font-size:1rem;">${esc(fmt(totals.totalBalance))}</strong>
              </div>
              <div style="text-align:right;">
                <div class="muted text-xs">Cuotas/mes</div>
                <strong style="font-size:1rem;">${esc(fmt(totals.totalMonthly))}</strong>
              </div>
            </div>
            ${ctx.charts.renderProgressBar({ value: totals.totalPaid, max: Math.max(1, totals.totalDebt), color: '#16a34a', warningAt: 101, dangerAt: 101 })}
            <div class="row space-between muted text-xs" style="flex-wrap:wrap; gap:6px;">
              <span>Avance global: <strong>${totals.overallProgressPct}%</strong></span>
              ${nextMilestone ? `<span>Próxima: <strong>${esc(nextMilestone.debtName)}</strong> (${esc(nextMilestone.label)}, +${esc(fmt(nextMilestone.freedCents))}/mes)</span>` : ''}
            </div>
            ${finalMilestone && finalMilestone !== schedule[0] ? `
              <div class="alert-banner" style="padding:8px 10px; font-size:0.78rem;">
                Al terminar todas en <strong>${esc(finalMilestone.label)}</strong>, tu sobra mensual sube a <strong>${esc(fmt(finalMilestone.surplusCents))}</strong>.
              </div>
            ` : ''}
          </div>
        `;
        slot.querySelector('[data-go-debts]')?.addEventListener('click', () => ctx.navigate('debts'));
      },
    },
  ],

  async render(container, ctx) {
    let customSurplusOverride = null;

    async function draw() {
      const snap = await ctx.state.loadSnapshot();
      const debts = snap.debts || [];
      const accounts = snap.accounts || [];
      const plan = snap.settings?.householdPlan || null;
      const currency = snap.currency;
      const esc = ctx.format.escapeHtml;
      const fmt = (c) => ctx.format.formatMoney(c, currency);

      const nowYM = ctx.format.currentMonthISO();
      const totals = computeDebtTotals(debts, nowYM);
      const defaultSurplus = getBaseSurplusFromPlan(plan, debts);
      const baseSurplus = customSurplusOverride !== null ? customSurplusOverride : defaultSurplus;
      const schedule = computeLiberationSchedule(debts, baseSurplus, nowYM);

      const sharedDebts = debts.filter((d) => d.scope !== 'personal');
      const personalDebts = debts.filter((d) => d.scope === 'personal');

      const chartItems = schedule.map((step, idx) => ({
        label: idx === 0 ? 'Ahora' : step.label,
        value: Math.max(0, step.surplusCents),
        color: idx === 0 ? '#64748b' : step.freedCents < 0 ? '#f59e0b' : idx === schedule.length - 1 ? '#16a34a' : '#2563eb',
        sublabel: idx === 0 ? 'Base' : `${step.freedCents > 0 ? '+' : ''}${fmt(step.freedCents)}`,
      }));

      container.innerHTML = `
        <div class="stack" style="gap:16px;">
          <div class="section-header">
            <div>
              <h2 style="margin:0;">Deudas y Liberación</h2>
              <p class="muted text-sm" style="margin:4px 0 0;">Control de saldos, cuotas restantes y cuánto se libera cada mes.</p>
            </div>
            <button type="button" class="btn btn-primary" data-action="new-debt">+ Nueva deuda</button>
          </div>

          <div class="kpi-grid">
            ${ctx.ui.renderKpiCard({ label: 'Total Deuda', value: fmt(totals.totalDebt), sublabel: `${debts.length} registradas`, icon: 'credit-card' })}
            ${ctx.ui.renderKpiCard({ label: 'Pagado a la fecha', value: fmt(totals.totalPaid), sublabel: `${totals.overallProgressPct}% de avance`, accent: 'success', icon: 'check' })}
            ${ctx.ui.renderKpiCard({ label: 'Saldo Pendiente', value: fmt(totals.totalBalance), sublabel: `${totals.activeCount} activas`, accent: 'danger', icon: 'alert-triangle' })}
            ${ctx.ui.renderKpiCard({ label: 'Cuota Mensual', value: fmt(totals.totalMonthly), sublabel: totals.deferredMonthly > 0 ? `+ ${fmt(totals.deferredMonthly)} diferida` : `Hogar ${fmt(totals.totalMonthlyShared)}`, icon: 'calendar' })}
          </div>

          <!-- Calendario de Liberación -->
          <div class="card stack" style="gap:12px;">
            <div class="row space-between" style="flex-wrap:wrap; gap:8px; align-items:center;">
              <div>
                <h3 style="margin:0; font-size:1rem;">Calendario de Liberación</h3>
                <p class="muted text-xs" style="margin:2px 0 0;">A medida que termina cada deuda, esa cuota se suma a tu sobra disponible.</p>
              </div>
              <div class="row" style="gap:6px; align-items:center;">
                <label class="text-xs muted" for="base-surplus-input">Sobra base:</label>
                <input id="base-surplus-input" class="input" type="text" inputmode="decimal"
                  style="width:120px; padding:5px 8px; font-size:0.84rem;"
                  value="${esc((baseSurplus / 100).toFixed(currency?.decimals ?? 0))}" />
              </div>
            </div>

            ${schedule.length > 1
              ? ctx.charts.renderBarChart({ items: chartItems, height: 180 })
              : `<p class="muted text-sm" style="margin:0;">Agregá deudas activas con mes de término para ver tu proyección.</p>`}

            <div style="overflow-x:auto;">
              <table style="width:100%; border-collapse:collapse; font-size:0.84rem;">
                <thead>
                  <tr class="muted" style="text-align:left; border-bottom:1px solid var(--border, #e5e7eb);">
                    <th style="padding:8px 6px;">Mes</th>
                    <th style="padding:8px 6px;">Deuda que termina</th>
                    <th style="padding:8px 6px; text-align:right;">Se libera / mes</th>
                    <th style="padding:8px 6px; text-align:right;">Sobra disponible</th>
                  </tr>
                </thead>
                <tbody>
                  ${schedule.map((row, idx) => `
                    <tr style="border-bottom:1px solid var(--border, #e5e7eb); ${idx === schedule.length - 1 && idx > 0 ? 'font-weight:700;' : ''}">
                      <td style="padding:8px 6px; white-space:nowrap;">${esc(row.label)}</td>
                      <td style="padding:8px 6px;">${esc(row.debtName)}</td>
                      <td style="padding:8px 6px; text-align:right; font-variant-numeric:tabular-nums;" class="${row.freedCents > 0 ? 'amount-pos' : row.freedCents < 0 ? 'amount-neg' : 'muted'}">
                        ${row.freedCents > 0 ? '+' : ''}${esc(fmt(row.freedCents))}
                      </td>
                      <td style="padding:8px 6px; text-align:right; font-variant-numeric:tabular-nums; font-weight:600;">
                        ${esc(fmt(row.surplusCents))}
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>

          ${debts.length === 0
            ? ctx.ui.renderEmptyState({
                icon: 'trending-up',
                title: 'Sin deudas registradas',
                message: 'Cargá tus créditos o cuotas para seguir tu avance y proyectar cuándo se libera tu flujo mensual.',
                actionHtml: '<button type="button" class="btn btn-primary" data-action="new-debt-empty">Agregar primera deuda</button>',
              })
            : `
              <section class="stack" style="gap:10px;">
                <h3 style="margin:0; font-size:0.98rem;">Deudas del Hogar (${sharedDebts.length})</h3>
                <div class="grid-2" style="gap:10px;">
                  ${sharedDebts.map((d) => renderDebtCard(d, currency, esc, fmt, ctx.charts, nowYM)).join('')}
                </div>
              </section>

              ${personalDebts.length > 0 ? `
                <section class="stack" style="gap:10px;">
                  <h3 style="margin:0; font-size:0.98rem;">Deudas Personales (${personalDebts.length})</h3>
                  <div class="grid-2" style="gap:10px;">
                    ${personalDebts.map((d) => renderDebtCard(d, currency, esc, fmt, ctx.charts, nowYM)).join('')}
                  </div>
                </section>
              ` : ''}
            `}
        </div>
      `;

      container.querySelector('[data-action="new-debt"]')?.addEventListener('click', () => openDebtFormSheet(ctx, null, draw));
      container.querySelector('[data-action="new-debt-empty"]')?.addEventListener('click', () => openDebtFormSheet(ctx, null, draw));

      container.querySelector('#base-surplus-input')?.addEventListener('change', (e) => {
        customSurplusOverride = ctx.format.parseMoneyToCents(e.target.value);
        draw();
      });

      container.querySelectorAll('[data-pay-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const debt = debts.find((d) => d.id === btn.dataset.payId);
          if (debt) openPayInstallmentSheet(ctx, debt, accounts, currency, draw);
        });
      });

      container.querySelectorAll('[data-edit-id]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const debt = debts.find((d) => d.id === btn.dataset.editId);
          if (debt) openDebtFormSheet(ctx, debt, draw);
        });
      });

      container.querySelectorAll('[data-del-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const debt = debts.find((d) => d.id === btn.dataset.delId);
          if (!debt) return;
          const ok = await ctx.modal.confirmDialog({
            title: 'Eliminar deuda',
            message: `¿Querés eliminar "${debt.name}" del seguimiento?`,
            confirmText: 'Eliminar',
            danger: true,
          });
          if (!ok) return;
          await ctx.db.remove('debts', debt.id);
          ctx.eventBus.emit('data:changed', { store: 'debts', action: 'delete' });
          ctx.modal.showToast('Deuda eliminada', 'info');
          draw();
        });
      });
    }

    await draw();
  },
};
