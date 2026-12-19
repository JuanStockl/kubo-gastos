/**
 * Parser CSV RFC-4180 puro (sin DOM, sin librerías externas) para Kubo.
 * Soporta BOM UTF-8, CRLF/LF, comillas escapadas (""), autodetección de delimitador
 * (;, ,, \t), normalización de fechas y montos LATAM/US.
 */

const MONTHS_MAP = {
  ene: 1, enero: 1, jan: 1, january: 1,
  feb: 2, febrero: 2, february: 2,
  mar: 3, marzo: 3, march: 3,
  abr: 4, abril: 4, apr: 4, april: 4,
  may: 5, mayo: 5,
  jun: 6, junio: 6, june: 6,
  jul: 7, julio: 7, july: 7,
  ago: 8, agosto: 8, aug: 8, august: 8,
  sep: 9, sept: 9, set: 9, septiembre: 9, setiembre: 9, september: 9,
  oct: 10, octubre: 10, october: 10,
  nov: 11, noviembre: 11, november: 11,
  dic: 12, diciembre: 12, dec: 12, december: 12,
};

/**
 * Quita el BOM UTF-8 si existe.
 * @param {string} text
 * @returns {string}
 */
function stripBOM(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : String(text ?? '');
}

/**
 * Cuenta ocurrencias de un delimitador fuera de comillas en una línea.
 * @param {string} line
 * @param {string} delim
 * @returns {number}
 */
function countDelimiterOutsideQuotes(line, delim) {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delim) {
      count++;
    }
  }
  return count;
}

/**
 * Detecta el delimitador más probable (';', ',', '\t').
 * @param {string} text
 * @returns {string}
 */
export function detectDelimiter(text) {
  const clean = stripBOM(text);
  const sampleLines = clean
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 12);

  if (sampleLines.length === 0) return ',';

  const candidates = [';', ',', '\t'];
  let bestDelim = ',';
  let bestScore = -1;

  for (const delim of candidates) {
    const counts = sampleLines.map((line) => countDelimiterOutsideQuotes(line, delim));
    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;

    const total = nonZero.reduce((sum, c) => sum + c, 0);
    const first = counts[0];
    const consistentLines = counts.filter((c) => c === first && c > 0).length;
    const score = total + consistentLines * 3 + (first > 0 ? 1 : 0);

    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }

  return bestDelim;
}

/**
 * Parsea un texto CSV RFC-4180 en filas y encabezados.
 * @param {string} text
 * @param {{ delimiter?: string }} [options]
 * @returns {{ delimiter: string, headers: string[], rows: Array<Record<string, string>>, rawRows: string[][] }}
 */
export function parseCSV(text, options = {}) {
  const clean = stripBOM(text);
  if (!clean.trim()) {
    return { delimiter: options.delimiter || ',', headers: [], rows: [], rawRows: [] };
  }

  const delimiter = options.delimiter || detectDelimiter(clean);
  const allRows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) {
        allRows.push(row);
      }
      row = [];
      if (next === '\n') i++;
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      if (row.some((c) => c.trim() !== '')) {
        allRows.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  row.push(field);
  if (row.some((c) => c.trim() !== '')) {
    allRows.push(row);
  }

  if (allRows.length === 0) {
    return { delimiter, headers: [], rows: [], rawRows: [] };
  }

  const headers = allRows[0].map((h, idx) => {
    const trimmed = String(h ?? '').trim();
    return trimmed || `Columna ${idx + 1}`;
  });

  // Deduplicar encabezados si se repiten
  const seen = new Map();
  const uniqueHeaders = headers.map((h) => {
    const count = seen.get(h) || 0;
    seen.set(h, count + 1);
    return count === 0 ? h : `${h} (${count + 1})`;
  });

  const dataRawRows = allRows.slice(1).map((r) => {
    const padded = uniqueHeaders.map((_, idx) => String(r[idx] ?? '').trim());
    return padded;
  });

  const rows = dataRawRows.map((cells) => {
    const obj = {};
    for (let i = 0; i < uniqueHeaders.length; i++) {
      obj[uniqueHeaders[i]] = cells[i];
    }
    return obj;
  });

  return { delimiter, headers: uniqueHeaders, rows, rawRows: dataRawRows };
}

/**
 * Valida y formatea una fecha calendario YYYY-MM-DD.
 * @param {number} year
 * @param {number} month
 * @param {number} day
 * @returns {string|null}
 */
