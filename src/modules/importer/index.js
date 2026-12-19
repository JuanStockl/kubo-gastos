/**
 * Módulo Importador Multi-Formato (CSV / XLSX / PDF / Texto de resumen) para Kubo.
 * Wizard de 4 pasos: (1) Subir/Pegar, (2) Mapear + presets de banco, (3) Dry-run con
 * duplicados y reglas, (4) Importar seleccionados.
 */

import { parseCSV } from './csvParser.js';
import { parseXLSX } from './excelParser.js';
import { extractTransactionsFromPdfText, parsePDF } from './pdfParser.js';
import { autoDetectMapping, mapRowsToTransactions } from './mapper.js';
import { applyRules } from '../rules/engine.js';

const MAPPING_FIELDS = [
  { key: 'date', label: 'Fecha *', required: true },
  { key: 'merchant', label: 'Comercio / Descripción *', required: true },
  { key: 'amount', label: 'Monto único (con signo)', required: false },
  { key: 'debit', label: 'Columna Débito / Cargo', required: false },
  { key: 'credit', label: 'Columna Crédito / Abono', required: false },
  { key: 'kind', label: 'Tipo (gasto/ingreso)', required: false },
  { key: 'installment', label: 'Cuotas (ej. 02/06)', required: false },
  { key: 'paymentMethod', label: 'Medio de pago', required: false },
  { key: 'category', label: 'Categoría', required: false },
  { key: 'notes', label: 'Notas / Referencia', required: false },
];

