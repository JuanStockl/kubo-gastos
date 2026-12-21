/**
 * Parser inteligente de notificaciones bancarias y correos (ES/EN) para Kubo.
 * Módulo puro JS (cero DOM) apto para tests unitarios y uso desde Share Target / MacroDroid / Gmail.
 */

import { isGoogleWalletSource, stripEmailBoilerplate } from './sourceFilter.js';

const BANK_KEYWORDS = [
  'mercado pago', 'mercadopago', 'google wallet', 'google pay', 'gpay',
  'billetera de google', 'redcompra', 'scotiabank', 'cencosud', 'falabella',
  'bancoestado', 'banco estado', 'bci', 'banco de chile', 'tenpo', 'mach',
  'sbpay', 'paywash', 'galicia', 'santander', 'bbva', 'brubank',
  'uala', 'ualá', 'naranja x', 'naranjax', 'macro', 'icbc', 'modo',
  'personal pay', 'lemon', 'belo', 'banco nacion', 'banco nación', 'bna',
  'provincia', 'supervielle', 'hsbc', 'patagonia', 'hipotecario', 'ciudad',
  'comafi', 'bind', 'rebanking', 'prex', 'astropay', 'bancolombia', 'nu',
  'nubank', 'inter', 'itau', 'itaú', 'citibank', 'chase',
];

const MONTHS_ES_EN = {
  ene: 1, enero: 1, jan: 1, january: 1,
  feb: 2, febrero: 2, february: 2,
  mar: 3, marzo: 3, march: 3,
  abr: 4, abril: 4, apr: 4, april: 4,
  may: 5, mayo: 5,
  jun: 6, junio: 6, june: 6,
  jul: 7, julio: 7, july: 7,
  ago: 8, agosto: 8, aug: 8, august: 8,
  sep: 9, sept: 9, set: 9, septiembre: 9, september: 9,
  oct: 10, octubre: 10, october: 10,
  nov: 11, noviembre: 11, november: 11,
  dic: 12, diciembre: 12, dec: 12, december: 12,
};

function norm(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function todayFallback() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Parsea un string numérico de monto extraído a centavos positivos.
 * Soporta miles con coma US (`1,880`, `1,250,000`), miles con punto LATAM (`14.000`)
 * y decimales en ambos formatos (`4.500,50`, `4,500.50`).
 * @param {string} numStr
 * @returns {number|null}
 */
function parseRawNumberToCents(numStr) {
  const s = String(numStr || '').replace(/\s+/g, '').replace(/[^\d.,]/g, '');
  if (!s) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized = s;

  if (lastComma > -1 && lastDot > -1) {
    normalized = lastComma > lastDot
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
  } else if (lastComma > -1) {
    const commas = (s.match(/,/g) || []).length;
    const after = s.length - lastComma - 1;
    normalized = commas === 1 && after <= 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (lastDot > -1) {
    const dots = (s.match(/\./g) || []).length;
    const after = s.length - lastDot - 1;
    if (dots > 1 || (dots === 1 && after === 3)) {
      normalized = s.replace(/\./g, '');
    }
  }

  const n = Number(normalized);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100);
}

/**
 * Extrae el monto más probable de una notificación bancaria o de Google Wallet.
 * @param {string} text
 * @returns {{ amount: number|null, rawMatch: string }}
 */
function extractAmount(text) {
  const patterns = [
    /(?:(?:US|AR|CLP|MX|COP|UY)\$|CLP\s*\$|\bUSD\b|\bEUR\b|\bARS\b|\bMXN\b|\bCLP\b|\bCOP\b|\bUYU\b|\bPEN\b|€|\$)\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
    /(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:CLP|ARS|USD|EUR|MXN|COP|UYU|PEN|pesos|dólares|dolares)\b/i,
    /\b(?:por|monto(?:\s+(?:transferido|recibido|enviado|total))?|importe|total|amount|spent|charged|paid)\s+(?:de\s+)?(?:[:\-]\s*)?(?:CLP\s*)?\$?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const cents = parseRawNumberToCents(m[1]);
      if (cents !== null && cents > 0) {
        return { amount: cents, rawMatch: m[0] };
      }
    }
  }
  return { amount: null, rawMatch: '' };
}