function buildValidISODate(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() + 1 !== month ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Normaliza un año de 2 dígitos a 4 dígitos.
 * @param {number} y
 * @returns {number}
 */
function expandYear(y) {
  if (y >= 100) return y;
  return y < 70 ? 2000 + y : 1900 + y;
}

/**
 * Convierte un serial de fecha de Excel (época 1900) a YYYY-MM-DD.
 * @param {number} serial
 * @returns {string|null}
 */
export function excelSerialToISO(serial) {
  if (!Number.isFinite(serial) || serial < 1 || serial > 100000) return null;
  const epochMs = Date.UTC(1899, 11, 30);
  const wholeDays = Math.floor(serial);
  const dt = new Date(epochMs + wholeDays * 86400000);
  return buildValidISODate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

/**
 * Normaliza formatos de fecha comunes (DD/MM/YYYY, DD-MM-YY, YYYY-MM-DD, DD-MMM-YYYY)
 * a formato ISO 'YYYY-MM-DD'.
 * @param {unknown} raw
 * @returns {string|null}
 */
export function normalizeDate(raw) {
  if (raw == null) return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return buildValidISODate(raw.getFullYear(), raw.getMonth() + 1, raw.getDate());
  }
  if (typeof raw === 'number') {
    return excelSerialToISO(raw);
  }

  const s = String(raw).trim();
  if (!s) return null;

  // Serial Excel en texto (5 dígitos)
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    const serial = Number(s);
    if (serial > 20000 && serial < 80000) {
      return excelSerialToISO(serial);
    }
  }

  // ISO: YYYY-MM-DD o YYYY/MM/DD (opcional hora)
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (m) {
    return buildValidISODate(Number(m[1]), Number(m[2]), Number(m[3]));
  }

  // DD/MM/YYYY o DD-MM-YY o DD.MM.YYYY
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?:\s+.*)?$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = expandYear(Number(m[3]));
    // Si el segundo número > 12, es formato MM/DD/YYYY
    if (b > 12 && a <= 12) {
      return buildValidISODate(y, a, b);
    }
    return buildValidISODate(y, b, a);
  }

  // DD-MMM-YYYY / DD MMM YYYY / DD/MMM/YY (español o inglés)
  m = s.match(/^(\d{1,2})[\s\-/.]+([a-zA-ZáéíóúÁÉÍÓÚñÑ.]+)[\s\-/.]+(\d{2,4})$/);
  if (m) {
    const day = Number(m[1]);
    const monthKey = m[2]
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\./g, '');
    const month = MONTHS_MAP[monthKey];
    const year = expandYear(Number(m[3]));
    if (month) {
      return buildValidISODate(year, month, day);
    }
  }

  return null;
}

/**
 * Parsea un monto en formato LATAM (1.234,56 / -$5.000,00) o US (1,234.56 / (100.50))
 * y devuelve centavos enteros con signo.
 * @param {unknown} raw
 * @returns {number|null}
 */
export function parseAmount(raw) {
  if (raw == null) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return Math.round(raw * 100);
  }

  const original = String(raw).trim();
  if (!original) return null;

  let negative = false;
  if (/\(.*\)/.test(original)) {
    negative = true;
  }

  let s = original
    .replace(/\u00a0/g, ' ')
    .replace(/[a-zA-Z]{2,4}\$?/g, (tok) => {
      const upper = tok.toUpperCase();
      if (upper === 'CR' || upper === 'DB' || upper === 'DR') {
        if (upper === 'DB' || upper === 'DR') negative = true;
      }
      return '';
    })
    .replace(/[$€£¥₡₲Bs]/gi, '')
    .replace(/[()]/g, '')
    .trim();

  // Detectar signo menos al inicio o al final (incl. Unicode minus)
  s = s.replace(/[\u2212\u2013]/g, '-');
  if (s.startsWith('-')) {
    negative = true;
    s = s.slice(1).trim();
  } else if (s.endsWith('-')) {
    negative = true;
    s = s.slice(0, -1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }

  // Remover espacios internos
  s = s.replace(/\s+/g, '');
  if (!s || !/\d/.test(s)) return null;

  // Quedar solo con dígitos, puntos y comas
  s = s.replace(/[^\d.,]/g, '');
  if (!s) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized = s;

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // LATAM: 1.234,56
      normalized = s.replace(/\./g, '').replace(',', '.');
    } else {
      // US: 1,234.56
      normalized = s.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    const commaCount = (s.match(/,/g) || []).length;
    const digitsAfter = s.length - lastComma - 1;
    if (commaCount === 1 && digitsAfter !== 3) {
      // Decimal con coma: 1234,56 o 12,5
      normalized = s.replace(',', '.');
    } else if (commaCount === 1 && digitsAfter === 3) {
      // Ej: 1,234 (separador de miles US)
      normalized = s.replace(/,/g, '');
    } else {
      // Múltiples comas como separadores de miles: 1,234,567
      normalized = s.replace(/,/g, '');
    }
  } else if (lastDot !== -1) {
    const dotCount = (s.match(/\./g) || []).length;
    const digitsAfter = s.length - lastDot - 1;
    if (dotCount === 1 && digitsAfter === 3 && /^\d{1,3}\.\d{3}$/.test(s)) {
      // Ej: 5.000 o 120.000 (separador de miles típico LATAM)
      normalized = s.replace(/\./g, '');
    } else if (dotCount > 1) {
      // Múltiples puntos: 1.234.567 o 1.234.567.89
      const parts = s.split('.');
      const last = parts[parts.length - 1];
      if (last.length <= 2) {
        normalized = parts.slice(0, -1).join('') + '.' + last;
      } else {
        normalized = parts.join('');
      }
    }
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) return null;
  const cents = Math.round(num * 100);
  return negative ? -cents : cents;
}
