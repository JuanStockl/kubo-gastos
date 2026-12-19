// Módulo de Suscripciones y Gastos/Ingresos Fijos (estilo Wallos) + auto-post + widget de Dashboard.
import { clampDay, diffDaysISO, getLocalTodayISO } from '../accounts/cardCycle.js';

const FREQUENCY_META = {
  weekly: { label: 'Semanal', monthlyFactor: 52 / 12, yearlyFactor: 52 },
  monthly: { label: 'Mensual', monthlyFactor: 1, yearlyFactor: 12 },
  bimonthly: { label: 'Bimestral', monthlyFactor: 0.5, yearlyFactor: 6 },
  yearly: { label: 'Anual', monthlyFactor: 1 / 12, yearlyFactor: 1 },
};

function pad2(n) {
  return String(n).padStart(2, '0');
}

/**
 * Avanza una fecha ISO según la frecuencia respetando fin de mes (ej. feb 28/29).
 */
export function advanceDueDate(dateISO, frequency = 'monthly', dayOfMonth = null) {
  const base = String(dateISO || getLocalTodayISO()).slice(0, 10);
  const [y, m, d] = base.split('-').map(Number);
  const anchorDay = Number(dayOfMonth) || d || 1;

  if (frequency === 'weekly') {
    const dt = new Date(Date.UTC(y, m - 1, d + 7));
    return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
  }

  let monthsToAdd = 1;
  if (frequency === 'bimonthly') monthsToAdd = 2;
  else if (frequency === 'yearly') monthsToAdd = 12;

  const total = y * 12 + (m - 1) + monthsToAdd;
  const nextY = Math.floor(total / 12);
  const nextM = (total % 12) + 1;
  const nextD = clampDay(nextY, nextM, anchorDay);
  return `${nextY}-${pad2(nextM)}-${pad2(nextD)}`;
}

function getDueBadge(nextDueDate, today) {
  const days = diffDaysISO(today, nextDueDate);
  if (days < 0) return { label: `Vencido (${Math.abs(days)}d)`, cls: 'badge-danger', color: 'var(--danger, #dc2626)', days };
  if (days === 0) return { label: 'Vence hoy', cls: 'badge-danger', color: 'var(--danger, #dc2626)', days };
  if (days <= 5) return { label: `En ${days} días`, cls: 'badge-warning', color: 'var(--warning, #d97706)', days };
  return { label: `En ${days} días`, cls: 'badge-neutral', color: 'var(--muted, #64748b)', days };
}

function defaultPaymentMethod(account) {
  if (!account) return 'other';
  if (account.type === 'credit_card') return 'credit_card';
  if (account.type === 'debit_card') return 'debit_card';
  if (account.type === 'cash') return 'cash';
  return 'transfer';
}

export async function postRecurringItem(ctx, rec, { accounts = null, silent = false } = {}) {
  const allAccounts = accounts || await ctx.db.getAll('accounts');
  const today = ctx.format.todayISO();
  const postDate = rec.nextDueDate && rec.nextDueDate <= today ? rec.nextDueDate : today;
  const acc = allAccounts.find((a) => a.id === rec.accountId);

  const txPayload = {
    kind: rec.kind === 'income' ? 'income' : 'expense',
    paymentMethod: rec.paymentMethod || defaultPaymentMethod(acc),
    accountId: rec.accountId || allAccounts[0]?.id,
    categoryId: rec.categoryId || undefined,
    merchant: rec.name,
    notes: rec.notes ? `${rec.notes} (fijo automático)` : `Movimiento recurrente (${FREQUENCY_META[rec.frequency]?.label || rec.frequency})`,
    amount: Math.round(Number(rec.amount) || 0),
    date: postDate,
    tags: ['recurrente'],
    source: 'recurring',
  };

  await ctx.ledger.createTransaction(txPayload, {
    accounts: allAccounts,
    skipRules: Boolean(rec.categoryId),
  });

  const nextDue = advanceDueDate(rec.nextDueDate || postDate, rec.frequency, rec.dayOfMonth);
  const updated = {
    ...rec,
    lastPostedDate: postDate,
    nextDueDate: nextDue,
  };
  await ctx.db.put('recurring', updated);
  ctx.eventBus.emit('data:changed', { store: 'recurring' });

  if (!silent) {
    ctx.modal.showToast(`${rec.name} registrado · Próximo: ${ctx.format.formatDate(nextDue)}`, 'success');
  }
  return updated;
}

