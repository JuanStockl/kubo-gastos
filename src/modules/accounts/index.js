// Módulo de Cuentas y Tarjetas (Crédito, Débito, Bancos, Billeteras, Efectivo)
// con vista de detalle de resumen, proyección a 6 meses y pago rápido de resumen.
import {
  getCardCycleWindow,
  getCardStatementSummary,
  getDueDateForPeriod,
  projectCardStatements,
  shiftYM,
} from './cardCycle.js';

const ACCOUNT_TYPES = [
  { id: 'credit_card', label: 'Tarjeta de Crédito', group: 'credit' },
  { id: 'debit_card', label: 'Tarjeta de Débito', group: 'debit' },
  { id: 'bank', label: 'Banco', group: 'banks' },
  { id: 'wallet', label: 'Billetera virtual', group: 'banks' },
  { id: 'cash', label: 'Efectivo', group: 'cash' },
];

const COLOR_PRESETS = ['#2563eb', '#0f766e', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#334155', '#dc2626'];

function shortMonthLabel(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m)) return ym;
  const d = new Date(Date.UTC(y, m - 1, 15));
  return new Intl.DateTimeFormat('es-ES', { month: 'short', timeZone: 'UTC' }).format(d).replace('.', '');
}

function longMonthLabel(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m)) return ym;
  const d = new Date(Date.UTC(y, m - 1, 15));
  const label = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function getTypeLabel(type) {
  return ACCOUNT_TYPES.find((t) => t.id === type)?.label || type;
}

