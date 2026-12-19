// Módulo de Presupuestos por Sobres (Zero-based / Rollover) + widget de Dashboard.

function formatMonthLabel(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m)) return ym;
  const d = new Date(Date.UTC(y, m - 1, 15));
  const label = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function computeBudgetRows({ categories, budgets, transactions, monthYM, addMonths }) {
  const prevYM = addMonths(monthYM, -1);
  const expenseCats = [...categories]
    .filter((c) => c.type === 'expense')
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99));

  const budgetByKey = new Map();
  for (const b of budgets) {
    budgetByKey.set(`${b.month}::${b.categoryId}`, b);
  }

  const spentThisMonth = new Map();
  const spentPrevMonth = new Map();
  let unbudgetedSpent = 0;

  for (const tx of transactions) {
    if (!tx || tx.kind !== 'expense') continue;
    const txMonth = String(tx.date || '').slice(0, 7);
    const amount = Number(tx.amount) || 0;
    const catId = tx.categoryId || '__none__';
    if (txMonth === monthYM) {
      spentThisMonth.set(catId, (spentThisMonth.get(catId) || 0) + amount);
    } else if (txMonth === prevYM) {
      spentPrevMonth.set(catId, (spentPrevMonth.get(catId) || 0) + amount);
    }
  }

  let totalAssigned = 0;
  let totalRollover = 0;
  let totalSpent = 0;
  let totalAvailable = 0;

  const rows = expenseCats.map((cat) => {
    const entry = budgetByKey.get(`${monthYM}::${cat.id}`) || null;
    const prevEntry = budgetByKey.get(`${prevYM}::${cat.id}`) || null;

    const assigned = Number(entry?.assignedAmount) || 0;
    const rolloverEnabled = Boolean(entry?.rolloverEnabled);
    const prevAssigned = Number(prevEntry?.assignedAmount) || 0;
    const prevSpent = spentPrevMonth.get(cat.id) || 0;
    const rolloverAmount = rolloverEnabled ? Math.max(0, prevAssigned - prevSpent) : 0;

    const effectiveBudget = assigned + rolloverAmount;
    const spent = spentThisMonth.get(cat.id) || 0;
    const available = effectiveBudget - spent;
    const pct = effectiveBudget > 0 ? Math.round((spent / effectiveBudget) * 100) : (spent > 0 ? 100 : 0);

    if (effectiveBudget > 0) {
      totalAssigned += assigned;
      totalRollover += rolloverAmount;
      totalSpent += spent;
      totalAvailable += available;
    } else if (spent > 0) {
      unbudgetedSpent += spent;
    }

    return {
      category: cat,
      entry,
      assigned,
      rolloverEnabled,
      rolloverAmount,
      effectiveBudget,
      spent,
      available,
      pct,
    };
  });

  // También sumar gastos sin categoría
  unbudgetedSpent += spentThisMonth.get('__none__') || 0;

  return {
    rows,
    totalAssigned,
    totalRollover,
    totalBudget: totalAssigned + totalRollover,
    totalSpent,
    totalAvailable,
    unbudgetedSpent,
  };
}

function progressColor(pct) {
  if (pct >= 100) return 'var(--danger, #dc2626)';
  if (pct >= 80) return 'var(--warning, #d97706)';
  return 'var(--success, #16a34a)';
}

