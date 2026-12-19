/**
 * Extractor de transacciones desde texto de resúmenes PDF para Kubo.
 * - `extractTransactionsFromPdfText(text)` es 100% puro JS (cero DOM).
 * - `parsePDF(arrayBuffer)` intenta importar PDF.js desde CDN si hay conexión;
 *   si está offline o falla, cae a un extractor básico de streams PDF en JS puro.
 */

import { normalizeDate, parseAmount } from './csvParser.js';

const CREDIT_HINT_RE = /\b(su\s+pago|pago\s+en\s+pesos|pago\s+recibido|bonif(?:icaci[oó]n)?|devoluci[oó]n|reintegro|acreditaci[oó]n|refund|reversal|credit|cr[eé]dito\s+a\s+favor|transferencia\s+recibida|te\s+transfirieron|recibiste)\b/i;

const SKIP_LINE_RE = /^(total|subtotal|saldo\s+anterior|saldo\s+actual|saldo\s+al\s+cierre|pago\s+m[ií]nimo|fecha\s+de\s+cierre|fecha\s+de\s+vencimiento|l[ií]mite\s+de|p[aá]gina\s+\d+|resumen\s+de\s+cuenta|detalle\s+de\s+consumos)\b/i;

/**
 * Extrae el año más probable del encabezado del resumen para completar fechas DD/MM.
 * @param {string} text
 * @returns {number}
 */
const SPANISH_MONTHS = {
  ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6,
  JUL: 7, AGO: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12,
};

function inferStatementYear(text) {
  const rangeMatch = String(text || '').match(/DESDE\s+\d{1,2}\/[A-Z]{3}\/(20\d{2})/i);
  if (rangeMatch) return Number(rangeMatch[1]);
  const m = String(text || '').match(/\b(20\d{2})\b/);
  return m ? Number(m[1]) : new Date().getFullYear();
}

function inferInitialRunningBalance(text) {
  const m = String(text || '').match(/SALDO\s+ANTERIOR\s+([-+]?\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:,\d{1,2})?)/i);
  if (!m) return null;
  const parsed = parseAmount(m[1]);
  return parsed !== null ? parsed : null;
}

function inferPaymentMethodFromDescription(merchant) {
  const upper = String(merchant || '').toUpperCase();
  if (/DEPOSITO\s+EN\s+EF/.test(upper)) return 'cash';
  if (/(REDCOMPRA|ECOMMERCE|E-COMMERCE)/.test(upper)) return 'debit_card';
  if (/(TEF|TRANSF|REMUNERACI|DEPOSITO|DEVREDMOVILIDAD)/.test(upper)) return 'transfer';
  return undefined;
}

/**
 * Detecta patrón de cuotas en una línea (ej. C.03/12, CUOTA 1/3, 02/06).
 * @param {string} lineWithoutDate
 * @returns {{ installmentNumber: number, installmentTotal: number, matchText: string } | null}
 */