function openAccountEditor(ctx, { editing = null, allAccounts = [], onSaved }) {
  const esc = ctx.format.escapeHtml;
  const isEdit = Boolean(editing);
  const bankAndWallets = allAccounts.filter((a) => (a.type === 'bank' || a.type === 'wallet') && !a.archived && a.id !== editing?.id);

  const draft = {
    name: editing?.name || '',
    type: editing?.type || 'bank',
    initialBalanceStr: editing?.initialBalance ? (editing.initialBalance / 100).toFixed(2).replace(/\.00$/, '') : '',
    color: editing?.color || COLOR_PRESETS[0],
    linkedAccountId: editing?.linkedAccountId || bankAndWallets[0]?.id || '',
    creditLimitStr: editing?.creditLimit ? (editing.creditLimit / 100).toFixed(2).replace(/\.00$/, '') : '',
    closingDay: editing?.closingDay || 25,
    dueDay: editing?.dueDay || 5,
    last4: editing?.last4 || '',
    archived: Boolean(editing?.archived),
  };

  let handle = null;
  const root = document.createElement('div');
  root.className = 'stack';

  function renderForm() {
    const isCredit = draft.type === 'credit_card';
    const isDebit = draft.type === 'debit_card';

    root.innerHTML = `
      <div class="field">
        <label class="label">Nombre</label>
        <input class="input" type="text" placeholder="${isCredit ? 'Ej: Visa Galicia' : isDebit ? 'Ej: Débito Santander' : 'Ej: Mercado Pago'}" value="${esc(draft.name)}" data-af="name" />
      </div>

      <div class="grid-2">
        <div class="field">
          <label class="label">Tipo</label>
          <select class="select" data-af="type">
            ${ACCOUNT_TYPES.map((t) => `<option value="${t.id}" ${draft.type === t.id ? 'selected' : ''}>${esc(t.label)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label class="label">${isCredit || isDebit ? 'Últimos 4 dígitos' : 'Saldo inicial'}</label>
          ${isCredit || isDebit
            ? `<input class="input" type="text" maxlength="4" inputmode="numeric" placeholder="1234" value="${esc(draft.last4)}" data-af="last4" />`
            : `<input class="input" type="text" inputmode="decimal" placeholder="0,00" value="${esc(draft.initialBalanceStr)}" data-af="initialBalance" />`}
        </div>
      </div>

      ${isDebit ? `
        <div class="field">
          <label class="label">Cuenta bancaria / billetera vinculada</label>
          <select class="select" data-af="linkedAccountId">
            <option value="">Sin cuenta vinculada (saldo propio)</option>
            ${bankAndWallets.map((b) => `<option value="${esc(b.id)}" ${draft.linkedAccountId === b.id ? 'selected' : ''}>${esc(b.name)}</option>`).join('')}
          </select>
          <span class="muted" style="font-size:0.75rem;">Los gastos con esta tarjeta de débito descuentan del saldo de la cuenta vinculada.</span>
        </div>
        ${!draft.linkedAccountId ? `
          <div class="field">
            <label class="label">Saldo inicial propio</label>
            <input class="input" type="text" inputmode="decimal" placeholder="0,00" value="${esc(draft.initialBalanceStr)}" data-af="initialBalance" />
          </div>
        ` : ''}
      ` : ''}

      ${isCredit ? `
        <div class="field">
          <label class="label">Límite de crédito</label>
          <input class="input" type="text" inputmode="decimal" placeholder="0,00" value="${esc(draft.creditLimitStr)}" data-af="creditLimit" />
        </div>
        <div class="grid-2">
          <div class="field">
            <label class="label">Día de cierre</label>
            <input class="input" type="number" min="1" max="31" value="${esc(String(draft.closingDay))}" data-af="closingDay" />
          </div>
          <div class="field">
            <label class="label">Día de vencimiento</label>
            <input class="input" type="number" min="1" max="31" value="${esc(String(draft.dueDay))}" data-af="dueDay" />
          </div>
        </div>
      ` : ''}

      <div class="field">
        <span class="label">Color</span>
        <div class="row" style="gap:8px; flex-wrap:wrap;">
          ${COLOR_PRESETS.map((c) => `
            <button type="button" data-color="${c}" aria-label="Color ${c}"
              style="width:28px; height:28px; border-radius:50%; background:${c}; border:${draft.color === c ? '3px solid var(--text, #0f172a)' : '2px solid transparent'}; cursor:pointer;"></button>
          `).join('')}
        </div>
      </div>

      ${isEdit ? `
        <label class="row" style="gap:8px; cursor:pointer;">
          <input type="checkbox" data-af="archived" ${draft.archived ? 'checked' : ''} />
          <span style="font-size:0.86rem;">Archivar cuenta (ocultar de selectores nuevos)</span>
        </label>
      ` : ''}

      <div data-a-err style="color:var(--danger, #dc2626); font-size:0.84rem;"></div>
    `;

    root.querySelector('[data-af="name"]')?.addEventListener('input', (e) => { draft.name = e.target.value; });
    root.querySelector('[data-af="type"]')?.addEventListener('change', (e) => { draft.type = e.target.value; renderForm(); });
    root.querySelector('[data-af="initialBalance"]')?.addEventListener('input', (e) => { draft.initialBalanceStr = e.target.value; });
    root.querySelector('[data-af="last4"]')?.addEventListener('input', (e) => { draft.last4 = e.target.value.replace(/\D/g, '').slice(0, 4); });
    root.querySelector('[data-af="linkedAccountId"]')?.addEventListener('change', (e) => { draft.linkedAccountId = e.target.value; renderForm(); });
    root.querySelector('[data-af="creditLimit"]')?.addEventListener('input', (e) => { draft.creditLimitStr = e.target.value; });
    root.querySelector('[data-af="closingDay"]')?.addEventListener('change', (e) => { draft.closingDay = Number(e.target.value) || 25; });
    root.querySelector('[data-af="dueDay"]')?.addEventListener('change', (e) => { draft.dueDay = Number(e.target.value) || 5; });
    root.querySelector('[data-af="archived"]')?.addEventListener('change', (e) => { draft.archived = e.target.checked; });
    root.querySelectorAll('[data-color]').forEach((btn) => {
      btn.addEventListener('click', () => { draft.color = btn.dataset.color; renderForm(); });
    });
  }

  const footer = document.createElement('div');
  footer.className = 'row space-between';
  footer.style.width = '100%';
  footer.style.gap = '8px';
  footer.innerHTML = `
    ${isEdit ? '<button type="button" class="btn btn-danger" data-a-del>Eliminar</button>' : '<button type="button" class="btn btn-ghost" data-a-cancel>Cancelar</button>'}
    <button type="button" class="btn btn-primary" data-a-save style="flex:1;">${isEdit ? 'Guardar cambios' : 'Crear cuenta'}</button>
  `;

  footer.querySelector('[data-a-cancel]')?.addEventListener('click', () => handle?.close?.());
  footer.querySelector('[data-a-del]')?.addEventListener('click', async () => {
    const ok = await ctx.modal.confirmDialog({
      title: 'Eliminar cuenta',
      message: `¿Seguro que querés eliminar "${editing.name}"? Recomendamos archivarla si ya tiene movimientos asociados.`,
      confirmText: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    await ctx.db.remove('accounts', editing.id);
    ctx.eventBus.emit('data:changed', { store: 'accounts' });
    ctx.modal.showToast('Cuenta eliminada', 'info');
    handle?.close?.();
    onSaved();
  });

  footer.querySelector('[data-a-save]')?.addEventListener('click', async () => {
    const errEl = root.querySelector('[data-a-err]');
    if (!draft.name.trim()) {
      errEl.textContent = 'Ingresá un nombre para la cuenta o tarjeta.';
      return;
    }

    const isCredit = draft.type === 'credit_card';
    const isDebit = draft.type === 'debit_card';

    const record = {
      ...(editing || {}),
      id: editing?.id || ctx.db.uid('acc'),
      name: draft.name.trim(),
      type: draft.type,
      initialBalance: isCredit ? 0 : ctx.format.parseMoneyToCents(draft.initialBalanceStr),
      color: draft.color,
      icon: isCredit ? 'credit-card' : isDebit ? 'card' : draft.type === 'cash' ? 'banknote' : 'landmark',
      linkedAccountId: isDebit ? (draft.linkedAccountId || undefined) : undefined,
      creditLimit: isCredit ? Math.max(0, ctx.format.parseMoneyToCents(draft.creditLimitStr)) : undefined,
      closingDay: isCredit ? Math.max(1, Math.min(31, Number(draft.closingDay) || 25)) : undefined,
      dueDay: isCredit ? Math.max(1, Math.min(31, Number(draft.dueDay) || 5)) : undefined,
      last4: (isCredit || isDebit) && draft.last4 ? draft.last4 : undefined,
      archived: isEdit ? draft.archived : false,
      createdAt: editing?.createdAt || new Date().toISOString(),
    };

    await ctx.db.put('accounts', record);
    ctx.eventBus.emit('data:changed', { store: 'accounts' });
    ctx.modal.showToast(isEdit ? 'Cuenta actualizada' : 'Cuenta creada', 'success');
    handle?.close?.();
    onSaved();
  });

  renderForm();
  handle = ctx.modal.openSheet({
    title: isEdit ? 'Editar cuenta / tarjeta' : 'Nueva cuenta / tarjeta',
    body: root,
    footer,
  });
}

function openCreditCardDetailSheet(ctx, { card, accounts, transactions, categories, recurring, onChanged }) {
  const currency = ctx.state?.currency || undefined;
  const esc = ctx.format.escapeHtml;
  const fmt = (c) => ctx.format.formatMoney(c, currency);
  const today = ctx.format.todayISO();
  const cycle = getCardCycleWindow(card.closingDay, card.dueDay, today);
  let selectedPeriod = cycle.currentPeriod;

  let handle = null;
  const body = document.createElement('div');
  body.className = 'stack';
  body.style.gap = '14px';

  function renderDetail() {
    const stmt = getCardStatementSummary(card, transactions, selectedPeriod);
    const dueDate = getDueDateForPeriod(selectedPeriod, card.closingDay, card.dueDay);
    const totalDebt = Math.max(0, ctx.ledger.computeAccountBalance(card, transactions, accounts));
    const limit = Number(card.creditLimit) || 0;
    const utilPct = limit > 0 ? Math.min(100, Math.round((totalDebt / limit) * 100)) : 0;
    const available = limit > 0 ? Math.max(0, limit - totalDebt) : 0;
    const projections = projectCardStatements(card, transactions, recurring, cycle.currentPeriod, 6);

    const chartItems = projections.map((p) => ({
      label: shortMonthLabel(p.period),
      value: p.total,
      formattedValue: fmt(p.total),
      color: p.period === selectedPeriod ? (card.color || '#2563eb') : 'var(--primary, #3b82f6)',
    }));

    body.innerHTML = `
      <div class="card stack" style="gap:10px; background:linear-gradient(135deg, ${esc(card.color || '#1e293b')}22, transparent); border-left:4px solid ${esc(card.color || '#2563eb')};">
        <div class="row space-between" style="align-items:flex-start;">
          <div>
            <strong style="font-size:1.05rem;">${esc(card.name)}${card.last4 ? ` ···· ${esc(card.last4)}` : ''}</strong>
            <div class="muted" style="font-size:0.78rem;">
              Cierre: ${esc(ctx.format.formatDate(cycle.closingDate))} (${cycle.daysUntilClosing === 0 ? 'hoy' : `${cycle.daysUntilClosing}d`}) ·
              Vto: ${esc(ctx.format.formatDate(dueDate))}
            </div>
          </div>
          <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.78rem;" data-cc-edit>Editar</button>
        </div>

        ${limit > 0 ? `
          <div class="stack" style="gap:4px;">
            <div class="row space-between" style="font-size:0.8rem;">
              <span>Cupo usado: <strong>${esc(fmt(totalDebt))}</strong> (${utilPct}%)</span>
              <span class="muted">Disp: ${esc(fmt(available))}</span>
            </div>
            ${ctx.charts.renderProgressBar({
              value: totalDebt,
              max: limit,
              color: utilPct >= 85 ? 'var(--danger, #dc2626)' : utilPct >= 65 ? 'var(--warning, #d97706)' : (card.color || '#2563eb'),
              warningAt: 65,
              dangerAt: 85,
            })}
          </div>
        ` : ''}
      </div>

      <div class="row space-between" style="align-items:center;">
        <button type="button" class="btn btn-ghost" data-period-delta="-1" aria-label="Resumen anterior">‹</button>
        <div style="text-align:center;">
          <div style="font-weight:700;">Resumen ${esc(longMonthLabel(selectedPeriod))}</div>
          <div class="muted" style="font-size:0.75rem;">
            ${selectedPeriod === cycle.currentPeriod ? 'Período abierto' : selectedPeriod < cycle.currentPeriod ? 'Período cerrado' : 'Proyección futura'}
          </div>
        </div>
        <button type="button" class="btn btn-ghost" data-period-delta="1" aria-label="Resumen siguiente">›</button>
      </div>

      <div class="grid-3" style="gap:8px; text-align:center;">
        <div class="card" style="padding:10px;">
          <div class="muted" style="font-size:0.7rem;">Cargos</div>
          <strong class="amount-neg" style="font-size:0.9rem;">${esc(fmt(stmt.totalCharges))}</strong>
        </div>
        <div class="card" style="padding:10px;">
          <div class="muted" style="font-size:0.7rem;">Pagos/Cred.</div>
          <strong class="amount-pos" style="font-size:0.9rem;">${esc(fmt(stmt.totalPayments + stmt.totalCredits))}</strong>
        </div>
        <div class="card" style="padding:10px;">
          <div class="muted" style="font-size:0.7rem;">Saldo neto</div>
          <strong style="font-size:0.9rem;">${esc(fmt(Math.max(0, stmt.netBalance)))}</strong>
        </div>
      </div>

      ${stmt.netBalance > 0 ? `
        <button type="button" class="btn btn-primary" data-pay-stmt style="width:100%;">
          Pagar resumen (${esc(fmt(stmt.netBalance))})
        </button>
      ` : ''}

      <div class="card stack" style="gap:8px;">
        <div class="row space-between">
          <h4 style="margin:0; font-size:0.9rem;">Proyección próximos 6 resúmenes</h4>
          <span class="muted" style="font-size:0.72rem;">Cuotas + fijos</span>
        </div>
        ${ctx.charts.renderBarChart({ items: chartItems, height: 130 })}
        <div class="row space-between muted" style="font-size:0.72rem; flex-wrap:wrap; gap:4px;">
          ${projections.slice(0, 3).map((p) => `<span>${esc(shortMonthLabel(p.period))}: ${esc(fmt(p.total))}</span>`).join('')}
        </div>
      </div>

      <div class="stack" style="gap:6px;">
        <h4 style="margin:0; font-size:0.9rem;">Movimientos del resumen (${stmt.items.length})</h4>
        ${stmt.items.length === 0
          ? `<p class="muted" style="margin:0; font-size:0.84rem;">No hay cargos ni pagos registrados en este período.</p>`
          : `<div class="list">${stmt.items.map((tx) => ctx.ui.renderMovementRow(tx, { accounts, categories, currency })).join('')}</div>`}
      </div>
    `;

    body.querySelectorAll('[data-period-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedPeriod = shiftYM(selectedPeriod, Number(btn.dataset.periodDelta));
        renderDetail();
      });
    });

    body.querySelector('[data-cc-edit]')?.addEventListener('click', () => {
      handle?.close?.();
      openAccountEditor(ctx, { editing: card, allAccounts: accounts, onSaved: onChanged });
    });

    body.querySelector('[data-pay-stmt]')?.addEventListener('click', () => {
      handle?.close?.();
      ctx.openQuickAdd({
        kind: 'card_payment',
        toAccountId: card.id,
        amount: stmt.netBalance,
        merchant: `Pago resumen ${card.name} ${selectedPeriod}`,
        statementPeriod: selectedPeriod,
      });
    });
  }

  renderDetail();
  handle = ctx.modal.openSheet({
    title: 'Detalle de tarjeta',
    body,
    className: 'card-detail-sheet',
  });
}

export default {
  id: 'accounts',
  name: 'Tarjetas y Cuentas',
  description: 'Control de saldos, límites, cierres, resúmenes y cuotas de tarjetas.',
  icon: 'credit-card',
  core: true,
  enabledByDefault: true,
  nav: { label: 'Tarjetas', order: 3, location: 'primary' },

  async render(container, ctx) {
    const currency = ctx.state?.currency || undefined;
    const esc = ctx.format.escapeHtml;
    const fmt = (c) => ctx.format.formatMoney(c, currency);

    async function draw() {
      const [accounts, transactions, categories, recurring] = await Promise.all([
        ctx.db.getAll('accounts'),
        ctx.db.getAll('transactions'),
        ctx.db.getAll('categories'),
        ctx.db.getAll('recurring').catch(() => []),
      ]);
      const today = ctx.format.todayISO();
      const monthYM = ctx.state?.activeMonth || ctx.format.currentMonthISO();
      const visibleAccounts = accounts.filter((a) => !a.archived);
      const archivedAccounts = accounts.filter((a) => a.archived);

      const creditCards = visibleAccounts.filter((a) => a.type === 'credit_card');
      const debitCards = visibleAccounts.filter((a) => a.type === 'debit_card');
      const banksAndWallets = visibleAccounts.filter((a) => a.type === 'bank' || a.type === 'wallet');
      const cashAccounts = visibleAccounts.filter((a) => a.type === 'cash');

      let totalLiquidity = 0;
      let totalCardDebt = 0;
      let totalAvailableLimit = 0;

      for (const acc of visibleAccounts) {
        const bal = ctx.ledger.computeAccountBalance(acc, transactions, accounts);
        if (acc.type === 'credit_card') {
          const debt = Math.max(0, bal);
          totalCardDebt += debt;
          if (Number(acc.creditLimit) > 0) {
            totalAvailableLimit += Math.max(0, Number(acc.creditLimit) - debt);
          }
        } else if (acc.type === 'debit_card' && acc.linkedAccountId) {
          // Ya se contabiliza en la cuenta vinculada para no duplicar liquidez
        } else {
          totalLiquidity += bal;
        }
      }

      const accMap = new Map(accounts.map((a) => [a.id, a]));

      container.innerHTML = `
        <div class="stack" style="gap:16px;">
          <div class="section-header row space-between" style="flex-wrap:wrap; gap:10px;">
            <div>
              <h2 style="margin:0; font-size:1.2rem;">Tarjetas y Cuentas</h2>
              <span class="muted" style="font-size:0.82rem;">Liquidez, cupos y ciclos de facturación</span>
            </div>
            <button type="button" class="btn btn-primary" data-action="new-account">
              ${ctx.ui.iconSvg('plus', 16)}
              <span>Nueva cuenta</span>
            </button>
          </div>

          <div class="kpi-grid grid-3">
            ${ctx.ui.renderKpiCard({
              label: 'Liquidez total',
              value: fmt(totalLiquidity),
              sublabel: 'Bancos, billeteras y efectivo',
              accent: 'success',
              icon: 'wallet',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Deuda tarjetas',
              value: fmt(totalCardDebt),
              sublabel: `${creditCards.length} tarjeta${creditCards.length === 1 ? '' : 's'} de crédito`,
              accent: totalCardDebt > 0 ? 'danger' : 'primary',
              icon: 'credit-card',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Cupo disponible',
              value: fmt(totalAvailableLimit),
              sublabel: 'Límite total restante',
              icon: 'shield',
            })}
          </div>

          ${visibleAccounts.length === 0
            ? ctx.ui.renderEmptyState({
                icon: 'credit-card',
                title: 'Sin cuentas ni tarjetas',
                message: 'Agregá tu banco, billetera virtual, efectivo o tarjeta para comenzar.',
                actionHtml: '<button type="button" class="btn btn-primary" data-action="new-account-empty">Crear primera cuenta</button>',
              })
            : `
              ${creditCards.length > 0 ? `
                <section class="stack" style="gap:10px;">
                  <h3 style="margin:0; font-size:0.95rem;">Tarjetas de Crédito</h3>
                  <div class="stack" style="gap:10px;">
                    ${creditCards.map((card) => {
                      const cycle = getCardCycleWindow(card.closingDay, card.dueDay, today);
                      const stmt = getCardStatementSummary(card, transactions, cycle.currentPeriod);
                      const debt = Math.max(0, ctx.ledger.computeAccountBalance(card, transactions, accounts));
                      const limit = Number(card.creditLimit) || 0;
                      const pct = limit > 0 ? Math.min(100, Math.round((debt / limit) * 100)) : 0;
                      return `
                        <div class="card stack" style="gap:10px; border-left:4px solid ${esc(card.color || '#2563eb')}; cursor:pointer;" data-open-card="${esc(card.id)}">
                          <div class="row space-between" style="align-items:flex-start;">
                            <div class="stack" style="gap:2px;">
                              <strong style="font-size:1rem;">${esc(card.name)}${card.last4 ? ` ···· ${esc(card.last4)}` : ''}</strong>
                              <span class="muted" style="font-size:0.78rem;">
                                Cierra en ${cycle.daysUntilClosing}d (${esc(ctx.format.formatDate(cycle.closingDate))}) · Vto ${esc(ctx.format.formatDate(cycle.dueDate))}
                              </span>
                            </div>
                            <div style="text-align:right;">
                              <div class="muted" style="font-size:0.7rem;">Resumen actual</div>
                              <strong class="amount-neg" style="font-size:1rem;">${esc(fmt(Math.max(0, stmt.netBalance)))}</strong>
                            </div>
                          </div>
                          ${limit > 0 ? `
                            <div class="stack" style="gap:4px;">
                              ${ctx.charts.renderProgressBar({
                                value: debt,
                                max: limit,
                                color: pct >= 85 ? 'var(--danger, #dc2626)' : pct >= 65 ? 'var(--warning, #d97706)' : (card.color || '#2563eb'),
                                warningAt: 65,
                                dangerAt: 85,
                              })}
                              <div class="row space-between muted" style="font-size:0.74rem;">
                                <span>Deuda total: ${esc(fmt(debt))} (${pct}%)</span>
                                <span>Cupo disp.: ${esc(fmt(Math.max(0, limit - debt)))}</span>
                              </div>
                            </div>
                          ` : `<div class="muted" style="font-size:0.76rem;">Deuda total acumulada: ${esc(fmt(debt))} · Tocá para ver proyección</div>`}
                        </div>
                      `;
                    }).join('')}
                  </div>
                </section>
              ` : ''}

              ${debitCards.length > 0 ? `
                <section class="stack" style="gap:10px;">
                  <h3 style="margin:0; font-size:0.95rem;">Tarjetas de Débito</h3>
                  <div class="stack" style="gap:8px;">
                    ${debitCards.map((card) => {
                      const stats = ctx.ledger.computeDebitCardStats(card, transactions, accounts, monthYM);
                      const linked = card.linkedAccountId ? accMap.get(card.linkedAccountId) : null;
                      const bal = stats?.linkedBalance ?? ctx.ledger.computeAccountBalance(card, transactions, accounts);
                      const spentMonth = stats?.spentMonth ?? 0;
                      return `
                        <div class="card row space-between" style="border-left:4px solid ${esc(card.color || '#0f766e')}; cursor:pointer;" data-edit-acc="${esc(card.id)}">
                          <div class="stack" style="gap:2px;">
                            <strong>${esc(card.name)}${card.last4 ? ` ···· ${esc(card.last4)}` : ''}</strong>
                            <span class="muted" style="font-size:0.78rem;">
                              ${linked ? `Vinculada a ${esc(linked.name)}` : 'Saldo propio'} · Gastado este mes: ${esc(fmt(spentMonth))}
                            </span>
                          </div>
                          <div style="text-align:right;">
                            <div class="muted" style="font-size:0.7rem;">Disponible</div>
                            <strong>${esc(fmt(bal))}</strong>
                          </div>
                        </div>
                      `;
                    }).join('')}
                  </div>
                </section>
              ` : ''}

              ${banksAndWallets.length > 0 ? `
                <section class="stack" style="gap:10px;">
                  <h3 style="margin:0; font-size:0.95rem;">Bancos y Billeteras</h3>
                  <div class="stack" style="gap:8px;">
                    ${banksAndWallets.map((acc) => {
                      const bal = ctx.ledger.computeAccountBalance(acc, transactions, accounts);
                      return `
                        <div class="card row space-between" style="border-left:4px solid ${esc(acc.color || '#2563eb')}; cursor:pointer;" data-edit-acc="${esc(acc.id)}">
                          <div class="stack" style="gap:2px;">
                            <strong>${esc(acc.name)}</strong>
                            <span class="muted" style="font-size:0.78rem;">${esc(getTypeLabel(acc.type))}</span>
                          </div>
                          <strong class="${bal < 0 ? 'amount-neg' : ''}">${esc(fmt(bal))}</strong>
                        </div>
                      `;
                    }).join('')}
                  </div>
                </section>
              ` : ''}

              ${cashAccounts.length > 0 ? `
                <section class="stack" style="gap:10px;">
                  <h3 style="margin:0; font-size:0.95rem;">Efectivo</h3>
                  <div class="stack" style="gap:8px;">
                    ${cashAccounts.map((acc) => {
                      const bal = ctx.ledger.computeAccountBalance(acc, transactions, accounts);
                      return `
                        <div class="card row space-between" style="border-left:4px solid ${esc(acc.color || '#16a34a')}; cursor:pointer;" data-edit-acc="${esc(acc.id)}">
                          <div class="stack" style="gap:2px;">
                            <strong>${esc(acc.name)}</strong>
                            <span class="muted" style="font-size:0.78rem;">Efectivo</span>
                          </div>
                          <strong class="${bal < 0 ? 'amount-neg' : ''}">${esc(fmt(bal))}</strong>
                        </div>
                      `;
                    }).join('')}
                  </div>
                </section>
              ` : ''}

              ${archivedAccounts.length > 0 ? `
                <details class="card">
                  <summary class="muted" style="cursor:pointer; font-size:0.86rem;">Cuentas archivadas (${archivedAccounts.length})</summary>
                  <div class="list" style="margin-top:8px;">
                    ${archivedAccounts.map((acc) => `
                      <div class="list-item row space-between" style="cursor:pointer;" data-edit-acc="${esc(acc.id)}">
                        <span class="muted">${esc(acc.name)} · ${esc(getTypeLabel(acc.type))}</span>
                        <span class="badge">Restaurar</span>
                      </div>
                    `).join('')}
                  </div>
                </details>
              ` : ''}
            `}
        </div>
      `;

      const openNew = () => openAccountEditor(ctx, { allAccounts: accounts, onSaved: draw });
      container.querySelector('[data-action="new-account"]')?.addEventListener('click', openNew);
      container.querySelector('[data-action="new-account-empty"]')?.addEventListener('click', openNew);

      container.querySelectorAll('[data-open-card]').forEach((el) => {
        el.addEventListener('click', () => {
          const card = accounts.find((a) => a.id === el.dataset.openCard);
          if (card) {
            openCreditCardDetailSheet(ctx, { card, accounts, transactions, categories, recurring, onChanged: draw });
          }
        });
      });

      container.querySelectorAll('[data-edit-acc]').forEach((el) => {
        el.addEventListener('click', () => {
          const acc = accounts.find((a) => a.id === el.dataset.editAcc);
          if (acc) {
            openAccountEditor(ctx, { editing: acc, allAccounts: accounts, onSaved: draw });
          }
        });
      });
    }

    await draw();
  },
};
