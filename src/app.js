/* Kubo App Bootstrap — Zero-build ES Module PWA Entrypoint */

import * as db from './core/db.js';
import { eventBus } from './core/eventBus.js';
import * as format from './core/format.js';
import * as ledger from './core/ledger.js';
import { createModuleRegistry } from './core/moduleRegistry.js';
import * as state from './core/state.js';
import * as seed from './core/seed.js';

import * as modal from './ui/modal.js';
import * as charts from './ui/charts.js';
import * as ui from './ui/components.js';
import { renderShell } from './ui/shell.js';

// Register all 9 FinanceModules
import dashboardModule from './modules/dashboard/index.js';
import movementsModule from './modules/movements/index.js';
import accountsModule from './modules/accounts/index.js';
import budgetsModule from './modules/budgets/index.js';
import recurringModule from './modules/recurring/index.js';
import debtsModule from './modules/debts/index.js';
import rulesModule from './modules/rules/index.js';
import importerModule from './modules/importer/index.js';
import captureModule from './modules/capture/index.js';
import { syncBridgeNow } from './modules/capture/autoSync.js';
import { pullCloudSync, scheduleCloudPush } from './modules/settings/cloudSync.js';
import settingsModule from './modules/settings/index.js';

const ALL_MODULES = [
  dashboardModule,
  movementsModule,
  accountsModule,
  budgetsModule,
  recurringModule,
  debtsModule,
  rulesModule,
  importerModule,
  captureModule,
  settingsModule,
];

let rulesEngineCache = null;
let textParserCache = null;
let quickAddCache = null;

let activeRoute = 'dashboard';
let activeParams = {};
let shellApi = null;
let renderSeq = 0;

function parseHashRoute() {
  const raw = (window.location.hash || '').replace(/^#\/?/, '').trim();
  if (!raw) return { route: 'dashboard', params: {} };
  const [pathPart, queryPart] = raw.split('?');
  const route = pathPart.split('/')[0] || 'dashboard';
  const params = {};
  if (queryPart) {
    const sp = new URLSearchParams(queryPart);
    for (const [k, v] of sp.entries()) params[k] = v;
  }
  return { route, params };
}

async function getRulesEngine() {
  if (!rulesEngineCache) {
    rulesEngineCache = await import('./modules/rules/engine.js');
  }
  return rulesEngineCache;
}

async function getTextParser() {
  if (!textParserCache) {
    textParserCache = await import('./modules/capture/textParser.js');
  }
  return textParserCache;
}

async function openQuickAdd(prefill = {}) {
  try {
    if (!quickAddCache) {
      quickAddCache = await import('./modules/movements/quickAdd.js');
    }
    return quickAddCache.openQuickAddSheet(ctx, prefill);
  } catch (err) {
    console.error('[kubo] No se pudo abrir Quick Add:', err);
    modal.showToast('No se pudo abrir el formulario de carga', 'error');
    return null;
  }
}

const registry = createModuleRegistry();

const ctx = {
  db,
  ledger,
  format,
  eventBus,
  registry,
  state: { ...state, activeMonth: format.currentMonthISO() },
  modal,
  charts,
  ui,
  seed,
  getRulesEngine,
  getTextParser,
  openQuickAdd,
  async navigate(routeId, params = {}) {
    const target = registry.isEnabled(routeId) ? routeId : 'dashboard';
    activeRoute = target;
    activeParams = params || {};

    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(activeParams)) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const desiredHash = `#/${target}${qs.toString() ? '?' + qs.toString() : ''}`;
    if (window.location.hash !== desiredHash) {
      window.history.replaceState(null, '', desiredHash);
    }

    if (shellApi) {
      shellApi.setActive(target);
    }
    eventBus.emit('route:changed', { route: target, params: activeParams });
    await renderCurrentRoute();
  },
  async refresh() {
    state.invalidateSnapshot();
    if (shellApi) shellApi.setActive(activeRoute);
    await renderCurrentRoute();
  },
};

// Expose globally for automated testing / inspection
window.__kubo = ctx;

async function renderCurrentRoute() {
  if (!shellApi) return;
  const seq = ++renderSeq;
  const mod = registry.get(activeRoute) || registry.get('dashboard');
  if (!mod) return;

  try {
    await mod.render(shellApi.viewEl, ctx, activeParams);
    if (seq !== renderSeq) return;
  } catch (err) {
    console.error(`[kubo] Error al renderizar módulo "${mod.id}":`, err);
    shellApi.viewEl.innerHTML = `
      <div class="card stack">
        <div class="alert-banner danger">
          ${ui.iconSvg('alert-triangle', 20)}
          <div>
            <strong>Error al cargar ${format.escapeHtml(mod.name || mod.id)}</strong>
            <div class="text-sm muted" style="margin-top:4px;">${format.escapeHtml(err?.message || String(err))}</div>
          </div>
        </div>
        <div>
          <button type="button" class="btn btn-primary" id="kubo-retry-route">Reintentar</button>
        </div>
      </div>
    `;
    shellApi.viewEl
      .querySelector('#kubo-retry-route')
      ?.addEventListener('click', () => renderCurrentRoute());
  }
}