/**
 * Extrae últimos 4 dígitos de tarjeta/cuenta.
 * @param {string} text
 * @returns {string|null}
 */
function extractLast4(text) {
  const patterns = [
    /(?:\*{2,}|x{2,}|•{2,})\s*(\d{4})\b/i,
    /(?:terminad[ao]\s+en|ending\s+in|final\s+|ultimos?\s+4|last\s+4|tarjeta\s+|card\s+)[^\d]{0,12}(\d{4})\b/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) return m[1];
  }
  return null;
}

/**
 * Extrae cantidad total de cuotas si se menciona.
 * @param {string} text
 * @returns {number|null}
 */
function extractInstallments(text) {
  const patterns = [
    /\ben\s+(\d{1,2})\s+cuotas?\b/i,
    /\b(\d{1,2})\s+cuotas?\s*(?:sin\s+inter[eé]s|fijas)?\b/i,
    /\bcuota\s+\d{1,2}\s*(?:\/|de)\s*(\d{1,2})\b/i,
    /\b(\d{1,2})\s+installments?\b/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const total = Number(m[1]);
      if (total >= 2 && total <= 60) return total;
    }
  }
  return null;
}

/**
 * Extrae una fecha ISO 'YYYY-MM-DD' si está presente en el texto.
 * @param {string} text
 * @param {string} defaultDate
 * @returns {{ date: string, found: boolean }}
 */
function extractDate(text, defaultDate) {
  const lower = norm(text);

  // YYYY-MM-DD
  let m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return { date: `${m[1]}-${m[2]}-${m[3]}`, found: true };

  // DD/MM/YYYY o DD-MM-YY
  m = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/);
  if (m) {
    const d = Number(m[1]);
    const mo = Number(m[2]);
    let y = Number(m[3]);
    if (y < 100) y += y < 70 ? 2000 : 1900;
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return {
        date: `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        found: true,
      };
    }
  }

  // DD de mes YYYY
  m = lower.match(/\b(\d{1,2})\s+(?:de\s+)?([a-z]{3,})\s+(?:de\s+)?(\d{4})\b/);
  if (m && MONTHS_ES_EN[m[2]]) {
    const d = Number(m[1]);
    const mo = MONTHS_ES_EN[m[2]];
    const y = Number(m[3]);
    return {
      date: `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      found: true,
    };
  }

  if (/\bayer\b|\byesterday\b/.test(lower)) {
    const base = new Date(`${defaultDate}T12:00:00`);
    base.setDate(base.getDate() - 1);
    return {
      date: `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`,
      found: true,
    };
  }

  return { date: defaultDate, found: false };
}

const RECEIVED_CLASSIFY_RE =
  /\b(?:(?:aviso\s+de\s+|comprobante\s+de\s+)?transferencia\s+recibida|(?:has\s+recibido|recibiste|recibio)\s+una?\s+(?:transferencia|abono)|recibiste|te\s+(?:transfirieron|transfirio|han\s+transferido|ha\s+transferido)|te\s+(?:realizo|han\s+realizado|hizo)\s+una\s+transferencia|te\s+(?:enviaron|envio)(?:\s+una\s+transferencia)?|abono\s+(?:por|de)\s+transferencia|abono\s+en\s+tu\s+cuenta|abono\s+recibido|se\s+ha\s+abonado|comprobante\s+de\s+abono|transferencia\s+(?:a|hacia)\s+tu\s+cuenta|ha\s+transferido\s+a\s+tu\s+cuenta|deposito\s+por\s+transferencia|deposito\s+recibido|acreditacion|acreditado|pago\s+recibido|cobro\s+aprobado|you\s+received|received\s+a\s+transfer|transfer\s+received|incoming\s+transfer)\b/;