function extractInstallment(lineWithoutDate) {
  const patterns = [
    /\b(?:c\.?\s*|cuota\s*)(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\b/i,
    /\b(\d{2})\/(\d{2})\b/,
  ];

  for (const re of patterns) {
    const m = lineWithoutDate.match(re);
    if (!m) continue;
    const n = Number(m[1]);
    const total = Number(m[2]);
    if (n >= 1 && total >= 2 && total <= 60 && n <= total) {
      return { installmentNumber: n, installmentTotal: total, matchText: m[0] };
    }
  }
  return null;
}

/**
 * Extrae una fecha inicial de la línea y devuelve la fecha ISO + el resto de la línea.
 * @param {string} line
 * @param {number} defaultYear
 * @returns {{ date: string, rest: string } | null}
 */
function extractLeadingDate(line, defaultYear) {
  // YYYY-MM-DD
  let m = line.match(/^(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b[\s|;,-]*(.*)$/);
  if (m) {
    const iso = normalizeDate(m[1]);
    if (iso) return { date: iso, rest: m[2] };
  }

  // DD/MM/YYYY o DD-MM-YY
  m = line.match(/^(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b[\s|;,-]*(.*)$/);
  if (m) {
    const iso = normalizeDate(m[1]);
    if (iso) return { date: iso, rest: m[2] };
  }

  // DD-MMM-YYYY / DD MMM YY
  m = line.match(/^(\d{1,2}[\s\-/.]+[a-zA-ZáéíóúÁÉÍÓÚñÑ.]{3,}[\s\-/.]+\d{2,4})\b[\s|;,-]*(.*)$/);
  if (m) {
    const iso = normalizeDate(m[1]);
    if (iso) return { date: iso, rest: m[2] };
  }

  // DD / MMM (Scotiabank Chile, ej: "02 / NOV", "30 / NOV")
  m = line.match(/^(\d{1,2})\s*\/\s*([a-zA-Z]{3})\b\.?[\s|;,-]*(.*)$/);
  if (m) {
    const mon = SPANISH_MONTHS[m[2].toUpperCase()];
    const day = Number(m[1]);
    if (mon && day >= 1 && day <= 31) {
      const iso = `${defaultYear}-${String(mon).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { date: iso, rest: m[3] };
    }
  }

  // DD/MM sin año
  m = line.match(/^(\d{1,2}\/\d{1,2})\b[\s|;,-]*(.*)$/);
  if (m) {
    const [d, mo] = m[1].split('/');
    const iso = normalizeDate(`${d}/${mo}/${defaultYear}`);
    if (iso) return { date: iso, rest: m[2] };
  }

  return null;
}

/**
 * Extrae transacciones candidatas desde texto plano de un resumen bancario o de tarjeta.
 * @param {string} text
 * @returns {Array<{ date: string, merchant: string, amount: number, kind: 'expense'|'income', installmentNumber?: number, installmentTotal?: number, rawLine: string }>}
 */
export function extractTransactionsFromPdfText(text) {
  if (!text || typeof text !== 'string') return [];

  const defaultYear = inferStatementYear(text);
  let prevBalance = inferInitialRunningBalance(text);
  const rawLines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  // Scotiabank Chile running-balance table line: "<desc> <8-digit docto> <amount> <dailyBalance>"
  const scotiaRowRe = /^(.*?)\s+(\d{8})\s+(\d{1,3}(?:\.\d{3})*|\d+)\s+(-?\d{1,3}(?:\.\d{3})*|-?\d+)\s*$/;

  // Regex para monto al final de línea (ej: -$12.345,67 | 1.234,56- | (100.50) | ARS 4.500,00 | 4500.00 CR)
  const trailingAmountRe =
    /((?:[-+(]\s*)?(?:(?:ARS|USD|US\$|EUR|U\$S|\$|€)\s*)?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?\s*(?:-|\)|CR|DB)?)\s*$/i;

  const items = [];

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (SKIP_LINE_RE.test(line)) continue;

    const dateMatch = extractLeadingDate(line, defaultYear);
    if (!dateMatch) continue;

    // Prioridad 1: fila formato cartola Scotiabank Chile con saldo diario corrido
    const scotiaMatch = dateMatch.rest.match(scotiaRowRe);
    if (scotiaMatch && prevBalance !== null) {
      const merchantRaw = scotiaMatch[1].replace(/\s+/g, ' ').trim();
      const amountCents = parseAmount(scotiaMatch[3]);
      const dailyBalanceCents = parseAmount(scotiaMatch[4]);
      if (merchantRaw && amountCents && amountCents > 0 && dailyBalanceCents !== null) {
        let kind = 'expense';
        if (prevBalance + amountCents === dailyBalanceCents || dailyBalanceCents > prevBalance) {
          kind = 'income';
        } else if (prevBalance - amountCents === dailyBalanceCents || dailyBalanceCents < prevBalance) {
          kind = 'expense';
        } else if (CREDIT_HINT_RE.test(merchantRaw)) {
          kind = 'income';
        }
        prevBalance = dailyBalanceCents;
        const paymentMethod = inferPaymentMethodFromDescription(merchantRaw);
        const entry = {
          date: dateMatch.date,
          merchant: merchantRaw,
          amount: Math.abs(amountCents),
          kind,
          rawLine: line,
        };
        if (paymentMethod) entry.paymentMethod = paymentMethod;
        items.push(entry);
        continue;
      }
    }

    let workLine = dateMatch.rest;
    let rawLine = line;

    // Si solo había fecha y no monto, intentar unir con la línea siguiente
    let amountMatch = workLine.match(trailingAmountRe);
    if (!amountMatch && rawLines[i + 1] && !extractLeadingDate(rawLines[i + 1], defaultYear)) {
      const combined = `${workLine} ${rawLines[i + 1]}`.trim();
      const mNext = combined.match(trailingAmountRe);
      if (mNext) {
        workLine = combined;
        rawLine = `${line} ${rawLines[i + 1]}`;
        amountMatch = mNext;
        i++;
      }
    }

    if (!amountMatch) continue;

    const amountToken = amountMatch[1].trim();
    // Evitar confundir un número de comprobante aislado de 1 dígito o sin formato
    if (!/\d/.test(amountToken)) continue;

    const signedCents = parseAmount(amountToken);
    if (signedCents === null || signedCents === 0) continue;

    const isCr = /\bCR\b/i.test(amountToken);
    const isNegative = signedCents < 0 || isCr;
    const absAmount = Math.abs(signedCents);

    let merchant = workLine.slice(0, amountMatch.index).trim();
    // Quitar prefijo de número de comprobante / cupón si aparece solo al inicio
    merchant = merchant.replace(/^\d{5,}\s+/, '').trim();

    // Detectar cuotas antes de limpiar comercio
    const installment = extractInstallment(merchant);
    if (installment) {
      merchant = merchant
        .replace(installment.matchText, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    }

    // Limpiar ruido de moneda suelto al final del comercio
    merchant = merchant
      .replace(/\b(ARS|USD|US\$|EUR|U\$S|\$)\s*$/i, '')
      .replace(/^[-|;:\s]+|[-|;:\s]+$/g, '')
      .trim();

    if (!merchant || merchant.length < 2) continue;
    if (SKIP_LINE_RE.test(merchant)) continue;

    const kind = isNegative || CREDIT_HINT_RE.test(merchant) ? 'income' : 'expense';

    const entry = {
      date: dateMatch.date,
      merchant,
      amount: absAmount,
      kind,
      rawLine,
    };

    if (installment) {
      entry.installmentNumber = installment.installmentNumber;
      entry.installmentTotal = installment.installmentTotal;
    }

    items.push(entry);
  }

  return items;
}

/**
 * Decodifica una cadena literal PDF (...) con escapes octales y básicos.
 * @param {string} s
 * @returns {string}
 */
function decodePdfLiteral(s) {
  return s
    .replace(/\\([0-7]{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([()\\])/g, '$1');
}

/**
 * Intenta descomprimir un buffer con deflate (zlib) o deflate-raw.
 * @param {Uint8Array} bytes
 * @returns {Promise<Uint8Array|null>}
 */
async function tryDecompressStream(bytes) {
  if (typeof DecompressionStream === 'undefined') return null;
  for (const format of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const reader = ds.readable.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      const out = new Uint8Array(total);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      return out;
    } catch {
      // Probar siguiente formato
    }
  }
  return null;
}

/**
 * Extractor básico puro-JS de texto desde streams PDF (fallback offline).
 * @param {ArrayBuffer} arrayBuffer
 * @returns {Promise<string>}
 */
async function extractRawTextFromPdfBytes(arrayBuffer) {
  const bytes = new Uint8Array(arrayBuffer);
  const latin1 = new TextDecoder('latin1').decode(bytes);
  const collected = [];

  const streamRe = /stream\r?\n([\s\S]*?)\r?\n?endstream/g;
  let match;
  while ((match = streamRe.exec(latin1)) !== null) {
    const startIdx = match.index + match[0].indexOf(match[1]);
    const endIdx = startIdx + match[1].length;
    const rawSlice = bytes.subarray(startIdx, endIdx);

    // Intentar descomprimir (FlateDecode) o leer directo
    let textChunk = match[1];
    const decompressed = await tryDecompressStream(rawSlice);
    if (decompressed) {
      textChunk = new TextDecoder('latin1').decode(decompressed);
    }

    // Extraer literales dentro de comandos Tj y TJ
    const tjMatches = textChunk.match(/\((?:\\.|[^\\()])*\)\s*Tj/g) || [];
    for (const tj of tjMatches) {
      const lit = tj.slice(1, tj.lastIndexOf(')'));
      collected.push(decodePdfLiteral(lit));
    }

    const tjArrayRe = /\[((?:[^\]])*)\]\s*TJ/g;
    let arrMatch;
    while ((arrMatch = tjArrayRe.exec(textChunk)) !== null) {
      const parts = arrMatch[1].match(/\((?:\\.|[^\\()])*\)/g) || [];
      const line = parts.map((p) => decodePdfLiteral(p.slice(1, -1))).join('');
      if (line.trim()) collected.push(line);
    }
  }

  return collected.join('\n');
}

/**
 * Parsea un archivo PDF intentando PDF.js por CDN (solo si hay internet);
 * si está offline o falla, usa el extractor JS puro y avisa al usuario que puede
 * pegar el texto del resumen directamente.
 * @param {ArrayBuffer} arrayBuffer
 * @returns {Promise<{ text: string, items: Array<object>, usedFallback: boolean, warning?: string }>}
 */
export async function parsePDF(arrayBuffer) {
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;

  if (isOnline) {
    try {
      const pdfjs = await Promise.race([
        import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.min.mjs'),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 4500)),
      ]);

      if (pdfjs && typeof pdfjs.getDocument === 'function') {
        if (pdfjs.GlobalWorkerOptions) {
          pdfjs.GlobalWorkerOptions.workerSrc =
            'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.4.168/build/pdf.worker.min.mjs';
        }
        const loadingTask = pdfjs.getDocument({ data: arrayBuffer.slice(0) });
        const pdfDoc = await loadingTask.promise;
        const lines = [];

        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
          const page = await pdfDoc.getPage(pageNum);
          const content = await page.getTextContent();
          const rowBuckets = new Map();

          for (const item of content.items) {
            if (!item.str || !item.str.trim()) continue;
            const y = Math.round((item.transform?.[5] ?? 0) / 3) * 3;
            if (!rowBuckets.has(y)) rowBuckets.set(y, []);
            rowBuckets.get(y).push({ x: item.transform?.[4] ?? 0, str: item.str });
          }

          const sortedY = Array.from(rowBuckets.keys()).sort((a, b) => b - a);
          for (const y of sortedY) {
            const parts = rowBuckets.get(y).sort((a, b) => a.x - b.x);
            lines.push(parts.map((p) => p.str).join(' '));
          }
        }

        const text = lines.join('\n');
        const items = extractTransactionsFromPdfText(text);
        return { text, items, usedFallback: false };
      }
    } catch {
      // Continuar al fallback local
    }
  }

  const text = await extractRawTextFromPdfBytes(arrayBuffer);
  const items = extractTransactionsFromPdfText(text);
  const warning =
    items.length === 0
      ? 'No se pudieron leer transacciones automáticamente del PDF en modo local/offline. Podés copiar y pegar el texto del resumen en la pestaña "Pegar texto".'
      : 'Se usó el lector local básico de PDF. Verificá los datos antes de importar o pegá el texto completo si falta alguna línea.';

  return { text, items, usedFallback: true, warning };
}
