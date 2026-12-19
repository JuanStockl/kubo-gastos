# Arquitectura Modular de Kubo

Kubo está diseñado como una **PWA Local-First sin build step** (ES Modules nativos `<script type="module">`) donde cada capacidad de negocio vive como un **plugin independiente** registrado en el `moduleRegistry`.

---

## Capas principales

```
index.html
 ├── src/styles/          Tokens, layout móvil/desktop y componentes UI
 ├── src/core/            IndexedDB, EventBus, Ledger, Format, ModuleRegistry, State, Seed
 ├── src/ui/              Shell responsivo, Bottom Sheets/Modals, Charts SVG, Componentes
 ├── src/modules/         Plugins de negocio (9 módulos incluidos)
 └── src/app.js           Bootstrap, registro de módulos, hash router y share target
```

---

## Contrato `FinanceModule`

Todo módulo debe exportar por defecto un objeto con esta forma:

```js
export default {
  id: 'mi-modulo',                // único, usado en #/mi-modulo y settings.enabledModules
  name: 'Mi Módulo',
  description: 'Descripción corta para la pantalla de Ajustes.',
  icon: 'star',                   // nombre soportado por ui.iconSvg()
  core: false,                    // true impide desactivarlo desde Ajustes
  enabledByDefault: true,
  nav: {
    label: 'Mi Módulo',
    order: 20,
    location: 'more',             // 'primary' (bottom nav móvil) | 'more' (drawer + sidebar)
  },
  dashboardWidgets: [             // opcional
    {
      id: 'mi-widget',
      title: 'Resumen',
      order: 50,
      async render(container, ctx) {
        container.innerHTML = `<div class="card">Hola desde el widget</div>`;
      },
    },
  ],
  async render(container, ctx, params) {
    // Renderiza la pantalla completa del módulo dentro de container.
  },
};
```

### Contexto (`ctx`) entregado a cada módulo

- `ctx.db`: capa IndexedDB (`openDB`, `getAll`, `getById`, `put`, `putMany`, `remove`, `clearStore`, `clearAllData`, `exportAllData`, `importAllData`, `getSetting`, `setSetting`, `uid`).
- `ctx.ledger`: funciones financieras puras y persistencia (`getStatementPeriod`, `computeImportHash`, `computeAccountBalance`, `computeMonthlySummary`, `computeSafeToSpend`, `createTransaction`, `updateTransaction`, `deleteTransaction`).
- `ctx.format`: formato monetario y fechas (`formatMoney`, `parseMoneyToCents`, `todayISO`, `currentMonthISO`, `formatDate`, `addMonths`, `escapeHtml`, `PAYMENT_METHODS`, `TRANSACTION_KINDS`).
- `ctx.eventBus`: bus pub/sub (`on`, `off`, `emit`).
- `ctx.registry`: registro de plugins (`register`, `get`, `getAll`, `getEnabled`, `isEnabled`, `setEnabled`, `getNavItems`, `getDashboardWidgets`).
- `ctx.state`: `loadSnapshot()`, `applyTheme(theme)`.
- `ctx.modal`: `openSheet`, `confirmDialog`, `showToast`.
- `ctx.charts`: gráficos SVG sin dependencias (`renderDonutChart`, `renderBarChart`, `renderProgressBar`).
- `ctx.ui`: helpers visuales (`renderKpiCard`, `renderMethodBadge`, `renderMovementRow`, `renderEmptyState`, `iconSvg`).
- `ctx.navigate(routeId, params?)`, `ctx.openQuickAdd(prefill?)`, `ctx.refresh()`.

---

## EventBus

Eventos estándar emitidos por el núcleo y los módulos:

| Evento | Cuándo se dispara |
|---|---|
| `data:changed` | Cambios en cualquier store (`accounts`, `transactions`, `budgets`, `rules`, `captureInbox`, etc.) |
| `transaction:saved` | Se creó o actualizó un movimiento |
| `transaction:deleted` | Se eliminó un movimiento o grupo de cuotas |
| `module:toggled` | Se activó o desactivó un plugin desde Ajustes |
| `route:changed` | Cambió la ruta activa (`#/dashboard`, etc.) |
| `settings:changed` | Cambió moneda, tema, bridge o presets de importación |
| `capture:synced` | Finalizó una sincronización con Google Apps Script Bridge |

---

## Invariantes contables del Ledger

1. **Enteros en centavos:** todos los montos (`amount`, `initialBalance`, `assignedAmount`) se almacenan como enteros positivos en centavos para evitar errores de punto flotante.
2. **Sin doble contabilización:** una tarjeta `debit_card` vinculada (`linkedAccountId`) refleja el saldo de su cuenta bancaria asociada; sus gastos descuentan directamente de esa cuenta.
3. **Transferencias y pagos de tarjeta aislados:** `kind: 'transfer'` y `kind: 'card_payment'` **nunca** inflan `totalExpense` ni `totalIncome` en el resumen mensual.
4. **Cuotas exactas:** al dividir un gasto en `N` cuotas, la suma de las `N` filas siempre es exactamente igual al total (el resto en centavos va en la cuota 1) y cada cuota recibe el `statementPeriod` consecutivo según el `closingDay` de la tarjeta.
5. **Deduplicación determinista:** `computeImportHash({ date, amount, accountId, merchant, kind })` normaliza mayúsculas y espacios para evitar duplicados al reimportar resúmenes.
6. **Cero mutación en reglas:** `applyRules(tx, rules)` devuelve un clon nuevo sin modificar la entrada.

---

## Cómo agregar un nuevo plugin en 3 pasos

1. Creá `src/modules/<nombre>/index.js` exportando por defecto el objeto `FinanceModule`.
2. Usá siempre la extensión `.js` en todos tus imports relativos.
3. Importalo y registralo con `registry.register(miModulo)` en `src/app.js` (y sumá sus rutas al array de caché de `sw.js` si querés disponibilidad offline desde el primer inicio).
