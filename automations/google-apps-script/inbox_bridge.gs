/**
 * Kubo Inbox Bridge — Google Apps Script ($0, sin servidores externos)
 *
 * Funciones principales:
 *  1. scanGmailBankAlerts(): escanea correos de aviso/comprobante de transferencia bancaria
 *     (descartando promociones, MercadoLibre, estados de cuenta y avisos no transaccionales)
 *     con deduplicación por mensaje (columna 7 `dedupKey`) y los guarda en "KuboInbox".
 *  2. doPost(e): recibe exclusivamente notificaciones Android de Google Wallet / Billetera de Google
 *     (MacroDroid/Tasker), marca filas como sincronizadas o sube backups cifrados AES-256-GCM a Google Drive.
 *  3. doGet(e): devuelve las capturas pendientes a Kubo PWA, descarga el backup cifrado
 *     o responde un ping de verificación.
 *
 * Antes de desplegar, configurá las propiedades del script o editá PROPERTIES abajo.
 */

var PROPERTIES = {
  SECRET_TOKEN: 'CAMBIA_ESTE_TOKEN_SECRETO_LARGO',
  GMAIL_TRANSFER_QUERY:
    'newer_than:3d -category:promotions -category:social -category:forums -from:mercadolibre.com -from:mercadolibre.cl ("transferencia" OR "aviso de transferencia" OR "comprobante de transferencia" OR "te transfirieron" OR "te ha transferido" OR "abono por transferencia" OR "transferencia recibida" OR "transferencia enviada" OR "transferencia realizada")',
  SPREADSHEET_NAME: 'KuboInbox',
  SHEET_TAB_NAME: 'Capturas',
  GMAIL_LABEL: 'Kubo/Procesado',
  BACKUP_FILE_NAME: 'kubo-backup.kubo.enc',
  MAX_THREADS_PER_RUN: 30,
};

function getConfig_(key) {
  var scriptProps = PropertiesService.getScriptProperties();
  var val = scriptProps.getProperty(key);
  return val !== null && val !== '' ? val : PROPERTIES[key];
}