export default {
  id: 'importer',
  name: 'Importador Bancario',
  description: 'Importá resúmenes CSV, Excel (.xlsx), PDF o texto pegado con detección de duplicados y reglas.',
  icon: 'upload',
  core: false,
  enabledByDefault: true,
  nav: { label: 'Importar', order: 7, location: 'more' },

  async render(container, ctx) {
    const esc = ctx.format.escapeHtml;

    let step = 1; // 1: Fuente, 2: Mapeo, 3: Preview, 4: Resultado
    let sourceTab = 'file'; // 'file' | 'paste'
    let rawSource = 'csv'; // 'csv' | 'excel' | 'pdf'
    let fileName = '';
    let parseWarning = '';
    let pastedText = '';
    let sheetNames = [];
    let allSheets = null;
    let selectedSheet = '';
    let headers = [];
    let rows = [];
    let mapping = {};
    let defaultAccountId = '';
    let defaultPaymentMethod = 'credit_card';
    let previewItems = [];
    let importResult = null;

    function buildPreview(snapshot) {
      const existingHashes = new Set(
        snapshot.transactions.map((t) => t.importHash).filter(Boolean)
      );
      previewItems = mapRowsToTransactions(rows, mapping, {
        defaultAccountId,
        defaultPaymentMethod,
        existingHashes,
        rules: snapshot.rules,
        applyRulesFn: applyRules,
        source: rawSource,
        categories: snapshot.categories,
      });
    }

    function applyParsedPdfItems(items, warning = '') {
      rawSource = 'pdf';
      parseWarning = warning;
      headers = ['Fecha', 'Comercio', 'Monto', 'Tipo', 'Cuotas'];
      rows = items.map((it) => ({
        Fecha: it.date,
        Comercio: it.merchant,
        Monto: (it.amount / 100).toFixed(2),
        Tipo: it.kind,
        Cuotas: it.installmentTotal ? `${it.installmentNumber || 1}/${it.installmentTotal}` : '',
        installmentNumber: it.installmentNumber,
        installmentTotal: it.installmentTotal,
      }));
      mapping = {
        date: 'Fecha',
        merchant: 'Comercio',
        amount: 'Monto',
        debit: '',
        credit: '',
        kind: 'Tipo',
        installment: 'Cuotas',
        paymentMethod: '',
        category: '',
        notes: '',
      };
      step = 2;
    }

    async function draw() {
      const snapshot = await ctx.state.loadSnapshot();
      const accounts = snapshot.accounts.filter((a) => !a.archived);
      const presets = Array.isArray(snapshot.settings?.importPresets) ? snapshot.settings.importPresets : [];
      const currency = snapshot.currency;

      if (!defaultAccountId && accounts.length > 0) {
        const preferred = accounts.find((a) => a.type === 'credit_card') || accounts[0];
        defaultAccountId = preferred.id;
        defaultPaymentMethod = preferred.type === 'credit_card'
          ? 'credit_card'
          : preferred.type === 'debit_card'
            ? 'debit_card'
            : preferred.type === 'cash'
              ? 'cash'
              : 'transfer';
      }

      const stepsLabels = ['1. Archivo', '2. Mapeo', '3. Vista previa', '4. Listo'];

      const selectedCount = previewItems.filter((p) => p.selected).length;
      const dupCount = previewItems.filter((p) => p.isDuplicate).length;
      const errCount = previewItems.filter((p) => p.errors.length > 0).length;
      const ruledCount = previewItems.filter((p) => p.matchedRuleIds.length > 0).length;

      container.innerHTML = `
        <div class="stack">
          <div class="page-header">
            <div>
              <h1>Importar resúmenes</h1>
              <p class="muted text-sm">100% local en tu dispositivo. Los archivos nunca salen de tu navegador.</p>
            </div>
            ${step > 1 && step < 4 ? `<button type="button" class="btn btn-sm" id="btn-reset-import">Empezar de nuevo</button>` : ''}
          </div>

          <div class="filter-bar" aria-label="Pasos de importación">
            ${stepsLabels.map((lbl, idx) => `
              <span class="pill ${step === idx + 1 ? 'active' : ''}" style="cursor:default;">${esc(lbl)}</span>
            `).join('')}
          </div>

          ${step === 1 ? `
            <div class="card stack">
              <div class="tabs">
                <button type="button" class="tab ${sourceTab === 'file' ? 'active' : ''}" data-src-tab="file">Subir archivo</button>
                <button type="button" class="tab ${sourceTab === 'paste' ? 'active' : ''}" data-src-tab="paste">Pegar texto de resumen</button>
              </div>

              ${sourceTab === 'file' ? `
                <label for="import-file-input" class="card-subtle stack-sm" id="import-dropzone" style="align-items:center; text-align:center; padding:32px 16px; border-style:dashed; cursor:pointer;">
                  <div class="empty-state-icon">${ctx.ui.iconSvg('upload', 26)}</div>
                  <strong>Tocá para elegir o arrastrá un archivo</strong>
                  <span class="muted text-sm">Formatos: <code>.csv</code>, <code>.xlsx</code> (Excel) o <code>.pdf</code></span>
                  <input type="file" id="import-file-input" accept=".csv,.tsv,.txt,.xlsx,.pdf" class="sr-only" />
                </label>
                <div class="alert-banner">
                  <div class="text-sm">
                    <strong>Tip:</strong> Para Excel (<code>.xlsx</code>) y CSV usamos un lector offline puro. Para PDFs escaneados o protegidos podés copiar el texto del resumen y pegarlo en la otra pestaña.
                  </div>
                </div>
              ` : `
                <div class="field">
                  <label class="label" for="paste-statement">Pegá líneas del resumen bancario o tarjeta</label>
                  <textarea class="textarea" id="paste-statement" rows="8" placeholder="Ejemplo:
15/03/2026 CARREFOUR EXPRESS 15.400,50
16/03/2026 MERCADOLIBRE C.02/06 42.000,00
18/03/2026 SU PAGO EN PESOS -85.000,00">${esc(pastedText)}</textarea>
                </div>
                <div class="row-wrap" style="justify-content:flex-end;">
                  <button type="button" class="btn btn-primary" id="btn-parse-paste">Analizar texto</button>
                </div>
              `}
            </div>
          ` : ''}

          ${step === 2 ? `
            <div class="card stack">
              <div class="space-between" style="flex-wrap:wrap;">
                <div>
                  <h2>Configurar columnas y destino</h2>
                  <p class="muted text-xs">${fileName ? `${esc(fileName)} · ` : ''}${rows.length} fila(s) detectada(s)</p>
                </div>
                ${presets.length ? `
                  <select class="select" id="preset-select" style="width:auto; min-height:38px; font-size:0.85rem;">
                    <option value="">Cargar preset guardado...</option>
                    ${presets.map((p, idx) => `<option value="${idx}">${esc(p.name)}</option>`).join('')}
                  </select>
                ` : ''}
              </div>

              ${parseWarning ? `<div class="alert-banner warning"><div class="text-sm">${esc(parseWarning)}</div></div>` : ''}

              ${sheetNames.length > 1 ? `
                <div class="field">
                  <label class="label" for="xlsx-sheet-select">Hoja del archivo Excel</label>
                  <select class="select" id="xlsx-sheet-select">
                    ${sheetNames.map((n) => `<option value="${esc(n)}" ${n === selectedSheet ? 'selected' : ''}>${esc(n)}</option>`).join('')}
                  </select>
                </div>
              ` : ''}

              <div class="grid-2">
                <div class="field">
                  <label class="label" for="map-account">Cuenta / tarjeta destino</label>
                  <select class="select" id="map-account">
                    ${accounts.map((a) => `<option value="${esc(a.id)}" ${a.id === defaultAccountId ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label class="label" for="map-method">Medio de pago por defecto</label>
                  <select class="select" id="map-method">
                    ${Object.values(ctx.format.PAYMENT_METHODS).map((pm) => `<option value="${esc(pm.id)}" ${pm.id === defaultPaymentMethod ? 'selected' : ''}>${esc(pm.label)}</option>`).join('')}
                  </select>
                </div>
              </div>

              <div class="divider"></div>

              <div class="grid-2">
                ${MAPPING_FIELDS.map((mf) => `
                  <div class="field">
                    <label class="label" for="col-map-${mf.key}">${esc(mf.label)}</label>
                    <select class="select" id="col-map-${mf.key}" data-map-key="${mf.key}">
                      <option value="">(Ignorar)</option>
                      ${headers.map((h) => `<option value="${esc(h)}" ${mapping[mf.key] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}
                    </select>
                  </div>
                `).join('')}
              </div>

              ${rows.length > 0 ? `
                <div class="stack-sm">
                  <span class="label">Muestra de las primeras 3 filas</span>
                  <div class="table-wrap">
                    <table class="data-table">
                      <thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
                      <tbody>
                        ${rows.slice(0, 3).map((r) => `<tr>${headers.map((h) => `<td>${esc(r[h] ?? '')}</td>`).join('')}</tr>`).join('')}
                      </tbody>
                    </table>
                  </div>
                </div>
              ` : ''}

              <div class="space-between" style="flex-wrap:wrap; gap:10px;">
                <button type="button" class="btn btn-sm" id="btn-save-preset">${ctx.ui.iconSvg('check', 15)} Guardar preset de banco</button>
                <div class="row">
                  <button type="button" class="btn btn-ghost" id="btn-back-1">Atrás</button>
                  <button type="button" class="btn btn-primary" id="btn-to-preview">Generar vista previa</button>
                </div>
              </div>
            </div>
          ` : ''}

          ${step === 3 ? `
            <div class="card stack">
              <div class="space-between" style="flex-wrap:wrap;">
                <div>
                  <h2>Vista previa (dry-run)</h2>
                  <p class="muted text-xs">Revisá los movimientos antes de guardarlos en tu libro.</p>
                </div>
                <div class="row-wrap">
                  <span class="badge badge-primary">${selectedCount} seleccionados</span>
                  ${dupCount ? `<span class="badge badge-warning">${dupCount} duplicados</span>` : ''}
                  ${ruledCount ? `<span class="badge badge-info">${ruledCount} con reglas</span>` : ''}
                  ${errCount ? `<span class="badge badge-expense">${errCount} con error</span>` : ''}
                </div>
              </div>

              <div class="row-wrap">
                <button type="button" class="btn btn-sm" id="btn-sel-valid">Seleccionar nuevos válidos</button>
                <button type="button" class="btn btn-sm btn-ghost" id="btn-sel-none">Deseleccionar todos</button>
              </div>

              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th></th>
                      <th>Fecha</th>
                      <th>Comercio</th>
                      <th>Monto</th>
                      <th>Estado</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${previewItems.map((item, idx) => `
                      <tr style="${item.isDuplicate || item.errors.length ? 'opacity:0.7;' : ''}">
                        <td>
                          <input type="checkbox" data-preview-chk="${idx}" ${item.selected ? 'checked' : ''} aria-label="Seleccionar fila ${idx + 1}" />
                        </td>
                        <td class="tabular">${esc(item.tx.date || '—')}</td>
                        <td>
                          <div class="font-semibold">${esc(item.tx.merchant)}</div>
                          <div class="row-wrap" style="gap:4px; margin-top:2px;">
                            ${item.tx.installmentTotal ? `<span class="badge badge-credit">Cuota ${item.tx.installmentNumber || 1}/${item.tx.installmentTotal}</span>` : ''}
                            ${item.matchedRuleIds.length ? `<span class="badge badge-info">REGLA</span>` : ''}
                            ${item.tx.categoryId ? `<span class="badge">${esc(snapshot.categories.find((c) => c.id === item.tx.categoryId)?.name || '')}</span>` : ''}
                          </div>
                        </td>
                        <td class="tabular ${item.tx.kind === 'income' ? 'amount-pos' : 'amount-neg'}">
                          ${item.tx.kind === 'income' ? '+' : '-'}${esc(ctx.format.formatMoney(item.tx.amount, currency))}
                        </td>
                        <td>
                          ${item.errors.length
                            ? `<span class="badge badge-expense" title="${esc(item.errors.join(', '))}">ERROR</span>`
                            : item.isDuplicate
                              ? `<span class="badge badge-warning">DUPLICADO</span>`
                              : `<span class="badge badge-income">NUEVO</span>`}
                        </td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>

              <div class="space-between" style="flex-wrap:wrap;">
                <button type="button" class="btn btn-ghost" id="btn-back-2">Volver al mapeo</button>
                <button type="button" class="btn btn-primary" id="btn-confirm-import" ${selectedCount === 0 ? 'disabled' : ''}>
                  Importar ${selectedCount} movimiento(s)
                </button>
              </div>
            </div>
          ` : ''}

          ${step === 4 && importResult ? `
            <div class="card stack" style="align-items:center; text-align:center; padding:32px 20px;">
              <div class="empty-state-icon" style="background:var(--income-soft); color:var(--income);">${ctx.ui.iconSvg('check', 28)}</div>
              <h2>Importación completada</h2>
              <p class="muted">Se agregaron <strong>${importResult.imported}</strong> movimiento(s) a tu cuenta${importResult.skipped ? ` y se omitieron ${importResult.skipped} duplicado(s)/inválido(s)` : ''}.</p>
              <div class="row-wrap" style="justify-content:center;">
                <button type="button" class="btn" id="btn-import-more">Importar otro archivo</button>
                <button type="button" class="btn btn-primary" id="btn-go-movements">Ver movimientos</button>
              </div>
            </div>
          ` : ''}
        </div>
      `;

      // Bind handlers
      container.querySelector('#btn-reset-import')?.addEventListener('click', () => {
        step = 1;
        rows = [];
        headers = [];
        fileName = '';
        parseWarning = '';
        previewItems = [];
        importResult = null;
        draw();
      });

      container.querySelectorAll('[data-src-tab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          sourceTab = btn.dataset.srcTab;
          draw();
        });
      });

      const handleFile = async (file) => {
        if (!file) return;
        fileName = file.name;
        parseWarning = '';
        const lower = file.name.toLowerCase();

        try {
          if (lower.endsWith('.xlsx')) {
            const buf = await file.arrayBuffer();
            const parsed = await parseXLSX(buf);
            rawSource = 'excel';
            sheetNames = parsed.sheetNames;
            allSheets = parsed.sheets;
            selectedSheet = parsed.sheetNames[0] || '';
            headers = parsed.headers;
            rows = parsed.rows;
            mapping = autoDetectMapping(headers);
            step = 2;
          } else if (lower.endsWith('.pdf')) {
            const buf = await file.arrayBuffer();
            ctx.modal.showToast('Analizando PDF...', 'info', 2000);
            const parsed = await parsePDF(buf);
            if (parsed.items.length === 0) {
              parseWarning = parsed.warning || 'No se encontraron movimientos en el PDF. Probá pegar el texto del resumen.';
              sourceTab = 'paste';
              pastedText = parsed.text || '';
              ctx.modal.showToast(parseWarning, 'warning', 4500);
              draw();
              return;
            }
            applyParsedPdfItems(parsed.items, parsed.warning || '');
          } else {
            const text = await file.text();
            const parsed = parseCSV(text);
            rawSource = 'csv';
            sheetNames = [];
            allSheets = null;
            headers = parsed.headers;
            rows = parsed.rows;
            mapping = autoDetectMapping(headers);
            step = 2;
          }

          if (rows.length === 0) {
            ctx.modal.showToast('El archivo no contiene filas de datos.', 'warning');
            return;
          }
          draw();
        } catch (err) {
          ctx.modal.showToast(`Error al leer archivo: ${err.message}`, 'error', 4500);
        }
      };

      const fileInput = container.querySelector('#import-file-input');
      fileInput?.addEventListener('change', (e) => handleFile(e.target.files?.[0]));

      const dropzone = container.querySelector('#import-dropzone');
      if (dropzone) {
        dropzone.addEventListener('dragover', (e) => {
          e.preventDefault();
          dropzone.style.borderColor = 'var(--primary)';
        });
        dropzone.addEventListener('dragleave', () => {
          dropzone.style.borderColor = '';
        });
        dropzone.addEventListener('drop', (e) => {
          e.preventDefault();
          dropzone.style.borderColor = '';
          handleFile(e.dataTransfer?.files?.[0]);
        });
      }

      container.querySelector('#btn-parse-paste')?.addEventListener('click', () => {
        pastedText = container.querySelector('#paste-statement')?.value || '';
        const items = extractTransactionsFromPdfText(pastedText);
        if (items.length === 0) {
          ctx.modal.showToast('No se detectaron líneas con fecha y monto. Verificá el formato.', 'warning', 4000);
          return;
        }
        fileName = 'Texto pegado';
        applyParsedPdfItems(items);
        draw();
      });

      container.querySelector('#xlsx-sheet-select')?.addEventListener('change', (e) => {
        const sheetName = e.target.value;
        if (allSheets && allSheets[sheetName]) {
          selectedSheet = sheetName;
          headers = allSheets[sheetName].headers;
          rows = allSheets[sheetName].rows;
          mapping = autoDetectMapping(headers);
          draw();
        }
      });

      container.querySelector('#preset-select')?.addEventListener('change', (e) => {
        const idx = e.target.value;
        if (idx === '') return;
        const preset = presets[Number(idx)];
        if (preset) {
          mapping = { ...mapping, ...(preset.mapping || {}) };
          if (preset.defaultAccountId && accounts.some((a) => a.id === preset.defaultAccountId)) {
            defaultAccountId = preset.defaultAccountId;
          }
          if (preset.defaultPaymentMethod) defaultPaymentMethod = preset.defaultPaymentMethod;
          ctx.modal.showToast(`Preset "${preset.name}" aplicado`, 'success');
          draw();
        }
      });

      container.querySelector('#map-account')?.addEventListener('change', (e) => {
        defaultAccountId = e.target.value;
      });
      container.querySelector('#map-method')?.addEventListener('change', (e) => {
        defaultPaymentMethod = e.target.value;
      });
      container.querySelectorAll('[data-map-key]').forEach((sel) => {
        sel.addEventListener('change', () => {
          mapping[sel.dataset.mapKey] = sel.value;
        });
      });

      container.querySelector('#btn-save-preset')?.addEventListener('click', async () => {
        const name = window.prompt('Nombre del banco o preset (ej. Visa Galicia):');
        if (!name || !name.trim()) return;
        const cleanName = name.trim();
        const nextPresets = [
          ...presets.filter((p) => p.name.toLowerCase() !== cleanName.toLowerCase()),
          { name: cleanName, mapping: { ...mapping }, defaultAccountId, defaultPaymentMethod },
        ];
        await ctx.db.setSetting('importPresets', nextPresets);
        ctx.eventBus.emit('settings:changed', { key: 'importPresets' });
        ctx.modal.showToast(`Preset "${cleanName}" guardado`, 'success');
        draw();
      });

      container.querySelector('#btn-back-1')?.addEventListener('click', () => {
        step = 1;
        draw();
      });

      container.querySelector('#btn-to-preview')?.addEventListener('click', () => {
        if (!mapping.date || !mapping.merchant || (!mapping.amount && !mapping.debit && !mapping.credit)) {
          ctx.modal.showToast('Mapeá al menos Fecha, Comercio y una columna de Monto (o Débito/Crédito).', 'warning', 3800);
          return;
        }
        buildPreview(snapshot);
        step = 3;
        draw();
      });

      container.querySelectorAll('[data-preview-chk]').forEach((chk) => {
        chk.addEventListener('change', () => {
          const idx = Number(chk.dataset.previewChk);
          if (previewItems[idx]) previewItems[idx].selected = chk.checked;
          const newCount = previewItems.filter((p) => p.selected).length;
          const btn = container.querySelector('#btn-confirm-import');
          if (btn) {
            btn.disabled = newCount === 0;
            btn.textContent = `Importar ${newCount} movimiento(s)`;
          }
        });
      });

      container.querySelector('#btn-sel-valid')?.addEventListener('click', () => {
        previewItems.forEach((p) => { p.selected = !p.isDuplicate && p.errors.length === 0; });
        draw();
      });
      container.querySelector('#btn-sel-none')?.addEventListener('click', () => {
        previewItems.forEach((p) => { p.selected = false; });
        draw();
      });

      container.querySelector('#btn-back-2')?.addEventListener('click', () => {
        step = 2;
        draw();
      });

      container.querySelector('#btn-confirm-import')?.addEventListener('click', async () => {
        const chosen = previewItems.filter((p) => p.selected && p.errors.length === 0);
        if (chosen.length === 0) return;

        const now = new Date().toISOString();
        const toPersist = chosen.map((item) => {
          const acc = accounts.find((a) => a.id === item.tx.accountId);
          const statementPeriod = acc?.type === 'credit_card' && acc.closingDay && item.tx.date
            ? ctx.ledger.getStatementPeriod(item.tx.date, acc.closingDay)
            : String(item.tx.date || '').slice(0, 7);

          return {
            id: ctx.db.uid('tx'),
            ...item.tx,
            statementPeriod,
            tags: Array.isArray(item.tx.tags) ? item.tx.tags : [],
            createdAt: now,
            updatedAt: now,
          };
        });

        await ctx.db.putMany('transactions', toPersist);
        ctx.eventBus.emit('transaction:saved', { count: toPersist.length, source: rawSource });
        ctx.eventBus.emit('data:changed', { store: 'transactions' });

        importResult = {
          imported: toPersist.length,
          skipped: previewItems.length - toPersist.length,
        };
        step = 4;
        ctx.modal.showToast(`${toPersist.length} movimiento(s) importados`, 'success');
        draw();
      });

      container.querySelector('#btn-import-more')?.addEventListener('click', () => {
        step = 1;
        rows = [];
        headers = [];
        fileName = '';
        previewItems = [];
        importResult = null;
        draw();
      });
      container.querySelector('#btn-go-movements')?.addEventListener('click', () => {
        ctx.navigate('movements');
      });
    }

    await draw();
  },
};
