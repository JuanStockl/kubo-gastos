// Dashboard principal de Kubo: Disponible Seguro, desglose por medio de pago,
// alertas accionables, host dinámico de widgets de módulos y últimos movimientos.
import { diffDaysISO, getCardCycleWindow, getCardStatementSummary, getDueDateForPeriod, shiftYM } from '../accounts/cardCycle.js';

const METHOD_META = [
  { id: 'credit_card', label: 'Crédito', color: '#7c3aed' },
  { id: 'debit_card', label: 'Débito', color: '#0ea5e9' },
  { id: 'transfer', label: 'Transferencias', color: '#2563eb' },
  { id: 'cash', label: 'Efectivo', color: '#16a34a' },
  { id: 'other', label: 'Otros', color: '#64748b' },
];

function formatMonthLabel(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m)) return ym;
  const d = new Date(Date.UTC(y, m - 1, 15));
  const label = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function buildAlerts({ accounts, transactions, recurring, budgets, categories, captureInbox, monthYM, today, fmt }) {
  const alerts = [];

  // 1. Vencimientos de tarjetas <= 7 días
  for (const card of accounts) {
    if (!card || card.archived || card.type !== 'credit_card') continue;
    const cycle = getCardCycleWindow(card.closingDay, card.dueDay, today);
    const prevPeriod = shiftYM(cycle.currentPeriod, -1);
    const prevDue = getDueDateForPeriod(prevPeriod, card.closingDay, card.dueDay);

    const candidates = [
      { period: prevPeriod, dueDate: prevDue },
      { period: cycle.currentPeriod, dueDate: cycle.dueDate },
    ];

    for (const c of candidates) {
      const days = diffDaysISO(today, c.dueDate);
      if (days >= 0 && days <= 7) {
        const stmt = getCardStatementSummary(card, transactions, c.period);
        if (stmt.netBalance > 0) {
          alerts.push({
            type: 'warning',
            title: `${card.name} vence ${days === 0 ? 'hoy' : `en ${days}d`}`,
            detail: `Resumen ${c.period}: ${fmt(stmt.netBalance)}`,
            route: 'accounts',
            params: {},
          });
        }
      }
    }
  }

  // 2. Suscripciones / fijos por vencer <= 5 días
  const dueRec = (recurring || []).filter((r) => {
    if (!r || !r.active || r.kind !== 'expense' || !r.nextDueDate) return false;
    const d = diffDaysISO(today, r.nextDueDate);
    return d <= 5;
  });
  if (dueRec.length > 0) {
    const sum = dueRec.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    alerts.push({
      type: dueRec.some((r) => r.nextDueDate <= today) ? 'danger' : 'warning',
      title: `${dueRec.length} pago${dueRec.length === 1 ? '' : 's'} fijo${dueRec.length === 1 ? '' : 's'} por vencer`,
      detail: `Total próximo: ${fmt(sum)}`,
      route: 'recurring',
      params: {},
    });
  }

  // 3. Capturas pendientes en captureInbox
  const pendingCaptures = (captureInbox || []).filter((c) => !c.status || c.status === 'pending');
  if (pendingCaptures.length > 0) {
    alerts.push({
      type: 'info',
      title: `${pendingCaptures.length} captura${pendingCaptures.length === 1 ? '' : 's'} pendiente${pendingCaptures.length === 1 ? '' : 's'}`,
      detail: 'Revisá y aprobá tus movimientos capturados',
      route: 'capture',
      params: {},
    });
  }

  // 4. Categorías de presupuesto >= 80%
  const catMap = new Map((categories || []).map((c) => [c.id, c]));
  const spentByCat = new Map();
  for (const tx of transactions || []) {
    if (tx && tx.kind === 'expense' && String(tx.date || '').slice(0, 7) === monthYM && tx.categoryId) {
      spentByCat.set(tx.categoryId, (spentByCat.get(tx.categoryId) || 0) + (Number(tx.amount) || 0));
    }
  }
  const hotBudgets = [];
  for (const b of budgets || []) {
    if (!b || b.month !== monthYM || !(Number(b.assignedAmount) > 0)) continue;
    const spent = spentByCat.get(b.categoryId) || 0;
    const pct = Math.round((spent / Number(b.assignedAmount)) * 100);
    if (pct >= 80) {
      hotBudgets.push({ name: catMap.get(b.categoryId)?.name || 'Categoría', pct });
    }
  }
  if (hotBudgets.length > 0) {
    hotBudgets.sort((a, b) => b.pct - a.pct);
    const top = hotBudgets[0];
    alerts.push({
      type: top.pct >= 100 ? 'danger' : 'warning',
      title: `${hotBudgets.length} presupuesto${hotBudgets.length === 1 ? '' : 's'} en alerta`,
      detail: `${top.name}: ${top.pct}% usado`,
      route: 'budgets',
      params: { month: monthYM },
    });
  }

  return alerts;
}

