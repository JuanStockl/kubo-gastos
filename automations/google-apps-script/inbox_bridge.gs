/**
 * Kubo Inbox Bridge — Google Apps Script ($0, sin servidores externos)
 *
 * Funciones principales:
 *  1. scanGmailBankAlerts(): escanea correos no leídos de bancos/billeteras y los guarda
 *     en una hoja privada "KuboInbox" (marcándolos con la etiqueta "Kubo/Procesado").
 *  2. doPost(e): recibe notificaciones de Android (MacroDroid/Tasker), marca filas
 *     como sincronizadas o sube backups cifrados AES-256-GCM a Google Drive.
 *  3. doGet(e): devuelve las capturas pendientes a Kubo PWA, descarga el backup cifrado
 *     o responde un ping de verificación.
 *
 * Antes de desplegar, configurá las propiedades del script o editá PROPERTIES abajo.
 */

var PROPERTIES = {
  SECRET_TOKEN: 'CAMBIA_ESTE_TOKEN_SECRETO_LARGO',
  GMAIL_QUERY:
    'is:unread -label:"Kubo/Procesado" (compra OR consumo OR transferencia OR "tarjeta" OR "mercado pago" OR galicia OR santander OR bbva OR brubank OR uala OR "naranja x" OR macro OR icbc)',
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

function appendCaptureRow_(item) {
  var sheet = getOrCreateSheet_();
  var dedupKey = String(item.dedupKey || '');

  if (dedupKey) {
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

  var id = item.id || 'cap_' + new Date().getTime() + '_' + Math.floor(Math.random() * 10000);
  var receivedAt = item.receivedAt || new Date().toISOString();
  var source = item.source || 'android';
  var sourceApp = item.sourceApp || '';
  var rawText = String(item.rawText || '').slice(0, 4000);

  sheet.appendRow([id, receivedAt, source, sourceApp, rawText, false, dedupKey]);
  return { inserted: true, id: id };
}

/**
 * Escanea Gmail en busca de alertas bancarias/compras no leídas y las encola en KuboInbox.
 * Configurar un activador (Trigger) por tiempo cada 10 o 15 minutos.
 */
function scanGmailBankAlerts() {
  var query = getConfig_('GMAIL_QUERY');
  var labelName = getConfig_('GMAIL_LABEL');
  var maxThreads = Number(getConfig_('MAX_THREADS_PER_RUN')) || 30;
  var label = getOrCreateLabel_(labelName);
  var threads = GmailApp.search(query, 0, maxThreads);
  var added = 0;

  for (var i = 0; i < threads.length; i++) {
    var thread = threads[i];
    var messages = thread.getMessages();

    for (var j = 0; j < messages.length; j++) {
      var msg = messages[j];
      var msgId = msg.getId();
      var subject = msg.getSubject() || '';
      var from = msg.getFrom() || '';
      var plain = (msg.getPlainBody() || '').replace(/\s+/g, ' ').trim();
      var snippet = plain.slice(0, 600);
      var rawText = (subject ? subject + ' — ' : '') + snippet;

      var result = appendCaptureRow_({
        id: 'mail_' + msgId,
        receivedAt: msg.getDate().toISOString(),
        source: 'email',
        sourceApp: from.slice(0, 120),
        rawText: rawText,
        dedupKey: 'gmail:' + msgId,
      });

      if (result.inserted) added++;
    }

    thread.addLabel(label);
  }

  Logger.log('scanGmailBankAlerts completado. Nuevas capturas: ' + added);
  return { ok: true, added: added, threadsScanned: threads.length };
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
 *  - action: 'push_notification' { token, sourceApp, rawText, receivedAt? }
 *  - action: 'mark_synced'       { token, ids: [...] }
 *  - action: 'upload_backup'     { token, payload: "<json cifrado AES-256-GCM>" }
 */
function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return jsonResponse_({ ok: false, error: 'JSON inválido en el cuerpo del POST.' });
  }

  if (!isValidToken_(body.token)) {
    return jsonResponse_({ ok: false, error: 'Token inválido o no configurado.' });
  }

  var action = String(body.action || '');

  if (action === 'push_notification') {
    var text = String(body.rawText || body.text || '').trim();
    if (!text) {
      return jsonResponse_({ ok: false, error: 'rawText vacío.' });
    }
    var appName = String(body.sourceApp || body.app || 'Android');
    var receivedAt = body.receivedAt || new Date().toISOString();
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