async function handleIncomingUrlParams() {
  const sp = new URLSearchParams(window.location.search);
  const captureParam = sp.get('capture');
  const isShare = sp.get('share') === '1';
  const isNew = sp.get('new') === '1';

  let incomingText = '';
  let source = 'share';

  if (captureParam) {
    incomingText = captureParam.trim();
    source = 'android';
  } else if (isShare) {
    const parts = [sp.get('title'), sp.get('text'), sp.get('url')]
      .map((s) => (s || '').trim())
      .filter(Boolean);
    incomingText = parts.join(' — ');
    source = 'share';
  }

  if (incomingText) {
    try {
      const accounts = await db.getAll('accounts');
      let parsed = {
        amount: 0,
        merchant: incomingText.slice(0, 80),
        date: format.todayISO(),
        paymentMethod: 'other',
        kind: 'expense',
      };
      try {
        const parser = await getTextParser();
        if (parser && typeof parser.parseBankText === 'function') {
          parsed = parser.parseBankText(incomingText, {
            accounts,
            defaultDate: format.todayISO(),
          });
        }
      } catch (parseErr) {
        console.warn('[kubo] Fallback parser on incoming capture:', parseErr);
      }

      await db.put('captureInbox', {
        id: db.uid('cap'),
        rawText: incomingText,
        source,
        sourceApp: source === 'android' ? 'Android Webhook/Intent' : 'Compartir PWA',
        receivedAt: new Date().toISOString(),
        status: 'pending',
        parsed,
      });

      // Clean URL query params so reload doesn't duplicate capture
      const cleanUrl = `${window.location.pathname}#/capture`;
      window.history.replaceState(null, '', cleanUrl);
      modal.showToast('Texto capturado en la Bandeja de Revisión', 'success');
      return { route: 'capture', openNew: false };
    } catch (err) {
      console.error('[kubo] Error procesando parámetro capture/share:', err);
    }
  }

  if (isNew) {
    const cleanUrl = `${window.location.pathname}${window.location.hash || '#/movements'}`;
    window.history.replaceState(null, '', cleanUrl);
    return { route: null, openNew: true };
  }

  return { route: null, openNew: false };
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').catch(() => {
    // Silent fallback (e.g. unsupported scheme or dev environment)
  });
}

async function boot() {
  const rootEl = document.getElementById('app');
  if (!rootEl) return;

  await db.openDB();
  await seed.ensureDefaultCategories();

  const storedTheme = await db.getSetting('theme', 'system');
  state.applyTheme(storedTheme);

  await registry.init();
  for (const mod of ALL_MODULES) {
    if (mod && mod.id) registry.register(mod);
  }

  // Subscribe to global events for reactive shell updates
  eventBus.on('settings:changed', async (payload) => {
    state.invalidateSnapshot();
    if (payload?.key === 'theme') {
      state.applyTheme(payload.value || 'system');
    }
    if (payload?.key === 'enabledModules' && shellApi) {
      shellApi.setActive(activeRoute);
    }
  });

  eventBus.on('module:toggled', () => {
    if (shellApi) shellApi.setActive(activeRoute);
    if (!registry.isEnabled(activeRoute)) {
      ctx.navigate('dashboard');
    }
  });

  eventBus.on('data:changed', (payload) => {
    state.invalidateSnapshot();
    if (!payload?.fromCloudSync) {
      scheduleCloudPush(ctx, 2500);
    }
  });

  let dashboardRefreshTimer = null;
  const scheduleDashboardRefresh = () => {
    state.invalidateSnapshot();
    if (activeRoute !== 'dashboard' || !shellApi) return;
    if (dashboardRefreshTimer) clearTimeout(dashboardRefreshTimer);
    dashboardRefreshTimer = setTimeout(() => {
      dashboardRefreshTimer = null;
      if (activeRoute === 'dashboard' && shellApi) {
        renderCurrentRoute();
      }
    }, 40);
  };

  eventBus.on('transaction:saved', scheduleDashboardRefresh);
  eventBus.on('transaction:deleted', scheduleDashboardRefresh);

  const urlIntent = await handleIncomingUrlParams();
  const hashParsed = parseHashRoute();
  activeRoute = urlIntent.route || (registry.isEnabled(hashParsed.route) ? hashParsed.route : 'dashboard');
  activeParams = urlIntent.route ? {} : hashParsed.params;

  shellApi = renderShell(rootEl, ctx);
  shellApi.setActive(activeRoute);

  window.addEventListener('hashchange', () => {
    const next = parseHashRoute();
    const target = registry.isEnabled(next.route) ? next.route : 'dashboard';
    if (target !== activeRoute || JSON.stringify(next.params) !== JSON.stringify(activeParams)) {
      activeRoute = target;
      activeParams = next.params;
      shellApi.setActive(target);
      eventBus.emit('route:changed', { route: target, params: activeParams });
      renderCurrentRoute();
    }
  });

  await renderCurrentRoute();

  if (urlIntent.openNew) {
    openQuickAdd();
  }

  registerServiceWorker();

  // Background auto-sync (Drive PC<->Mobile + Capture Inbox) on boot & foreground
  let lastAutoSyncMs = 0;
  const runBackgroundSync = async () => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (Date.now() - lastAutoSyncMs < 30000) return;
    lastAutoSyncMs = Date.now();
    try {
      const pullRes = await pullCloudSync(ctx, { silent: true });
      if (pullRes?.ok && pullRes.updated) {
        await ctx.refresh();
      }
      const capRes = await syncBridgeNow(ctx, { silent: true });
      if (capRes?.ok && (capRes.autoApproved > 0 || capRes.pending > 0)) {
        await ctx.refresh();
      }
    } catch {
      // Silent background sync fallback
    }
  };

  setTimeout(runBackgroundSync, 800);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      runBackgroundSync();
    }
  });
}

boot().catch((err) => {
  console.error('[kubo] Error fatal de inicio:', err);
  const rootEl = document.getElementById('app');
  if (rootEl) {
    rootEl.innerHTML = `
      <div style="padding:2rem;max-width:480px;margin:2rem auto;">
        <div class="card stack">
          <h2>No se pudo iniciar Kubo</h2>
          <p class="muted text-sm">${format.escapeHtml(err?.message || String(err))}</p>
          <button type="button" class="btn btn-primary" onclick="location.reload()">Recargar</button>
        </div>
      </div>
    `;
  }
});
