import { parseCSV, detectDelimiter, normalizeDate, parseAmount } from '../src/modules/importer/csvParser.js';
import { parseXLSX } from '../src/modules/importer/excelParser.js';
import { extractTransactionsFromPdfText } from '../src/modules/importer/pdfParser.js';
import { autoDetectMapping, mapRowsToTransactions } from '../src/modules/importer/mapper.js';
import { parseBankText } from '../src/modules/capture/textParser.js';
import {
  isGoogleWalletSource,
  stripEmailBoilerplate,
  classifyBankTransferEmail,
  evaluateCaptureEligibility,
} from '../src/modules/capture/sourceFilter.js';
import {
  findCrossSourceDuplicate,
  pickDefaultAccount,
  syncBridgeNow,
} from '../src/modules/capture/autoSync.js';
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

  // Helper: run syncBridgeNow with an isolated in-memory ctx and mocked fetch
  async function runMockBridgeSync(remoteItems, { accounts = [], existingTransactions = [], autoApprove = true } = {}) {
    const store = {
      accounts: [...accounts],
      transactions: [...existingTransactions],
      captureInbox: [],
      rules: [],
      bridge: { url: 'https://bridge.example.test/exec', token: 'test-token', autoApprove },
    };
    let seq = 0;
    const markedSyncedIds = [];

    const ctx = {
      db: {
        uid: (p = 'id') => `${p}_${++seq}`,
        getSetting: async (k, fallback) => (k === 'bridge' ? store.bridge : fallback),
        setSetting: async (k, v) => { if (k === 'bridge') store.bridge = v; },
        getAll: async (name) => [...(store[name] || [])],
        putMany: async (name, items) => { store[name].push(...items); },
      },
      ledger: {
        createTransaction: async (tx) => {
          const row = { id: `tx_${++seq}`, ...tx };
          store.transactions.push(row);
          return [row];
        },
      },
      format: {
        todayISO: () => '2026-12-21',
      },
      eventBus: { emit: () => {} },
      modal: { showToast: () => {} },
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      if (init && init.method === 'POST') {
        const payload = JSON.parse(init.body || '{}');
        if (payload.action === 'mark_synced' && Array.isArray(payload.ids)) {
          markedSyncedIds.push(...payload.ids);
        }
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, items: remoteItems }) };
    };

    try {
      const result = await syncBridgeNow(ctx, { silent: true });
      return { result, store, markedSyncedIds };
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  await t.test('Google Wallet capture: Dec 21 formats, MERPAGO*, multiline, el/la merchants, account matching & transit tap', async (a) => {
    const accounts = [
      { id: 'bank_scotia', name: 'Cuenta Corriente Scotiabank', type: 'bank', initialBalance: 699200 },
      { id: 'deb_scotia', name: 'Débito Scotiabank', type: 'debit_card', linkedAccountId: 'bank_scotia', last4: '6350' },
      { id: 'mp_wallet', name: 'Mercado Pago', type: 'wallet' },
      { id: 'generic_wallet', name: 'Wallet', type: 'wallet' },
    ];

    const walletCases = [
      { text: 'Amasandería Tía Tita - CLP 1,880', amount: 188000, merchantRe: /amasander[ií]a\s+t[ií]a\s+tita/i },
      { text: 'COMERCIAL E INVERSIONES A - CLP 5,327', amount: 532700, merchantRe: /comercial\s+e\s+inversiones\s+a/i },
      { text: 'MERPAGO*CRISERL TDA - CLP 5,720', amount: 572000, merchantRe: /merpago\*criserl\s+tda/i },
      { text: 'Minimarket Bagner - CLP 1,890', amount: 189000, merchantRe: /minimarket\s+bagner/i },
      { text: 'Minimarket Bagner - CLP 1,890 · Visa •••• 6350', amount: 189000, merchantRe: /minimarket\s+bagner/i, last4: '6350', accountId: 'deb_scotia' },
      { text: 'Paid CLP 1,880 - Amasandería Tía Tita', amount: 188000, merchantRe: /amasander[ií]a\s+t[ií]a\s+tita/i },
      { text: 'CLP 1,880 at Amasandería Tía Tita', amount: 188000, merchantRe: /amasander[ií]a\s+t[ií]a\s+tita/i },
      { text: 'Google Wallet - You paid CLP 5,720 at MERPAGO*CRISERL TDA', amount: 572000, merchantRe: /merpago\*criserl\s+tda/i },
      { text: 'Amasandería Tía Tita\nCLP 1,880', amount: 188000, merchantRe: /amasander[ií]a\s+t[ií]a\s+tita/i },
      { text: 'La Vega - CLP 4,200', amount: 420000, merchantRe: /la\s+vega/i },
      { text: 'El Almacén - CLP 3,100', amount: 310000, merchantRe: /el\s+almac[eé]n/i },
      { text: 'Panadería La Esquina - CLP 2,500', amount: 250000, merchantRe: /panader[ií]a\s+la\s+esquina/i },
    ];

    for (const tc of walletCases) {
      const parsed = parseBankText(tc.text, {
        accounts,
        defaultDate: '2026-12-21',
        sourceApp: 'Google Wallet',
        source: 'android',
      });
      a.equal(parsed.amount, tc.amount, `amount for "${tc.text}"`);
      a.equal(parsed.kind, 'expense', `kind for "${tc.text}"`);
      a.equal(parsed.paymentMethod, 'debit_card', `method for "${tc.text}"`);
      a.match(parsed.merchant, tc.merchantRe, `merchant for "${tc.text}" (got "${parsed.merchant}")`);
      if (tc.last4) a.equal(parsed.last4, tc.last4, `last4 for "${tc.text}"`);
      if (tc.accountId) a.equal(parsed.accountId, tc.accountId, `accountId for "${tc.text}"`);
      a.notEqual(parsed.accountId, 'mp_wallet', `must not match Mercado Pago for "${tc.text}"`);
      a.notEqual(parsed.accountId, 'generic_wallet', `must not match generic Wallet for "${tc.text}"`);
      a.equal(pickDefaultAccount(parsed, accounts), 'deb_scotia', `pickDefaultAccount for "${tc.text}"`);
    }

    // No-amount transit tap must yield amount: null and be dismissed by syncBridgeNow without $0 tx
    const transit = parseBankText('Red Movilidad Santiago', {
      accounts,
      defaultDate: '2026-12-21',
      sourceApp: 'Google Wallet',
      source: 'android',
    });
    a.equal(transit.amount, null, 'Red Movilidad transit tap must not parse a monetary amount');
    const transitElig = evaluateCaptureEligibility({
      source: 'android',
      sourceApp: 'Google Wallet',
      rawText: 'Red Movilidad Santiago',
      parsed: transit,
    });
    a.equal(transitElig.allowed, false);
    a.equal(transitElig.reason, 'no_amount');

    const transitSync = await runMockBridgeSync(
      [{ id: 'gw_transit', source: 'android', sourceApp: 'Google Wallet', rawText: 'Red Movilidad Santiago', receivedAt: '2026-12-21T08:15:00Z' }],
      { accounts }
    );
    a.equal(transitSync.result.ok, true);
    a.equal(transitSync.result.autoApproved, 0);
    a.equal(transitSync.result.dismissed, 1);
    a.equal(transitSync.store.transactions.length, 0, 'transit tap must not create a $0 transaction');
    a.equal(transitSync.store.captureInbox[0].status, 'dismissed');

    // Two legitimate same-day, same-amount Google Wallet purchases must BOTH be captured
    a.equal(
      findCrossSourceDuplicate(
        { kind: 'expense', amount: 188000, date: '2026-12-21', source: 'android' },
        [{ id: 'tx_prev', kind: 'expense', amount: 188000, date: '2026-12-21', source: 'android' }]
      ),
      null,
      'same-source android Wallet purchases must not be dropped as cross-source duplicates'
    );

    const sameAmtSync = await runMockBridgeSync(
      [
        { id: 'gw_1', source: 'android', sourceApp: 'Google Wallet', rawText: 'Amasandería Tía Tita - CLP 1,880', receivedAt: '2026-12-21T09:00:00Z' },
        { id: 'gw_2', source: 'android', sourceApp: 'Google Wallet', rawText: 'Café Central - CLP 1,880', receivedAt: '2026-12-21T16:30:00Z' },
      ],
      { accounts }
    );
    a.equal(sameAmtSync.result.autoApproved, 2, 'both same-day same-amount Wallet purchases must auto-approve');
    a.equal(sameAmtSync.result.duplicates, 0);
    a.equal(sameAmtSync.store.transactions.length, 2);
  });

  await t.test('Email filtering: reject promos, MercadoLibre, statements, OTP & newsletters', async (a) => {
    const accounts = [
      { id: 'bank_scotia', name: 'Scotiabank', type: 'bank', initialBalance: 500000 },
    ];
    const rejectedEmails = [
      {
        id: 'em_scotia_promo_1',
        sourceApp: 'promociones@scotiabank.cl',
        rawText: 'Aprovecha 30% de descuento en restaurantes — Paga con tu tarjeta Scotiabank y ahorra $25.000 de cashback esta semana.',
      },
      {
        id: 'em_scotia_promo_2',
        sourceApp: 'notificaciones@scotiabank.cl',
        rawText: 'Beneficio exclusivo para ti: $15.000 de descuento — Canjea tus puntos y aprovecha esta oferta exclusiva con tu tarjeta.',
      },
      {
        id: 'em_ml_purchase',
        sourceApp: 'no-responder@mercadolibre.cl',
        rawText: 'Compraste Auriculares Bluetooth — Tu pedido por $29.990 está en camino. Seguimiento de tu compra en Mercado Libre.',
      },
      {
        id: 'em_ml_shipping',
        sourceApp: 'ofertas@mercadolibre.cl',
        rawText: 'Envío gratis y $10.000 OFF — Aprovecha envío gratis en MercadoLibre por compras sobre $19.990.',
      },
      {
        id: 'em_statement',
        sourceApp: 'notificaciones@scotiabank.cl',
        rawText: 'Tu estado de cuenta ya está disponible — El resumen de cuenta de tu tarjeta tiene un total facturado de $180.000.',
      },
      {
        id: 'em_otp',
        sourceApp: 'seguridad@scotiabank.cl',
        rawText: 'Código de verificación — Tu clave dinámica es 482910 para autorizar tu inicio de sesión. Monto ref $10.000.',
      },
      {
        id: 'em_newsletter',
        sourceApp: 'newsletter@tiendacentral.cl',
        rawText: 'Novedades de diciembre — Descubrí ofertas desde $9.990 en toda la tienda.',
      },
    ];

    for (const item of rejectedEmails) {
      const cls = classifyBankTransferEmail({ sourceApp: item.sourceApp, rawText: item.rawText });
      a.equal(cls.isTransfer, false, `must reject "${item.id}" (got ${JSON.stringify(cls)})`);
    }

    const { result, store } = await runMockBridgeSync(
      rejectedEmails.map((it) => ({ ...it, source: 'email', receivedAt: '2026-12-21T10:00:00Z' })),
      { accounts }
    );
    a.equal(result.ok, true);
    a.equal(result.autoApproved, 0, 'rejected emails must create 0 autoApproved transactions');
    a.equal(result.pending, 0, 'rejected emails must not queue as pending');
    a.equal(result.dismissed, rejectedEmails.length, 'all rejected emails must be dismissed');
    a.equal(store.transactions.length, 0);
    a.ok(store.captureInbox.every((r) => r.status === 'dismissed'));
  });

  await t.test('Email bank transfers: received (income) vs sent (expense) + footer & security disclaimer hardening', async (a) => {
    const accounts = [
      { id: 'bank_scotia', name: 'Scotiabank', type: 'bank', initialBalance: 500000 },
    ];

    const transferCases = [
      {
        id: 'tr_in_1',
        sourceApp: 'notificaciones@scotiabank.cl',
        rawText: 'Aviso de Transferencia de Fondos — Ana Soto te ha transferido $45.000 a tu cuenta corriente.',
        expectedDir: 'income',
        expectedAmount: 4500000,
      },
      {
        id: 'tr_in_2',
        sourceApp: 'alertas@banco.cl',
        rawText: 'Transferencia recibida — Has recibido una transferencia por $32.500 desde Banco de Chile.',
        expectedDir: 'income',
        expectedAmount: 3250000,
      },
      {
        id: 'tr_in_3',
        sourceApp: 'notificaciones@scotiabank.cl',
        rawText: 'Abono por transferencia — Se registró un abono por transferencia de $10.000 en tu cuenta.',
        expectedDir: 'income',
        expectedAmount: 1000000,
      },
      {
        id: 'tr_in_4',
        sourceApp: 'alertas@banco.cl',
        rawText: 'Aviso bancario — Te transfirieron $18.900 a tu cuenta corriente.',
        expectedDir: 'income',
        expectedAmount: 1890000,
      },
      {
        id: 'tr_in_5',
        sourceApp: 'notificaciones@scotiabank.cl',
        rawText: 'Aviso de Transferencia de Fondos — Estimado cliente, se ha abonado $120.000 por transferencia a tu cuenta.',
        expectedDir: 'income',
        expectedAmount: 12000000,
      },
      {
        id: 'tr_out_1',
        sourceApp: 'notificaciones@scotiabank.cl',
        rawText: 'Transferencia realizada — Has realizado una transferencia por $20.000 a Pedro Rojas.',
        expectedDir: 'expense',
        expectedAmount: 2000000,
      },
      {
        id: 'tr_out_2',
        sourceApp: 'alertas@banco.cl',
        rawText: 'Transferencia a terceros — Realizaste una transferencia a terceros por $15.000 desde tu cuenta.',
        expectedDir: 'expense',
        expectedAmount: 1500000,
      },
      {
        id: 'tr_out_footer_trap',
        sourceApp: 'notificaciones@scotiabank.cl',
        rawText:
          'Comprobante de transferencia — Destinatario: Luis Gómez. Monto transferido: $50.000. Cuenta de origen: ****1234. ' +
          'Recibiste este correo porque tienes activas las notificaciones de tu banco. ' +
          'Por tu seguridad, nunca te pediremos tu clave dinámica ni código de seguridad.',
        expectedDir: 'expense',
        expectedAmount: 5000000,
      },
      {
        id: 'tr_out_security_footer',
        sourceApp: 'notificaciones@banco.cl',
        rawText:
          'Aviso de transferencia — Transferencia exitosa. Beneficiario: Marta Díaz. Cuenta de destino: 000123456. Monto: $8.500. ' +
          'Has recibido este correo electrónico de forma automática. Recuerda que nunca solicitamos tus claves ni códigos de verificación.',
        expectedDir: 'expense',
        expectedAmount: 850000,
      },
    ];

    // Boilerplate stripper removes footer trap and security disclaimer
    const stripped = stripEmailBoilerplate(transferCases[7].rawText);
    a.ok(!/recibiste este correo/i.test(stripped), 'stripEmailBoilerplate must remove "Recibiste este correo" footer');
    a.ok(!/nunca te pediremos/i.test(stripped), 'stripEmailBoilerplate must remove security disclaimer');

    for (const tc of transferCases) {
      const cls = classifyBankTransferEmail({ sourceApp: tc.sourceApp, rawText: tc.rawText });
      a.equal(cls.isTransfer, true, `${tc.id} must be recognized as transfer (got ${JSON.stringify(cls)})`);
      a.equal(cls.direction, tc.expectedDir, `${tc.id} direction`);

      const parsed = parseBankText(tc.rawText, {
        accounts,
        defaultDate: '2026-12-21',
        sourceApp: tc.sourceApp,
        source: 'email',
      });
      a.equal(parsed.amount, tc.expectedAmount, `${tc.id} parsed amount`);
      a.equal(parsed.kind, tc.expectedDir, `${tc.id} parsed kind`);
      a.equal(parsed.paymentMethod, 'transfer', `${tc.id} paymentMethod`);
    }

    // End-to-end sync check with received + footer-trap sent transfers
    const { result, store } = await runMockBridgeSync(
      [transferCases[0], transferCases[7]].map((tc) => ({
        id: tc.id,
        source: 'email',
        sourceApp: tc.sourceApp,
        rawText: tc.rawText,
        receivedAt: '2026-12-21T11:30:00Z',
      })),
      { accounts }
    );
    a.equal(result.autoApproved, 2);
    a.equal(store.transactions[0].kind, 'income');
    a.equal(store.transactions[0].paymentMethod, 'transfer');
    a.equal(store.transactions[1].kind, 'expense');
    a.equal(store.transactions[1].paymentMethod, 'transfer');
  });

  await t.test('Android source allowlist/denylist + spoofed rawText rejection', async (a) => {
    const allowedApps = [
      'Google Wallet',
      'Wallet',
      'Billetera de Google',
      'Billetera Google',
      'Google Pay',
      'GPay',
      'com.google.android.apps.walletnfcrel',
    ];
    for (const app of allowedApps) {
      a.equal(isGoogleWalletSource(app), true, `expected allow for "${app}"`);
    }

    const rejectedApps = [
      'App Scotia',
      'Scotiabank',
      'Scotia',
      'cl.scotiabank.mobile',
      'Mercado Pago',
      'Mercado Pago Wallet',
      'com.mercadopago.wallet',
      'Paywash',
      'com.paywash.app',
      'Falabella',
      'Banco Falabella',
      'CMR Falabella',
      'cl.falabella.app',
      'PayPal',
      'PayPal Wallet',
      'com.paypal.android.p2pmobile',
      '',
      '   ',
      'WhatsApp',
    ];
    for (const app of rejectedApps) {
      a.equal(isGoogleWalletSource(app), false, `expected reject for "${app}"`);
    }

    // Disallowed apps & empty sourceApp must be rejected even if rawText spoofs "Google Wallet"
    const accounts = [
      { id: 'bank_scotia', name: 'Scotiabank', type: 'bank', initialBalance: 500000 },
      { id: 'deb_scotia', name: 'Débito Scotiabank', type: 'debit_card', linkedAccountId: 'bank_scotia' },
    ];
    const spoofedItems = [
      { id: 'sp_1', source: 'android', sourceApp: 'App Scotia', rawText: 'Google Wallet - Paid CLP 12,000 at Farmacia', receivedAt: '2026-12-21T12:00:00Z' },
      { id: 'sp_2', source: 'android', sourceApp: 'Mercado Pago Wallet', rawText: 'Pagaste $8.500 en Comercio', receivedAt: '2026-12-21T12:01:00Z' },
      { id: 'sp_3', source: 'android', sourceApp: 'Paywash', rawText: 'Compra aprobada por $3.500', receivedAt: '2026-12-21T12:02:00Z' },
      { id: 'sp_4', source: 'android', sourceApp: 'Falabella', rawText: 'Google Wallet - Minimarket - CLP 9,990', receivedAt: '2026-12-21T12:03:00Z' },
      { id: 'sp_5', source: 'android', sourceApp: 'PayPal Wallet', rawText: 'You paid $15.00 at Store', receivedAt: '2026-12-21T12:04:00Z' },
      { id: 'sp_6', source: 'android', sourceApp: '', rawText: 'Google Wallet - Amasandería Tía Tita - CLP 1,880', receivedAt: '2026-12-21T12:05:00Z' },
    ];

    const { result, store } = await runMockBridgeSync(spoofedItems, { accounts });
    a.equal(result.autoApproved, 0, 'disallowed Android apps must never create transactions');
    a.equal(result.dismissed, spoofedItems.length);
    a.equal(store.transactions.length, 0);
    a.ok(store.captureInbox.every((r) => r.status === 'dismissed' && r.dismissReason === 'disallowed_source'));
  });

  await t.test('Apps Script (inbox_bridge.gs) 1:1 parity: parsePostBody_, isGoogleWalletApp_, stripEmailBoilerplate_, isBankTransferEmail_', async (a) => {
    const resp = await fetch('../automations/google-apps-script/inbox_bridge.gs');
    a.ok(resp.ok, `failed to fetch inbox_bridge.gs (HTTP ${resp.status})`);
    const src = await resp.text();

    const stubProps = { getProperty: () => null, setProperty: () => {} };
    const loader = new Function(
      'PropertiesService',
      'SpreadsheetApp',
      'GmailApp',
      'DriveApp',
      'ContentService',
      'Logger',
      'MimeType',
      `${src}\nreturn { PROPERTIES, parsePostBody_, isGoogleWalletApp_, stripEmailBoilerplate_, stripHtmlTags_, isBankTransferEmail_ };`
    );
    const gas = loader(
      { getScriptProperties: () => stubProps },
      {},
      {},
      {},
      { createTextOutput: (s) => ({ setMimeType: () => s }), MimeType: { JSON: 'json', TEXT: 'text' } },
      { log: () => {} },
      { PLAIN_TEXT: 'text/plain' }
    );

    // Public template must never contain a real secret & must use transfer-only per-message query
    a.equal(gas.PROPERTIES.SECRET_TOKEN, 'CAMBIA_ESTE_TOKEN_SECRETO_LARGO');
    a.ok(typeof gas.PROPERTIES.GMAIL_TRANSFER_QUERY === 'string' && /transferencia/i.test(gas.PROPERTIES.GMAIL_TRANSFER_QUERY));
    a.ok(!/-label:"Kubo\/Procesado"/i.test(gas.PROPERTIES.GMAIL_TRANSFER_QUERY), 'must not exclude threads by Kubo/Procesado label');

    // parsePostBody_: valid JSON, multiline unescaped MacroDroid JSON, form parameter fallback
    const p1 = gas.parsePostBody_({
      postData: { contents: '{"action":"push_notification","token":"t","sourceApp":"Google Wallet","rawText":"Minimarket Bagner - CLP 1,890"}' },
    });
    a.equal(p1.sourceApp, 'Google Wallet');
    a.equal(p1.rawText, 'Minimarket Bagner - CLP 1,890');

    const multilinePayload = '{"action":"push_notification","token":"t","sourceApp":"Google Wallet","rawText":"Amasandería Tía Tita\nCLP 1,880"}';
    const p2 = gas.parsePostBody_({ postData: { contents: multilinePayload } });
    a.equal(p2.action, 'push_notification');
    a.equal(p2.sourceApp, 'Google Wallet');
    a.ok(/CLP 1,880/.test(p2.rawText), `multiline rawText should preserve amount, got "${p2.rawText}"`);

    const p3 = gas.parsePostBody_({
      parameter: { action: 'push_notification', sourceApp: 'Wallet', rawText: 'MERPAGO*CRISERL TDA - CLP 5,720' },
    });
    a.equal(p3.sourceApp, 'Wallet');
    a.equal(p3.rawText, 'MERPAGO*CRISERL TDA - CLP 5,720');

    // Regression: unescaped inner quotes & unescaped single backslash (\B) in MacroDroid JSON body
    const quotesPayload = '{"action":"push_notification","token":"TEST_SECRET_123","sourceApp":"Google Wallet","rawText":"Café "El Sol" - CLP 2,500"}';
    const p4 = gas.parsePostBody_({ postData: { contents: quotesPayload } });
    a.equal(p4.action, 'push_notification');
    a.equal(p4.sourceApp, 'Google Wallet');
    a.ok(p4.rawText && p4.rawText.includes('El Sol') && p4.rawText.includes('CLP 2,500'), `unescaped quotes rawText failed: "${p4.rawText}"`);

    const backslashPayload = '{"action":"push_notification","token":"TEST_SECRET_123","sourceApp":"Google Wallet","rawText":"Tienda A\\B - CLP 1,500"}';
    const p5 = gas.parsePostBody_({ postData: { contents: backslashPayload } });
    a.equal(p5.action, 'push_notification');
    a.equal(p5.sourceApp, 'Google Wallet');
    a.ok(p5.rawText && p5.rawText.includes('Tienda A') && p5.rawText.includes('CLP 1,500'), `unescaped backslash rawText failed: "${p5.rawText}"`);

    // Regression: stripHtmlTags_ decodes Spanish accented HTML entities so transfer detection succeeds
    const decodedHtml = gas.stripHtmlTags_('<p>Carlos Mu&ntilde;oz te transfiri&oacute; $22.000 a tu cuenta corriente.</p>');
    a.includes(decodedHtml, 'Carlos Muñoz', 'stripHtmlTags_ must decode &ntilde;');
    a.includes(decodedHtml, 'transfirió', 'stripHtmlTags_ must decode &oacute;');
    const htmlTransferRes = gas.isBankTransferEmail_('notificaciones@scotiabank.cl', 'Aviso de transferencia', decodedHtml);
    const htmlIsTransfer = (htmlTransferRes && typeof htmlTransferRes === 'object') ? Boolean(htmlTransferRes.isTransfer) : Boolean(htmlTransferRes);
    a.equal(htmlIsTransfer, true, 'decoded HTML transfer email must match isBankTransferEmail_');

    // isGoogleWalletApp_: 1:1 parity with isGoogleWalletSource
    const appSamples = [
      'Google Wallet',
      'Wallet',
      'Billetera de Google',
      'Google Pay',
      'com.google.android.apps.walletnfcrel',
      'App Scotia',
      'Scotiabank',
      'Mercado Pago',
      'Mercado Pago Wallet',
      'Paywash',
      'Falabella',
      'PayPal',
      'PayPal Wallet',
      '',
    ];
    for (const app of appSamples) {
      a.equal(
        Boolean(gas.isGoogleWalletApp_(app)),
        isGoogleWalletSource(app),
        `GAS/PWA parity mismatch for sourceApp="${app}"`
      );
    }

    // stripEmailBoilerplate_
    const gasStripped = gas.stripEmailBoilerplate_(
      'Comprobante de transferencia por $50.000. Recibiste este correo automáticamente. Nunca te pediremos tu clave dinámica.'
    );
    a.ok(!/recibiste este correo/i.test(gasStripped));
    a.ok(!/nunca te pediremos/i.test(gasStripped));

    // isBankTransferEmail_: 1:1 parity on promos, MercadoLibre, received & sent transfers
    const emailSamples = [
      { from: 'promociones@scotiabank.cl', subject: '30% de descuento y $25.000 cashback', body: 'Aprovecha este beneficio con tu tarjeta.', expected: false },
      { from: 'no-responder@mercadolibre.cl', subject: 'Compraste un producto', body: 'Tu pedido por $29.990 está en camino.', expected: false },
      { from: 'notificaciones@scotiabank.cl', subject: 'Estado de cuenta', body: 'Tu resumen de cuenta es de $180.000.', expected: false },
      { from: 'notificaciones@scotiabank.cl', subject: 'Aviso de Transferencia de Fondos', body: 'Ana Soto te ha transferido $45.000 a tu cuenta corriente.', expected: true, dir: 'income' },
      { from: 'notificaciones@scotiabank.cl', subject: 'Comprobante de transferencia', body: 'Destinatario: Luis Gómez. Monto transferido: $50.000. Recibiste este correo porque tienes alertas. Nunca te pediremos tu clave dinámica ni código de seguridad.', expected: true, dir: 'expense' },
      // Regression: neutral-subject promo mentioning "transferencia realizada" must be rejected
      { from: 'notificaciones@scotiabank.cl', subject: 'Novedades de tu Cuenta Corriente Scotiabank', body: 'Por cada transferencia realizada sobre $10.000 participas en el sorteo de $1.000.000. ¡Aprovecha esta promoción!', expected: false },
      // Regression: real bank transfer receipts whose counterparty contains promo-like words must still be accepted
      { from: 'notificaciones@scotiabank.cl', subject: 'Comprobante de transferencia', body: 'Has realizado una transferencia por $25.000. Destinatario: Descuentos del Sur SpA. Cuenta de origen: ****1234.', expected: true, dir: 'expense' },
      { from: 'notificaciones@scotiabank.cl', subject: 'Aviso de Transferencia de Fondos', body: 'Beneficios Médicos Ltda te ha transferido $40.000 a tu cuenta corriente.', expected: true, dir: 'income' },
    ];
    for (const em of emailSamples) {
      const gasRes = gas.isBankTransferEmail_(em.from, em.subject, em.body);
      const gasIsTransfer = (gasRes && typeof gasRes === 'object') ? Boolean(gasRes.isTransfer) : Boolean(gasRes);
      const pwaRes = classifyBankTransferEmail({ sourceApp: em.from, subject: em.subject, body: em.body });
      a.equal(gasIsTransfer, em.expected, `GAS isBankTransferEmail_ for "${em.subject}"`);
      a.equal(gasIsTransfer, pwaRes.isTransfer, `GAS/PWA email parity for "${em.subject}"`);
      if (em.dir) {
        a.equal(pwaRes.direction, em.dir, `PWA direction for "${em.subject}"`);
      }
      if (em.dir && gasRes && typeof gasRes === 'object' && 'direction' in gasRes) {
        a.equal(gasRes.direction, em.dir, `GAS direction for "${em.subject}"`);
      }
    }
  });

  await t.test('Merchant parsing regressions: Supermercado Día, Via Express & transfer sender after salutation', (a) => {
    const accounts = [
      { id: 'bank_scotia', name: 'Scotiabank', type: 'bank', initialBalance: 500000 },
      { id: 'deb_scotia', name: 'Débito Scotiabank', type: 'debit_card', linkedAccountId: 'bank_scotia' },
    ];

    const m1 = parseBankText('Supermercado Día - CLP 6,400', {
      accounts,
      defaultDate: '2026-12-21',
      sourceApp: 'Google Wallet',
      source: 'android',
    });
    a.equal(m1.amount, 640000);
    a.equal(m1.merchant, 'Supermercado Día');

    const m2 = parseBankText('Via Express - CLP 4,100', {
      accounts,
      defaultDate: '2026-12-21',
      sourceApp: 'Google Wallet',
      source: 'android',
    });
    a.equal(m2.amount, 410000);
    a.equal(m2.merchant, 'Via Express');

    const m3 = parseBankText(
      'Aviso de Transferencia de Fondos — Estimado cliente, María González te ha transferido $15.000 a tu cuenta.',
      {
        accounts,
        defaultDate: '2026-12-21',
        sourceApp: 'notificaciones@scotiabank.cl',
        source: 'email',
      }
    );
    a.equal(m3.amount, 1500000);
    a.equal(m3.kind, 'income');
    a.equal(m3.paymentMethod, 'transfer');
    a.equal(m3.merchant, 'María González');
  });
}