function isValidToken_(token) {
  var expected = String(getConfig_('SECRET_TOKEN') || '');
  if (!expected || expected === 'CAMBIA_ESTE_TOKEN_SECRETO_LARGO') {
    return false;
  }
  return String(token || '') === expected;
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function normText_(s) {
  var str = String(s || '').toLowerCase();
  if (typeof str.normalize === 'function') {
    str = str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  return str.replace(/\s+/g, ' ').trim();
}

function stripEmailBoilerplate_(text) {
  return String(text || '')
    .replace(
      /\b(?:(?:si\s+)?recibiste\s+est[ea]\s+(?:correo(?:\s+electr[oó]nico)?|mensaje|notificaci[oó]n|email)|has\s+recibido\s+est[ea]\s+(?:correo(?:\s+electr[oó]nico)?|mensaje|notificaci[oó]n|email)|este\s+correo(?:\s+electr[oó]nico)?\s+(?:fue\s+enviado|es\s+generado|se\s+env[ií]a)\s+autom[aá]ticamente|(?:por\s+favor\s+)?no\s+respondas?\s+a\s+este\s+(?:correo|mensaje|email)|nunca\s+te\s+pediremos|por\s+tu\s+seguridad|si\s+no\s+reconoces?\s+est[ae]|recuerda\s+que\s+nunca\s+solicitamos)[^\n.!?]*(?:[.!?]+|$)/gi,
      ' '
    )
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Permite únicamente notificaciones de Google Wallet / Billetera de Google.
 * Inspecciona solo `appName` (denylist primero, luego allowlist).
 */
function isGoogleWalletApp_(appName) {
  var n = normText_(appName);
  if (!n) return false;

  var disallowedRe =
    /(?:\bscotiabank\b|\bapp\s+scotia\b|\bscotia\b|cl\.scotiabank\.|\bmercado\s*pago\b|com\.mercadopago\.|\bpaywash\b|com\.paywash\.|\bfalabella\b|\bbanco\s+falabella\b|\bcmr\b|cl\.falabella\.|\bpaypal\b|com\.paypal\.)/i;
  if (disallowedRe.test(n)) return false;

  var exactAllowed = {
    'google wallet': true,
    'wallet': true,
    'billetera de google': true,
    'billetera google': true,
    'google pay': true,
    'gpay': true,
    'com.google.android.apps.walletnfcrel': true,
  };
  if (exactAllowed[n]) return true;

  var allowedRe =
    /(?:\bgoogle\s*(?:wallet|pay)\b|\bbilletera\s+(?:de\s+)?google\b|\bgpay\b|com\.google\.android\.apps\.walletnfcrel)/i;
  return allowedRe.test(n);
}

function hasPositiveMonetaryAmount_(text) {
  var s = String(text || '');
  var patterns = [
    /(?:(?:us|ar|clp|mx|cop|uy)\$|clp\s*\$|\busd\b|\beur\b|\bars\b|\bmxn\b|\bclp\b|\bcop\b|\buyu\b|\bpen\b|€|\$)\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi,
    /(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:clp|ars|usd|eur|mxn|cop|uyu|pen|pesos|dolares)\b/gi,
    /\b(?:monto(?:\s+(?:transferido|recibido|enviado|total))?|importe(?:\s+total)?)\s*(?:de\s*)?[:\-]?\s*(?:clp\s*)?\$?\s*(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)/gi,
  ];
  for (var i = 0; i < patterns.length; i++) {
    var re = patterns[i];
    var m;
    while ((m = re.exec(s)) !== null) {
      var digits = String(m[1] || '').replace(/[^\d]/g, '');
      if (digits && Number(digits) > 0) return true;
    }
  }
  return false;
}

/**
 * Determina si un correo de Gmail es un aviso/comprobante real de transferencia bancaria.
 * Paridad 1:1 con `classifyBankTransferEmail` en `src/modules/capture/sourceFilter.js`.
 */
function isBankTransferEmail_(from, subject, snippet) {
  var cleanSubject = stripEmailBoilerplate_(subject || '');
  var cleanBody = stripEmailBoilerplate_(snippet || '');

  var nSender = normText_(from);
  var nSubject = normText_(cleanSubject);
  var nBody = normText_(cleanBody);
  var nAll = normText_(cleanSubject + ' ' + cleanBody);

  // Paso A: Rechazo estricto de remitentes promocionales o no bancarios
  var disallowedSenderRe =
    /(?:mercadolibre|mercado\s*pago|mercadopago|paypal|paywash|newsletter|marketing|promo|ofertas|beneficios|descuentos|boletin|news@|campana|publicidad)/i;
  if (nSender && disallowedSenderRe.test(nSender)) return false;

  // Paso B: Rechazo estricto por contenido promocional, ecommerce, estados de cuenta o seguridad/OTP
  var hardPromoRe =
    /(?:\b(?:sorteo(?:s)?|concurso(?:s)?|promocion(?:es)?|aprovecha|participa(?:s)?|cashback|cuotas\s+sin\s+interes|te\s+regalamos|oferta\s+exclusiva|beneficio\s+exclusivo|cyber|black\s+friday|cupon(?:es)?|tarjeta\s+de\s+credito\s+preaprobada|credito\s+preaprobado|pide\s+tu\s+tarjeta|invita\s+a\s+tus\s+amigos|canjea)\b|\bgana\s|%\s*(?:off|de\s+descuento))/i;
  var softPromoRe =
    /\b(?:descuento(?:s)?|dcto|beneficio(?:s)?|puntos)\b/i;
  var nonTransferRe =
    /\b(?:mercado\s*libre|tu\s+pedido|en\s+camino|paquete\s+entregado|envio\s+gratis|seguimiento\s+de\s+tu\s+compra|boleta\s+electronica|factura\s+electronica|estado\s+de\s+cuenta|resumen\s+de\s+cuenta|clave\s+dinamica|codigo\s+de\s+verificacion|codigo\s+de\s+seguridad|inicio\s+de\s+sesion|iniciaste\s+sesion|cambio\s+de\s+clave|recuperar\s+contrasena|suscripcion\s+renovada)\b/i;

  if (nSubject && (hardPromoRe.test(nSubject) || softPromoRe.test(nSubject) || nonTransferRe.test(nSubject))) {
    return false;
  }

  // Marcadores de campaña/sorteo/promoción son rechazo incondicional también en el cuerpo
  if (nBody && hardPromoRe.test(nBody)) {
    return false;
  }

  var hasAmount = hasPositiveMonetaryAmount_(nAll);
  var strongReceiptRe =
    /\b(?:aviso\s+de\s+transferencia|comprobante\s+de\s+transferencia|has\s+recibido\s+una\s+transferencia|recibiste\s+una\s+transferencia|te\s+ha\s+transferido|te\s+transfirieron|te\s+transfirio|abono\s+por\s+transferencia|has\s+realizado\s+una\s+transferencia|realizaste\s+una\s+transferencia)\b/i;
  var hasStrongReceipt = strongReceiptRe.test(nAll);

  if (nBody && (softPromoRe.test(nBody) || nonTransferRe.test(nBody))) {
    if (!(hasStrongReceipt && hasAmount)) return false;
  }

  // Paso C: Requiere monto monetario positivo
  if (!hasAmount) return false;

  // Paso D: Requiere señal explícita de transferencia bancaria (recibida o enviada)
  var receivedRe =
    /\b(?:(?:aviso\s+de\s+|comprobante\s+de\s+)?transferencia\s+recibida|(?:has\s+recibido|recibiste|recibio)\s+una?\s+(?:transferencia|abono)|te\s+(?:transfirieron|transfirio|han\s+transferido|ha\s+transferido)|te\s+(?:realizo|han\s+realizado|hizo)\s+una\s+transferencia|te\s+(?:enviaron|envio)\s+una\s+transferencia|abono\s+(?:por|de)\s+transferencia|abono\s+en\s+tu\s+cuenta|abono\s+recibido|se\s+ha\s+abonado|comprobante\s+de\s+abono|transferencia\s+(?:a|hacia)\s+tu\s+cuenta|ha\s+transferido\s+a\s+tu\s+cuenta|deposito\s+por\s+transferencia|deposito\s+recibido|transfer\s+received|(?:you\s+)?received\s+a\s+transfer|incoming\s+transfer)\b/i;
  var sentRe =
    /\b(?:transferencia\s+enviada|transferencia\s+realizada|transferencia\s+exitosa|transferencia\s+a\s+terceros|envio\s+de\s+transferencia|(?:has\s+realizado|realizaste|has\s+enviado|enviaste)\s+una\s+transferencia|transferiste|cargo\s+por\s+transferencia|transferencia\s+desde\s+tu\s+cuenta|se\s+(?:ha\s+realizado|realizo)\s+una\s+transferencia\s+desde|transfer\s+sent|(?:you\s+)?sent\s+a\s+transfer|outgoing\s+transfer)\b/i;
  var genericTransferRe =
    /\b(?:comprobante\s+de\s+transferencia|aviso\s+de\s+transferencia|transferencia\s+de\s+fondos)\b/i;
  var outgoingFieldsRe =
    /\b(?:destinatario|beneficiario|cuenta\s+de\s+destino|cuenta\s+destino|cuenta\s+de\s+origen|monto\s+transferido|enviada\s+a)\b/i;

  if (receivedRe.test(nAll) || sentRe.test(nAll)) return true;
  if (genericTransferRe.test(nAll) && outgoingFieldsRe.test(nAll)) return true;
  return false;
}

function pad2_(n) {
  return (n < 10 ? '0' : '') + String(n);
}

function normalizeReceivedAt_(val) {
  if (!val) return new Date().toISOString();
  if (val instanceof Date && !isNaN(val.getTime())) {
    return val.toISOString();
  }
  var s = String(val).trim();
  if (!s) return new Date().toISOString();

  var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/);
  if (m) {
    var y = Number(m[1]);
    var mo = Number(m[2]);
    var d = Number(m[3]);
    var hh = m[4] !== undefined ? Number(m[4]) : 0;
    var mm = m[5] !== undefined ? Number(m[5]) : 0;
    var ss = m[6] !== undefined ? Number(m[6]) : 0;
    var tz = m[7] || 'Z';
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && hh <= 23 && mm <= 59 && ss <= 59) {
      var normalized =
        String(y) + '-' + pad2_(mo) + '-' + pad2_(d) + 'T' + pad2_(hh) + ':' + pad2_(mm) + ':' + pad2_(ss) + tz;
      var parsedIso = new Date(normalized);
      if (!isNaN(parsedIso.getTime())) {
        return parsedIso.toISOString();
      }
    }
  }

  var dt = new Date(s);
  if (!isNaN(dt.getTime())) {
    return dt.toISOString();
  }
  return new Date().toISOString();
}

function sanitizeJsonStringLiterals_(raw) {
  var out = '';
  var inString = false;
  var stringIsValue = false;
  var lastStruct = '';
  var len = raw.length;

  for (var i = 0; i < len; i++) {
    var ch = raw.charAt(i);
    if (inString) {
      if (ch === '\\') {
        var next = i + 1 < len ? raw.charAt(i + 1) : '';
        if (next && '"\\/bfnrt'.indexOf(next) !== -1) {
          out += '\\' + next;
          i++;
        } else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(raw.slice(i + 2, i + 6))) {
          out += raw.slice(i, i + 6);
          i += 5;
        } else {
          out += '\\\\';
        }
      } else if (ch === '"') {
        var j = i + 1;
        while (j < len && /\s/.test(raw.charAt(j))) j++;
        var nextNonWs = j < len ? raw.charAt(j) : '';
        var closesString = false;
        if (nextNonWs === '') {
          closesString = true;
        } else if (!stringIsValue && (nextNonWs === ':' || nextNonWs === ',' || nextNonWs === ']')) {
          closesString = true;
        } else if (stringIsValue && (nextNonWs === '}' || nextNonWs === ']')) {
          closesString = true;
        } else if (stringIsValue && nextNonWs === ',') {
          if (/^\s*"[^"\r\n\\]{1,40}"\s*:/.test(raw.slice(j + 1))) {
            closesString = true;
          }
        }
        if (closesString) {
          out += '"';
          inString = false;
        } else {
          out += '\\"';
        }
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else if (ch.charCodeAt(0) < 32) {
        out += ' ';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') {
        inString = true;
        stringIsValue = lastStruct === ':';
      } else if (!/\s/.test(ch)) {
        lastStruct = ch;
      }
      out += ch;
    }
  }
  return out;
}

