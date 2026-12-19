import { parseCSV, detectDelimiter, normalizeDate, parseAmount } from '../src/modules/importer/csvParser.js';
import { parseXLSX } from '../src/modules/importer/excelParser.js';
import { extractTransactionsFromPdfText } from '../src/modules/importer/pdfParser.js';
import { autoDetectMapping, mapRowsToTransactions } from '../src/modules/importer/mapper.js';
import { parseBankText } from '../src/modules/capture/textParser.js';
import { findCrossSourceDuplicate } from '../src/modules/capture/autoSync.js';
import { computeImportHash } from '../src/core/ledger.js';
import { applyRules } from '../src/modules/rules/engine.js';

// Pure-JS CRC32 + minimal valid .xlsx ZIP builder (supports stored method 0 and deflate-raw method 8)
function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const res = new Response(cs.readable);
  return new Uint8Array(await res.arrayBuffer());
}

async function buildZip(entries, { compress = false } = {}) {
  const enc = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const rawData = typeof entry.content === 'string' ? enc.encode(entry.content) : entry.content;
    const crc = crc32(rawData);
    const useDeflate = compress && typeof CompressionStream !== 'undefined';
    const data = useDeflate ? await deflateRaw(rawData) : rawData;
    const method = useDeflate ? 8 : 0;

    // Local file header (30 bytes + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, rawData.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    // Central directory header (46 bytes + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, rawData.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + data.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + centralSize + eocd.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of [...localParts, ...centralParts, eocd]) {
    out.set(p, pos);
    pos += p.length;
  }
  return out.buffer;
}

