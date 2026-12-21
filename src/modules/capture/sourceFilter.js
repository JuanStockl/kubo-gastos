/**
 * Filtro estricto de fuentes de captura para Kubo (módulo puro JS, cero DOM).
 * Permite exclusivamente:
 *  1. Notificaciones Android de Google Wallet / Billetera de Google.
 *  2. Correos Gmail de aviso/comprobante de transferencia bancaria (distinguiendo ingreso vs gasto).
 */

function normText(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const DISALLOWED_ANDROID_SOURCE_RE =
  /(?:\bscotiabank\b|\bapp\s+scotia\b|\bscotia\b|cl\.scotiabank\.|\bmercado\s*pago\b|com\.mercadopago\.|\bpaywash\b|com\.paywash\.|\bfalabella\b|\bbanco\s+falabella\b|\bcmr\b|cl\.falabella\.|\bpaypal\b|com\.paypal\.)/i;

const ALLOWED_GOOGLE_WALLET_EXACT = new Set([
  'google wallet',
  'wallet',
  'billetera de google',
  'billetera google',
  'google pay',
  'gpay',
  'com.google.android.apps.walletnfcrel',
]);

const ALLOWED_GOOGLE_WALLET_RE =
  /(?:\bgoogle\s*(?:wallet|pay)\b|\bbilletera\s+(?:de\s+)?google\b|\bgpay\b|com\.google\.android\.apps\.walletnfcrel)/i;

const EMAIL_BOILERPLATE_RE =
  /\b(?:(?:si\s+)?recibiste\s+est[ea]\s+(?:correo(?:\s+electr[oó]nico)?|mensaje|notificaci[oó]n|email)|has\s+recibido\s+est[ea]\s+(?:correo(?:\s+electr[oó]nico)?|mensaje|notificaci[oó]n|email)|este\s+correo(?:\s+electr[oó]nico)?\s+(?:fue\s+enviado|es\s+generado|se\s+env[ií]a)\s+autom[aá]ticamente|(?:por\s+favor\s+)?no\s+respondas?\s+a\s+este\s+(?:correo|mensaje|email)|nunca\s+te\s+pediremos|por\s+tu\s+seguridad|si\s+no\s+reconoces?\s+est[ae]|recuerda\s+que\s+nunca\s+solicitamos)[^\n.!?]*(?:[.!?]+|$)/gi;

const DISALLOWED_EMAIL_SENDER_RE =
  /(?:mercadolibre|mercado\s*pago|mercadopago|paypal|paywash|newsletter|marketing|promo|ofertas|beneficios|descuentos|boletin|news@|campana|publicidad)/i;

const HARD_PROMO_CONTENT_RE =
  /(?:\b(?:sorteo(?:s)?|concurso(?:s)?|promocion(?:es)?|aprovecha|participa(?:s)?|cashback|cuotas\s+sin\s+interes|te\s+regalamos|oferta\s+exclusiva|beneficio\s+exclusivo|cyber|black\s+friday|cupon(?:es)?|tarjeta\s+de\s+credito\s+preaprobada|credito\s+preaprobado|pide\s+tu\s+tarjeta|invita\s+a\s+tus\s+amigos|canjea)\b|\bgana\s|%\s*(?:off|de\s+descuento))/i;

const SOFT_PROMO_CONTENT_RE =
  /\b(?:descuento(?:s)?|dcto|beneficio(?:s)?|puntos)\b/i;

const NON_TRANSFER_CONTENT_RE =
  /\b(?:mercado\s*libre|tu\s+pedido|en\s+camino|paquete\s+entregado|envio\s+gratis|seguimiento\s+de\s+tu\s+compra|boleta\s+electronica|factura\s+electronica|estado\s+de\s+cuenta|resumen\s+de\s+cuenta|clave\s+dinamica|codigo\s+de\s+verificacion|codigo\s+de\s+seguridad|inicio\s+de\s+sesion|iniciaste\s+sesion|cambio\s+de\s+clave|recuperar\s+contrasena|suscripcion\s+renovada)\b/i;

const STRONG_TRANSFER_RECEIPT_RE =
  /\b(?:aviso\s+de\s+transferencia|comprobante\s+de\s+transferencia|has\s+recibido\s+una\s+transferencia|recibiste\s+una\s+transferencia|te\s+ha\s+transferido|te\s+transfirieron|te\s+transfirio|abono\s+por\s+transferencia|has\s+realizado\s+una\s+transferencia|realizaste\s+una\s+transferencia)\b/i;

const RECEIVED_TRANSFER_RE =
  /\b(?:(?:aviso\s+de\s+|comprobante\s+de\s+)?transferencia\s+recibida|(?:has\s+recibido|recibiste|recibio)\s+una?\s+(?:transferencia|abono)|te\s+(?:transfirieron|transfirio|han\s+transferido|ha\s+transferido)|te\s+(?:realizo|han\s+realizado|hizo)\s+una\s+transferencia|te\s+(?:enviaron|envio)\s+una\s+transferencia|abono\s+(?:por|de)\s+transferencia|abono\s+en\s+tu\s+cuenta|abono\s+recibido|se\s+ha\s+abonado|comprobante\s+de\s+abono|transferencia\s+(?:a|hacia)\s+tu\s+cuenta|ha\s+transferido\s+a\s+tu\s+cuenta|deposito\s+por\s+transferencia|deposito\s+recibido|transfer\s+received|(?:you\s+)?received\s+a\s+transfer|incoming\s+transfer)\b/i;

const SENT_TRANSFER_RE =
  /\b(?:transferencia\s+enviada|transferencia\s+realizada|transferencia\s+exitosa|transferencia\s+a\s+terceros|envio\s+de\s+transferencia|(?:has\s+realizado|realizaste|has\s+enviado|enviaste)\s+una\s+transferencia|transferiste|cargo\s+por\s+transferencia|transferencia\s+desde\s+tu\s+cuenta|se\s+(?:ha\s+realizado|realizo)\s+una\s+transferencia\s+desde|transfer\s+sent|(?:you\s+)?sent\s+a\s+transfer|outgoing\s+transfer)\b/i;

const STRONG_SENT_VERB_RE =
  /\b(?:(?:has\s+realizado|realizaste|has\s+enviado|enviaste)\s+una\s+transferencia|transferiste|transferencia\s+enviada|cargo\s+por\s+transferencia|transferencia\s+desde\s+tu\s+cuenta|transfer\s+sent|(?:you\s+)?sent\s+a\s+transfer|outgoing\s+transfer)\b/i;

const GENERIC_TRANSFER_RE =
  /\b(?:comprobante\s+de\s+transferencia|aviso\s+de\s+transferencia|transferencia\s+de\s+fondos)\b/i;

const OUTGOING_TRANSFER_FIELDS_RE =
  /\b(?:destinatario|beneficiario|cuenta\s+de\s+destino|cuenta\s+destino|cuenta\s+de\s+origen|monto\s+transferido|enviada\s+a)\b/i;

const MONETARY_AMOUNT_PATTERNS = [
  /(?:(?:us|ar|clp|mx|cop|uy)\$|clp\s*\$|\busd\b|\beur\b|\bars\b|\bmxn\b|\bclp\b|\bcop\b|\buyu\b|\bpen\b|€|\$)\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi,
  /(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:clp|ars|usd|eur|mxn|cop|uyu|pen|pesos|dolares)\b/gi,
  /\b(?:monto(?:\s+(?:transferido|recibido|enviado|total))?|importe(?:\s+total)?)\s*(?:de\s*)?[:\-]?\s*(?:clp\s*)?\$?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi,
];

function hasPositiveMonetaryAmount(text) {
  const s = String(text || '');
  for (const re of MONETARY_AMOUNT_PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      const digits = String(m[1] || '').replace(/[^\d]/g, '');
      if (digits && Number(digits) > 0) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Determina si el `sourceApp` de una notificación Android corresponde exclusivamente a Google Wallet.
 * Inspecciona ÚNICAMENTE `sourceApp` (nunca el texto del cuerpo).
 * Aplica denylist antes de allowlist.
 * @param {string} sourceApp
 * @returns {boolean}
 */
export function isGoogleWalletSource(sourceApp) {
  const n = normText(sourceApp);
  if (!n) return false;
  if (DISALLOWED_ANDROID_SOURCE_RE.test(n)) return false;
  if (ALLOWED_GOOGLE_WALLET_EXACT.has(n)) return true;
  return ALLOWED_GOOGLE_WALLET_RE.test(n);
}

/**
 * Elimina pies de correo automáticos y avisos estándar de seguridad bancaria
 * antes de filtrar promociones/OTP o clasificar dirección de transferencia.
 * @param {string} text
 * @returns {string}
 */
export function stripEmailBoilerplate(text) {
  return String(text || '')
    .replace(EMAIL_BOILERPLATE_RE, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Clasifica si un correo electrónico es un aviso/comprobante de transferencia bancaria real
 * y determina su dirección ('income' si fue recibida, 'expense' si fue enviada).
 * @param {{ sourceApp?: string, subject?: string, body?: string, rawText?: string }} input
 * @returns {{ isTransfer: boolean, direction: 'income'|'expense'|null, reason: string }}
 */
export function classifyBankTransferEmail({ sourceApp = '', subject = '', body = '', rawText = '' } = {}) {
  let subj = String(subject || '').trim();
  let bd = String(body || '').trim();
  const raw = String(rawText || '').trim();

  if (!subj && raw) {
    const sepIdx = raw.indexOf(' — ');
    if (sepIdx > -1) {
      subj = raw.slice(0, sepIdx).trim();
      bd = raw.slice(sepIdx + 3).trim();
    } else if (!bd) {
      bd = raw;
    }
  } else if (!bd && raw) {
    bd = raw;
  }

  const cleanBody = stripEmailBoilerplate(bd);
  const cleanSubject = stripEmailBoilerplate(subj);

  const nSender = normText(sourceApp);
  const nSubject = normText(cleanSubject);
  const nBody = normText(cleanBody);
  const nAll = normText(`${cleanSubject} ${cleanBody}`);

  // Paso A: Rechazo estricto de remitentes promocionales o no bancarios
  if (nSender && DISALLOWED_EMAIL_SENDER_RE.test(nSender)) {
    return { isTransfer: false, direction: null, reason: 'disallowed_sender' };
  }

  // Paso B: Rechazo estricto por contenido promocional, ecommerce, estados de cuenta o seguridad/OTP
  const subjectHasBlockedMarker =
    nSubject &&
    (HARD_PROMO_CONTENT_RE.test(nSubject) ||
      SOFT_PROMO_CONTENT_RE.test(nSubject) ||
      NON_TRANSFER_CONTENT_RE.test(nSubject));
  if (subjectHasBlockedMarker) {
    return { isTransfer: false, direction: null, reason: 'promo_or_non_transfer_subject' };
  }

  // Marcadores de campaña/sorteo/promoción son rechazo incondicional también en el cuerpo
  if (nBody && HARD_PROMO_CONTENT_RE.test(nBody)) {
    return { isTransfer: false, direction: null, reason: 'promo_campaign_body' };
  }

  const hasAmount = hasPositiveMonetaryAmount(nAll);
  const hasStrongReceipt = STRONG_TRANSFER_RECEIPT_RE.test(nAll);
  const bodyHasSoftOrNonTransferMarker =
    nBody && (SOFT_PROMO_CONTENT_RE.test(nBody) || NON_TRANSFER_CONTENT_RE.test(nBody));
  if (bodyHasSoftOrNonTransferMarker && !(hasStrongReceipt && hasAmount)) {
    return { isTransfer: false, direction: null, reason: 'promo_or_non_transfer_body' };
  }

  // Paso C: Requiere un monto monetario positivo reconocible
  if (!hasAmount) {
    return { isTransfer: false, direction: null, reason: 'no_amount' };
  }

  // Paso D: Requiere señal explícita de transferencia bancaria y determina dirección
  const hasReceived = RECEIVED_TRANSFER_RE.test(nAll);
  const hasSent = SENT_TRANSFER_RE.test(nAll);

  if (hasReceived && !hasSent) {
    return { isTransfer: true, direction: 'income', reason: 'transfer_received' };
  }
  if (hasSent && !hasReceived) {
    return { isTransfer: true, direction: 'expense', reason: 'transfer_sent' };
  }
  if (hasReceived && hasSent) {
    if (STRONG_SENT_VERB_RE.test(nAll) && !/\b(?:te\s+(?:ha\s+transferido|transfirieron|transfirio)|has\s+recibido\s+una\s+transferencia|recibiste\s+una\s+transferencia|transferencia\s+recibida|abono\s+(?:por|de)\s+transferencia)\b/i.test(nAll)) {
      return { isTransfer: true, direction: 'expense', reason: 'transfer_sent' };
    }
    return { isTransfer: true, direction: 'income', reason: 'transfer_received' };
  }

  if (GENERIC_TRANSFER_RE.test(nAll) && OUTGOING_TRANSFER_FIELDS_RE.test(nAll)) {
    return { isTransfer: true, direction: 'expense', reason: 'transfer_sent_fields' };
  }

  return { isTransfer: false, direction: null, reason: 'not_transfer_email' };
}

/**
 * Evalúa si un elemento capturado es elegible para registrarse automáticamente en Kubo.
 * @param {{ source?: string, sourceApp?: string, rawText?: string, parsed?: object|null }} input
 * @returns {{ allowed: boolean, reason: string, transferDirection?: 'income'|'expense' }}
 */
export function evaluateCaptureEligibility({ source = '', sourceApp = '', rawText = '', parsed = null } = {}) {
  if (source === 'android') {
    if (!isGoogleWalletSource(sourceApp)) {
      return { allowed: false, reason: 'disallowed_source' };
    }
    if (parsed && (!parsed.amount || parsed.amount <= 0)) {
      return { allowed: false, reason: 'no_amount' };
    }
    return { allowed: true, reason: 'google_wallet' };
  }

  if (source === 'email') {
    const res = classifyBankTransferEmail({ sourceApp, rawText });
    if (!res.isTransfer || !res.direction) {
      return { allowed: false, reason: res.reason };
    }
    if (parsed && (!parsed.amount || parsed.amount <= 0)) {
      return { allowed: false, reason: 'no_amount' };
    }
    return {
      allowed: true,
      reason: 'bank_transfer_email',
      transferDirection: res.direction,
    };
  }

  return { allowed: true, reason: 'manual_source' };
}
