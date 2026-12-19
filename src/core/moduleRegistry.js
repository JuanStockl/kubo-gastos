/* Kubo Plugin Module Registry */

import * as db from './db.js';
import { eventBus } from './eventBus.js';

export function createModuleRegistry() {
  const modules = new Map();
  let enabledMap = {};

  async function init() {
    const stored = await db.getSetting('enabledModules', {});
    enabledMap = stored && typeof stored === 'object' ? { ...stored } : {};
  }

  function register(mod) {
    if (!mod || !mod.id) {
      throw new Error('FinanceModule inválido: falta id');
    }
    modules.set(mod.id, mod);
    if (!(mod.id in enabledMap)) {
      enabledMap[mod.id] = mod.core ? true : mod.enabledByDefault !== false;
    }
    return mod;
  }

  function get(id) {
    return modules.get(id) || null;
  }

  function getAll() {
    return Array.from(modules.values()).sort(
      (a, b) => (a.nav?.order ?? 99) - (b.nav?.order ?? 99)
    );
  }

  function isEnabled(id) {
    const mod = modules.get(id);
    if (!mod) return false;
    if (mod.core) return true;
    if (id in enabledMap) return Boolean(enabledMap[id]);
    return mod.enabledByDefault !== false;
  }

  function getEnabled() {
    return getAll().filter((mod) => isEnabled(mod.id));
  }

  async function setEnabled(id, enabled) {
    const mod = modules.get(id);
    if (!mod) return false;
    if (mod.core) return true; // Core modules cannot be disabled
    enabledMap[id] = Boolean(enabled);
    await db.setSetting('enabledModules', { ...enabledMap });
    eventBus.emit('module:toggled', { id, enabled: enabledMap[id] });
    eventBus.emit('settings:changed', { key: 'enabledModules', value: { ...enabledMap } });
    return enabledMap[id];
  }

  function getNavItems(location = null) {
    return getEnabled()
      .filter((mod) => mod.nav && (!location || mod.nav.location === location))
      .sort((a, b) => (a.nav?.order ?? 99) - (b.nav?.order ?? 99))
      .map((mod) => ({
        id: mod.id,
        label: mod.nav.label || mod.name,
        icon: mod.icon || 'grid',
        order: mod.nav.order ?? 99,
        location: mod.nav.location || 'more',
        module: mod,
      }));
  }

  function getDashboardWidgets() {
    const widgets = [];
    for (const mod of getEnabled()) {
      if (Array.isArray(mod.dashboardWidgets)) {
        for (const w of mod.dashboardWidgets) {
          widgets.push({ ...w, moduleId: mod.id });
        }
      }
    }
    return widgets.sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
  }

  async function runHook(hookName, payload, ctx) {
    let current = payload;
    for (const mod of getEnabled()) {
      const fn = mod[hookName] || mod.hooks?.[hookName];
      if (typeof fn === 'function') {
        const result = await fn(current, ctx);
        if (result !== undefined) current = result;
      }
    }
    return current;
  }

  return {
    init,
    register,
    get,
    getAll,
    getEnabled,
    isEnabled,
    setEnabled,
    getNavItems,
    getDashboardWidgets,
    runHook,
  };
}