export default {
  id: 'dashboard',
  name: 'Inicio',
  description: 'Resumen financiero, disponible seguro, desglose por medio de pago y alertas.',
  icon: 'home',
  core: true,
  enabledByDefault: true,
  nav: { label: 'Inicio', order: 1, location: 'primary' },

  async render(container, ctx, params = {}) {
    let monthYM = params.month || ctx.state?.activeMonth || ctx.format.currentMonthISO();
    const currency = ctx.state?.currency || undefined;
    const esc = ctx.format.escapeHtml;
    const fmt = (c) => ctx.format.formatMoney(c, currency);

    async function draw() {
      const [accounts, transactions, categories, budgets, recurring, captureInbox, householdPlan] = await Promise.all([
        ctx.db.getAll('accounts'),
        ctx.db.getAll('transactions'),
        ctx.db.getAll('categories'),
        ctx.db.getAll('budgets').catch(() => []),
        ctx.db.getAll('recurring').catch(() => []),
        ctx.db.getAll('captureInbox').catch(() => []),
        ctx.db.getSetting('householdPlan', null).catch(() => null),
      ]);

      const today = ctx.format.todayISO();
      const isEmpty = accounts.length === 0 && transactions.length === 0;

      const safe = ctx.ledger.computeSafeToSpend({ accounts, transactions, recurring, monthYM }) || {};
      const liquidCash = safe.liquidTotal ?? 0;
      const cardDue = safe.cardCommitments ?? 0;
      const pendingRec = safe.recurringCommitments ?? 0;
      const safeAmount = safe.safeToSpend ?? (liquidCash - cardDue - pendingRec);

      const summary = ctx.ledger.computeMonthlySummary(transactions, monthYM) || {};
      const income = summary.totalIncome ?? 0;
      const expenses = summary.totalExpense ?? 0;
      const netFlow = summary.netCashflow ?? (income - expenses);
      const transfersTotal = summary.transfersInternal ?? 0;
      const cardPaymentsTotal = summary.cardPayments ?? 0;

      // Desglose por medio de pago desde summary o cálculo directo
      const byMethodRaw = summary.byMethod || {};
      const methodItems = METHOD_META.map((m) => {
        let val = Number(byMethodRaw[m.id] ?? 0);
        if (!summary.byMethod) {
          val = transactions
            .filter((t) => t && t.kind === 'expense' && String(t.date || '').slice(0, 7) === monthYM && (t.paymentMethod || 'other') === m.id)
            .reduce((s, t) => s + (Number(t.amount) || 0), 0);
        }
        return { ...m, value: val };
      });
      const totalMethodSpend = methodItems.reduce((s, i) => s + i.value, 0);
      const donutItems = methodItems
        .filter((i) => i.value > 0)
        .map((i) => ({ label: i.label, value: i.value, color: i.color }));

      const alerts = buildAlerts({
        accounts, transactions, recurring, budgets, categories, captureInbox, monthYM, today, fmt,
      });

      const hasPlan = Boolean(householdPlan && Array.isArray(householdPlan.incomes) && householdPlan.incomes.length > 0);
      let planHtml = '';
      if (hasPlan) {
        const totalIncomes = householdPlan.incomes.reduce((s, i) => s + (Number(i.amount) || 0), 0);
        const plannedFixed = Number(householdPlan.plannedFixedTotal) || 0;
        const householdSurplus = totalIncomes - plannedFixed;
        const personalDebt = Number(householdPlan.personalDebtMonthly) || 0;
        const realAvailable = householdSurplus - personalDebt;
        const varBudgets = Array.isArray(householdPlan.variableBudgets) ? householdPlan.variableBudgets : [];

        const monthExpenses = transactions.filter(
          (t) => t && t.kind === 'expense' && String(t.date || '').slice(0, 7) === monthYM
        );
        const varRows = varBudgets.map((vb) => {
          const spent = monthExpenses
            .filter((t) => t.categoryId === vb.categoryId)
            .reduce((s, t) => s + (Number(t.amount) || 0), 0);
          const budget = Number(vb.amount) || 0;
          return { name: vb.name, budget, spent, remaining: budget - spent };
        });
        const totalVarBudget = varRows.reduce((s, r) => s + r.budget, 0);
        const totalVarSpent = varRows.reduce((s, r) => s + r.spent, 0);
        const realSavings = realAvailable - Math.max(0, totalVarSpent - totalVarBudget);

        planHtml = `
          <div class="card stack" style="gap:12px;">
            <div class="row space-between">
              <h3 style="margin:0; font-size:0.98rem;">Plan del Hogar y Ahorro Real</h3>
              <span class="badge badge-income">Sobra real: ${esc(fmt(realAvailable))}</span>
            </div>
            <div class="stack" style="gap:4px; font-size:0.85rem;">
              ${householdPlan.incomes.map((inc) => `
                <div class="row space-between"><span class="muted">${esc(inc.name)}</span><span>${esc(fmt(inc.amount))}</span></div>
              `).join('')}
              <div class="row space-between" style="border-top:1px solid var(--border, #e5e7eb); padding-top:4px; font-weight:600;">
                <span>Total ingresos hogar</span><span class="amount-pos">${esc(fmt(totalIncomes))}</span>
              </div>
              <div class="row space-between"><span class="muted">Gastos planificados hogar</span><span class="amount-neg">-${esc(fmt(plannedFixed))}</span></div>
              <div class="row space-between"><span>Sobra del hogar</span><strong>${esc(fmt(householdSurplus))}</strong></div>
              ${personalDebt > 0 ? `<div class="row space-between"><span class="muted">Gasto personal / deuda</span><span class="amount-neg">-${esc(fmt(personalDebt))}</span></div>` : ''}
              <div class="row space-between" style="border-top:1px solid var(--border, #e5e7eb); padding-top:6px; font-weight:700;">
                <span>SOBRA REAL DISPONIBLE</span><span class="${realAvailable < 0 ? 'amount-neg' : 'amount-pos'}">${esc(fmt(realAvailable))}</span>
              </div>
            </div>

            ${varRows.length > 0 ? `
              <div style="overflow-x:auto; border-top:1px solid var(--border, #e5e7eb); padding-top:8px;">
                <div class="muted text-xs" style="margin-bottom:6px;">Control variable del mes (${esc(formatMonthLabel(monthYM))})</div>
                <table style="width:100%; border-collapse:collapse; font-size:0.82rem;">
                  <thead>
                    <tr class="muted" style="text-align:left; border-bottom:1px solid var(--border, #e5e7eb);">
                      <th style="padding:6px 4px;">Categoría</th>
                      <th style="padding:6px 4px; text-align:right;">Presup.</th>
                      <th style="padding:6px 4px; text-align:right;">Real</th>
                      <th style="padding:6px 4px; text-align:right;">Te queda</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${varRows.map((r) => `
                      <tr style="border-bottom:1px solid var(--border, #e5e7eb);">
                        <td style="padding:6px 4px;">${esc(r.name)}</td>
                        <td style="padding:6px 4px; text-align:right; font-variant-numeric:tabular-nums;">${esc(fmt(r.budget))}</td>
                        <td style="padding:6px 4px; text-align:right; font-variant-numeric:tabular-nums;">${esc(fmt(r.spent))}</td>
                        <td style="padding:6px 4px; text-align:right; font-variant-numeric:tabular-nums;" class="${r.remaining < 0 ? 'amount-neg' : 'amount-pos'}">${esc(fmt(r.remaining))}</td>
                      </tr>
                    `).join('')}
                    <tr style="font-weight:700;">
                      <td style="padding:6px 4px;">TOTAL variable</td>
                      <td style="padding:6px 4px; text-align:right; font-variant-numeric:tabular-nums;">${esc(fmt(totalVarBudget))}</td>
                      <td style="padding:6px 4px; text-align:right; font-variant-numeric:tabular-nums;">${esc(fmt(totalVarSpent))}</td>
                      <td style="padding:6px 4px; text-align:right; font-variant-numeric:tabular-nums;" class="${totalVarBudget - totalVarSpent < 0 ? 'amount-neg' : 'amount-pos'}">${esc(fmt(totalVarBudget - totalVarSpent))}</td>
                    </tr>
                  </tbody>
                </table>
                <div class="row space-between" style="margin-top:8px; padding:8px 10px; border-radius:8px; background:rgba(22,163,74,0.12); font-size:0.86rem; font-weight:700;">
                  <span>AHORRO REAL DEL MES</span>
                  <span class="${realSavings < 0 ? 'amount-neg' : 'amount-pos'}">${esc(fmt(realSavings))}</span>
                </div>
              </div>
            ` : ''}
          </div>
        `;
      }

      const recentTx = [...transactions]
        .sort((a, b) => {
          const dc = String(b.date || '').localeCompare(String(a.date || ''));
          return dc !== 0 ? dc : String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
        })
        .slice(0, 5);

      container.innerHTML = `
        <div class="stack" style="gap:16px;">
          ${isEmpty ? `
            <div class="card stack" style="gap:12px; border:1px solid var(--primary, #2563eb); background:linear-gradient(135deg, rgba(37,99,235,0.08), transparent);">
              <div>
                <h2 style="margin:0; font-size:1.2rem;">¡Bienvenido a Kubo!</h2>
                <p class="muted" style="margin:6px 0 0; font-size:0.88rem;">
                  Tus datos se guardan 100% en tu dispositivo, sin cuentas en la nube ni costos. Podés cargar datos de ejemplo o crear tu primera cuenta.
                </p>
              </div>
              <div class="row" style="gap:8px; flex-wrap:wrap;">
                <button type="button" class="btn btn-primary" data-action="load-demo">Cargar datos demo</button>
                <button type="button" class="btn btn-ghost" data-action="go-accounts">Crear cuenta</button>
              </div>
            </div>
          ` : ''}

          <!-- Hero Disponible Seguro -->
          <div class="hero-card stack" style="gap:14px;">
            <div class="row space-between" style="align-items:center;">
              <span style="font-size:0.84rem; font-weight:600; opacity:0.9;">Disponible seguro</span>
              <div class="row" style="gap:4px; align-items:center;">
                <button type="button" class="btn btn-ghost btn-sm" style="color:#f8fafc; min-height:30px; padding:0 8px;" data-d-delta="-1" aria-label="Mes anterior">‹</button>
                <span style="font-size:0.82rem; font-weight:650; min-width:110px; text-align:center;">${esc(formatMonthLabel(monthYM))}</span>
                <button type="button" class="btn btn-ghost btn-sm" style="color:#f8fafc; min-height:30px; padding:0 8px;" data-d-delta="1" aria-label="Mes siguiente">›</button>
              </div>
            </div>

            <div class="hero-value" style="color:${safeAmount < 0 ? '#fecaca' : '#ffffff'};">
              ${esc(fmt(safeAmount))}
            </div>

            <div class="row" style="flex-wrap:wrap; gap:6px;">
              <span class="pill" style="background:rgba(255,255,255,0.16); color:#ffffff; border-color:transparent; font-size:0.74rem; min-height:30px; padding:0 10px;">
                Liquidez: <strong>${esc(fmt(liquidCash))}</strong>
              </span>
              <span class="pill" style="background:rgba(255,255,255,0.16); color:#ffffff; border-color:transparent; font-size:0.74rem; min-height:30px; padding:0 10px;">
                Resúmenes TC: <strong>-${esc(fmt(cardDue))}</strong>
              </span>
              <span class="pill" style="background:rgba(255,255,255,0.16); color:#ffffff; border-color:transparent; font-size:0.74rem; min-height:30px; padding:0 10px;">
                Fijos pend.: <strong>-${esc(fmt(pendingRec))}</strong>
              </span>
            </div>
          </div>

          <!-- Alertas accionables -->
          ${alerts.length > 0 ? `
            <div class="stack" style="gap:8px;">
              ${alerts.map((a, idx) => `
                <button type="button" class="alert-banner ${a.type === 'danger' ? 'danger' : a.type === 'warning' ? 'warning' : ''} row space-between" data-alert-idx="${idx}"
                  style="width:100%; text-align:left; cursor:pointer; align-items:center;">
                  <div class="stack" style="gap:2px;">
                    <strong style="font-size:0.86rem;">${esc(a.title)}</strong>
                    <span class="muted" style="font-size:0.76rem;">${esc(a.detail)}</span>
                  </div>
                  <span class="muted" style="font-size:0.8rem;">Ver ›</span>
                </button>
              `).join('')}
            </div>
          ` : ''}

          <!-- Flujo del mes -->
          <div class="card stack" style="gap:10px;">
            <div class="row space-between">
              <h3 style="margin:0; font-size:0.98rem;">Flujo del mes</h3>
              <span class="badge">${esc(formatMonthLabel(monthYM))}</span>
            </div>
            <div class="grid-3" style="gap:8px; text-align:center;">
              <div>
                <div class="muted" style="font-size:0.72rem;">Ingresos</div>
                <strong class="amount-pos" style="font-size:0.95rem;">+${esc(fmt(income))}</strong>
              </div>
              <div>
                <div class="muted" style="font-size:0.72rem;">Gastos</div>
                <strong class="amount-neg" style="font-size:0.95rem;">-${esc(fmt(expenses))}</strong>
              </div>
              <div>
                <div class="muted" style="font-size:0.72rem;">Balance</div>
                <strong class="${netFlow < 0 ? 'amount-neg' : 'amount-pos'}" style="font-size:0.95rem;">${esc(fmt(netFlow))}</strong>
              </div>
            </div>
            <div class="row space-between muted" style="font-size:0.75rem; border-top:1px solid var(--border, #e5e7eb); padding-top:8px; flex-wrap:wrap; gap:6px;">
              <span>Transf. internas: ${esc(fmt(transfersTotal))} (no duplican gastos)</span>
              <span>Pagos TC: ${esc(fmt(cardPaymentsTotal))}</span>
            </div>
          </div>

          ${planHtml}

          <!-- Desglose por Medio de Pago -->
          <div class="card stack" style="gap:12px;">
            <div class="row space-between">
              <h3 style="margin:0; font-size:0.98rem;">Por medio de pago</h3>
              <span class="muted" style="font-size:0.76rem;">Tocá para filtrar</span>
            </div>

            <div class="row" style="gap:16px; align-items:center; flex-wrap:wrap;">
              <div style="flex:0 0 auto; margin:0 auto;">
                ${ctx.charts.renderDonutChart({
                  items: donutItems,
                  centerLabel: 'Gastos',
                  centerValue: fmt(totalMethodSpend),
                  size: 148,
                  showLegend: false,
                })}
              </div>
              <div class="stack" style="flex:1; min-width:170px; gap:8px;">
                ${methodItems.map((m) => {
                  const pct = totalMethodSpend > 0 ? Math.round((m.value / totalMethodSpend) * 100) : 0;
                  return `
                    <button type="button" class="row space-between btn-ghost" data-go-method="${m.id}"
                      style="width:100%; padding:6px 8px; border-radius:8px; border:1px solid transparent; cursor:pointer;">
                      <div class="row" style="gap:8px; align-items:center;">
                        <span style="width:10px; height:10px; border-radius:50%; background:${m.color}; display:inline-block;"></span>
                        <span style="font-size:0.86rem;">${esc(m.label)}</span>
                      </div>
                      <div style="text-align:right; font-size:0.84rem;">
                        <strong>${esc(fmt(m.value))}</strong>
                        <span class="muted" style="font-size:0.74rem; margin-left:4px;">${pct}%</span>
                      </div>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          </div>

          <!-- Host dinámico de widgets de otros módulos habilitados -->
          <div data-role="widget-host" class="stack" style="gap:12px;"></div>

          <!-- Últimos movimientos -->
          <div class="card stack" style="gap:8px;">
            <div class="row space-between">
              <h3 style="margin:0; font-size:0.98rem;">Últimos movimientos</h3>
              <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.8rem;" data-go-movements>Ver todos</button>
            </div>
            ${recentTx.length === 0
              ? `<p class="muted" style="margin:0; font-size:0.85rem;">Todavía no registraste movimientos. Tocá el botón + para empezar.</p>`
              : `<div class="list">${recentTx.map((tx) => ctx.ui.renderMovementRow(tx, {
                  accounts,
                  categories,
                  currency,
                  onClickAttr: `data-go-tx="${esc(tx.id)}"`,
                })).join('')}</div>`}
          </div>
        </div>
      `;

      // Handlers
      container.querySelectorAll('[data-d-delta]').forEach((btn) => {
        btn.addEventListener('click', () => {
          monthYM = ctx.format.addMonths(monthYM, Number(btn.dataset.dDelta));
          if (ctx.state) ctx.state.activeMonth = monthYM;
          draw();
        });
      });

      container.querySelector('[data-action="load-demo"]')?.addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try {
          await ctx.seed.loadDemoData();
          ctx.modal.showToast('Datos demo cargados correctamente', 'success');
          draw();
        } catch (err) {
          ctx.modal.showToast(err?.message || 'No se pudieron cargar los datos demo', 'error');
          e.currentTarget.disabled = false;
        }
      });

      container.querySelector('[data-action="go-accounts"]')?.addEventListener('click', () => ctx.navigate('accounts'));
      container.querySelector('[data-go-movements]')?.addEventListener('click', () => ctx.navigate('movements', { month: monthYM }));

      container.querySelectorAll('[data-go-method]').forEach((btn) => {
        btn.addEventListener('click', () => {
          ctx.navigate('movements', { paymentMethod: btn.dataset.goMethod, month: monthYM });
        });
      });

      container.querySelectorAll('[data-alert-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const alert = alerts[Number(btn.dataset.alertIdx)];
          if (alert) ctx.navigate(alert.route, alert.params || {});
        });
      });

      container.querySelectorAll('[data-go-tx]').forEach((row) => {
        row.addEventListener('click', () => {
          ctx.navigate('movements', { month: monthYM });
        });
      });

      // Renderizar widgets dinámicos registrados por otros módulos habilitados
      const widgetHost = container.querySelector('[data-role="widget-host"]');
      const widgets = ctx.registry?.getDashboardWidgets?.() || [];
      const sortedWidgets = [...widgets].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
      for (const widget of sortedWidgets) {
        if (!widget || typeof widget.render !== 'function') continue;
        const slot = document.createElement('div');
        slot.dataset.widgetId = widget.id || '';
        widgetHost.appendChild(slot);
        try {
          await widget.render(slot, ctx);
        } catch (err) {
          console.error(`Error renderizando widget ${widget.id}:`, err);
          slot.remove();
        }
      }
    }

    await draw();
  },
};