/**
 * Parsea el cuerpo de una petición POST tolerando saltos de línea o caracteres de control
 * literales dentro de cadenas JSON (típicos de notificaciones multilínea de MacroDroid),
 * con fallback a `e.parameter` si llega form-encoded.
 */
function parsePostBody_(e) {
  var raw = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  if (raw) {
    try {
      var parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch (err1) {
      try {
        var sanitized = sanitizeJsonStringLiterals_(raw);
        var parsedSanitized = JSON.parse(sanitized);
        if (parsedSanitized && typeof parsedSanitized === 'object') return parsedSanitized;
      } catch (err2) {
        // continúa al fallback e.parameter
      }
    }
  }

  if (e && e.parameter && Object.keys(e.parameter).length > 0) {
    return e.parameter;
  }

  if (!raw) return {};
  return null;
}

function stripHtmlTags_(html) {
  var namedEntities = {
    nbsp: ' ',
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    aacute: 'á',
    eacute: 'é',
    iacute: 'í',
    oacute: 'ó',
    uacute: 'ú',
    ntilde: 'ñ',
    uuml: 'ü',
    Aacute: 'Á',
    Eacute: 'É',
    Iacute: 'Í',
    Oacute: 'Ó',
    Uacute: 'Ú',
    Ntilde: 'Ñ',
    Uuml: 'Ü',
  };

  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x([0-9a-fA-F]+);|&#(\d+);|&([a-zA-Z]+);/g, function (match, hex, dec, name) {
      if (hex) {
        var cpHex = parseInt(hex, 16);
        return isFinite(cpHex) && cpHex > 0 && cpHex <= 0xffff ? String.fromCharCode(cpHex) : ' ';
      }
      if (dec) {
        var cpDec = parseInt(dec, 10);
        return isFinite(cpDec) && cpDec > 0 && cpDec <= 0xffff ? String.fromCharCode(cpDec) : ' ';
      }
      if (name && Object.prototype.hasOwnProperty.call(namedEntities, name)) {
        return namedEntities[name];
      }
      return match;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function getOrCreateSheet_() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = props.getProperty('SPREADSHEET_ID');
  var ss = null;

  if (sheetId) {
    try {
      ss = SpreadsheetApp.openById(sheetId);
    } catch (err) {
      ss = null;
    }
  }

  if (!ss) {
    var name = getConfig_('SPREADSHEET_NAME');
    var files = DriveApp.getFilesByName(name);
    if (files.hasNext()) {
      ss = SpreadsheetApp.openById(files.next().getId());
    } else {
      ss = SpreadsheetApp.create(name);
    }
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }

  var tabName = getConfig_('SHEET_TAB_NAME');
  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    sheet = ss.insertSheet(tabName);
    sheet.appendRow([
      'id',
      'receivedAt',
      'source',
      'sourceApp',
      'rawText',
      'synced',
      'dedupKey',
    ]);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function getOrCreateLabel_(name) {
  return GmailApp.getUserLabelByName(name) || GmailApp.createLabel(name);
}

function loadExistingDedupKeys_(sheet) {
  var map = {};
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return map;
  var values = sheet.getRange(2, 7, lastRow - 1, 1).getValues();
  for (var i = 0; i < values.length; i++) {
    var key = String(values[i][0] || '');
    if (key) map[key] = true;
  }
  return map;
}

function appendCaptureRow_(item, sheetOpt, existingKeysOpt) {
  var sheet = sheetOpt || getOrCreateSheet_();
  var dedupKey = String(item.dedupKey || '');

  if (dedupKey) {
    if (existingKeysOpt) {
      if (existingKeysOpt[dedupKey]) {
        return { inserted: false, duplicate: true };
      }
    } else {
      var lastRow = sheet.getLastRow();
      if (lastRow > 1) {
        var existingKeys = sheet.getRange(2, 7, lastRow - 1, 1).getValues();
        for (var i = 0; i < existingKeys.length; i++) {
          if (String(existingKeys[i][0]) === dedupKey) {
            return { inserted: false, duplicate: true };
          }
        }
      }
    }
  }

  var id = item.id || 'cap_' + new Date().getTime() + '_' + Math.floor(Math.random() * 10000);
  var receivedAt = normalizeReceivedAt_(item.receivedAt);
  var source = item.source || 'android';
  var sourceApp = item.sourceApp || '';
  var rawText = String(item.rawText || '').slice(0, 4000);

  sheet.appendRow([id, receivedAt, source, sourceApp, rawText, false, dedupKey]);
  if (existingKeysOpt && dedupKey) {
    existingKeysOpt[dedupKey] = true;
  }
  return { inserted: true, id: id };
}

/**
 * Escanea Gmail en busca exclusivamente de correos de aviso/comprobante de transferencia bancaria
 * y los encola en KuboInbox con deduplicación O(1) por mensaje (`'gmail:' + msgId`).
 * Configurar un activador (Trigger) por tiempo cada 10 o 15 minutos.
 */
function scanGmailBankAlerts() {
  var query = getConfig_('GMAIL_TRANSFER_QUERY');
  var labelName = getConfig_('GMAIL_LABEL');
  var maxThreads = Number(getConfig_('MAX_THREADS_PER_RUN')) || 30;
  var label = getOrCreateLabel_(labelName);
  var sheet = getOrCreateSheet_();
  var existingKeys = loadExistingDedupKeys_(sheet);
  var threads = GmailApp.search(query, 0, maxThreads);
  var added = 0;
  var skipped = 0;

  for (var i = 0; i < threads.length; i++) {
    var thread = threads[i];
    var messages = thread.getMessages();
    var threadCaptured = false;

    for (var j = 0; j < messages.length; j++) {
      var msg = messages[j];
      var msgId = msg.getId();
      var dedupKey = 'gmail:' + msgId;
      if (existingKeys[dedupKey]) continue;

      var subject = msg.getSubject() || '';
      var from = msg.getFrom() || '';
      var plain = (msg.getPlainBody() || '').replace(/\s+/g, ' ').trim();
      if (plain.length < 40) {
        var htmlText = stripHtmlTags_(msg.getBody() || '');
        if (htmlText.length > plain.length) {
          plain = htmlText;
        }
      }
      var snippet = plain.slice(0, 1500);

      if (!isBankTransferEmail_(from, subject, snippet)) {
        skipped++;
        continue;
      }

      var rawText = (subject ? subject + ' — ' : '') + snippet;
      var result = appendCaptureRow_(
        {
          id: 'mail_' + msgId,
          receivedAt: msg.getDate().toISOString(),
          source: 'email',
          sourceApp: from.slice(0, 120),
          rawText: rawText,
          dedupKey: dedupKey,
        },
        sheet,
        existingKeys
      );

      if (result.inserted) {
        added++;
        threadCaptured = true;
      }
    }

    if (threadCaptured) {
      thread.addLabel(label);
    }
  }

  Logger.log(
    'scanGmailBankAlerts completado. Nuevas transferencias: ' + added + ', omitidos por filtro: ' + skipped
  );
  return { ok: true, added: added, skipped: skipped, threadsScanned: threads.length };
}

function getPendingRows_() {
  var sheet = getOrCreateSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];

  var values = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
  var items = [];

  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var isSynced = row[5] === true || String(row[5]).toLowerCase() === 'true';
    if (isSynced) continue;

    items.push({
      id: String(row[0]),
      receivedAt: row[1] instanceof Date ? row[1].toISOString() : String(row[1]),
      source: String(row[2] || 'android'),
      sourceApp: String(row[3] || ''),
      rawText: String(row[4] || ''),
    });
  }

  return items;
}