const budgetHealthWidget = {
  id: 'budget-health',
  title: 'Salud de presupuestos',
  order: 20,
  async render(container, ctx) {
    const [categories, budgets, transactions] = await Promise.all([
      ctx.db.getAll('categories'),
      ctx.db.getAll('budgets'),
      ctx.db.getAll('transactions'),
    ]);
    const currency = ctx.state?.currency || undefined;
    const monthYM = ctx.state?.activeMonth || ctx.format.currentMonthISO();
    const esc = ctx.format.escapeHtml;
    const fmt = (c) => ctx.format.formatMoney(c, currency);

    const summary = computeBudgetRows({
      categories,
      budgets,
      transactions,
      monthYM,
      addMonths: ctx.format.addMonths,
    });

    const activeRows = summary.rows
      .filter((r) => r.effectiveBudget > 0)
      .sort((a, b) => b.pct - a.pct)
      .slice(0, 3);

    if (activeRows.length === 0) {
      container.innerHTML = `
        <div class="card stack" style="gap:10px;">
          <div class="row space-between">
            <h3 style="margin:0; font-size:0.95rem;">Salud de presupuestos</h3>
            <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.8rem;" data-go-budgets>Configurar</button>
          </div>
          <p class="muted" style="margin:0; font-size:0.85rem;">Asigná límites mensuales a tus categorías para recibir alertas tempranas.</p>
        </div>
      `;
      container.querySelector('[data-go-budgets]')?.addEventListener('click', () => ctx.navigate('budgets'));
      return;
    }

    const overallPct = summary.totalBudget > 0 ? Math.round((summary.totalSpent / summary.totalBudget) * 100) : 0;

    container.innerHTML = `
      <div class="card stack" style="gap:12px;">
        <div class="row space-between">
          <div>
            <h3 style="margin:0; font-size:0.95rem;">Salud de presupuestos</h3>
            <span class="muted" style="font-size:0.78rem;">${esc(fmt(summary.totalSpent))} de ${esc(fmt(summary.totalBudget))} (${overallPct}%)</span>
          </div>
          <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.8rem;" data-go-budgets>Ver todos</button>
        </div>
        ${ctx.charts.renderProgressBar({
          value: summary.totalSpent,
          max: Math.max(1, summary.totalBudget),
          color: progressColor(overallPct),
          warningAt: 80,
          dangerAt: 100,
        })}
        <div class="stack" style="gap:8px;">
          ${activeRows.map((row) => `
            <div class="stack" style="gap:4px;">
              <div class="row space-between" style="font-size:0.84rem;">
                <span>${esc(row.category.name)}</span>
                <span class="${row.available < 0 ? 'amount-neg' : 'muted'}">
                  ${row.pct}% · ${row.available < 0 ? `Excedido ${esc(fmt(Math.abs(row.available)))}` : `Quedan ${esc(fmt(row.available))}`}
                </span>
              </div>
              ${ctx.charts.renderProgressBar({
                value: row.spent,
                max: Math.max(1, row.effectiveBudget),
                color: progressColor(row.pct),
                warningAt: 80,
                dangerAt: 100,
              })}
            </div>
          `).join('')}
        </div>
      </div>
    `;
    container.querySelector('[data-go-budgets]')?.addEventListener('click', () => ctx.navigate('budgets'));
  },
};

