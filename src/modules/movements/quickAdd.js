// Bottom-sheet rápido para crear o editar movimientos en Kubo.
import { getPeriodForDate } from '../accounts/cardCycle.js';

const KIND_OPTIONS = [
  { id: 'expense', label: 'Gasto' },
  { id: 'income', label: 'Ingreso' },
  { id: 'transfer', label: 'Transf.' },
  { id: 'card_payment', label: 'Pago TC' },
];

const METHOD_OPTIONS = [
  { id: 'credit_card', label: 'Crédito' },
  { id: 'debit_card', label: 'Débito' },
  { id: 'transfer', label: 'Transferencia' },
  { id: 'cash', label: 'Efectivo' },
  { id: 'other', label: 'Otro' },
];

const INSTALLMENT_PRESETS = [1, 3, 6, 12];

function defaultMethodForAccount(account, kind) {
  if (kind === 'card_payment') return 'transfer';
  if (kind === 'transfer') return 'transfer';
  if (!account) return 'other';
  switch (account.type) {
    case 'credit_card': return 'credit_card';
    case 'debit_card': return 'debit_card';
    case 'cash': return 'cash';
    case 'bank':
    case 'wallet':
    default: return 'transfer';
  }
}

function centsToInputValue(cents) {
  const num = Number(cents);
  if (!Number.isFinite(num) || num <= 0) return '';
  return (num / 100).toFixed(2).replace(/\.00$/, '');
}

function accountIconLabel(type) {
  switch (type) {
    case 'credit_card': return 'TC';
    case 'debit_card': return 'TD';
    case 'cash': return 'EF';
    case 'wallet': return 'BI';
    default: return 'BC';
  }
}