function markRowsSynced_(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return 0;
  var sheet = getOrCreateSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return 0;

  var idSet = {};
  for (var k = 0; k < ids.length; k++) {
    idSet[String(ids[k])] = true;
  }

  var idRange = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  var updated = 0;

  for (var i = 0; i < idRange.length; i++) {
    var rowId = String(idRange[i][0]);
    if (idSet[rowId]) {
      sheet.getRange(i + 2, 6).setValue(true);
      updated++;
    }
  }
  return updated;
}

function saveEncryptedBackup_(payload) {
  var fileName = getConfig_('BACKUP_FILE_NAME');
  var files = DriveApp.getFilesByName(fileName);
  if (files.hasNext()) {
    var file = files.next();
    file.setContent(String(payload));
    return { updated: true, fileId: file.getId(), updatedAt: new Date().toISOString() };
  }
  var created = DriveApp.createFile(fileName, String(payload), MimeType.PLAIN_TEXT);
  return { created: true, fileId: created.getId(), updatedAt: new Date().toISOString() };
}

function readEncryptedBackup_() {
  var fileName = getConfig_('BACKUP_FILE_NAME');
  var files = DriveApp.getFilesByName(fileName);
  if (!files.hasNext()) {
    return null;
  }
  return files.next().getBlob().getDataAsString('UTF-8');
}

