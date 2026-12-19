// Módulo de Movimientos: filtros 1-tap por medio de pago, búsqueda, agrupación por fecha y exportación CSV.
import { openQuickAddSheet } from './quickAdd.js';

const METHOD_PILLS = [
  { id: 'all', label: 'Todos' },
  { id: 'credit_card', label: 'Crédito' },
  { id: 'debit_card', label: 'Débito' },
  { id: 'transfer', label: 'Transferencias' },
  { id: 'cash', label: 'Efectivo' },
  { id: 'other', label: 'Otros' },
];

const METHOD_LABELS = {
  credit_card: 'Crédito',
  debit_card: 'Débito',
  transfer: 'Transferencia',
  cash: 'Efectivo',
  other: 'Otro',
};

const KIND_LABELS = {
  expense: 'Gasto',
  income: 'Ingreso',
  transfer: 'Transferencia',
  card_payment: 'Pago tarjeta',
};

function formatMonthLabel(ym) {
  if (!ym || ym === 'all') return 'Todos los meses';
  const [y, m] = String(ym).split('-').map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m)) return ym;
  const d = new Date(Date.UTC(y, m - 1, 15));
  const label = new Intl.DateTimeFormat('es-ES', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function csvCell(val) {
  const s = String(val ?? '');
  return `"${s.replace(/"/g, '""')}"`;
}

function exportTransactionsCSV(txs, { accounts, categories, monthLabel }) {
  const accMap = new Map(accounts.map((a) => [a.id, a.name]));
  const catMap = new Map(categories.map((c) => [c.id, c.name]));

  const headers = ['Fecha', 'Tipo', 'Medio de pago', 'Comercio / Descripción', 'Categoría', 'Cuenta', 'Cuenta destino', 'Cuota', 'Monto', 'Etiquetas', 'Notas'];
  const rows = txs.map((tx) => {
    const amountNum = ((Number(tx.amount) || 0) / 100).toFixed(2);
    const cuota = tx.installmentTotal > 1 ? `${tx.installmentNumber || 1}/${tx.installmentTotal}` : '';
    return [
      tx.date || '',
      KIND_LABELS[tx.kind] || tx.kind,
      METHOD_LABELS[tx.paymentMethod] || tx.paymentMethod || '',
      tx.merchant || '',
      catMap.get(tx.categoryId) || '',
      accMap.get(tx.accountId) || '',
      accMap.get(tx.toAccountId) || '',
      cuota,
      tx.kind === 'expense' ? `-${amountNum}` : amountNum,
      Array.isArray(tx.tags) ? tx.tags.join('; ') : '',
      tx.notes || '',
    ].map(csvCell).join(',');
  });

  // UTF-8 BOM para apertura correcta en Excel
  const csv = `\uFEFF${[headers.map(csvCell).join(','), ...rows].join('\r\n')}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const safeName = String(monthLabel || 'movimientos').toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  a.href = url;
  a.download = `kubo-movimientos-${safeName}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openTransactionActionSheet(ctx, tx, { accounts, categories, currency, onChanged }) {
  const esc = ctx.format.escapeHtml;
  const fmt = (c) => ctx.format.formatMoney(c, currency);
  const acc = accounts.find((a) => a.id === tx.accountId);
  const toAcc = accounts.find((a) => a.id === tx.toAccountId);
  const cat = categories.find((c) => c.id === tx.categoryId);

  let handle = null;
  const body = document.createElement('div');
  body.className = 'stack';
  body.style.gap = '12px';
  body.innerHTML = `
    <div style="text-align:center; padding:8px 0;">
      <div class="muted" style="font-size:0.8rem;">${esc(KIND_LABELS[tx.kind] || tx.kind)} · ${esc(ctx.format.formatDate(tx.date))}</div>
      <div style="font-size:1.8rem; font-weight:800;" class="${tx.kind === 'income' ? 'amount-pos' : tx.kind === 'expense' ? 'amount-neg' : ''}">
        ${tx.kind === 'income' ? '+' : tx.kind === 'expense' ? '-' : ''}${esc(fmt(tx.amount))}
      </div>
      <div style="font-size:1rem; font-weight:600; margin-top:4px;">${esc(tx.merchant || 'Sin descripción')}</div>
    </div>

    <div class="card stack" style="gap:8px; font-size:0.86rem;">
      <div class="row space-between"><span class="muted">Cuenta</span><strong>${esc(acc?.name || '—')}</strong></div>
      ${toAcc ? `<div class="row space-between"><span class="muted">Destino</span><strong>${esc(toAcc.name)}</strong></div>` : ''}
      <div class="row space-between"><span class="muted">Medio de pago</span><span>${ctx.ui.renderMethodBadge(tx.paymentMethod)}</span></div>
      ${cat ? `<div class="row space-between"><span class="muted">Categoría</span><strong>${esc(cat.name)}</strong></div>` : ''}
      ${tx.paidBy ? `<div class="row space-between"><span class="muted">¿Quién pagó?</span><span class="badge">${esc(tx.paidBy)}</span></div>` : ''}
      ${tx.installmentTotal > 1 ? `<div class="row space-between"><span class="muted">Cuota</span><strong>${tx.installmentNumber}/${tx.installmentTotal}</strong></div>` : ''}
      ${tx.statementPeriod ? `<div class="row space-between"><span class="muted">Resumen</span><strong>${esc(tx.statementPeriod)}</strong></div>` : ''}
      ${Array.isArray(tx.tags) && tx.tags.length > 0 ? `<div class="row space-between"><span class="muted">Etiquetas</span><span>${tx.tags.map((t) => `<span class="badge">#${esc(t)}</span>`).join(' ')}</span></div>` : ''}
      ${tx.notes ? `<div class="stack" style="gap:2px;"><span class="muted">Notas</span><span>${esc(tx.notes)}</span></div>` : ''}
    </div>

    ${tx.installmentGroupId ? `
      <div class="alert-banner" style="font-size:0.8rem; padding:10px 12px;">
        Este movimiento pertenece a una compra en cuotas (${tx.installmentNumber}/${tx.installmentTotal}).
      </div>
    ` : ''}
  `;

  const footer = document.createElement('div');
  footer.className = 'stack';
  footer.style.width = '100%';
  footer.style.gap = '8px';
  footer.innerHTML = `
    <div class="row" style="gap:8px; width:100%;">
      <button type="button" class="btn btn-primary" data-tx-edit style="flex:1;">Editar</button>
      <button type="button" class="btn btn-danger" data-tx-del>Eliminar</button>
    </div>
    ${tx.installmentGroupId ? `
      <button type="button" class="btn btn-ghost" data-tx-del-group style="color:var(--danger, #dc2626); font-size:0.82rem;">
        Eliminar las ${tx.installmentTotal} cuotas de esta compra
      </button>
    ` : ''}
  `;

  footer.querySelector('[data-tx-edit]')?.addEventListener('click', () => {
    handle?.close?.();
    openQuickAddSheet(ctx, { editingTx: tx, onSaved: onChanged });
  });

  footer.querySelector('[data-tx-del]')?.addEventListener('click', async () => {
    const ok = await ctx.modal.confirmDialog({
      title: 'Eliminar movimiento',
      message: `¿Querés eliminar "${tx.merchant || 'este movimiento'}" por ${fmt(tx.amount)}?`,
      confirmText: 'Eliminar',
      danger: true,
    });
    if (!ok) return;
    await ctx.ledger.deleteTransaction(tx.id, { deleteInstallmentGroup: false });
    ctx.modal.showToast('Movimiento eliminado', 'info');
    handle?.close?.();
    onChanged();
  });

  footer.querySelector('[data-tx-del-group]')?.addEventListener('click', async () => {
    const ok = await ctx.modal.confirmDialog({
      title: 'Eliminar todas las cuotas',
      message: `Se eliminarán todas las ${tx.installmentTotal} cuotas de "${tx.merchant || 'esta compra'}".`,
      confirmText: 'Eliminar todas',
      danger: true,
    });
    if (!ok) return;
    await ctx.ledger.deleteTransaction(tx.id, { deleteInstallmentGroup: true });
    ctx.modal.showToast('Grupo de cuotas eliminado', 'info');
    handle?.close?.();
    onChanged();
  });

  handle = ctx.modal.openSheet({
    title: 'Detalle del movimiento',
    body,
    footer,
  });
}

export default {
  id: 'movements',
  name: 'Movimientos',
  description: 'Historial completo con filtros rápidos por medio de pago y exportación CSV.',
  icon: 'list',
  core: true,
  enabledByDefault: true,
  nav: { label: 'Movim.', order: 2, location: 'primary' },
  openQuickAddSheet,

  async render(container, ctx, params = {}) {
    const currency = ctx.state?.currency || undefined;
    const esc = ctx.format.escapeHtml;
    const fmt = (c) => ctx.format.formatMoney(c, currency);

    const filters = {
      paymentMethod: params.paymentMethod || 'all',
      month: params.month || ctx.state?.activeMonth || ctx.format.currentMonthISO(),
      accountId: params.accountId || 'all',
      categoryId: params.categoryId || 'all',
      kind: params.kind || 'all',
      paidBy: params.paidBy || 'all',
      search: params.search || '',
      sort: 'date_desc',
      extraOpen: Boolean(params.accountId || params.categoryId || params.kind || params.paidBy),
    };

    async function draw() {
      const [allTx, accounts, categories, householdPlan] = await Promise.all([
        ctx.db.getAll('transactions'),
        ctx.db.getAll('accounts'),
        ctx.db.getAll('categories'),
        ctx.db.getSetting('householdPlan', null).catch(() => null),
      ]);
      const paidByOptions = Array.from(new Set([
        ...(Array.isArray(householdPlan?.members) ? householdPlan.members : []),
        ...allTx.map((t) => t.paidBy).filter(Boolean),
      ]));

      const query = filters.search.trim().toLowerCase();
      const filtered = allTx.filter((tx) => {
        if (!tx) return false;
        if (filters.month !== 'all' && String(tx.date || '').slice(0, 7) !== filters.month) return false;
        if (filters.paymentMethod !== 'all' && tx.paymentMethod !== filters.paymentMethod) return false;
        if (filters.accountId !== 'all' && tx.accountId !== filters.accountId && tx.toAccountId !== filters.accountId) return false;
        if (filters.categoryId !== 'all' && tx.categoryId !== filters.categoryId) return false;
        if (filters.kind !== 'all' && tx.kind !== filters.kind) return false;
        if (filters.paidBy !== 'all' && tx.paidBy !== filters.paidBy) return false;
        if (query) {
          const hay = [
            tx.merchant,
            tx.notes,
            ...(Array.isArray(tx.tags) ? tx.tags : []),
          ].filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      filtered.sort((a, b) => {
        if (filters.sort === 'date_asc') return String(a.date || '').localeCompare(String(b.date || ''));
        if (filters.sort === 'amount_desc') return (Number(b.amount) || 0) - (Number(a.amount) || 0);
        if (filters.sort === 'amount_asc') return (Number(a.amount) || 0) - (Number(b.amount) || 0);
        const dc = String(b.date || '').localeCompare(String(a.date || ''));
        return dc !== 0 ? dc : String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });

      let sumExpenses = 0;
      let sumIncome = 0;
      let sumTransfers = 0;
      for (const tx of filtered) {
        const amt = Number(tx.amount) || 0;
        if (tx.kind === 'expense') sumExpenses += amt;
        else if (tx.kind === 'income') sumIncome += amt;
        else sumTransfers += amt;
      }

      // Agrupar por fecha
      const groups = new Map();
      for (const tx of filtered) {
        const d = tx.date || 'Sin fecha';
        if (!groups.has(d)) groups.set(d, []);
        groups.get(d).push(tx);
      }
      const groupEntries = Array.from(groups.entries());
      if (filters.sort === 'amount_desc' || filters.sort === 'amount_asc') {
        // Mantener orden por monto cuando se elige ese sort
      }

      container.innerHTML = `
        <div class="stack" style="gap:12px;">
          <div class="filter-bar card stack" style="gap:10px; position:sticky; top:0; z-index:5;">
            <div class="row space-between" style="gap:8px; align-items:center;">
              <div class="row" style="gap:4px; align-items:center;">
                <button type="button" class="btn btn-ghost" style="padding:4px 8px;" data-m-delta="-1" aria-label="Mes anterior" ${filters.month === 'all' ? 'disabled' : ''}>‹</button>
                <button type="button" class="btn btn-ghost" style="font-weight:700; padding:4px 8px;" data-m-toggle-all title="Alternar todos los meses">
                  ${esc(formatMonthLabel(filters.month))}
                </button>
                <button type="button" class="btn btn-ghost" style="padding:4px 8px;" data-m-delta="1" aria-label="Mes siguiente" ${filters.month === 'all' ? 'disabled' : ''}>›</button>
              </div>
              <div class="row" style="gap:6px;">
                <button type="button" class="btn btn-ghost" style="padding:5px 8px; font-size:0.78rem;" data-action="export-csv" ${filtered.length === 0 ? 'disabled' : ''}>
                  CSV
                </button>
                <button type="button" class="btn btn-ghost" style="padding:5px 8px; font-size:0.78rem;" data-action="toggle-extra">
                  Filtros${filters.accountId !== 'all' || filters.categoryId !== 'all' || filters.kind !== 'all' ? ' •' : ''}
                </button>
              </div>
            </div>

            <div class="row" style="gap:6px; overflow-x:auto; padding-bottom:2px; -webkit-overflow-scrolling:touch;">
              ${METHOD_PILLS.map((p) => `
                <button type="button" class="pill ${filters.paymentMethod === p.id ? 'pill-active' : ''}" data-pm="${p.id}" style="white-space:nowrap;">
                  ${esc(p.label)}
                </button>
              `).join('')}
            </div>

            <input class="input" type="search" placeholder="Buscar comercio, etiqueta o nota..." value="${esc(filters.search)}" data-filter="search" style="padding:8px 12px;" />

            ${filters.extraOpen ? `
              <div class="grid-2" style="gap:8px;">
                <select class="select" data-filter="accountId" aria-label="Cuenta">
                  <option value="all">Todas las cuentas</option>
                  ${accounts.map((a) => `<option value="${esc(a.id)}" ${filters.accountId === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
                </select>
                <select class="select" data-filter="categoryId" aria-label="Categoría">
                  <option value="all">Todas las categorías</option>
                  ${categories.map((c) => `<option value="${esc(c.id)}" ${filters.categoryId === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
                </select>
                <select class="select" data-filter="kind" aria-label="Tipo">
                  <option value="all">Todos los tipos</option>
                  <option value="expense" ${filters.kind === 'expense' ? 'selected' : ''}>Gastos</option>
                  <option value="income" ${filters.kind === 'income' ? 'selected' : ''}>Ingresos</option>
                  <option value="transfer" ${filters.kind === 'transfer' ? 'selected' : ''}>Transferencias</option>
                  <option value="card_payment" ${filters.kind === 'card_payment' ? 'selected' : ''}>Pagos de tarjeta</option>
                </select>
                <select class="select" data-filter="sort" aria-label="Orden">
                  <option value="date_desc" ${filters.sort === 'date_desc' ? 'selected' : ''}>Más recientes</option>
                  <option value="date_asc" ${filters.sort === 'date_asc' ? 'selected' : ''}>Más antiguos</option>
                  <option value="amount_desc" ${filters.sort === 'amount_desc' ? 'selected' : ''}>Mayor monto</option>
                  <option value="amount_asc" ${filters.sort === 'amount_asc' ? 'selected' : ''}>Menor monto</option>
                </select>
                ${paidByOptions.length > 0 ? `
                  <select class="select" data-filter="paidBy" aria-label="Quién pagó">
                    <option value="all">¿Quién pagó?: Todos</option>
                    ${paidByOptions.map((m) => `<option value="${esc(m)}" ${filters.paidBy === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
                  </select>
                ` : ''}
              </div>
              <div class="row" style="justify-content:flex-end;">
                <button type="button" class="btn btn-ghost" style="padding:4px 8px; font-size:0.78rem;" data-action="reset-filters">Limpiar filtros</button>
              </div>
            ` : ''}
          </div>

          <div class="grid-3" style="gap:8px;">
            <div class="card" style="padding:10px; text-align:center;">
              <div class="muted" style="font-size:0.7rem;">Gastos</div>
              <strong class="amount-neg" style="font-size:0.9rem;">${esc(fmt(sumExpenses))}</strong>
            </div>
            <div class="card" style="padding:10px; text-align:center;">
              <div class="muted" style="font-size:0.7rem;">Ingresos</div>
              <strong class="amount-pos" style="font-size:0.9rem;">${esc(fmt(sumIncome))}</strong>
            </div>
            <div class="card" style="padding:10px; text-align:center;">
              <div class="muted" style="font-size:0.7rem;">Transf./Pagos</div>
              <strong style="font-size:0.9rem;">${esc(fmt(sumTransfers))}</strong>
            </div>
          </div>

          ${filtered.length === 0
            ? ctx.ui.renderEmptyState({
                icon: 'search',
                title: 'Sin movimientos para estos filtros',
                message: 'Probá cambiar el mes, medio de pago o agregá un movimiento nuevo.',
                actionHtml: '<button type="button" class="btn btn-primary" data-action="add-empty">Registrar movimiento</button>',
              })
            : (filters.sort.startsWith('amount')
              ? `
                <div class="card list">
                  ${filtered.map((tx) => ctx.ui.renderMovementRow(tx, {
                    accounts,
                    categories,
                    currency,
                    onClickAttr: `data-tx-id="${esc(tx.id)}"`,
                  })).join('')}
                </div>
              `
              : groupEntries.map(([dateISO, items]) => {
                  const dayExp = items.filter((t) => t.kind === 'expense').reduce((s, t) => s + (Number(t.amount) || 0), 0);
                  const dayInc = items.filter((t) => t.kind === 'income').reduce((s, t) => s + (Number(t.amount) || 0), 0);
                  return `
                    <section class="stack" style="gap:4px;">
                      <div class="row space-between muted" style="font-size:0.78rem; padding:0 4px;">
                        <strong>${esc(ctx.format.formatDate(dateISO))}</strong>
                        <span>
                          ${dayInc > 0 ? `<span class="amount-pos">+${esc(fmt(dayInc))}</span> ` : ''}
                          ${dayExp > 0 ? `<span class="amount-neg">-${esc(fmt(dayExp))}</span>` : ''}
                        </span>
                      </div>
                      <div class="card list" style="padding:4px 12px;">
                        ${items.map((tx) => ctx.ui.renderMovementRow(tx, {
                          accounts,
                          categories,
                          currency,
                          onClickAttr: `data-tx-id="${esc(tx.id)}"`,
                        })).join('')}
                      </div>
                    </section>
                  `;
                }).join(''))}
        </div>
      `;

      // Bindings
      container.querySelectorAll('[data-m-delta]').forEach((btn) => {
        btn.addEventListener('click', () => {
          if (filters.month === 'all') return;
          filters.month = ctx.format.addMonths(filters.month, Number(btn.dataset.mDelta));
          if (ctx.state) ctx.state.activeMonth = filters.month;
          draw();
        });
      });

      container.querySelector('[data-m-toggle-all]')?.addEventListener('click', () => {
        filters.month = filters.month === 'all' ? (ctx.state?.activeMonth || ctx.format.currentMonthISO()) : 'all';
        draw();
      });

      container.querySelectorAll('[data-pm]').forEach((btn) => {
        btn.addEventListener('click', () => {
          filters.paymentMethod = btn.dataset.pm;
          draw();
        });
      });

      const searchInput = container.querySelector('[data-filter="search"]');
      let searchTimer = null;
      searchInput?.addEventListener('input', (e) => {
        filters.search = e.target.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
          const pos = searchInput.selectionStart;
          draw().then(() => {
            const next = container.querySelector('[data-filter="search"]');
            if (next) {
              next.focus();
              try { next.setSelectionRange(pos, pos); } catch { /* noop */ }
            }
          });
        }, 180);
      });

      container.querySelector('[data-action="toggle-extra"]')?.addEventListener('click', () => {
        filters.extraOpen = !filters.extraOpen;
        draw();
      });

      container.querySelector('[data-action="reset-filters"]')?.addEventListener('click', () => {
        filters.paymentMethod = 'all';
        filters.accountId = 'all';
        filters.categoryId = 'all';
        filters.kind = 'all';
        filters.paidBy = 'all';
        filters.search = '';
        filters.sort = 'date_desc';
        draw();
      });

      container.querySelector('[data-filter="accountId"]')?.addEventListener('change', (e) => { filters.accountId = e.target.value; draw(); });
      container.querySelector('[data-filter="categoryId"]')?.addEventListener('change', (e) => { filters.categoryId = e.target.value; draw(); });
      container.querySelector('[data-filter="kind"]')?.addEventListener('change', (e) => { filters.kind = e.target.value; draw(); });
      container.querySelector('[data-filter="sort"]')?.addEventListener('change', (e) => { filters.sort = e.target.value; draw(); });
      container.querySelector('[data-filter="paidBy"]')?.addEventListener('change', (e) => { filters.paidBy = e.target.value; draw(); });

      container.querySelector('[data-action="export-csv"]')?.addEventListener('click', () => {
        exportTransactionsCSV(filtered, { accounts, categories, monthLabel: filters.month });
        ctx.modal.showToast(`${filtered.length} movimientos exportados a CSV`, 'success');
      });

      container.querySelector('[data-action="add-empty"]')?.addEventListener('click', () => {
        ctx.openQuickAdd({
          paymentMethod: filters.paymentMethod !== 'all' ? filters.paymentMethod : undefined,
        });
      });

      container.querySelectorAll('[data-tx-id]').forEach((row) => {
        row.addEventListener('click', () => {
          const tx = filtered.find((t) => t.id === row.dataset.txId);
          if (tx) openTransactionActionSheet(ctx, tx, { accounts, categories, currency, onChanged: draw });
        });
      });
    }

    await draw();
  },
};