export async function openQuickAddSheet(ctx, prefill = {}) {
  const editingTx = prefill.editingTx || null;
  const isEdit = Boolean(editingTx);

  const [allAccounts, allCategories, allRules, householdPlan] = await Promise.all([
    ctx.db.getAll('accounts'),
    ctx.db.getAll('categories'),
    ctx.db.getAll('rules').catch(() => []),
    ctx.db.getSetting('householdPlan', null).catch(() => null),
  ]);
  const memberOptions =
    Array.isArray(householdPlan?.members) && householdPlan.members.length > 0
      ? householdPlan.members
      : ['Yo', 'Pareja', 'Compartido'];

  const accounts = allAccounts.filter((a) => !a.archived || (editingTx && (a.id === editingTx.accountId || a.id === editingTx.toAccountId)));
  const creditCards = accounts.filter((a) => a.type === 'credit_card');
  const fundingAccounts = accounts.filter((a) => a.type !== 'credit_card');
  const categories = [...allCategories].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
  const currency = ctx.state?.currency || undefined;

  if (accounts.length === 0) {
    const go = await ctx.modal.confirmDialog({
      title: 'Primero creá una cuenta',
      message: 'Para registrar movimientos necesitás al menos una cuenta, billetera, efectivo o tarjeta.',
      confirmText: 'Ir a Tarjetas',
    });
    if (go) ctx.navigate('accounts');
    return;
  }

  const initialKind = editingTx?.kind || prefill.kind || 'expense';
  const defaultAccount = editingTx?.accountId
    || prefill.accountId
    || (initialKind === 'card_payment'
      ? (fundingAccounts[0]?.id || accounts[0]?.id)
      : accounts[0]?.id);
  const initialAccObj = accounts.find((a) => a.id === defaultAccount) || accounts[0];

  const draft = {
    kind: initialKind,
    amountStr: editingTx ? centsToInputValue(editingTx.amount) : (prefill.amount ? centsToInputValue(prefill.amount) : ''),
    merchant: editingTx?.merchant || prefill.merchant || '',
    accountId: defaultAccount || '',
    toAccountId: editingTx?.toAccountId
      || prefill.toAccountId
      || (initialKind === 'card_payment' ? (creditCards[0]?.id || '') : (accounts.find((a) => a.id !== defaultAccount)?.id || '')),
    paymentMethod: editingTx?.paymentMethod || prefill.paymentMethod || defaultMethodForAccount(initialAccObj, initialKind),
    categoryId: editingTx?.categoryId || prefill.categoryId || '',
    date: editingTx?.date || prefill.date || ctx.format.todayISO(),
    tags: Array.isArray(editingTx?.tags) ? editingTx.tags.join(', ') : (Array.isArray(prefill.tags) ? prefill.tags.join(', ') : (prefill.tags || '')),
    paidBy: editingTx?.paidBy || prefill.paidBy || '',
    notes: editingTx?.notes || prefill.notes || '',
    installments: Number(prefill.installments) || 1,
    customInstallments: false,
    manualCategory: Boolean(editingTx?.categoryId || prefill.categoryId),
    manualMethod: Boolean(editingTx?.paymentMethod || prefill.paymentMethod),
    statementPeriod: editingTx?.statementPeriod || prefill.statementPeriod || '',
  };

  let suggestedRule = null;
  let sheetHandle = null;

  const esc = ctx.format.escapeHtml;
  const fmtMoney = (cents) => ctx.format.formatMoney(cents, currency);

  const root = document.createElement('div');
  root.className = 'stack qa-form';

  function getSelectedAccount() {
    return accounts.find((a) => a.id === draft.accountId) || null;
  }

  function getFilteredCategories() {
    if (draft.kind === 'income') {
      return categories.filter((c) => c.type === 'income');
    }
    if (draft.kind === 'expense') {
      return categories.filter((c) => c.type === 'expense');
    }
    return [];
  }

  function evaluateRuleSuggestion() {
    const engine = ctx.getRulesEngine?.();
    if (!engine || !draft.merchant.trim() || !Array.isArray(allRules) || allRules.length === 0) {
      suggestedRule = null;
      return;
    }
    const candidate = {
      merchant: draft.merchant.trim(),
      notes: draft.notes.trim(),
      amount: ctx.format.parseMoneyToCents(draft.amountStr) || 0,
      kind: draft.kind,
      accountId: draft.accountId,
      paymentMethod: draft.paymentMethod,
      source: prefill.source || 'manual',
      tags: [],
    };
    try {
      if (typeof engine.applyRules === 'function') {
        const res = engine.applyRules(candidate, allRules);
        const ids = res?.matchedRuleIds || [];
        if (ids.length > 0) {
          const matchedRule = allRules.find((r) => r.id === ids[0]);
          const nextTx = res.transaction || {};
          suggestedRule = {
            name: matchedRule?.name || 'Regla automática',
            categoryId: nextTx.categoryId || matchedRule?.actions?.setCategoryId || '',
            paymentMethod: nextTx.paymentMethod || matchedRule?.actions?.setPaymentMethod || '',
            merchant: matchedRule?.actions?.setMerchant || '',
            tags: Array.isArray(nextTx.tags) ? nextTx.tags : (matchedRule?.actions?.addTags || []),
          };
          return;
        }
      }
      suggestedRule = null;
    } catch {
      suggestedRule = null;
    }
  }

  function renderRuleBanner() {
    const box = root.querySelector('[data-role="rule-hint"]');
    if (!box) return;
    evaluateRuleSuggestion();
    if (!suggestedRule || draft.kind === 'transfer' || draft.kind === 'card_payment') {
      box.innerHTML = '';
      return;
    }
    const catId = suggestedRule.categoryId;
    const cat = categories.find((c) => c.id === catId);
    const label = cat ? cat.name : (suggestedRule.name || 'Regla coincidente');
    box.innerHTML = `
      <button type="button" class="pill pill-active qa-rule-pill" data-action="apply-rule" title="Aplicar regla sugerida">
        ${ctx.ui.iconSvg('sparkles', 14)}
        <span>Regla sugerida: <strong>${esc(label)}</strong></span>
        ${catId && draft.categoryId !== catId ? '<span style="opacity:0.85;"> · Aplicar</span>' : ''}
      </button>
    `;
    box.querySelector('[data-action="apply-rule"]')?.addEventListener('click', () => {
      if (catId) {
        draft.categoryId = catId;
        draft.manualCategory = true;
      }
      if (suggestedRule.paymentMethod) {
        draft.paymentMethod = suggestedRule.paymentMethod;
        draft.manualMethod = true;
      }
      if (suggestedRule.merchant) {
        draft.merchant = suggestedRule.merchant;
      }
      if (Array.isArray(suggestedRule.tags) && suggestedRule.tags.length > 0 && !draft.tags.trim()) {
        draft.tags = suggestedRule.tags.join(', ');
      }
      render();
    });
  }

  function renderAmountPreview() {
    const hintEl = root.querySelector('[data-role="amount-hint"]');
    if (!hintEl) return;
    const cents = ctx.format.parseMoneyToCents(draft.amountStr);
    if (cents > 0) {
      hintEl.textContent = fmtMoney(cents);
    } else {
      hintEl.textContent = 'Ingresá un monto mayor a 0';
    }
    renderInstallmentPreview();
  }

  function renderInstallmentPreview() {
    const box = root.querySelector('[data-role="installment-preview"]');
    if (!box) return;
    const acc = getSelectedAccount();
    const totalCents = ctx.format.parseMoneyToCents(draft.amountStr);
    const n = Math.max(1, Math.min(60, Math.floor(Number(draft.installments) || 1)));
    if (isEdit || draft.kind !== 'expense' || acc?.type !== 'credit_card' || n <= 1) {
      box.innerHTML = '';
      return;
    }
    const perInstallment = totalCents > 0 ? Math.floor(totalCents / n) : 0;
    const startPeriod = getPeriodForDate(draft.date, acc.closingDay || 25);
    box.innerHTML = `
      <div class="alert-banner" style="padding:10px 12px; font-size:0.85rem;">
        ${totalCents > 0
          ? `<strong>${n} cuotas de ${esc(fmtMoney(perInstallment))}</strong> · Inicia en resumen <strong>${esc(startPeriod)}</strong>`
          : `${n} cuotas · Inicia en resumen <strong>${esc(startPeriod)}</strong>`}
      </div>
    `;
  }

  function render() {
    const selectedAcc = getSelectedAccount();
    const showToAccount = draft.kind === 'transfer' || draft.kind === 'card_payment';
    const showCategories = draft.kind === 'expense' || draft.kind === 'income';
    const showInstallments = !isEdit && draft.kind === 'expense' && selectedAcc?.type === 'credit_card';
    const filteredCats = getFilteredCategories();

    if (showCategories && draft.categoryId && !filteredCats.some((c) => c.id === draft.categoryId)) {
      draft.categoryId = '';
    }

    const toOptions = draft.kind === 'card_payment'
      ? creditCards
      : accounts.filter((a) => a.id !== draft.accountId);

    const amountCents = ctx.format.parseMoneyToCents(draft.amountStr);

    root.innerHTML = `
      <div class="tabs" role="tablist" aria-label="Tipo de movimiento">
        ${KIND_OPTIONS.map((opt) => `
          <button type="button" class="tab ${draft.kind === opt.id ? 'active pill-active' : ''}" data-kind="${opt.id}" role="tab" aria-selected="${draft.kind === opt.id}">
            ${esc(opt.label)}
          </button>
        `).join('')}
      </div>

      <div class="field">
        <label class="label" for="qa-amount">Monto</label>
        <input id="qa-amount" class="input input-money" type="text" inputmode="decimal" autocomplete="off"
          placeholder="0,00" value="${esc(draft.amountStr)}" data-field="amount" />
        <div class="row space-between">
          <span class="muted" style="font-size:0.8rem;" data-role="amount-hint">
            ${amountCents > 0 ? esc(fmtMoney(amountCents)) : 'Ingresá un monto mayor a 0'}
          </span>
          ${draft.kind === 'card_payment' && draft.statementPeriod
            ? `<span class="badge">Resumen ${esc(draft.statementPeriod)}</span>`
            : ''}
        </div>
      </div>

      <div class="field">
        <label class="label" for="qa-merchant">${draft.kind === 'transfer' ? 'Concepto' : draft.kind === 'card_payment' ? 'Descripción del pago' : 'Comercio / Descripción'}</label>
        <input id="qa-merchant" class="input" type="text" autocomplete="off"
          placeholder="${draft.kind === 'card_payment' ? 'Ej: Pago resumen Visa' : draft.kind === 'transfer' ? 'Ej: Ahorro mensual' : 'Ej: Supermercado, Netflix, Farmacia...'}"
          value="${esc(draft.merchant)}" data-field="merchant" />
        <div data-role="rule-hint" style="min-height:4px;"></div>
      </div>

      <div class="field">
        <span class="label">${draft.kind === 'card_payment' ? 'Pagar desde cuenta' : draft.kind === 'income' ? 'Cuenta destino' : draft.kind === 'transfer' ? 'Cuenta origen' : 'Cuenta / Tarjeta'}</span>
        <div class="row" style="flex-wrap:wrap; gap:6px;">
          ${(draft.kind === 'card_payment' && fundingAccounts.length > 0 ? fundingAccounts : accounts).map((acc) => `
            <button type="button" class="pill ${draft.accountId === acc.id ? 'pill-active' : ''}" data-account="${esc(acc.id)}">
              <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:${esc(acc.color || '#2563eb')};"></span>
              <span>${esc(acc.name)}</span>
              <span class="muted" style="font-size:0.7rem;">${accountIconLabel(acc.type)}${acc.last4 ? ` ·${esc(acc.last4)}` : ''}</span>
            </button>
          `).join('')}
        </div>
      </div>

      ${showToAccount ? `
        <div class="field">
          <label class="label" for="qa-to-account">${draft.kind === 'card_payment' ? 'Tarjeta a pagar' : 'Cuenta destino'}</label>
          <select id="qa-to-account" class="select" data-field="toAccountId">
            <option value="">Seleccioná una cuenta...</option>
            ${toOptions.map((acc) => `
              <option value="${esc(acc.id)}" ${draft.toAccountId === acc.id ? 'selected' : ''}>
                ${esc(acc.name)}${acc.last4 ? ` (•••• ${esc(acc.last4)})` : ''}
              </option>
            `).join('')}
          </select>
        </div>
      ` : ''}

      <div class="field">
        <span class="label">Medio de pago</span>
        <div class="row" style="flex-wrap:wrap; gap:6px;">
          ${METHOD_OPTIONS.map((m) => `
            <button type="button" class="pill ${draft.paymentMethod === m.id ? 'pill-active' : ''}" data-method="${m.id}">
              ${esc(m.label)}
            </button>
          `).join('')}
        </div>
      </div>

      ${showInstallments ? `
        <div class="field">
          <span class="label">Cuotas</span>
          <div class="row" style="flex-wrap:wrap; gap:6px; align-items:center;">
            ${INSTALLMENT_PRESETS.map((n) => `
              <button type="button" class="pill ${!draft.customInstallments && Number(draft.installments) === n ? 'pill-active' : ''}" data-inst="${n}">
                ${n === 1 ? '1 pago' : `${n}x`}
              </button>
            `).join('')}
            <button type="button" class="pill ${draft.customInstallments ? 'pill-active' : ''}" data-inst-custom="1">Otro</button>
            ${draft.customInstallments ? `
              <input class="input" type="number" min="2" max="48" inputmode="numeric"
                value="${esc(String(draft.installments || 2))}" data-field="customInstallments"
                style="width:76px; padding:6px 10px;" aria-label="Cantidad de cuotas" />
            ` : ''}
          </div>
          <div data-role="installment-preview"></div>
        </div>
      ` : ''}

      ${showCategories ? `
        <div class="field">
          <label class="label" for="qa-category">Categoría</label>
          <select id="qa-category" class="select" data-field="categoryId">
            <option value="">Sin categoría</option>
            ${filteredCats.map((cat) => `
              <option value="${esc(cat.id)}" ${draft.categoryId === cat.id ? 'selected' : ''}>
                ${esc(cat.name)}
              </option>
            `).join('')}
          </select>
        </div>
      ` : ''}

      <div class="grid-2">
        <div class="field">
          <label class="label" for="qa-date">Fecha</label>
          <input id="qa-date" class="input" type="date" value="${esc(draft.date)}" data-field="date" />
        </div>
        <div class="field">
          <label class="label" for="qa-paidby">¿Quién pagó?</label>
          <select id="qa-paidby" class="select" data-field="paidBy">
            <option value="">Sin especificar</option>
            ${memberOptions.map((m) => `<option value="${esc(m)}" ${draft.paidBy === m ? 'selected' : ''}>${esc(m)}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="field">
        <label class="label" for="qa-tags">Etiquetas</label>
        <input id="qa-tags" class="input" type="text" placeholder="viaje, trabajo" value="${esc(draft.tags)}" data-field="tags" />
      </div>

      <div class="field">
        <label class="label" for="qa-notes">Notas (opcional)</label>
        <input id="qa-notes" class="input" type="text" placeholder="Detalle adicional..." value="${esc(draft.notes)}" data-field="notes" />
      </div>

      <div data-role="form-error" class="muted" style="color:var(--danger, #dc2626); font-size:0.85rem;"></div>
    `;

    // Listeners
    root.querySelectorAll('[data-kind]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draft.kind = btn.dataset.kind;
        if (draft.kind === 'card_payment') {
          if (fundingAccounts.length > 0 && !fundingAccounts.some((a) => a.id === draft.accountId)) {
            draft.accountId = fundingAccounts[0].id;
          }
          if (!creditCards.some((c) => c.id === draft.toAccountId)) {
            draft.toAccountId = creditCards[0]?.id || '';
          }
        } else if (draft.kind === 'transfer') {
          if (!draft.toAccountId || draft.toAccountId === draft.accountId) {
            draft.toAccountId = accounts.find((a) => a.id !== draft.accountId)?.id || '';
          }
        }
        if (!draft.manualMethod) {
          draft.paymentMethod = defaultMethodForAccount(getSelectedAccount(), draft.kind);
        }
        render();
      });
    });

    root.querySelectorAll('[data-account]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draft.accountId = btn.dataset.account;
        const acc = getSelectedAccount();
        if (!draft.manualMethod) {
          draft.paymentMethod = defaultMethodForAccount(acc, draft.kind);
        }
        if (acc?.type !== 'credit_card') {
          draft.installments = 1;
          draft.customInstallments = false;
        }
        if (draft.kind === 'transfer' && draft.toAccountId === draft.accountId) {
          draft.toAccountId = accounts.find((a) => a.id !== draft.accountId)?.id || '';
        }
        render();
      });
    });

    root.querySelectorAll('[data-method]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draft.paymentMethod = btn.dataset.method;
        draft.manualMethod = true;
        render();
      });
    });

    root.querySelectorAll('[data-inst]').forEach((btn) => {
      btn.addEventListener('click', () => {
        draft.installments = Number(btn.dataset.inst) || 1;
        draft.customInstallments = false;
        render();
      });
    });

    root.querySelector('[data-inst-custom]')?.addEventListener('click', () => {
      draft.customInstallments = true;
      if (Number(draft.installments) < 2) draft.installments = 2;
      render();
      root.querySelector('[data-field="customInstallments"]')?.focus();
    });

    root.querySelector('[data-field="customInstallments"]')?.addEventListener('input', (e) => {
      draft.installments = Math.max(1, Math.min(48, Math.floor(Number(e.target.value) || 1)));
      renderInstallmentPreview();
    });

    root.querySelector('[data-field="amount"]')?.addEventListener('input', (e) => {
      draft.amountStr = e.target.value;
      renderAmountPreview();
    });

    root.querySelector('[data-field="merchant"]')?.addEventListener('input', (e) => {
      draft.merchant = e.target.value;
      renderRuleBanner();
    });

    root.querySelector('[data-field="toAccountId"]')?.addEventListener('change', (e) => {
      draft.toAccountId = e.target.value;
    });

    root.querySelector('[data-field="categoryId"]')?.addEventListener('change', (e) => {
      draft.categoryId = e.target.value;
      draft.manualCategory = true;
    });

    root.querySelector('[data-field="date"]')?.addEventListener('change', (e) => {
      draft.date = e.target.value || ctx.format.todayISO();
      renderInstallmentPreview();
    });

    root.querySelector('[data-field="paidBy"]')?.addEventListener('change', (e) => {
      draft.paidBy = e.target.value;
    });

    root.querySelector('[data-field="tags"]')?.addEventListener('input', (e) => {
      draft.tags = e.target.value;
    });

    root.querySelector('[data-field="notes"]')?.addEventListener('input', (e) => {
      draft.notes = e.target.value;
      renderRuleBanner();
    });

    renderRuleBanner();
    renderInstallmentPreview();
  }

  function showError(msg) {
    const errEl = root.querySelector('[data-role="form-error"]');
    if (errEl) errEl.textContent = msg || '';
  }

  async function handleSubmit() {
    showError('');
    const amount = ctx.format.parseMoneyToCents(draft.amountStr);
    if (!Number.isFinite(amount) || amount <= 0) {
      showError('Ingresá un monto válido mayor a 0.');
      root.querySelector('[data-field="amount"]')?.focus();
      return;
    }
    if (!draft.accountId) {
      showError('Seleccioná una cuenta o tarjeta.');
      return;
    }
    if ((draft.kind === 'transfer' || draft.kind === 'card_payment') && !draft.toAccountId) {
      showError(draft.kind === 'card_payment' ? 'Seleccioná la tarjeta a pagar.' : 'Seleccioná la cuenta destino.');
      return;
    }
    if (draft.kind === 'transfer' && draft.accountId === draft.toAccountId) {
      showError('La cuenta origen y destino deben ser distintas.');
      return;
    }

    const acc = getSelectedAccount();
    const tags = String(draft.tags || '')
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);

    const defaultMerchant = draft.kind === 'card_payment'
      ? `Pago ${accounts.find((a) => a.id === draft.toAccountId)?.name || 'tarjeta'}`
      : draft.kind === 'transfer'
        ? `Transferencia a ${accounts.find((a) => a.id === draft.toAccountId)?.name || 'cuenta'}`
        : 'Movimiento';

    const merchant = draft.merchant.trim() || defaultMerchant;

    try {
      if (isEdit) {
        const updated = {
          ...editingTx,
          kind: draft.kind,
          paymentMethod: draft.paymentMethod,
          accountId: draft.accountId,
          toAccountId: (draft.kind === 'transfer' || draft.kind === 'card_payment') ? draft.toAccountId : undefined,
          categoryId: (draft.kind === 'expense' || draft.kind === 'income') ? (draft.categoryId || undefined) : undefined,
          merchant,
          paidBy: draft.paidBy || undefined,
          notes: draft.notes.trim() || undefined,
          amount,
          date: draft.date,
          tags,
          statementPeriod: acc?.type === 'credit_card'
            ? (editingTx.statementPeriod || getPeriodForDate(draft.date, acc.closingDay || 25))
            : (draft.kind === 'card_payment' ? (draft.statementPeriod || editingTx.statementPeriod || undefined) : undefined),
          updatedAt: new Date().toISOString(),
        };
        await ctx.ledger.updateTransaction(updated);
        ctx.modal.showToast('Movimiento actualizado', 'success');
      } else {
        const engine = ctx.getRulesEngine?.();
        const applyRulesFn = engine?.applyRules ? (tx, r) => engine.applyRules(tx, r) : undefined;
        const installmentTotal = acc?.type === 'credit_card' && draft.kind === 'expense'
          ? Math.max(1, Math.min(48, Math.floor(Number(draft.installments) || 1)))
          : 1;

        const payload = {
          kind: draft.kind,
          paymentMethod: draft.paymentMethod,
          accountId: draft.accountId,
          toAccountId: (draft.kind === 'transfer' || draft.kind === 'card_payment') ? draft.toAccountId : undefined,
          categoryId: (draft.kind === 'expense' || draft.kind === 'income') ? (draft.categoryId || undefined) : undefined,
          merchant,
          paidBy: draft.paidBy || undefined,
          notes: draft.notes.trim() || undefined,
          amount,
          date: draft.date,
          tags,
          installmentTotal: installmentTotal > 1 ? installmentTotal : undefined,
          statementPeriod: draft.kind === 'card_payment' && draft.statementPeriod
            ? draft.statementPeriod
            : (acc?.type === 'credit_card' ? getPeriodForDate(draft.date, acc.closingDay || 25) : undefined),
          source: prefill.source || 'manual',
        };

        await ctx.ledger.createTransaction(payload, {
          accounts,
          rules: allRules,
          applyRulesFn,
          skipRules: Boolean(draft.manualCategory),
        });
        ctx.modal.showToast(
          installmentTotal > 1
            ? `Compra guardada en ${installmentTotal} cuotas`
            : 'Movimiento guardado',
          'success',
        );
      }

      if (typeof prefill.onSaved === 'function') {
        await prefill.onSaved();
      }
      if (sheetHandle?.close) sheetHandle.close();
      else if (typeof sheetHandle === 'function') sheetHandle();
    } catch (err) {
      console.error('Error guardando movimiento:', err);
      showError(err?.message || 'No se pudo guardar el movimiento.');
    }
  }

  const footer = document.createElement('div');
  footer.className = 'row space-between';
  footer.style.width = '100%';
  footer.style.gap = '10px';
  footer.innerHTML = `
    <button type="button" class="btn btn-ghost" data-action="cancel">Cancelar</button>
    <button type="button" class="btn btn-primary" data-action="save" style="flex:1;">
      ${isEdit ? 'Guardar cambios' : 'Guardar movimiento'}
    </button>
  `;

  footer.querySelector('[data-action="cancel"]')?.addEventListener('click', () => {
    if (sheetHandle?.close) sheetHandle.close();
    else if (typeof sheetHandle === 'function') sheetHandle();
  });
  footer.querySelector('[data-action="save"]')?.addEventListener('click', handleSubmit);

  render();

  sheetHandle = ctx.modal.openSheet({
    title: isEdit ? 'Editar movimiento' : 'Nuevo movimiento',
    body: root,
    footer,
    className: 'quick-add-sheet',
  });

  // Foco automático suave en monto al crear
  if (!isEdit) {
    setTimeout(() => {
      root.querySelector('[data-field="amount"]')?.focus();
    }, 80);
  }

  return sheetHandle;
}