/**
 * Maneja peticiones GET desde Kubo PWA:
 *  - ?action=ping&token=...
 *  - ?action=inbox&token=...
 *  - ?action=download_backup&token=...
 */
function doGet(e) {
  var params = (e && e.parameter) || {};
  if (!isValidToken_(params.token)) {
    return jsonResponse_({ ok: false, error: 'Token inválido o no configurado.' });
  }

  var action = String(params.action || 'ping');

  if (action === 'ping') {
    return jsonResponse_({ ok: true, service: 'Kubo Inbox Bridge', timestamp: new Date().toISOString() });
  }

  if (action === 'inbox') {
    return jsonResponse_({ ok: true, items: getPendingRows_() });
  }

  if (action === 'download_backup') {
    var content = readEncryptedBackup_();
    if (!content) {
      return jsonResponse_({ ok: false, error: 'No existe un backup guardado en Google Drive.' });
    }
    return ContentService.createTextOutput(content).setMimeType(
      ContentService.MimeType.TEXT
    );
  }

  return jsonResponse_({ ok: false, error: 'Acción GET no soportada: ' + action });
}

/**
 * Maneja peticiones POST desde MacroDroid/Tasker o Kubo PWA:
 *  - action: 'push_notification' { token, sourceApp, rawText, receivedAt? } (solo Google Wallet)
 *  - action: 'mark_synced'       { token, ids: [...] }
 *  - action: 'upload_backup'     { token, payload: "<json cifrado AES-256-GCM>" }
 */