async function buildSampleXlsx({ compress = false } = {}) {
  const entries = [
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`,
    },
    {
      name: 'xl/workbook.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Resumen" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`,
    },
    {
      name: 'xl/sharedStrings.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="5" uniqueCount="5">
  <si><t>Fecha</t></si>
  <si><t>Comercio</t></si>
  <si><t>Monto</t></si>
  <si><t>Coto Supermercado</t></si>
  <si><t>Spotify</t></si>
</sst>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="s"><v>0</v></c>
      <c r="B1" t="s"><v>1</v></c>
      <c r="C1" t="s"><v>2</v></c>
    </row>
    <row r="2">
      <c r="A2" t="inlineStr"><is><t>2025-05-10</t></is></c>
      <c r="B2" t="s"><v>3</v></c>
      <c r="C2"><v>45200.50</v></c>
    </row>
    <row r="3">
      <c r="A3" t="inlineStr"><is><t>2025-05-12</t></is></c>
      <c r="B3" t="s"><v>4</v></c>
      <c r="C3"><v>8999</v></c>
    </row>
  </sheetData>
</worksheet>`,
    },
  ];
  return buildZip(entries, { compress });
}

export async function runTests(t) {
  await t.test('parseCSV: delimiters (; , \\t), quoted commas, escaped quotes, BOM, CRLF', (a) => {
    const semi = '\uFEFFFecha;Comercio;Monto\r\n10/05/2025;"Coto, SA";"1.234,56"\r\n11/05/2025;"Café ""Sol""";500,00\r\n';
    a.equal(detectDelimiter(semi), ';');
    const parsedSemi = parseCSV(semi);
    a.deepEqual(parsedSemi.headers, ['Fecha', 'Comercio', 'Monto']);
    a.equal(parsedSemi.rows.length, 2);
    a.equal(parsedSemi.rows[0].Comercio, 'Coto, SA');
    a.equal(parsedSemi.rows[1].Comercio, 'Café "Sol"');

    const comma = 'Date,Merchant,Amount\n2025-05-01,"Amazon, Inc.",42.50\n';
    a.equal(detectDelimiter(comma), ',');
    const parsedComma = parseCSV(comma);
    a.equal(parsedComma.rows[0].Merchant, 'Amazon, Inc.');

    const tsv = 'Fecha\tComercio\tMonto\n2025-05-02\tUber\t3500\n';
    a.equal(detectDelimiter(tsv), '\t');
    const parsedTsv = parseCSV(tsv);
    a.equal(parsedTsv.rows[0].Comercio, 'Uber');
  });

  await t.test('parseAmount: LATAM & US formats', (a) => {
    a.equal(parseAmount('1.234,56'), 123456);
    a.equal(parseAmount('-$5.000,00'), -500000);
    a.equal(parseAmount('$ 12.500,50'), 1250050);
    a.equal(parseAmount('1,234.56'), 123456);
    a.equal(parseAmount('(100.50)'), -10050);
    a.equal(parseAmount('1500'), 150000);
  });

  await t.test('normalizeDate: DD/MM/YYYY, YYYY-MM-DD, DD-MM-YY', (a) => {
    a.equal(normalizeDate('15/05/2025'), '2025-05-15');
    a.equal(normalizeDate('2025-05-15'), '2025-05-15');
    a.equal(normalizeDate('05-06-25'), '2025-06-05');
  });

  await t.test('parseXLSX: reads valid .xlsx (stored method 0 & deflate method 8)', async (a) => {
    for (const compress of [false, true]) {
      if (compress && typeof CompressionStream === 'undefined') continue;
      const buf = await buildSampleXlsx({ compress });
      const res = await parseXLSX(buf);
      a.deepEqual(res.headers, ['Fecha', 'Comercio', 'Monto'], `headers (compress=${compress})`);
      a.equal(res.rows.length, 2, `row count (compress=${compress})`);
      a.equal(res.rows[0].Comercio, 'Coto Supermercado');
      a.equal(res.rows[1].Comercio, 'Spotify');
      a.equal(String(res.rows[0].Fecha), '2025-05-10');
      a.ok(res.sheetNames.includes('Resumen'));
    }
  });

  await t.test('extractTransactionsFromPdfText: dates, amounts, refunds & installments', (a) => {
    const samplePdf = [
      'RESUMEN VISA PLATINUM',
      '05/05/2025  COTO CICSA             18.450,00',
      '08/05/2025  MERCADOLIBRE*TECH 02/06  35.000,00',
      '10/05/2025  FRAVEGA CUOTA 3/12       22.000,50',
      '12/05/2025  DEVOLUCION AEROLINEAS   -15.000,00',
    ].join('\n');

    const rows = extractTransactionsFromPdfText(samplePdf);
    a.ok(rows.length >= 4, `expected >=4 rows, got ${rows.length}`);

    const ml = rows.find((r) => /mercadolibre/i.test(r.merchant));
    a.ok(ml, 'should find MercadoLibre row');
    a.equal(ml.installmentNumber, 2);
    a.equal(ml.installmentTotal, 6);

    const frav = rows.find((r) => /fravega/i.test(r.merchant));
    a.ok(frav, 'should find Fravega row');
    a.equal(frav.installmentNumber, 3);
    a.equal(frav.installmentTotal, 12);

    const refund = rows.find((r) => /devolucion/i.test(r.merchant));
    a.ok(refund, 'should find refund row');
    a.equal(refund.kind, 'income');
    a.equal(refund.amount, 1500000);
  });

  await t.test('mapRowsToTransactions: duplicate flagging & rule engine integration', (a) => {
    const headers = ['Fecha', 'Comercio', 'Monto'];
    const mapping = autoDetectMapping(headers);
    a.equal(mapping.date, 'Fecha');
    a.equal(mapping.merchant, 'Comercio');
    a.equal(mapping.amount, 'Monto');

    const dupHash = computeImportHash({
      date: '2025-05-10',
      amount: 100000,
      accountId: 'acc_1',
      merchant: 'Coto',
      kind: 'expense',
    });

    const rows = [
      { Fecha: '10/05/2025', Comercio: 'Coto', Monto: '1.000,00' },
      { Fecha: '11/05/2025', Comercio: 'Netflix', Monto: '8.500,00' },
    ];
    const rules = [
      {
        id: 'r_nf',
        priority: 1,
        enabled: true,
        matchAll: true,
        conditions: [{ field: 'merchant', op: 'contains', value: 'netflix' }],
        actions: { setCategoryId: 'cat_stream', addTags: ['streaming'] },
      },
    ];

    const mapped = mapRowsToTransactions(rows, mapping, {
      defaultAccountId: 'acc_1',
      defaultPaymentMethod: 'credit_card',
      existingHashes: new Set([dupHash]),
      rules,
      applyRulesFn: applyRules,
      source: 'csv',
    });

    a.equal(mapped.length, 2);
    a.equal(mapped[0].isDuplicate, true, 'first row should be flagged duplicate');
    a.equal(mapped[0].selected, false, 'duplicate should default unselected');
    a.equal(mapped[1].isDuplicate, false);
    a.equal(mapped[1].tx.categoryId, 'cat_stream', 'rule engine should categorize Netflix');
    a.deepEqual(mapped[1].matchedRuleIds, ['r_nf']);
  });

  await t.test('parseBankText: credit w/ installments, debit, MP transfer sent/received, last4 match', (a) => {
    const accounts = [
      { id: 'cc_visa', name: 'Visa Galicia', type: 'credit_card', last4: '4321' },
      { id: 'cc_mc', name: 'Mastercard BBVA', type: 'credit_card', last4: '8765' },
      { id: 'deb_1', name: 'Visa Débito', type: 'debit_card', last4: '1122' },
      { id: 'mp_1', name: 'Mercado Pago', type: 'wallet' },
    ];

    const r1 = parseBankText('Compra aprobada con VISA ****4321 en FRAVEGA por $ 120.000,00 en 6 cuotas sin interés', {
      accounts,
      defaultDate: '2025-05-15',
    });
    a.equal(r1.amount, 12000000);
    a.equal(r1.paymentMethod, 'credit_card');
    a.equal(r1.last4, '4321');
    a.equal(r1.accountId, 'cc_visa');
    a.equal(r1.installmentTotal, 6);
    a.equal(r1.kind, 'expense');

    const r2 = parseBankText('Compra con débito terminada en 1122 por $4.500,50 en FARMACITY', {
      accounts,
      defaultDate: '2025-05-15',
    });
    a.equal(r2.amount, 450050);
    a.equal(r2.paymentMethod, 'debit_card');
    a.equal(r2.accountId, 'deb_1');

    const r3 = parseBankText('Transferiste $ 15.000 a Juan Perez desde Mercado Pago', {
      accounts,
      defaultDate: '2025-05-15',
    });
    a.equal(r3.amount, 1500000);
    a.equal(r3.paymentMethod, 'transfer');
    a.equal(r3.kind, 'expense');
    a.equal(r3.accountId, 'mp_1');

    const r4 = parseBankText('Te transfirieron $ 25.000,00 en Mercado Pago', {
      accounts,
      defaultDate: '2025-05-15',
    });
    a.equal(r4.amount, 2500000);
    a.equal(r4.kind, 'income');
    a.equal(r4.paymentMethod, 'transfer');
  });

  await t.test('parseBankText Google Wallet + findCrossSourceDuplicate (±1 day same amount)', (a) => {
    const accounts = [
      { id: 'deb_scotia', name: 'Redcompra Scotiabank', type: 'debit_card', last4: '6350' },
      { id: 'cc_cenco', name: 'Cencosud', type: 'credit_card', last4: '9988' },
    ];

    const gw1 = parseBankText('SANTA ISABEL - $14.000 · Visa •••• 6350', {
      accounts,
      sourceApp: 'Google Wallet',
      defaultDate: '2026-12-19',
    });
    a.equal(gw1.amount, 1400000);
    a.equal(gw1.paymentMethod, 'debit_card');
    a.equal(gw1.accountId, 'deb_scotia');
    a.ok(/santa isabel/i.test(gw1.merchant), `expected SANTA ISABEL, got ${gw1.merchant}`);

    const gw2 = parseBankText('Google Wallet - Pagaste $4.500 en Starbucks', {
      accounts,
      sourceApp: 'Wallet',
      defaultDate: '2026-12-19',
    });
    a.equal(gw2.amount, 450000);
    a.equal(gw2.paymentMethod, 'debit_card');
    a.ok(/starbucks/i.test(gw2.merchant), `expected Starbucks, got ${gw2.merchant}`);

    const existing = [
      { id: 'tx_1', kind: 'expense', amount: 1400000, date: '2026-12-18' },
      { id: 'tx_2', kind: 'expense', amount: 899000, date: '2026-12-19' },
    ];
    a.equal(findCrossSourceDuplicate({ kind: 'expense', amount: 1400000, date: '2026-12-19' }, existing)?.id, 'tx_1');
    a.equal(findCrossSourceDuplicate({ kind: 'expense', amount: 1400000, date: '2026-12-16' }, existing), null);
    a.equal(findCrossSourceDuplicate({ kind: 'income', amount: 1400000, date: '2026-12-19' }, existing), null);
  });
}