/**
 * Registra automáticamente pagos vencidos que tengan `autoPost: true`.
 */
export async function runAutoPostIfDue(ctx) {
  const today = ctx.format.todayISO();
  const [items, accounts] = await Promise.all([
    ctx.db.getAll('recurring'),
    ctx.db.getAll('accounts'),
  ]);

  let postedCount = 0;
  for (const item of items) {
    if (!item || !item.active || !item.autoPost) continue;
    if (!item.nextDueDate || item.nextDueDate > today) continue;
    if (!item.accountId || !accounts.some((a) => a.id === item.accountId)) continue;
    if (item.lastPostedDate === item.nextDueDate) continue;

    // Avanzar como máximo 3 ciclos en una corrida para evitar bucles si una fecha quedó muy vieja
    let current = item;
    let safety = 0;
    while (current.nextDueDate <= today && safety < 3) {
      current = await postRecurringItem(ctx, current, { accounts, silent: true });
      postedCount += 1;
      safety += 1;
    }
  }

  if (postedCount > 0) {
    ctx.modal.showToast(
      postedCount === 1
        ? 'Se registró 1 suscripción automática vencida'
        : `Se registraron ${postedCount} suscripciones automáticas vencidas`,
      'info',
    );
  }
  return postedCount;
}

function computeWallosMetrics(items, today) {
  let monthlyCost = 0;
  let yearlyCost = 0;
  let next7Days = 0;
  let activeCount = 0;

  for (const item of items) {
    if (!item || !item.active) continue;
    activeCount += 1;
    if (item.kind !== 'expense') continue;
    const freq = FREQUENCY_META[item.frequency] || FREQUENCY_META.monthly;
    const amount = Number(item.amount) || 0;
    monthlyCost += Math.round(amount * freq.monthlyFactor);
    yearlyCost += Math.round(amount * freq.yearlyFactor);

    if (item.nextDueDate) {
      const days = diffDaysISO(today, item.nextDueDate);
      if (days <= 7) {
        next7Days += amount;
      }
    }
  }

  return { monthlyCost, yearlyCost, next7Days, activeCount };
}

const upcomingRecurringWidget = {
  id: 'upcoming-recurring',
  title: 'Próximos vencimientos',
  order: 10,
  async render(container, ctx) {
    const items = await ctx.db.getAll('recurring');
    const currency = ctx.state?.currency || undefined;
    const today = ctx.format.todayISO();
    const esc = ctx.format.escapeHtml;
    const fmt = (c) => ctx.format.formatMoney(c, currency);

    const upcoming = items
      .filter((i) => i && i.active)
      .sort((a, b) => String(a.nextDueDate || '').localeCompare(String(b.nextDueDate || '')))
      .slice(0, 3);

    if (upcoming.length === 0) {
      container.innerHTML = `
        <div class="card stack" style="gap:10px;">
          <div class="row space-between">
            <h3 style="margin:0; font-size:0.95rem;">Próximos vencimientos</h3>
            <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.8rem;" data-go-rec>Agregar</button>
          </div>
          <p class="muted" style="margin:0; font-size:0.85rem;">Registrá tus suscripciones, alquiler y servicios para proyectar tu disponible real.</p>
        </div>
      `;
      container.querySelector('[data-go-rec]')?.addEventListener('click', () => ctx.navigate('recurring'));
      return;
    }

    container.innerHTML = `
      <div class="card stack" style="gap:10px;">
        <div class="row space-between">
          <h3 style="margin:0; font-size:0.95rem;">Próximos vencimientos</h3>
          <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.8rem;" data-go-rec>Ver todos</button>
        </div>
        <div class="list">
          ${upcoming.map((item) => {
            const badge = getDueBadge(item.nextDueDate, today);
            return `
              <div class="list-item row space-between" style="padding:8px 0;">
                <div class="stack" style="gap:2px;">
                  <strong style="font-size:0.9rem;">${esc(item.name)}</strong>
                  <span class="muted" style="font-size:0.76rem; color:${badge.color};">
                    ${esc(badge.label)} · ${esc(ctx.format.formatDate(item.nextDueDate))}
                  </span>
                </div>
                <strong class="${item.kind === 'income' ? 'amount-pos' : 'amount-neg'}" style="font-size:0.9rem;">
                  ${item.kind === 'income' ? '+' : '-'}${esc(fmt(item.amount))}
                </strong>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
    container.querySelector('[data-go-rec]')?.addEventListener('click', () => ctx.navigate('recurring'));
  },
};

