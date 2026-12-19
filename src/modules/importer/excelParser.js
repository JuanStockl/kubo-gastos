/**
 * Lector offline de archivos .xlsx puro en el navegador (cero librerías externas).
 * Usa DataView + DecompressionStream('deflate-raw') (soporta también método 0 sin comprimir)
 * + DOMParser para leer sharedStrings, workbook, styles y hojas XML.
 */

import { excelSerialToISO } from './csvParser.js';

const BUILTIN_DATE_NUMFMT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

/**
 * Descomprime un stream deflate-raw usando Web Streams API.
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array>}
 */
async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Tu navegador no soporta DecompressionStream para leer archivos .xlsx comprimidos.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();

  const reader = ds.readable.getReader();
  const chunks = [];
  let totalLength = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    totalLength += value.byteLength;
  }

  const out = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Desempaqueta entradas de un archivo ZIP (soporta Stored=0 y Deflate=8).
 * @param {ArrayBuffer} arrayBuffer
 * @returns {Promise<Map<string, Uint8Array>>}
 */
async function unzipEntries(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  const files = new Map();

  // Buscar End of Central Directory (0x06054b50) desde el final
  let eocdOffset = -1;
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error('El archivo no es un ZIP/.xlsx válido.');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > bytes.length || view.getUint32(ptr, true) !== 0x02014b50) {
      break;
    }

    const method = view.getUint16(ptr + 10, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const fileNameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    const fileName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + fileNameLen));
    ptr += 46 + fileNameLen + extraLen + commentLen;

    if (fileName.endsWith('/')) continue;
    if (localHeaderOffset + 30 > bytes.length) continue;
    if (view.getUint32(localHeaderOffset, true) !== 0x04034b50) continue;

    const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const rawData = bytes.subarray(dataStart, dataStart + compressedSize);

    let content;
    if (method === 0) {
      content = rawData;
    } else if (method === 8) {
      content = await inflateRaw(rawData);
    } else {
      continue;
    }

    files.set(fileName.replace(/\\/g, '/'), content);
  }

  return files;
}

/**
 * Parsea un documento XML desde bytes UTF-8.
 * @param {Uint8Array} data
 * @returns {Document}
 */
function parseXml(data) {
  const xmlText = new TextDecoder('utf-8').decode(data);
  const parser = new DOMParser();
  return parser.parseFromString(xmlText, 'application/xml');
}

/**
 * Normaliza un nombre de etiqueta sin prefijo de namespace.
 * @param {Element} node
 * @param {string} localName
 * @returns {Element[]}
 */
function getElements(node, localName) {
  const all = node.getElementsByTagName('*');
  const out = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) {
      out.push(all[i]);
    }
  }
  return out;
}

/**
 * Convierte una referencia de columna Excel ('A', 'B', 'AA') a índice base 0.
 * @param {string} cellRef
 * @returns {number}
 */
function colRefToIndex(cellRef) {
  const letters = String(cellRef || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!letters) return 0;
  let index = 0;
  for (let i = 0; i < letters.length; i++) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

/**
 * Lee xl/sharedStrings.xml.
 * @param {Map<string, Uint8Array>} entries
 * @returns {string[]}
 */
function readSharedStrings(entries) {
  const data = entries.get('xl/sharedStrings.xml');
  if (!data) return [];
  const doc = parseXml(data);
  const siNodes = getElements(doc, 'si');
  return siNodes.map((si) => {
    const tNodes = getElements(si, 't');
    return tNodes.map((t) => t.textContent ?? '').join('');
  });
}

/**
 * Detecta qué índices cellXfs corresponden a estilos de fecha.
 * @param {Map<string, Uint8Array>} entries
 * @returns {Set<number>}
 */
function readDateStyleIndices(entries) {
  const dateStyleSet = new Set();
  const data = entries.get('xl/styles.xml');
  if (!data) return dateStyleSet;

  const doc = parseXml(data);
  const customDateFmtIds = new Set();
  const numFmts = getElements(doc, 'numFmt');
  for (const nf of numFmts) {
    const id = Number(nf.getAttribute('numFmtId'));
    const code = String(nf.getAttribute('formatCode') || '').toLowerCase();
    // Ignorar texto literal entre comillas y colores entre corchetes
    const stripped = code.replace(/"[^"]*"/g, '').replace(/\[[^\]]*\]/g, '');
    if (/[dy]/.test(stripped) && !/^[@0#.,\s%e+-]+$/.test(stripped)) {
      customDateFmtIds.add(id);
    }
  }

  const cellXfsNode = getElements(doc, 'cellXfs')[0];
  if (!cellXfsNode) return dateStyleSet;
  const xfs = Array.from(cellXfsNode.children).filter((el) => el.localName === 'xf');
  xfs.forEach((xf, idx) => {
    const numFmtId = Number(xf.getAttribute('numFmtId'));
    if (BUILTIN_DATE_NUMFMT_IDS.has(numFmtId) || customDateFmtIds.has(numFmtId)) {
      dateStyleSet.add(idx);
    }
  });

  return dateStyleSet;
}

/**
 * Lee metadatos de hojas desde xl/workbook.xml y xl/_rels/workbook.xml.rels.
 * @param {Map<string, Uint8Array>} entries
 * @returns {Array<{ name: string, path: string }>}
 */
function readSheetList(entries) {
  const wbData = entries.get('xl/workbook.xml');
  if (!wbData) {
    // Fallback buscando directamente sheet1.xml
    const fallback = Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    return fallback.map((path, idx) => ({ name: `Hoja ${idx + 1}`, path }));
  }

  const relsMap = new Map();
  const relsData = entries.get('xl/_rels/workbook.xml.rels');
  if (relsData) {
    const relsDoc = parseXml(relsData);
    for (const rel of getElements(relsDoc, 'Relationship')) {
      const id = rel.getAttribute('Id');
      const target = rel.getAttribute('Target') || '';
      if (id && target) {
        const cleanTarget = target.startsWith('/')
          ? target.slice(1)
          : target.startsWith('xl/')
            ? target
            : `xl/${target}`;
        relsMap.set(id, cleanTarget);
      }
    }
  }

  const wbDoc = parseXml(wbData);
  const sheetNodes = getElements(wbDoc, 'sheet');
  const sheets = [];

  sheetNodes.forEach((sh, idx) => {
    const name = sh.getAttribute('name') || `Hoja ${idx + 1}`;
    const rId = sh.getAttribute('r:id') || sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
    const path = (rId && relsMap.get(rId)) || `xl/worksheets/sheet${idx + 1}.xml`;
    if (entries.has(path)) {
      sheets.push({ name, path });
    }
  });

  if (sheets.length === 0) {
    const fallback = Array.from(entries.keys())
      .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k))
      .sort();
    return fallback.map((path, idx) => ({ name: `Hoja ${idx + 1}`, path }));
  }

  return sheets;
}