function doPost(e) {
  var body = parsePostBody_(e);
  if (!body) {
    return jsonResponse_({ ok: false, error: 'JSON inválido en el cuerpo del POST.' });
  }

  if (!isValidToken_(body.token)) {
    return jsonResponse_({ ok: false, error: 'Token inválido o no configurado.' });
  }

  var action = String(body.action || '');

  if (action === 'push_notification') {
    var appName = String(body.sourceApp || body.app || '').trim();
    if (!isGoogleWalletApp_(appName)) {
      return jsonResponse_({ ok: true, ignored: true, reason: 'source_not_allowed' });
    }
    var text = String(body.rawText || body.text || '').trim();
    if (!text) {
      return jsonResponse_({ ok: false, error: 'rawText vacío.' });
    }
    var receivedAt = normalizeReceivedAt_(body.receivedAt);
    var dedupKey = 'android:' + appName + ':' + receivedAt.slice(0, 16) + ':' + text.slice(0, 60);
    var res = appendCaptureRow_({
      source: 'android',
      sourceApp: appName,
      rawText: text,
      receivedAt: receivedAt,
      dedupKey: dedupKey,
    });
    return jsonResponse_({ ok: true, result: res });
  }

  if (action === 'mark_synced') {
    var count = markRowsSynced_(body.ids || []);
    return jsonResponse_({ ok: true, marked: count });
  }

  if (action === 'upload_backup') {
    if (!body.payload) {
      return jsonResponse_({ ok: false, error: 'Falta payload cifrado.' });
    }
    var saved = saveEncryptedBackup_(body.payload);
    return jsonResponse_({ ok: true, backup: saved });
  }

  return jsonResponse_({ ok: false, error: 'Acción POST no soportada: ' + action });
}