const SENT_CLASSIFY_RE =
  /\b(?:transferencia\s+enviada|transferencia\s+realizada|transferencia\s+exitosa|transferencia\s+a\s+terceros|envio\s+de\s+transferencia|(?:has\s+realizado|realizaste|has\s+enviado|enviaste)\s+una\s+transferencia|transferiste|enviaste|cargo\s+por\s+transferencia|transferencia\s+desde\s+tu\s+cuenta|se\s+(?:ha\s+realizado|realizo)\s+una\s+transferencia\s+desde|pagaste\s+a\s+|transfer\s+sent|you\s+sent|sent\s+a\s+transfer|sent\s+to|outgoing\s+transfer)\b/;

const GENERIC_TRANSFER_CLASSIFY_RE =
  /\b(?:comprobante\s+de\s+transferencia|aviso\s+de\s+transferencia|transferencia\s+de\s+fondos)\b/;

const OUTGOING_FIELDS_CLASSIFY_RE =
  /\b(?:destinatario|beneficiario|cuenta\s+de\s+destino|cuenta\s+destino|cuenta\s+de\s+origen|monto\s+transferido|enviada\s+a)\b/;

/**
 * Clasifica medio de pago y tipo de transacción.
 * Elimina pies de correo y disclaimers bancarios antes de evaluar dirección de transferencia.
 * @param {string} text
 * @returns {{ paymentMethod: string, kind: string, detectedMethod: boolean }}
 */
function classifyPayment(text) {
  const n = norm(stripEmailBoilerplate(text));

  // Pago de tarjeta
  if (/pago\s+de\s+tarjeta|pagaste\s+tu\s+tarjeta|card\s+payment|pago\s+de\s+resumen/.test(n)) {
    return { paymentMethod: 'transfer', kind: 'card_payment', detectedMethod: true };
  }

  // Transferencias recibidas vs enviadas (recibidas tienen precedencia sobre títulos genéricos)
  const hasReceived = RECEIVED_CLASSIFY_RE.test(n);
  const hasSent = SENT_CLASSIFY_RE.test(n);

  if (hasReceived && !hasSent) {
    return { paymentMethod: 'transfer', kind: 'income', detectedMethod: true };
  }
  if (hasSent && !hasReceived) {
    return { paymentMethod: 'transfer', kind: 'expense', detectedMethod: true };
  }
  if (hasReceived && hasSent) {
    if (/\b(?:te\s+(?:ha\s+transferido|transfirieron|transfirio)|has\s+recibido\s+una\s+transferencia|recibiste\s+una\s+transferencia|transferencia\s+recibida|abono\s+(?:por|de)\s+transferencia|transferencia\s+(?:a|hacia)\s+tu\s+cuenta)\b/.test(n)) {
      return { paymentMethod: 'transfer', kind: 'income', detectedMethod: true };
    }
    return { paymentMethod: 'transfer', kind: 'expense', detectedMethod: true };
  }
  if (GENERIC_TRANSFER_CLASSIFY_RE.test(n) && OUTGOING_FIELDS_CLASSIFY_RE.test(n)) {
    return { paymentMethod: 'transfer', kind: 'expense', detectedMethod: true };
  }

  // Tarjeta de débito (antes que crédito porque "tarjeta" es genérico)
  if (/debito|debit|redcompra|visa\s+debito|mastercard\s+debito|maestro/.test(n)) {
    return { paymentMethod: 'debit_card', kind: 'expense', detectedMethod: true };
  }

  // Tarjeta de crédito / compra aprobada
  if (/credito|credit|visa|mastercard|master|amex|american\s+express|naranja|cuotas|compra\s+aprobada|consumo|approved\s+purchase/.test(n)) {
    return { paymentMethod: 'credit_card', kind: 'expense', detectedMethod: true };
  }

  // Efectivo / cajero
  if (/cajero|extraccion|efectivo|cash|atm/.test(n)) {
    return { paymentMethod: 'cash', kind: 'expense', detectedMethod: true };
  }

  if (/devolucion|reembolso|reintegro|refund|cashback/.test(n)) {
    return { paymentMethod: 'other', kind: 'income', detectedMethod: true };
  }

  return { paymentMethod: 'other', kind: 'expense', detectedMethod: false };
}