export default {
  id: 'budgets',
  name: 'Presupuestos',
  description: 'Sobres mensuales por categoría con arrastre (rollover) y alertas.',
  icon: 'pie-chart',
  core: false,
  enabledByDefault: true,
  nav: { label: 'Presup.', order: 4, location: 'primary' },
  dashboardWidgets: [budgetHealthWidget],

  async render(container, ctx, params = {}) {
    let monthYM = params.month || ctx.state?.activeMonth || ctx.format.currentMonthISO();
    const currency = ctx.state?.currency || undefined;
    const esc = ctx.format.escapeHtml;
    const fmt = (c) => ctx.format.formatMoney(c, currency);

    async function draw() {
      const [categories, budgets, transactions] = await Promise.all([
        ctx.db.getAll('categories'),
        ctx.db.getAll('budgets'),
        ctx.db.getAll('transactions'),
      ]);

      const data = computeBudgetRows({
        categories,
        budgets,
        transactions,
        monthYM,
        addMonths: ctx.format.addMonths,
      });

      const prevYM = ctx.format.addMonths(monthYM, -1);
      const hasPrevBudgets = budgets.some((b) => b.month === prevYM && (Number(b.assignedAmount) || 0) > 0);
      const overallPct = data.totalBudget > 0 ? Math.round((data.totalSpent / data.totalBudget) * 100) : 0;

      container.innerHTML = `
        <div class="stack" style="gap:16px;">
          <div class="section-header row space-between" style="flex-wrap:wrap; gap:10px;">
            <div class="row" style="gap:8px; align-items:center;">
              <button type="button" class="btn btn-ghost" data-month-delta="-1" aria-label="Mes anterior">‹</button>
              <h2 style="margin:0; font-size:1.15rem; min-width:150px; text-align:center;">${esc(formatMonthLabel(monthYM))}</h2>
              <button type="button" class="btn btn-ghost" data-month-delta="1" aria-label="Mes siguiente">›</button>
            </div>
            <button type="button" class="btn btn-ghost" data-action="copy-prev" ${hasPrevBudgets ? '' : 'disabled'}>
              ${ctx.ui.iconSvg('copy', 15)}
              <span>Copiar mes anterior</span>
            </button>
          </div>

          <div class="kpi-grid grid-2">
            ${ctx.ui.renderKpiCard({
              label: 'Total asignado',
              value: fmt(data.totalAssigned),
              sublabel: data.totalRollover > 0 ? `+ ${fmt(data.totalRollover)} rollover` : 'Sobres del mes',
              icon: 'wallet',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Gastado en sobres',
              value: fmt(data.totalSpent),
              sublabel: data.totalBudget > 0 ? `${overallPct}% utilizado` : 'Sin sobres asignados',
              accent: overallPct >= 100 ? 'danger' : overallPct >= 80 ? 'warning' : 'primary',
              icon: 'trending-down',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Disponible en sobres',
              value: fmt(data.totalAvailable),
              sublabel: data.totalAvailable < 0 ? 'Presupuesto excedido' : 'Saldo restante',
              accent: data.totalAvailable < 0 ? 'danger' : 'success',
              icon: 'shield',
            })}
            ${ctx.ui.renderKpiCard({
              label: 'Sin presupuesto',
              value: fmt(data.unbudgetedSpent),
              sublabel: 'Gastos sin sobre asignado',
              icon: 'alert-circle',
            })}
          </div>

          ${data.rows.length === 0
            ? ctx.ui.renderEmptyState({
                icon: 'tag',
                title: 'Sin categorías de gasto',
                message: 'Creá categorías para empezar a armar tus sobres mensuales.',
              })
            : `
              <div class="card stack" style="gap:14px;">
                <div class="row space-between">
                  <h3 style="margin:0; font-size:1rem;">Sobres por categoría</h3>
                  <span class="muted" style="font-size:0.78rem;">Tocá el monto para editar</span>
                </div>
                <div class="stack" style="gap:12px;">
                  ${data.rows.map((row) => `
                    <div class="budget-row stack" style="gap:8px; padding:12px; border:1px solid var(--border, #e5e7eb); border-radius:12px;">
                      <div class="row space-between" style="gap:8px; flex-wrap:wrap;">
                        <div class="row" style="gap:8px; align-items:center;">
                          <span style="width:10px; height:10px; border-radius:50%; background:${esc(row.category.color || '#64748b')}; display:inline-block;"></span>
                          <strong>${esc(row.category.name)}</strong>
                          ${row.effectiveBudget > 0 ? `<span class="badge">${row.pct}%</span>` : ''}
                        </div>
                        <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.78rem;" data-view-cat="${esc(row.category.id)}">
                          Ver gastos
                        </button>
                      </div>

                      <div class="grid-3" style="gap:8px; font-size:0.82rem; align-items:end;">
                        <label class="field" style="gap:4px;">
                          <span class="muted" style="font-size:0.72rem;">Asignado</span>
                          <input class="input" type="text" inputmode="decimal"
                            style="padding:6px 8px; font-size:0.9rem; font-weight:600;"
                            placeholder="0"
                            value="${row.assigned > 0 ? esc((row.assigned / 100).toFixed(2).replace(/\.00$/, '')) : ''}"
                            data-assign-cat="${esc(row.category.id)}" />
                        </label>
                        <div class="stack" style="gap:2px;">
                          <span class="muted" style="font-size:0.72rem;">Gastado</span>
                          <strong class="amount-neg" style="font-size:0.9rem;">${esc(fmt(row.spent))}</strong>
                        </div>
                        <div class="stack" style="gap:2px;">
                          <span class="muted" style="font-size:0.72rem;">Disponible</span>
                          <strong class="${row.available < 0 ? 'amount-neg' : 'amount-pos'}" style="font-size:0.9rem;">
                            ${esc(fmt(row.available))}
                          </strong>
                        </div>
                      </div>

                      ${row.effectiveBudget > 0 || row.spent > 0 ? ctx.charts.renderProgressBar({
                        value: row.spent,
                        max: Math.max(1, row.effectiveBudget || row.spent),
                        color: progressColor(row.pct),
                        warningAt: 80,
                        dangerAt: 100,
                      }) : ''}

                      <div class="row space-between" style="font-size:0.78rem;">
                        <label class="row" style="gap:6px; cursor:pointer; align-items:center;">
                          <input type="checkbox" data-rollover-cat="${esc(row.category.id)}" ${row.rolloverEnabled ? 'checked' : ''} />
                          <span class="muted">Rollover mes anterior</span>
                        </label>
                        ${row.rolloverAmount > 0
                          ? `<span class="amount-pos">+${esc(fmt(row.rolloverAmount))} arrastrado</span>`
                          : (row.rolloverEnabled ? '<span class="muted">Sin saldo previo</span>' : '')}
                      </div>
                    </div>
                  `).join('')}
                </div>
              </div>
            `}
        </div>
      `;

      // Handlers
      container.querySelectorAll('[data-month-delta]').forEach((btn) => {
        btn.addEventListener('click', () => {
          monthYM = ctx.format.addMonths(monthYM, Number(btn.dataset.monthDelta));
          if (ctx.state) ctx.state.activeMonth = monthYM;
          draw();
        });
      });

      container.querySelector('[data-action="copy-prev"]')?.addEventListener('click', async () => {
        const prevItems = budgets.filter((b) => b.month === prevYM && (Number(b.assignedAmount) || 0) > 0);
        if (prevItems.length === 0) return;
        const confirmed = await ctx.modal.confirmDialog({
          title: 'Copiar presupuestos',
          message: `Se copiarán ${prevItems.length} sobres de ${formatMonthLabel(prevYM)} hacia ${formatMonthLabel(monthYM)}.`,
          confirmText: 'Copiar',
        });
        if (!confirmed) return;
        const toSave = prevItems.map((b) => ({
          id: `${monthYM}::${b.categoryId}`,
          month: monthYM,
          categoryId: b.categoryId,
          assignedAmount: Number(b.assignedAmount) || 0,
          rolloverEnabled: Boolean(b.rolloverEnabled),
        }));
        await ctx.db.putMany('budgets', toSave);
        ctx.eventBus.emit('data:changed', { store: 'budgets' });
        ctx.modal.showToast('Presupuestos copiados del mes anterior', 'success');
        draw();
      });

      container.querySelectorAll('[data-assign-cat]').forEach((input) => {
        input.addEventListener('change', async () => {
          const catId = input.dataset.assignCat;
          const amount = Math.max(0, ctx.format.parseMoneyToCents(input.value));
          const id = `${monthYM}::${catId}`;
          const existing = budgets.find((b) => b.id === id);
          await ctx.db.put('budgets', {
            id,
            month: monthYM,
            categoryId: catId,
            assignedAmount: amount,
            rolloverEnabled: Boolean(existing?.rolloverEnabled),
          });
          ctx.eventBus.emit('data:changed', { store: 'budgets' });
          ctx.modal.showToast('Sobre actualizado', 'success');
          draw();
        });
      });

      container.querySelectorAll('[data-rollover-cat]').forEach((chk) => {
        chk.addEventListener('change', async () => {
          const catId = chk.dataset.rolloverCat;
          const id = `${monthYM}::${catId}`;
          const existing = budgets.find((b) => b.id === id);
          await ctx.db.put('budgets', {
            id,
            month: monthYM,
            categoryId: catId,
            assignedAmount: Number(existing?.assignedAmount) || 0,
            rolloverEnabled: chk.checked,
          });
          ctx.eventBus.emit('data:changed', { store: 'budgets' });
          draw();
        });
      });

      container.querySelectorAll('[data-view-cat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          ctx.navigate('movements', { categoryId: btn.dataset.viewCat, month: monthYM });
        });
      });
    }

    await draw();
  },
};
