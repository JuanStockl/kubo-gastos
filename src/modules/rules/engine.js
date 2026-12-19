/**
 * Motor de reglas de automatización para Kubo.
 * Módulo puro (cero dependencias de DOM) seguro para tests unitarios.
 */

const VALID_FIELDS = new Set([
  'merchant',
  'notes',
  'amount',
  'paymentMethod',
  'accountId',
  'source',
]);

/**
 * Convierte un valor numérico o texto de monto a centavos enteros.
 * Si el valor es un entero (número o string sin separadores decimales),
 * se interpreta directamente como centavos. Si contiene decimales o símbolos
 * de moneda, se normaliza a centavos.
 * @param {unknown} raw
 * @returns {number|null}
 */
function toComparableCents(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Number.isInteger(raw) ? raw : Math.round(raw * 100);
  }
  if (typeof raw !== 'string') return null;

  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/^-?\d+$/.test(trimmed)) {
    const intVal = Number(trimmed);
    return Number.isFinite(intVal) ? intVal : null;
  }

  let cleaned = trimmed.replace(/[^\d.,\-()]/g, '');
  let negative = false;
  if (cleaned.startsWith('(') && cleaned.endsWith(')')) {
    negative = true;
    cleaned = cleaned.slice(1, -1);
  }
  if (cleaned.startsWith('-')) {
    negative = true;
    cleaned = cleaned.slice(1);
  } else if (cleaned.endsWith('-')) {
    negative = true;
    cleaned = cleaned.slice(0, -1);
  }

  if (!cleaned) return null;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;

  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    const afterComma = cleaned.slice(lastComma + 1);
    if (afterComma.length <= 2) {
      normalized = cleaned.replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (lastDot > -1) {
    const afterDot = cleaned.slice(lastDot + 1);
    if (afterDot.length === 3 && cleaned.indexOf('.') !== lastDot) {
      normalized = cleaned.replace(/\./g, '');
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  const cents = Math.round(parsed * 100);
  return negative ? -cents : cents;
}

/**
 * Evalúa una única condición contra una transacción.
 * @param {object} tx
 * @param {{ field: string, op: string, value: unknown }} condition
 * @returns {boolean}
 */
function evaluateCondition(tx, condition) {
  if (!condition || !VALID_FIELDS.has(condition.field)) return false;

  const { field, op, value } = condition;
  const rawActual = tx?.[field];

  if (field === 'amount') {
    const actualNum = typeof rawActual === 'number' ? rawActual : toComparableCents(rawActual);
    const targetNum = toComparableCents(value);
    if (actualNum === null || targetNum === null) return false;

    switch (op) {
      case 'equals':
        return actualNum === targetNum;
      case 'gt':
        return actualNum > targetNum;
      case 'lt':
        return actualNum < targetNum;
      case 'contains':
        return String(actualNum).includes(String(value ?? '').trim());
      case 'regex':
        try {
          return new RegExp(String(value ?? ''), 'i').test(String(actualNum));
        } catch {
          return false;
        }
      default:
        return false;
    }
  }

  const actualStr = String(rawActual ?? '');
  const targetStr = String(value ?? '');

  switch (op) {
    case 'contains':
      if (!targetStr) return false;
      return actualStr.toLowerCase().includes(targetStr.toLowerCase());
    case 'equals':
      return actualStr.trim().toLowerCase() === targetStr.trim().toLowerCase();
    case 'regex':
      if (!targetStr) return false;
      try {
        const re = new RegExp(targetStr, 'i');
        return re.test(actualStr);
      } catch {
        return false;
      }
    case 'gt': {
      const a = Number(rawActual);
      const b = Number(value);
      return Number.isFinite(a) && Number.isFinite(b) && a > b;
    }
    case 'lt': {
      const a = Number(rawActual);
      const b = Number(value);
      return Number.isFinite(a) && Number.isFinite(b) && a < b;
    }
    default:
      return false;
  }
}

/**
 * Evalúa si una regla habilitada coincide con una transacción.
 * @param {object} tx
 * @param {object} rule
 * @returns {boolean}
 */
export function evaluateRule(tx, rule) {
  if (!tx || !rule || rule.enabled === false) return false;
  const conditions = Array.isArray(rule.conditions) ? rule.conditions : [];
  if (conditions.length === 0) return false;

  const matchAll = rule.matchAll !== false;
  if (matchAll) {
    return conditions.every((cond) => evaluateCondition(tx, cond));
  }
  return conditions.some((cond) => evaluateCondition(tx, cond));
}

/**
 * Aplica todas las reglas habilitadas (ordenadas por prioridad ascendente)
 * a una transacción sin mutar el objeto de entrada.
 * @param {object} tx
 * @param {Array<object>} rules
 * @returns {{ transaction: object, matchedRuleIds: string[] }}
 */
export function applyRules(tx, rules = []) {
  const cloned = {
    ...tx,
    tags: Array.isArray(tx?.tags) ? [...tx.tags] : [],
  };

  if (!Array.isArray(rules) || rules.length === 0) {
    return { transaction: cloned, matchedRuleIds: [] };
  }

  const ordered = rules
    .map((rule, idx) => ({ rule, idx }))
    .filter(({ rule }) => rule && rule.enabled !== false)
    .sort((a, b) => {
      const pa = Number.isFinite(Number(a.rule.priority)) ? Number(a.rule.priority) : 100;
      const pb = Number.isFinite(Number(b.rule.priority)) ? Number(b.rule.priority) : 100;
      return pa !== pb ? pa - pb : a.idx - b.idx;
    })
    .map(({ rule }) => rule);

  const matchedRuleIds = [];

  for (const rule of ordered) {
    if (!evaluateRule(cloned, rule)) continue;

    if (rule.id != null) {
      matchedRuleIds.push(rule.id);
    }

    const actions = rule.actions || {};

    if (typeof actions.setMerchant === 'string' && actions.setMerchant.trim()) {
      cloned.merchant = actions.setMerchant.trim();
    }
    if (typeof actions.setCategoryId === 'string' && actions.setCategoryId.trim()) {
      cloned.categoryId = actions.setCategoryId.trim();
    }
    if (typeof actions.setPaymentMethod === 'string' && actions.setPaymentMethod.trim()) {
      cloned.paymentMethod = actions.setPaymentMethod.trim();
    }
    if (typeof actions.setKind === 'string' && actions.setKind.trim()) {
      cloned.kind = actions.setKind.trim();
    }
    if (typeof actions.setAccountId === 'string' && actions.setAccountId.trim()) {
      cloned.accountId = actions.setAccountId.trim();
    }
    if (Array.isArray(actions.addTags) && actions.addTags.length > 0) {
      const existingLower = new Set(cloned.tags.map((t) => String(t).trim().toLowerCase()));
      for (const tag of actions.addTags) {
        const cleanTag = String(tag ?? '').trim();
        if (!cleanTag) continue;
        const lower = cleanTag.toLowerCase();
        if (!existingLower.has(lower)) {
          existingLower.add(lower);
          cloned.tags.push(cleanTag);
        }
      }
    }
  }

  return { transaction: cloned, matchedRuleIds };
}