/**
 * Parsea el XML de una hoja individual en headers + rows + rawRows.
 * @param {Uint8Array} xmlBytes
 * @param {string[]} sharedStrings
 * @param {Set<number>} dateStyles
 * @returns {{ headers: string[], rows: Array<Record<string, string>>, rawRows: string[][] }}
 */
function parseWorksheet(xmlBytes, sharedStrings, dateStyles) {
  const doc = parseXml(xmlBytes);
  const rowNodes = getElements(doc, 'row');
  const matrix = [];
  let maxCols = 0;

  for (const rowNode of rowNodes) {
    const cells = Array.from(rowNode.children).filter((el) => el.localName === 'c');
    const rowArr = [];
    let autoCol = 0;

    for (const cell of cells) {
      const ref = cell.getAttribute('r');
      const colIdx = ref ? colRefToIndex(ref) : autoCol;
      autoCol = colIdx + 1;

      const type = cell.getAttribute('t') || '';
      const styleIdx = cell.hasAttribute('s') ? Number(cell.getAttribute('s')) : -1;
      let val = '';

      if (type === 'inlineStr') {
        const tNodes = getElements(cell, 't');
        val = tNodes.map((t) => t.textContent ?? '').join('');
      } else {
        const vNode = Array.from(cell.children).find((el) => el.localName === 'v');
        const rawVal = vNode ? (vNode.textContent ?? '') : '';

        if (type === 's') {
          const sIdx = Number(rawVal);
          val = sharedStrings[sIdx] ?? '';
        } else if (type === 'b') {
          val = rawVal === '1' ? 'true' : 'false';
        } else if (type === 'str' || type === 'e') {
          val = rawVal;
        } else if (rawVal !== '') {
          if (dateStyles.has(styleIdx)) {
            const serial = Number(rawVal);
            val = excelSerialToISO(serial) || rawVal;
          } else {
            val = rawVal;
          }
        }
      }

      rowArr[colIdx] = String(val ?? '').trim();
      if (colIdx + 1 > maxCols) maxCols = colIdx + 1;
    }

    if (rowArr.some((v) => v !== undefined && v !== '')) {
      matrix.push(rowArr);
    }
  }

  if (matrix.length === 0) {
    return { headers: [], rows: [], rawRows: [] };
  }

  const normalized = matrix.map((r) =>
    Array.from({ length: maxCols }, (_, idx) => String(r[idx] ?? '').trim())
  );

  // Deduplicar encabezados
  const seen = new Map();
  const headers = normalized[0].map((h, idx) => {
    const base = h || `Columna ${idx + 1}`;
    const count = seen.get(base) || 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base} (${count + 1})`;
  });

  const rawRows = normalized.slice(1);
  const rows = rawRows.map((cells) => {
    const obj = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = cells[i] ?? '';
    }
    return obj;
  });

  return { headers, rows, rawRows };
}

/**
 * Parsea un ArrayBuffer de archivo .xlsx de manera 100% offline.
 * @param {ArrayBuffer} arrayBuffer
 * @returns {Promise<{ headers: string[], rows: Array<Record<string, string>>, sheetNames: string[], sheets: Record<string, { headers: string[], rows: Array<Record<string, string>>, rawRows: string[][] }> }>}
 */
export async function parseXLSX(arrayBuffer) {
  const entries = await unzipEntries(arrayBuffer);
  const sharedStrings = readSharedStrings(entries);
  const dateStyles = readDateStyleIndices(entries);
  const sheetList = readSheetList(entries);

  if (sheetList.length === 0) {
    throw new Error('No se encontraron hojas dentro del archivo .xlsx.');
  }

  const sheets = {};
  const sheetNames = [];

  for (const sheet of sheetList) {
    const xmlBytes = entries.get(sheet.path);
    if (!xmlBytes) continue;
    sheets[sheet.name] = parseWorksheet(xmlBytes, sharedStrings, dateStyles);
    sheetNames.push(sheet.name);
  }

  const firstSheetName =
    sheetNames.find((name) => sheets[name].rows.length > 0) || sheetNames[0];
  const firstSheet = firstSheetName ? sheets[firstSheetName] : { headers: [], rows: [] };

  return {
    headers: firstSheet.headers,
    rows: firstSheet.rows,
    sheetNames,
    sheets,
  };
}