/**
 * Limpia un nombre candidato de comercio sin truncar nombres chilenos con "el"/"la"
 * (ej. "La Vega", "El Almacén", "Panadería La Esquina").
 * @param {string} raw
 * @returns {string}
 */
function cleanMerchant(raw) {
  let s = String(raw || '')
    .replace(/\b(?:el\s+(?:día|dia|\d{1,2}[/-]\d{1,2})|fecha|con\s+tarjeta|con\s+tu|usando|using|with\s+(?:visa|mastercard|amex|card|tarjeta)|v[ií]a\s+(?:web|app|internet|transferencia|redcompra)|desde|cuotas?|sin\s+inter[eé]s|terminad[ao]\s+en|ending\s+in|por\s+un\s+total)\b[\s\S]*$/i, '')
    .replace(/(?:\*{2,}|•{2,})\s*\d{4}/g, '')
    .replace(/\s*[·|]\s*(?:visa|mastercard|amex|débito|debito|crédito|credito|monto|banco|cuenta|rut)[\s\S]*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-:.,;'"“”·—]+|[\s\-:.,;'"“”·—]+$/g, '')
    .trim();

  if (s.length > 60) {
    s = s.slice(0, 60).trim();
  }
  return s;
}

const INVALID_MERCHANT_RE =
  /^(?:tarjeta|debito|débito|credito|crédito|visa|mastercard|cuenta|tu\s+cuenta|cuenta\s+corriente|cuenta\s+vista|google\s*(?:wallet|pay)|billetera\s+(?:de\s+)?google|wallet|gpay|paid|you\s+paid|pagaste|aviso\s+de\s+transferencia(?:\s+de\s+fondos)?|comprobante\s+de\s+transferencia(?:\s+de\s+fondos)?|transferencia(?:\s+(?:recibida|enviada|realizada|bancaria))?)$/i;

/**
 * Extrae el comercio o contraparte de una notificación de Google Wallet o correo bancario.
 * @param {string} text
 * @returns {string}
 */
function extractMerchant(text) {
  const cleanedText = stripEmailBoilerplate(text);
  const flat = String(cleanedText || '').replace(/\r?\n+/g, ' - ').replace(/\s+/g, ' ').trim();

  const candidates = [
    // 1) Campos estructurados de correos de transferencia / comprobantes (sobre texto original con saltos de línea)
    {
      src: cleanedText,
      re: /\b(?:nombre\s+(?:del\s+)?destinatario|destinatario|beneficiario|nombre\s+(?:del\s+)?(?:remitente|origen|ordenante)|remitente|ordenante|enviad[ao]\s+por|transferido\s+por|comercio|merchant)\s*[:\-]\s*([^\n.,;|·—]{2,55})/i,
    },
    // 2) Google Wallet monto-primero: "Paid CLP 1,880 - Amasandería Tía Tita", "CLP 1,880 at ...",
    //    "Google Wallet - You paid CLP 5,720 at MERPAGO*CRISERL TDA", "CLP 5,720 - MERPAGO*CRISERL TDA · Visa •••• 6350"
    {
      src: flat,
      re: /^(?:(?:google\s*(?:wallet|pay)|billetera\s+(?:de\s+)?google|wallet|gpay)\s*[-·:|—]\s*)?(?:(?:you\s+)?paid|pagaste|spent|charged)?\s*(?:(?:US|AR|CLP|MX|COP|UY)\$|CLP\s*\$|USD|EUR|ARS|MXN|CLP|COP|UYU|PEN|€|\$)\s*\d[\d.,]*(?:\s*(?:CLP|ARS|USD|EUR))?\s*(?:[-·—:]|\b(?:at|en)\b)\s*([A-ZÁÉÍÓÚÑa-záéíóúñ0-9&.*'\/_\-() ]{2,55}?)(?=\s*(?:·|\bwith\b|\bcon\b|\busando\b|\busing\b|\*{2,}|•{2,}|$))/i,
    },
    // 3) Google Wallet comercio-primero (una o varias líneas):
    //    "Amasandería Tía Tita - CLP 1,880", "MERPAGO*CRISERL TDA - CLP 5,720",
    //    "Amasandería Tía Tita - Paid CLP 1,880 with Visa •••• 6350"
    {
      src: flat,
      re: /^(?:(?:google\s*(?:wallet|pay)|billetera\s+(?:de\s+)?google|wallet|gpay)\s*[-·:|—]\s*)?([A-ZÁÉÍÓÚÑa-záéíóúñ0-9&.*'\/_\-() ]{2,55}?)\s*[-·—:]\s*(?:(?:(?:you\s+)?paid|pagaste|spent|charged|compra(?:\s+por)?|gasto(?:\s+por)?)\s+)?(?:(?:US|AR|CLP|MX|COP|UY)\$|CLP\s*\$|USD|EUR|ARS|MXN|CLP|COP|UYU|PEN|€|\$)\s*\d/i,
    },
    // 4) Google Wallet comercio-primero con moneda al final: "Amasandería Tía Tita - 1,880 CLP"
    {
      src: flat,
      re: /^(?:(?:google\s*(?:wallet|pay)|billetera\s+(?:de\s+)?google|wallet|gpay)\s*[-·:|—]\s*)?([A-ZÁÉÍÓÚÑa-záéíóúñ0-9&.*'\/_\-() ]{2,55}?)\s*[-·—:]\s*\d[\d.,]*\s*(?:CLP|ARS|USD|EUR)\b/i,
    },
    // 5) Narrativa de transferencia recibida: "<NOMBRE> te ha transferido / te transfirió / te realizó una transferencia"
    {
      src: cleanedText,
      re: /(?:^|[—:.,\n]\s*)([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑa-záéíóúñ.'\- ]{2,50}?)\s+te\s+(?:ha\s+transferido|transfir[ií][oó]|realiz[oó]\s+una\s+transferencia|hizo\s+una\s+transferencia|envi[oó]\s+una\s+transferencia)(?=\s|$|[.,;!?])/i,
    },
    // 6) "Compra aprobada ... en COMERCIO por $..." o "... en COMERCIO con tarjeta"
    {
      src: flat,
      re: /\b(?:compra|consumo|pagaste|listo|gasto|purchase|charged|paid|spent)\b[^.!?\n]{0,45}?\b(?:en|at|to)\s+([A-ZÁÉÍÓÚÑa-záéíóúñ0-9&.*'\/_\-() ]{2,55}?)(?=\s+(?:por|con|el\s+(?:d[ií]a|\d)|en\s+\d+\s+cuotas?|for|on|using|with|·|\$|ARS|USD|CLP|EUR|\*{2,}|•{2,})|[.,;\n·]|$)/i,
    },
    // 7) "Transferencia enviada/realizada ... a JUAN PEREZ por $..." / "Transferiste ... a ..."
    {
      src: cleanedText,
      re: /\b(?:transferiste|enviaste|transferencia\s+(?:enviada|realizada|a\s+terceros)|has\s+realizado\s+una\s+transferencia|realizaste\s+una\s+transferencia|sent)\b[^.!?\n]{0,45}?\b(?:a|to)\s+([A-ZÁÉÍÓÚÑa-záéíóúñ0-9&.'\- ]{2,50}?)(?=\s+(?:por|con|el\s+(?:d[ií]a|\d)|desde|for|on|\$|ARS|USD|CLP|EUR)|[.,;\n·]|$)/i,
    },
    // 8) "Transferencia recibida de MARIA GOMEZ por $..." / "Te transfirieron de ..."
    {
      src: cleanedText,
      re: /\b(?:transferencia(?:\s+recibida)?|recibiste(?:\s+una\s+transferencia)?|has\s+recibido\s+una\s+transferencia|te\s+transfirieron|abono\s+por\s+transferencia|received)\b[^.!?\n]{0,35}?\b(?:de|from)\s+([A-ZÁÉÍÓÚÑa-záéíóúñ0-9&.'\- ]{2,50}?)(?=\s+(?:por|con|el\s+(?:d[ií]a|\d)|en\s+tu|for|on|\$|ARS|USD|CLP|EUR)|[.,;\n·]|$)/i,
    },
    // 9) Patrón genérico "en <comercio>"
    {
      src: flat,
      re: /\b(?:en|at)\s+([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑa-záéíóúñ0-9&.*'\/_\-() ]{2,50}?)(?=\s+(?:por|con|el\s+(?:d[ií]a|\d)|for|on|with|·|\$|ARS|USD|CLP|EUR|\d+\s+cuotas?)|[.,;\n·]|$)/i,
    },
  ];

  for (const { src, re } of candidates) {
    const m = src.match(re);
    if (m && m[1]) {
      const cleaned = cleanMerchant(m[1]);
      if (cleaned.length >= 2 && !INVALID_MERCHANT_RE.test(cleaned)) {
        return cleaned;
      }
    }
  }

  return '';
}

/**
 * Busca la cuenta correspondiente por last4 primero, y luego por mención del nombre/banco.
 * @param {Array<object>} accounts
 * @param {string} rawText
 * @param {string|null} last4
 * @param {string} paymentMethod
 * @returns {{ accountId: string|null, matchedBy: 'last4'|'name'|'bank'|null }}
 */
function matchAccount(accounts, rawText, last4, paymentMethod) {
  if (!Array.isArray(accounts) || accounts.length === 0) {
    return { accountId: null, matchedBy: null };
  }

  const active = accounts.filter((a) => !a.archived);

  // 1) Coincidencia exacta por last4
  if (last4) {
    const byLast4 = active.find((a) => a.last4 && String(a.last4).trim() === last4);
    if (byLast4) {
      return { accountId: byLast4.id, matchedBy: 'last4' };
    }
  }

  const nText = norm(rawText);

  // 2) Coincidencia por nombre completo de cuenta (más largo primero para mayor precisión)
  const byName = [...active]
    .filter((a) => a.name && a.name.trim().length >= 3)
    .sort((a, b) => b.name.length - a.name.length);

  for (const acc of byName) {
    const nName = norm(acc.name);
    if (nText.includes(nName)) {
      return { accountId: acc.id, matchedBy: 'name' };
    }
  }

  // 3) Coincidencia por palabra clave de banco/billetera + afinidad de método
  const mentionedBanks = BANK_KEYWORDS.filter((kw) => nText.includes(norm(kw)));
  if (mentionedBanks.length > 0) {
    const candidates = active.filter((a) => {
      const nName = norm(a.name);
      return mentionedBanks.some((kw) => nName.includes(norm(kw)));
    });
    if (candidates.length === 1) {
      return { accountId: candidates[0].id, matchedBy: 'bank' };
    }
    if (candidates.length > 1) {
      const preferred = candidates.find((a) =>
        (paymentMethod === 'credit_card' && a.type === 'credit_card') ||
        (paymentMethod === 'debit_card' && a.type === 'debit_card') ||
        (paymentMethod === 'transfer' && (a.type === 'bank' || a.type === 'wallet'))
      );
      return { accountId: (preferred || candidates[0]).id, matchedBy: 'bank' };
    }
  }

  return { accountId: null, matchedBy: null };
}

/**
 * Sanitiza el texto usado para `matchAccount` en notificaciones de Google Wallet:
 * excluye `sourceApp`, el prefijo "Google Wallet" y prefijos POS como `MERPAGO*...`
 * para evitar coincidencias falsas con cuentas "Wallet" o "Mercado Pago".
 * @param {string} text
 * @returns {string}
 */
function buildGoogleWalletMatchText(text) {
  return String(text || '')
    .replace(/^(?:google\s*(?:wallet|pay)|billetera\s+(?:de\s+)?google|\bgpay\b|\bwallet\b)\s*[-·:|—]?\s*/i, '')
    .replace(/\b(?:merpago|mercado\s*pago|mercadopago)\s*\*[^\s\-·]*/gi, '')
    .trim();
}

/**
 * Parsea un texto libre de notificación Android / email bancario a un movimiento sugerido.
 * @param {string} rawText
 * @param {{ accounts?: Array<object>, defaultDate?: string, sourceApp?: string, source?: string }} [options]
 * @returns {{ amount: number|null, merchant: string, date: string, paymentMethod: string, kind: string, last4: string|null, installmentTotal: number|null, accountId: string|null, confidence: number, rawText: string }}
 */
export function parseBankText(rawText, { accounts = [], defaultDate, sourceApp = '', source = '' } = {}) {
  const text = String(rawText ?? '').trim();
  const baseDate = defaultDate || todayFallback();

  if (!text) {
    return {
      amount: null,
      merchant: '',
      date: baseDate,
      paymentMethod: 'other',
      kind: 'expense',
      last4: null,
      installmentTotal: null,
      accountId: null,
      confidence: 0,
      rawText: '',
    };
  }

  const { amount } = extractAmount(text);
  const last4 = extractLast4(text);
  const installmentTotal = extractInstallments(text);
  const { date, found: dateFound } = extractDate(text, baseDate);
  let { paymentMethod, kind, detectedMethod } = classifyPayment(text);
  const merchant = extractMerchant(text);

  // Detección estricta de Google Wallet:
  // - Si `sourceApp` viene informado, se decide únicamente vía `isGoogleWalletSource(sourceApp)`.
  // - Solo si `sourceApp` está vacío (sandbox / prueba manual), se permite inferencia por prefijo del texto.
  const hasSourceApp = String(sourceApp || '').trim().length > 0;
  const isGoogleWallet = hasSourceApp
    ? isGoogleWalletSource(sourceApp)
    : /^(?:google\s*(?:wallet|pay)|billetera\s+(?:de\s+)?google|\bgpay\b)\b/i.test(text);

  const accountMatchInput = isGoogleWallet
    ? buildGoogleWalletMatchText(text)
    : `${sourceApp} ${text}`;

  const { accountId, matchedBy } = matchAccount(accounts, accountMatchInput, last4, paymentMethod);

  if (isGoogleWallet) {
    const isExplicitRefund = /\b(?:devolucion|reembolso|reintegro|refund)\b/i.test(norm(text));
    if (!isExplicitRefund) {
      kind = 'expense';
    }
    if (kind === 'expense') {
      const matchedAcc = accounts.find((a) => a.id === accountId);
      if (matchedBy === 'last4' && matchedAcc?.type === 'credit_card') {
        paymentMethod = 'credit_card';
        detectedMethod = true;
      } else if (matchedAcc?.type === 'credit_card') {
        paymentMethod = 'credit_card';
        detectedMethod = true;
      } else {
        paymentMethod = 'debit_card';
        detectedMethod = true;
      }
    }
  }

  // Cálculo de confianza entre 0 y 1
  let score = 0;
  if (amount !== null && amount > 0) score += 0.35;
  if (merchant) score += 0.25;
  if (detectedMethod) score += 0.15;
  if (matchedBy === 'last4') score += 0.2;
  else if (matchedBy === 'name' || matchedBy === 'bank') score += 0.12;
  if (dateFound) score += 0.05;
  if (installmentTotal) score = Math.min(1, score + 0.05);

  const confidence = Math.round(Math.min(1, score) * 100) / 100;

  return {
    amount,
    merchant: merchant || 'Movimiento capturado',
    date,
    paymentMethod,
    kind,
    last4,
    installmentTotal,
    accountId,
    confidence,
    rawText: text,
  };
}