function openRecurringEditor(ctx, { editing = null, accounts, categories, onSaved }) {
  const esc = ctx.format.escapeHtml;
  const isEdit = Boolean(editing);
  const today = ctx.format.todayISO();

  const draft = {
    name: editing?.name || '',
    amountStr: editing?.amount ? (editing.amount / 100).toFixed(2).replace(/\.00$/, '') : '',
    kind: editing?.kind || 'expense',
    frequency: editing?.frequency || 'monthly',
    dayOfMonth: editing?.dayOfMonth || Number(today.slice(8, 10)) || 1,
    nextDueDate: editing?.nextDueDate || today,
    accountId: editing?.accountId || accounts[0]?.id || '',
    paymentMethod: editing?.paymentMethod || defaultPaymentMethod(accounts[0]),
    categoryId: editing?.categoryId || '',
    reminderDaysBefore: editing?.reminderDaysBefore ?? 3,
    autoPost: Boolean(editing?.autoPost),
    active: editing ? editing.active !== false : true,
    notes: editing?.notes || '',
  };

  let handle = null;
  const root = document.createElement('div');
  root.className = 'stack';

  function renderForm() {
    const filteredCats = categories.filter((c) => c.type === draft.kind);
    root.innerHTML = `
      <div class="tabs">
        <button type="button" class="tab ${draft.kind === 'expense' ? 'active pill-active' : ''}" data-r-kind="expense">Gasto / Suscrip.</button>
        <button type="button" class="tab ${draft.kind === 'income' ? 'active pill-active' : ''}" data-r-kind="income">Ingreso fijo</button>
      </div>

      <div class="field">
        <label class="label">Nombre</label>
        <input class="input" type="text" placeholder="Ej: Netflix, Internet, Alquiler, Sueldo" value="${esc(draft.name)}" data-rf="name" />
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="label">Monto</label>
          <input class="input" type="text" inputmode="decimal" placeholder="0,00" value="${esc(draft.amountStr)}" data-rf="amount" />
        </div>
        <div class="field">
          <label class="label">Frecuencia</label>
          <select class="select" data-rf="frequency">
            ${Object.entries(FREQUENCY_META).map(([k, v]) => `
              <option value="${k}" ${draft.frequency === k ? 'selected' : ''}>${esc(v.label)}</option>
            `).join('')}
          </select>
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="label">Próximo vencimiento</label>
          <input class="input" type="date" value="${esc(draft.nextDueDate)}" data-rf="nextDueDate" />
        </div>
        <div class="field">
          <label class="label">Día habitual del mes</label>
          <input class="input" type="number" min="1" max="31" value="${esc(String(draft.dayOfMonth))}" data-rf="dayOfMonth" />
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="label">Cuenta / Tarjeta</label>
          <select class="select" data-rf="accountId">
            ${accounts.map((a) => `
              <option value="${esc(a.id)}" ${draft.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>
            `).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label">Medio de pago</label>
          <select class="select" data-rf="paymentMethod">
            <option value="credit_card" ${draft.paymentMethod === 'credit_card' ? 'selected' : ''}>Crédito</option>
            <option value="debit_card" ${draft.paymentMethod === 'debit_card' ? 'selected' : ''}>Débito</option>
            <option value="transfer" ${draft.paymentMethod === 'transfer' ? 'selected' : ''}>Transferencia</option>
            <option value="cash" ${draft.paymentMethod === 'cash' ? 'selected' : ''}>Efectivo</option>
            <option value="other" ${draft.paymentMethod === 'other' ? 'selected' : ''}>Otro</option>
          </select>
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="label">Categoría</label>
          <select class="select" data-rf="categoryId">
            <option value="">Sin categoría</option>
            ${filteredCats.map((c) => `
              <option value="${esc(c.id)}" ${draft.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>
            `).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label">Recordar (días antes)</label>
          <input class="input" type="number" min="0" max="30" value="${esc(String(draft.reminderDaysBefore))}" data-rf="reminderDaysBefore" />
        </div>
      </div>

      <div class="field">
        <label class="label">Notas</label>
        <input class="input" type="text" placeholder="Opcional..." value="${esc(draft.notes)}" data-rf="notes" />
      </div>

      <div class="row space-between" style="flex-wrap:wrap; gap:10px;">
        <label class="row" style="gap:8px; cursor:pointer;">
          <input type="checkbox" data-rf="autoPost" ${draft.autoPost ? 'checked' : ''} />
          <span style="font-size:0.86rem;">Registrar automáticamente al vencer</span>
        </label>
        <label class="row" style="gap:8px; cursor:pointer;">
          <input type="checkbox" data-rf="active" ${draft.active ? 'checked' : ''} />
          <span style="font-size:0.86rem;">Activa</span>
        </label>
      </div>

      <div data-r-err style="color:var(--danger, #dc2626); font-size:0.84rem;"></div>
    `;

    root.querySelectorAll('[data-r-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draft.kind = btn.dataset.rKind;
        draft.categoryId = '';
        renderForm();
      });
    });

    root.querySelector('[data-rf="name"]')?.addEventListener('input', (e) => { draft.name = e.target.value; });
    root.querySelector('[data-rf="amount"]')?.addEventListener('input', (e) => { draft.amountStr = e.target.value; });
    root.querySelector('[data-rf="frequency"]')?.addEventListener('change', (e) => { draft.frequency = e.target.value; });
    root.querySelector('[data-rf="nextDueDate"]')?.addEventListener('change', (e) => {
      draft.nextDueDate = e.target.value;
      const d = Number(e.target.value.slice(8, 10));
      if (d >= 1 && d <= 31) draft.dayOfMonth = d;
    });
    root.querySelector('[data-rf="dayOfMonth"]')?.addEventListener('change', (e) => { draft.dayOfMonth = Number(e.target.value) || 1; });
    root.querySelector('[data-rf="accountId"]')?.addEventListener('change', (e) => {
      draft.accountId = e.target.value;
      const acc = accounts.find((a) => a.id === draft.accountId);
      draft.paymentMethod = defaultPaymentMethod(acc);
      renderForm();
    });
    root.querySelector('[data-rf="paymentMethod"]')?.addEventListener('change', (e) => { draft.paymentMethod = e.target.value; });
    root.querySelector('[data-rf="categoryId"]')?.addEventListener('change', (e) => { draft.categoryId = e.target.value; });
    root.querySelector('[data-rf="reminderDaysBefore"]')?.addEventListener('change', (e) => { draft.reminderDaysBefore = Number(e.target.value) || 0; });
    root.querySelector('[data-rf="notes"]')?.addEventListener('input', (e) => { draft.notes = e.target.value; });
    root.querySelector('[data-rf="autoPost"]')?.addEventListener('change', (e) => { draft.autoPost = e.target.checked; });
    root.querySelector('[data-rf="active"]')?.addEventListener('change', (e) => { draft.active = e.target.checked; });
  }

  const footer = document.createElement('div');
  footer.className = 'row space-between';
  footer.style.width = '100%';
  footer.style.gap = '8px';
  footer.innerHTML = `
    ${isEdit ? '<button type="button" class="btn btn-danger" data-r-del>Eliminar</button>' : '<button type="button" class="btn btn-ghost" data-r-cancel>Cancelar</button>'}
    <button type="button" class="btn btn-primary" data-r-save style="flex:1;">${isEdit ? 'Guardar cambios' : 'Crear recurrente'}</button>
  `;

  footer.querySelector('[data-r-cancel]')?.addEventListener('click', () => handle?.close?.());
  footer.querySelector('[data-r-del]')?.addEventListener('click', async () => {
    const ok = await ctx.modal.confirmDialog({
      title: 'Eliminar suscripción',
      message: `¿Querés eliminar "${editing.name}"? Los movimientos ya registrados no se borrarán.`,
      confirmText: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    await ctx.db.remove('recurring', editing.id);
    ctx.eventBus.emit('data:changed', { store: 'recurring' });
    ctx.modal.showToast('Recurrente eliminado', 'info');
    handle?.close?.();
    onSaved();
  });

  footer.querySelector('[data-r-save]')?.addEventListener('click', async () => {
    const errEl = root.querySelector('[data-r-err]');
    const amount = ctx.format.parseMoneyToCents(draft.amountStr);
    if (!draft.name.trim()) {
      errEl.textContent = 'Ingresá un nombre.';
      return;
    }
    if (amount <= 0) {
      errEl.textContent = 'Ingresá un monto mayor a 0.';
      return;
    }

    const record = {
      ...(editing || {}),
      id: editing?.id || ctx.db.uid('rec'),
      name: draft.name.trim(),
      amount,
      kind: draft.kind,
      frequency: draft.frequency,
      dayOfMonth: Math.max(1, Math.min(31, Number(draft.dayOfMonth) || 1)),
      nextDueDate: draft.nextDueDate || today,
      accountId: draft.accountId,
      paymentMethod: draft.paymentMethod,
      categoryId: draft.categoryId || undefined,
      reminderDaysBefore: Math.max(0, Number(draft.reminderDaysBefore) || 0),
      autoPost: draft.autoPost,
      active: draft.active,
      notes: draft.notes.trim() || undefined,
    };

    await ctx.db.put('recurring', record);
    ctx.eventBus.emit('data:changed', { store: 'recurring' });
    ctx.modal.showToast(isEdit ? 'Recurrente actualizado' : 'Recurrente creado', 'success');
    handle?.close?.();
    onSaved();
  });

  renderForm();
  handle = ctx.modal.openSheet({
    title: isEdit ? 'Editar suscripción / fijo' : 'Nueva suscripción / fijo',
    body: root,
    footer,
  });
}

export default {
  id: 'recurring',
  name: 'Suscripciones y Fijos',
  description: 'Agenda de suscripciones, gastos fijos y proyección anual.',
  icon: 'repeat',
  core: false,
  enabledByDefault: true,
  nav: { label: 'Suscrip.', order: 5, location: 'more' },
  dashboardWidgets: [upcomingRecurringWidget],
  advanceDueDate,
  runAutoPostIfDue,

  async render(container, ctx) {
    const currency = ctx.state?.currency || undefined;
    const esc = ctx.format.escapeHtml;
    const fmt = (c) => ctx.format.formatMoney(c, currency);

    // Ejecutar auto-post silencioso al abrir el módulo
    await runAutoPostIfDue(ctx);

    async function draw() {
      const [items, accounts, categories] = await Promise.all([
        ctx.db.getAll('recurring'),
        ctx.db.getAll('accounts'),
        ctx.db.getAll('categories'),
      ]);
      const today = ctx.format.todayISO();
      const activeAccounts = accounts.filter((a) => !a.archived);
      const metrics = computeWallosMetrics(items, today);
      const accMap = new Map(accounts.map((a) => [a.id, a]));
      const catMap = new Map(categories.map((c) => [c.id, c]));

      const sorted = [...items].sort((a, b) => {
        if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
        return String(a.nextDueDate || '').localeCompare(String(b.nextDueDate || ''));
      });

      container.innerHTML = `
        <div class="stack" style="gap:16px;">
          <div class="section-header row space-between" style="flex-wrap:wrap; gap:10px;">
            <div>
              <h2 style="margin:0; font-size:1.2rem;">Suscripciones y Fijos</h2>
              <span class="muted" style="font-size:0.82rem;">Control de renovaciones y pagos periódicos</span>
            </div>
            <button type="button" class="btn btn-primary" data-action="new-rec">
              ${ctx.ui.iconSvg('plus', 16)}
              <span>Agregar</span>
            </button>
          </div>

          <div class="kpi-grid grid-2">
            ${ctx.ui.renderKpiCard({
              label: 'Costo mensualizado',
              value: fmt(metrics.monthlyCost),
              sublabel: 'Promedio mensual de gastos',
              icon: 'calendar',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Proyección anual',
              value: fmt(metrics.yearlyCost),
              sublabel: 'Estimado en 12 meses',
              accent: 'warning',
              icon: 'trending-up',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Próximos 7 días',
              value: fmt(metrics.next7Days),
              sublabel: 'Por vencer pronto',
              accent: metrics.next7Days > 0 ? 'danger' : 'success',
              icon: 'clock',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Activas',
              value: String(metrics.activeCount),
              sublabel: `${items.length - metrics.activeCount} pausadas`,
              icon: 'repeat',
            })}
          </div>

          ${sorted.length === 0
            ? ctx.ui.renderEmptyState({
                icon: 'repeat',
                title: 'Todavía no tenés pagos recurrentes',
                message: 'Agregá Netflix, internet, alquiler o tu sueldo mensual para automatizar tu presupuesto.',
                actionHtml: '<button type="button" class="btn btn-primary" data-action="new-rec-empty">Crear primer recurrente</button>',
              })
            : `
              <div class="card stack" style="gap:10px;">
                <h3 style="margin:0; font-size:0.98rem;">Agenda de vencimientos</h3>
                <div class="list">
                  ${sorted.map((rec) => {
                    const badge = rec.active
                      ? getDueBadge(rec.nextDueDate, today)
                      : { label: 'Pausada', color: 'var(--muted, #64748b)' };
                    const acc = accMap.get(rec.accountId);
                    const cat = catMap.get(rec.categoryId);
                    const freqLabel = FREQUENCY_META[rec.frequency]?.label || rec.frequency;
                    return `
                      <div class="list-item stack" style="gap:8px; padding:12px 0; opacity:${rec.active ? '1' : '0.6'};">
                        <div class="row space-between" style="gap:10px; align-items:flex-start;">
                          <div class="stack" style="gap:3px; min-width:0; flex:1;">
                            <div class="row" style="gap:6px; flex-wrap:wrap; align-items:center;">
                              <strong style="font-size:0.95rem;">${esc(rec.name)}</strong>
                              <span class="badge" style="color:${badge.color};">${esc(badge.label)}</span>
                              ${rec.autoPost ? '<span class="badge">Auto</span>' : ''}
                            </div>
                            <span class="muted" style="font-size:0.78rem;">
                              ${esc(freqLabel)} · ${esc(ctx.format.formatDate(rec.nextDueDate))}
                              ${acc ? ` · ${esc(acc.name)}` : ''}
                              ${cat ? ` · ${esc(cat.name)}` : ''}
                            </span>
                          </div>
                          <strong class="${rec.kind === 'income' ? 'amount-pos' : 'amount-neg'}" style="font-size:0.98rem; white-space:nowrap;">
                            ${rec.kind === 'income' ? '+' : '-'}${esc(fmt(rec.amount))}
                          </strong>
                        </div>
                        <div class="row" style="gap:8px; justify-content:flex-end;">
                          <button type="button" class="btn btn-ghost" style="padding:5px 10px; font-size:0.8rem;" data-edit-rec="${esc(rec.id)}">
                            Editar
                          </button>
                          ${rec.active ? `
                            <button type="button" class="btn btn-primary" style="padding:5px 12px; font-size:0.8rem;" data-pay-rec="${esc(rec.id)}">
                              Registrar ${rec.kind === 'income' ? 'cobro' : 'pago'}
                            </button>
                          ` : ''}
                        </div>
                      </div>
                    `;
                  }).join('')}
                </div>
              </div>
            `}
        </div>
      `;

      const openNew = () => openRecurringEditor(ctx, { accounts: activeAccounts.length ? activeAccounts : accounts, categories, onSaved: draw });
      container.querySelector('[data-action="new-rec"]')?.addEventListener('click', openNew);
      container.querySelector('[data-action="new-rec-empty"]')?.addEventListener('click', openNew);

      container.querySelectorAll('[data-edit-rec]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const rec = items.find((i) => i.id === btn.dataset.editRec);
          if (rec) openRecurringEditor(ctx, { editing: rec, accounts: activeAccounts.length ? activeAccounts : accounts, categories, onSaved: draw });
        });
      });

      container.querySelectorAll('[data-pay-rec]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const rec = items.find((i) => i.id === btn.dataset.payRec);
          if (!rec) return;
          btn.disabled = true;
          try {
            await postRecurringItem(ctx, rec, { accounts });
            await draw();
          } catch (err) {
            ctx.modal.showToast(err?.message || 'Error al registrar pago', 'error');
            btn.disabled = false;
          }
        });
      });
    }

    await draw();
  },
};
