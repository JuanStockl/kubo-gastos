/* Kubo Responsive Shell — Desktop Sidebar + Mobile Header + Bottom Nav + More Drawer + FAB */

import { escapeHtml } from '../core/format.js';
import { iconSvg } from './components.js';
import { openSheet } from './modal.js';

const PREFERRED_BOTTOM_ORDER = ['dashboard', 'movements', 'accounts', 'budgets'];

/**
 * Render the persistent app shell into rootEl.
 * Returns helpers to update active nav state, refresh nav items, and get the view container.
 */
export function renderShell(rootEl, ctx) {
  rootEl.innerHTML = `
    <div class="kubo-shell">
      <aside class="kubo-sidebar" aria-label="Navegación principal">
        <div class="kubo-sidebar-header">
          <a href="#/dashboard" class="kubo-brand">
            <img src="./assets/icons/icon.svg" alt="Kubo" width="28" height="28" />
            <span>Kubo</span>
          </a>
        </div>
        <nav class="kubo-sidebar-nav" id="kubo-sidebar-nav"></nav>
        <div class="kubo-sidebar-footer">
          <button type="button" class="btn btn-primary btn-block" id="kubo-sidebar-add">
            ${iconSvg('plus', 18)}
            <span>Nuevo movimiento</span>
          </button>
        </div>
      </aside>

      <div class="kubo-main-wrap">
        <header class="kubo-mobile-header">
          <a href="#/dashboard" class="kubo-brand">
            <img src="./assets/icons/icon.svg" alt="Kubo" width="28" height="28" />
            <span>Kubo</span>
          </a>
          <span class="kubo-mobile-title" id="kubo-mobile-title">Inicio</span>
        </header>

        <main id="kubo-view" class="kubo-view" tabindex="-1"></main>
      </div>

      <nav class="kubo-bottom-nav" id="kubo-bottom-nav" aria-label="Navegación móvil"></nav>

      <button type="button" class="fab" id="kubo-fab" aria-label="Registrar movimiento">
        ${iconSvg('plus', 24)}
        <span class="fab-label">Nuevo</span>
      </button>
    </div>
  `;

  const sidebarNav = rootEl.querySelector('#kubo-sidebar-nav');
  const bottomNav = rootEl.querySelector('#kubo-bottom-nav');
  const viewEl = rootEl.querySelector('#kubo-view');
  const mobileTitleEl = rootEl.querySelector('#kubo-mobile-title');
  const fabBtn = rootEl.querySelector('#kubo-fab');
  const sidebarAddBtn = rootEl.querySelector('#kubo-sidebar-add');

  let currentRoute = 'dashboard';

  function getMoreItems() {
    const primaryIds = new Set(getBottomPrimaryItems().map((i) => i.id));
    return ctx.registry.getNavItems().filter((i) => !primaryIds.has(i.id));
  }

  function getBottomPrimaryItems() {
    const enabled = ctx.registry.getNavItems();
    const byId = new Map(enabled.map((it) => [it.id, it]));
    const picked = [];
    for (const id of PREFERRED_BOTTOM_ORDER) {
      if (byId.has(id)) picked.push(byId.get(id));
    }
    // Fill up to 4 slots if a preferred optional module is disabled
    for (const it of enabled) {
      if (picked.length >= 4) break;
      if (!picked.some((p) => p.id === it.id)) picked.push(it);
    }
    return picked;
  }

  function openMoreDrawer() {
    const items = getMoreItems();
    const gridHtml =
      items.length > 0
        ? `<div class="more-grid">
            ${items
              .map(
                (it) => `
              <button type="button" class="more-tile" data-more-route="${escapeHtml(it.id)}">
                ${iconSvg(it.icon, 22)}
                <div>
                  <div class="font-bold text-sm">${escapeHtml(it.module.name || it.label)}</div>
                  ${it.module.description ? `<div class="text-xs muted" style="margin-top:2px;">${escapeHtml(it.module.description)}</div>` : ''}
                </div>
              </button>
            `
              )
              .join('')}
          </div>`
        : '<p class="muted text-sm">No hay módulos adicionales habilitados.</p>';

    const { dialog, close } = openSheet({
      title: 'Más módulos',
      body: gridHtml,
    });

    dialog.querySelectorAll('[data-more-route]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const route = btn.getAttribute('data-more-route');
        close();
        ctx.navigate(route);
      });
    });
  }

  function renderNav(activeId = currentRoute) {
    currentRoute = activeId;
    const allItems = ctx.registry.getNavItems();
    const primaryItems = allItems.filter((i) => i.location === 'primary');
    const secondaryItems = allItems.filter((i) => i.location !== 'primary');

    // Desktop sidebar
    const linkHtml = (it) => `
      <button type="button" class="sidebar-link ${it.id === currentRoute ? 'active' : ''}" data-route="${escapeHtml(it.id)}">
        ${iconSvg(it.icon, 19)}
        <span class="truncate">${escapeHtml(it.module.name || it.label)}</span>
      </button>
    `;

    sidebarNav.innerHTML = `
      ${primaryItems.map(linkHtml).join('')}
      ${secondaryItems.length ? `<div class="sidebar-section-label">Herramientas</div>${secondaryItems.map(linkHtml).join('')}` : ''}
    `;

    sidebarNav.querySelectorAll('[data-route]').forEach((btn) => {
      btn.addEventListener('click', () => ctx.navigate(btn.getAttribute('data-route')));
    });

    // Mobile bottom nav
    const bottomItems = getBottomPrimaryItems();
    const moreActive = !bottomItems.some((i) => i.id === currentRoute);

    bottomNav.innerHTML = `
      ${bottomItems
        .map(
          (it) => `
        <button type="button" class="bottom-nav-btn ${it.id === currentRoute ? 'active' : ''}" data-route="${escapeHtml(it.id)}">
          ${iconSvg(it.icon, 21)}
          <span class="truncate" style="max-width:100%;">${escapeHtml(it.label)}</span>
        </button>
      `
        )
        .join('')}
      <button type="button" class="bottom-nav-btn ${moreActive ? 'active' : ''}" id="kubo-bottom-more">
        ${iconSvg('grid', 21)}
        <span>Más</span>
      </button>
    `;

    bottomNav.querySelectorAll('[data-route]').forEach((btn) => {
      btn.addEventListener('click', () => ctx.navigate(btn.getAttribute('data-route')));
    });

    const moreBtn = bottomNav.querySelector('#kubo-bottom-more');
    if (moreBtn) {
      moreBtn.addEventListener('click', openMoreDrawer);
    }

    const activeMod = ctx.registry.get(currentRoute);
    if (mobileTitleEl) {
      mobileTitleEl.textContent = activeMod ? activeMod.name : 'Kubo';
    }
  }

  fabBtn.addEventListener('click', () => ctx.openQuickAdd());
  sidebarAddBtn.addEventListener('click', () => ctx.openQuickAdd());

  renderNav(currentRoute);

  return {
    viewEl,
    renderNav,
    setActive(routeId) {
      renderNav(routeId);
    },
  };
}
