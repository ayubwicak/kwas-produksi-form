import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
interface MockSheet {
  rows: unknown[][];
  name: string;
  id: number;
  getName(): string;
  getSheetId(): number;
  getLastRow(): number;
  getMaxRows(): number;
  getMaxColumns(): number;
  getLastColumn(): number;
  getRange(row: number, col: number, height?: number, width?: number): {
    getValues(): unknown[][];
    getFormulas(): string[][];
    getValue(): unknown;
    getFormula(): string;
  };
  write(row: number, col: number, value: unknown, formula?: string): void;
}

type BatchRequest = {
  addSheet?: { properties: { title: string; sheetId: number } };
  updateCells?: {
    start: { sheetId: number; rowIndex: number; columnIndex: number };
    rows: { values: { userEnteredValue?: {
      numberValue?: number; stringValue?: string; boolValue?: boolean; formulaValue?: string;
    } }[] }[];
  };
  deleteDimension?: { range: { sheetId: number; dimension: string; startIndex: number } };
};


function createSheet(rows: unknown[][], name = ''): MockSheet {
  const formulas: Record<string, string> = {};
  return {
    rows, name, id: 0,
    getName() { return this.name; },
    getSheetId() { return this.id; },
    getLastRow() { return this.rows.length; },
    getMaxRows() { return Math.max(1000, this.rows.length); },
    getMaxColumns() { return Math.max(26, this.getLastColumn()); },
    getLastColumn() { return Math.max(0, ...this.rows.map((row) => row.length)); },
    getRange(row: number, col: number, height = 1, width = 1) {
      const sheet = this;
      return {
        getValues() { return Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => sheet.rows[row - 1 + r]?.[col - 1 + c] ?? '')); },
        getFormulas() { return Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => formulas[`${row + r},${col + c}`] ?? '')); },
        getValue() { return sheet.rows[row - 1]?.[col - 1] ?? ''; },
        getFormula() { return formulas[`${row},${col}`] ?? ''; },
      };
    },
    write(row: number, col: number, value: unknown, formula = '') {
      (this.rows[row - 1] ??= [])[col - 1] = value;
      formulas[`${row},${col}`] = formula;
    },
  };
}

function loadGas(initial: Record<string, MockSheet> = {}, sheetId = 'test-sheet', locale = 'en_US') {
  const sheets = { ...initial, INVENTORY_LEDGER: createSheet([['ID', 'HASH', 'ACTION', 'RESPONSE', 'SCOPE']], 'INVENTORY_LEDGER') };
  let nextId = 1;
  Object.entries(sheets).forEach(([name, sheet]) => { sheet.name ||= name; sheet.id = nextId++; });
  const properties: Record<string, string> = {
    SHEET_ID: sheetId,
    GAS_AUTH_FORM_TOKEN: 'form-secret-'.repeat(4),
    GAS_AUTH_BOT_TOKEN: 'bot-secret-'.repeat(4),
    GAS_AUTH_ADMIN_TOKEN: 'admin-secret-'.repeat(4),
  };
  const state = { batches: 0, lockCalls: 0, failure: '', locked: false, generation: 0, access: 'edit' };
  const spreadsheet = {
    getId: () => sheetId,
    getSpreadsheetLocale: () => locale,
    getSheets: () => Object.values(sheets),
    getSheetByName: (name: string) => (sheets as Record<string, MockSheet>)[name] ?? null,
  };
  const targets: Record<string, typeof spreadsheet> = { [sheetId]: spreadsheet };
  const context = {
    SpreadsheetApp: { openById: (id: string) => {
      if (!targets[id]) throw new Error('wrong spreadsheet');
      return targets[id];
    } },
    DriveApp: { Permission: { OWNER: 'owner', EDIT: 'edit' }, getFileById: () => ({ getAccess: () => state.access }) },
    Session: { getEffectiveUser: () => ({}) },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key: string) => properties[key] ?? null,
      setProperty: (key: string, value: string) => { properties[key] = value; },
      setProperties: (values: Record<string, string>) => { Object.assign(properties, values); },
      deleteProperty: (key: string) => { delete properties[key]; },
    }) },
    LockService: { getScriptLock: () => ({
      waitLock: () => { state.lockCalls++; if (state.locked) throw new Error('locked'); state.locked = true; },
      releaseLock: () => { state.locked = false; },
    }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' },
      computeDigest: (_algorithm: string, text: string) => [...createHash('sha256').update(text).digest()],
      getUuid: () => `generation-${++state.generation}`,
      base64EncodeWebSafe: (bytes: number[]) => Buffer.from(bytes).toString('base64url'),
    },
    Sheets: { Spreadsheets: { batchUpdate: (body: { requests: BatchRequest[] }, id: string) => {
      expect(id).toBe(sheetId);
      state.batches++;
      if (state.failure === 'before') throw new Error('dummy transport failure');
      for (const request of body.requests) {
        if (request.addSheet) {
          const { title, sheetId: newId } = request.addSheet.properties;
          const sheet = createSheet([], title); sheet.id = newId;
          (sheets as Record<string, MockSheet>)[title] = sheet;
        } else if (request.updateCells) {
          const { start, rows } = request.updateCells;
          const sheet = Object.values(sheets).find((item) => item.id === start.sheetId);
          if (!sheet) throw new Error('missing sheet');
          rows.forEach((line, r: number) => line.values.forEach((cell, c) => {
            const value = cell.userEnteredValue;
            sheet.write(start.rowIndex + r + 1, start.columnIndex + c + 1,
              value?.numberValue ?? value?.stringValue ?? value?.boolValue ?? '',
              value?.formulaValue ?? '');
          }));
        } else if (request.deleteDimension) {
          const { range } = request.deleteDimension;
          const sheet = Object.values(sheets).find((item) => item.id === range.sheetId)!;
          if (range.dimension === 'ROWS') sheet.rows.splice(range.startIndex, 1);
          else sheet.rows.forEach((row) => row.splice(range.startIndex, 1));
        }
      }
      if (state.failure === 'after') throw new Error('dummy ambiguous timeout');
      return {};
    } } },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (text: string) => ({ setMimeType: () => text }),
    },
    Logger: { log: () => {} },
  };
  const gas = runInNewContext(`${readFileSync('gas/Code_Modular.gs', 'utf8')}\n${readFileSync('gas/GasAuth.gs', 'utf8')}
    ;({getTargetSpreadsheet, doGet, doPost, initializeInventoryLedger, handleLogPenjualan, handleLogInternal, handleLogPreFinishing, handleLogFinishing, handleLogReject, handleRollbackTransaction, handleGetDataDashboard, handleAddProduct, handleAddVendor, handleDeleteProduct, handleDeleteVendor, handleResetInventoryBalances, handleSetInventoryInitialBalances, handleSetupTransactionFlow, repairAllDashboardFormulas, executeAtomicStockMutation,
      validateMutation: function(ss, ...args) { inventoryTransaction = {spreadsheet:ss}; try { return executeAtomicStockMutation(ss, ...args); } finally { inventoryTransaction = null; } } })`, context);
  gas.rawHandleLogInternal = gas.handleLogInternal;
  for (const key of Object.keys(gas).filter((key) => key.startsWith('handle') && key !== 'handleGetDataDashboard')) {
    const handler = gas[key];
    gas[key] = (payload: { data?: Record<string, unknown> }) => handler({
      ...payload, data: { noTransaksi: 'TEST-REQUEST', ...payload.data },
    });
  }
  gas.rawExecuteAtomicStockMutation = gas.executeAtomicStockMutation;
  gas.executeAtomicStockMutation = gas.validateMutation;
  return Object.assign(gas, { state, properties, sheets, targets });
}

describe('dashboard vendor matrix', () => {
  it('returns each vendor distribution without writing inventory', () => {
    const gas = loadGas({
      STOK_PER_VENDOR_PRE: createSheet([['Kode', 'Nama', 'ARIS', '', 'BUDI'], ['sku-1', 'Produk', 4, '', 7]]),
      STOK_PER_VENDOR_FIN: createSheet([['Kode', 'Nama', 'CITRA'], ['SKU-1', 'Produk', 3]]),
      REJECT_PER_VENDOR_FIN: createSheet([['Kode', 'Nama', 'CITRA'], ['SKU-1', 'Produk', 1]]),
    });
    const result = JSON.parse(gas.handleGetDataDashboard({}));
    expect(result.status).toBe('success');
    expect(result.data.vendorMatrix).toEqual({
      pre: { 'SKU-1': { ARIS: 4, BUDI: 7 } }, fin: { 'SKU-1': { CITRA: 3 } },
      reject: { 'SKU-1': { CITRA: 1 } }, preVendors: ['ARIS', 'BUDI'],
      finVendors: ['CITRA'], rejectVendors: ['CITRA'],
    });
    expect(gas.state.batches).toBe(0);
  });
});

describe('vendor matrix transaction', () => {
  function fixture() {
    const vendor = createSheet([['Kode', 'Nama', 'ARIS', 'BUDI'], ['SKU-1', 'Produk', 4, 7]]);
    const gas = loadGas({ STOK_PER_VENDOR_PRE: vendor });
    const auth = { keyId: 'admin', token: gas.properties.GAS_AUTH_ADMIN_TOKEN };
    const data = { noTransaksi: 'MATRIX-1', kodeRawBody: 'SKU-1', matrix: 'pre',
      values: { ARIS: 5, BUDI: 2 }, expectedValues: { ARIS: 4, BUDI: 7 }, pic: 'PIC', catatan: 'Koreksi' };
    const post = (body: object) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(body) } }));
    return { gas, vendor, auth, data, post };
  }

  it('atomically writes stock and durable audit once and rejects replay changes', () => {
    const { gas, vendor, auth, data, post } = fixture();
    const request = { action: 'SET_VENDOR_MATRIX', auth, data };
    expect(post(request).status).toBe('success');
    expect(vendor.rows[1].slice(2)).toEqual([5, 2]);
    const audit = JSON.parse(gas.sheets.INVENTORY_LEDGER.rows[1][4] as string).audit;
    expect(audit).toEqual({ matrix: 'pre', kodeRawBody: 'SKU-1', noTransaksi: 'MATRIX-1', pic: 'PIC', catatan: 'Koreksi',
      changes: [{ vendor: 'ARIS', before: 4, after: 5 }, { vendor: 'BUDI', before: 7, after: 2 }] });
    expect(post(request).duplicate).toBe(true);
    expect(post({ ...request, data: { ...data, values: { ARIS: 8, BUDI: 2 } } }).code).toBe('IDEMPOTENCY_CONFLICT');
    expect(gas.state.batches).toBe(1);
  });

  it('rejects stale second vendor without writing the first', () => {
    const { gas, vendor, auth, data, post } = fixture();
    const result = post({ action: 'SET_VENDOR_MATRIX', auth, data: { ...data, expectedValues: { ARIS: 4, BUDI: 6 } } });
    expect(result.code).toBe('CONFLICT');
    expect(vendor.rows[1].slice(2)).toEqual([4, 7]);
    expect(gas.state.batches).toBe(0);
  });

  it.each([
    { expectedValues: { ARIS: 4 } }, { expectedValues: { ARIS: 4, OTHER: 7 } },
    { values: { ARIS: -1, BUDI: 2 } }, { values: { ARIS: 1.5, BUDI: 2 } },
    { values: { ARIS: '3x', BUDI: 2 } }, { values: { ARIS: Number.MAX_SAFE_INTEGER + 1, BUDI: 2 } },
    { values: { ARIS: 5, OTHER: 2 }, expectedValues: { ARIS: 4, OTHER: 7 } },
  ])('rejects invalid or incomplete inputs %#', (change) => {
    const { gas, vendor, auth, data, post } = fixture();
    expect(post({ action: 'SET_VENDOR_MATRIX', auth, data: { ...data, ...change } }).code).toBe('INVALID_PAYLOAD');
    expect(vendor.rows[1].slice(2)).toEqual([4, 7]);
    expect(gas.state.batches).toBe(0);
  });

  it('requires administrator access and the durable ledger', () => {
    const { gas, vendor, data, post } = fixture();
    for (const keyId of ['form', 'bot']) {
      const token = gas.properties[`GAS_AUTH_${keyId.toUpperCase()}_TOKEN`];
      expect(post({ action: 'SET_VENDOR_MATRIX', auth: { keyId, token }, data }).code).toBe('FORBIDDEN');
    }
    delete gas.sheets.INVENTORY_LEDGER;
    expect(post({ action: 'SET_VENDOR_MATRIX', auth: { keyId: 'admin', token: gas.properties.GAS_AUTH_ADMIN_TOKEN }, data }).code).toBe('LEDGER_NOT_FOUND');
    expect(vendor.rows[1].slice(2)).toEqual([4, 7]);
  });

  it.each(['before', 'after'])('fences uncertain %s commit with stock and audit together', (failure) => {
    const { gas, vendor, auth, data, post } = fixture();
    gas.state.failure = failure;
    const request = { action: 'SET_VENDOR_MATRIX', auth, data };
    expect(post(request).code).toBe('PENDING_UNKNOWN');
    expect(vendor.rows[1].slice(2)).toEqual(failure === 'before' ? [4, 7] : [5, 2]);
    expect(gas.sheets.INVENTORY_LEDGER.rows).toHaveLength(failure === 'before' ? 1 : 2);
    gas.state.failure = '';
    expect(post(request).code).toBe('PENDING_UNKNOWN');
    expect(gas.state.batches).toBe(1);
  });

  it('preserves the adjustment audit through monthly reset', () => {
    const { gas, auth, data, post } = fixture();
    expect(post({ action: 'SET_VENDOR_MATRIX', auth, data }).status).toBe('success');
    const audit = gas.sheets.INVENTORY_LEDGER.rows[1][4];
    expect(post({ action: 'RESET_INVENTORY_BALANCES', auth, data: { noTransaksi: 'RESET-AUDIT' } }).status).toBe('success');
    expect(gas.sheets.INVENTORY_LEDGER.rows[1][4]).toBe(audit);
  });

  it('blocks rollback of a prior transaction on the adjusted SKU', () => {
    const { gas, auth, data, post } = fixture();
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 10, 0]], 'DASHBOARD_STOK');
    dashboard.id = 100; gas.sheets.DASHBOARD_STOK = dashboard;
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan']], 'LOG_Internal');
    log.id = 101; gas.sheets.LOG_Internal = log;
    const original = { noTransaksi: 'OLD', kodeRawBody: 'SKU-1', qty: 2, dariStage: 'SANDING', keStage: 'PREFINISHING' };
    expect(post({ action: 'LOG_INTERNAL', auth, data: original }).status).toBe('success');
    expect(post({ action: 'SET_VENDOR_MATRIX', auth, data }).status).toBe('success');
    expect(post({ action: 'ROLLBACK_TRANSACTION', auth, data: { noTransaksi: 'OLD', sheetName: 'LOG_Internal' } }).code)
      .toBe('ROLLBACK_RECONCILIATION_REQUIRED');
    expect(dashboard.rows[1].slice(4, 6)).toEqual([8, 2]);
  });
});

describe('GAS inventory validation', () => {
  const payload = { data: { kodeRawBody: 'SKU-1', qty: '2.5', vendor: 'ARIS', aksi: 'TERIMA', sumberBahan: 'KWAS', dariStage: 'SANDING', keStage: 'PREFINISHING', finishingCategory: 'MR DIY' } };

  it.each(['handleLogPenjualan', 'handleLogInternal', 'handleLogPreFinishing', 'handleLogFinishing', 'handleLogReject'])('%s rejects fractional and malformed quantities before mutation', (handler) => {
    const gas = loadGas();
    for (const qty of ['2.5', '2pcs', 1.5, -1, 0, '']) {
      const response = JSON.parse(gas[handler]({ data: { ...payload.data, qty } }));
      expect(response.status).toBe('error');
      expect(response.code).toBe('INVALID_PAYLOAD');
    }
  });

  it('does not deduct vendor stock when a finishing destination is missing', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk']]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 10]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor });
    const result = gas.executeAtomicStockMutation({ getSheetByName: (name: string) => ({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor } as Record<string, unknown>)[name] }, 'SKU-1', 6, 0, 4, { sheetName: 'STOK_PER_VENDOR_FIN', vendorName: 'ARIS', action: 'TERIMA' });
    expect(result.errorCode).toBe('INVALID_PAYLOAD');
    expect(vendor.rows[1][2]).toBe(10);
  });

  it('records a reject when the dashboard formula is missing', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk']]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 10]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'PIC', 'Alasan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects, LOG_REJECT: log });
    const result = JSON.parse(gas.handleLogReject({ data: { kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 4, aksi: 'LAPOR' } }));
    expect(result.status).toBe('success');
    expect(vendor.rows[1][2]).toBe(6);
    expect(rejects.rows[1][2]).toBe(4);
    expect(log.rows[1][6]).toBe(4);
  });

  it('refuses an internal rollback after destination stock has been consumed', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 2]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'SANDING', 'PREFINISHING', 10, 'PIC', ''],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Internal: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Internal', sheetRow: 2 } }));
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(dashboard.rows[1][4]).toBe(0);
    expect(dashboard.rows[1][5]).toBe(2);
    expect(log.rows[1][8]).toBe('');
  });

  it('preserves transaction notes when rolling back internal stock', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 3, 10]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'SANDING', 'PREFINISHING', 4, 'PIC', 'catatan produksi'],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Internal: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Internal', sheetRow: 2 } }));
    expect(result.status).toBe('success');
    expect(dashboard.rows[1][4]).toBe(7);
    expect(dashboard.rows[1][5]).toBe(6);
    expect(log.rows[1][8]).toBe('catatan produksi');
    expect(log.rows[1][9]).toMatch(/^VOID/);
  });

  it('rejects a rollback when the row and transaction ID disagree', () => {
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-2', 'SKU-1', 'Produk', 'SANDING', 'PREFINISHING', 4, 'PIC', ''],
    ]);
    const gas = loadGas({ LOG_Internal: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Internal', sheetRow: 2 } }));
    expect(result.code).toBe('TRANSACTION_NOT_FOUND');
    expect(log.rows[1][8]).toBe('');
  });

  it('rejects rollback requests for non-log sheets', () => {
    const gas = loadGas();
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'DASHBOARD_STOK', sheetRow: 2 } }));
    expect(result.code).toBe('INVALID_PAYLOAD');
  });

  it('rolls back the sale quantity into the recorded packing category', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 0, 0, 0, 0, 0, 2, 3]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Buyer', 'Qty', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'Pembeli', 4, 'Operator', '[Warna MR DIY]'],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Penjualan: log });
    gas.sheets.INVENTORY_LEDGER.rows.push([JSON.stringify(['transaction', 'TX-1']), '', 'LOG_PENJUALAN', '{}', JSON.stringify({ skus: ['SKU-1'], vendors: [], category: 'MR DIY', qty: 4 })]);
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Penjualan', sheetRow: 2 } }));
    expect(result.status).toBe('success');
    expect(dashboard.rows[1][10]).toBe(6);
    expect(dashboard.rows[1][11]).toBe(3);
  });

  it('rejects sale rollback when the recorded category is unknown', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 0, 0, 0, 0, 0, 2, 3]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Buyer', 'Qty', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'Pembeli', 4, 'Operator', ''],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Penjualan: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Penjualan', sheetRow: 2 } }));
    expect(result.code).toBe('INVALID_PAYLOAD');
    expect(dashboard.rows[1][10]).toBe(2);
  });

  it('reports sale quantity and rollback status using their actual columns', () => {
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Buyer', 'Qty', 'PIC', 'Keterangan', 'Status'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'Pembeli', 4, 'Operator', '[Warna MR DIY]', 'VOID'],
    ], 'LOG_Penjualan');
    const gas = loadGas({ LOG_Penjualan: log });
    const result = JSON.parse(gas.handleGetDataDashboard({}));
    expect(result.status).toBe('success');
    expect(result.data.recentLogs[0].qty).toBe(4);
    expect(result.data.recentLogs[0].status).toBe('VOID');
  });

  it('does not create reject stock when the vendor source is missing', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk']]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-2', 'Produk lain', 10]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects });
    const result = JSON.parse(gas.handleLogReject({ data: { kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 4, aksi: 'LAPOR' } }));
    expect(result.code).toBe('PRODUCT_NOT_FOUND');
    expect(rejects.rows[1][2]).toBe(0);
  });

  it('does not create internal stock when reject stock is missing', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 2]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 10]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-2', 'Produk lain', 5]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects });
    const result = JSON.parse(gas.handleLogReject({ data: { kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 4, aksi: 'TARIK' } }));
    expect(result.code).toBe('PRODUCT_NOT_FOUND');
    expect(dashboard.rows[1][5]).toBe(2);
  });

  it('records the actual source stage for a finishing shipment', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 10, 0]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'Asal', 'PIC', 'Keterangan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, LOG_Finishing: log });
    const result = JSON.parse(gas.handleLogFinishing({ data: { kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 4, aksi: 'KIRIM', sourceStage: 'SANDING' } }));
    expect(result.status).toBe('success');
    expect(dashboard.rows[1][4]).toBe(6);
    expect(vendor.rows[1][2]).toBe(4);
    expect(log.rows[1][7]).toBe('Sanding');
  });

  it('refuses finishing shipment rollback if vendor stock was consumed', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 2, 0]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 3]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'Asal', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'ARIS', 'KIRIM', 4, 'Sanding', 'PIC', ''],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, LOG_Finishing: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Finishing', sheetRow: 2 } }));
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(vendor.rows[1][2]).toBe(3);
    expect(dashboard.rows[1][4]).toBe(2);
  });

  it('refuses finishing receipt rollback if destination stock was consumed', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 0, 0, 0, 2]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 3]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'Asal', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'ARIS', 'TERIMA', 4, '-', 'PIC', '[Finishing MR DIY]'],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, LOG_Finishing: log });
    gas.sheets.INVENTORY_LEDGER.rows.push([JSON.stringify(['transaction', 'TX-1']), '', 'LOG_FINISHING', '{}', JSON.stringify({ skus: ['SKU-1'], vendors: [], category: 'MR DIY', qty: 4 })]);
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Finishing', sheetRow: 2 } }));
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(vendor.rows[1][2]).toBe(3);
    expect(dashboard.rows[1][8]).toBe(2);
  });

  it.each(['KWAS', 'VENDOR'])('refuses pre-finishing receipt rollback when %s stock was consumed', (material) => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 2]]);
    const vendor = createSheet([['Kode', 'Nama', 'LONDO'], ['SKU-1', 'Produk', 3]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'Bahan', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'LONDO', 'TERIMA', 4, material, 'PIC', ''],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_PRE: vendor, LOG_PreFinishing: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_PreFinishing', sheetRow: 2 } }));
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(vendor.rows[1][2]).toBe(3);
    expect(dashboard.rows[1][5]).toBe(2);
  });

  it('refuses reject report rollback when reject stock was consumed', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk']]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 3]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 2]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'PIC', 'Alasan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'ARIS', 'LAPOR_DI_VENDOR', 4, 'PIC', ''],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects, LOG_REJECT: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_REJECT', sheetRow: 2 } }));
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(vendor.rows[1][2]).toBe(3);
    expect(rejects.rows[1][2]).toBe(2);
  });

  it('refuses reject return rollback when internal stock was consumed', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 2]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 3]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'PIC', 'Alasan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'ARIS', 'DIAMBIL_KE_PABRIK', 4, 'PIC', ''],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, REJECT_PER_VENDOR_FIN: rejects, LOG_REJECT: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_REJECT', sheetRow: 2 } }));
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(rejects.rows[1][2]).toBe(3);
    expect(dashboard.rows[1][5]).toBe(2);
  });

  it('reverses a finishing receipt when its destination stock is available', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 0, 0, 0, 6]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 3]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'Asal', 'PIC', 'Keterangan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'ARIS', 'TERIMA', 4, '-', 'PIC', '[Finishing MR DIY]'],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, LOG_Finishing: log });
    gas.sheets.INVENTORY_LEDGER.rows.push([JSON.stringify(['transaction', 'TX-1']), '', 'LOG_FINISHING', '{}', JSON.stringify({ skus: ['SKU-1'], vendors: [], category: 'MR DIY', qty: 4 })]);
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_Finishing', sheetRow: 2 } }));
    expect(result.status).toBe('success');
    expect(vendor.rows[1][2]).toBe(7);
    expect(dashboard.rows[1][8]).toBe(2);
  });

  it('reverses a reject report when reject stock is available', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk']]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 3]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 6]]);
    const log = createSheet([
      ['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'PIC', 'Alasan'],
      ['01/01/2026', 'TX-1', 'SKU-1', 'Produk', 'ARIS', 'LAPOR_DI_VENDOR', 4, 'PIC', ''],
    ]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects, LOG_REJECT: log });
    const result = JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'TX-1', sheetName: 'LOG_REJECT', sheetRow: 2 } }));
    expect(result.status).toBe('success');
    expect(vendor.rows[1][2]).toBe(7);
    expect(rejects.rows[1][2]).toBe(2);
  });

  it('does not use a stale vendor column after headers have changed', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 10, 0]]);
    const vendor = createSheet([['Kode', 'Nama', 'BARYADI'], ['SKU-1', 'Produk', 8]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor });
    const result = JSON.parse(gas.handleLogFinishing({ data: { kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 4, aksi: 'KIRIM', sourceStage: 'SANDING' } }));
    expect(result.code).toBe('VENDOR_NOT_FOUND');
    expect(dashboard.rows[1][4]).toBe(10);
    expect(vendor.rows[1][2]).toBe(8);
  });

  it('does not create a vendor product row when source stock is insufficient', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 2, 0]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-2', 'Lain', 8]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor });
    const result = JSON.parse(gas.handleLogFinishing({ data: { kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 4, aksi: 'KIRIM', sourceStage: 'SANDING' } }));
    expect(result.code).toBe('INSUFFICIENT_STOCK');
    expect(vendor.rows).toHaveLength(2);
    expect(dashboard.rows[1][4]).toBe(2);
  });

  it('does not create a vendor product row for an unrecorded receipt', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk']]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-2', 'Lain', 8]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor });
    const result = JSON.parse(gas.handleLogFinishing({ data: { kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 4, aksi: 'TERIMA', finishingCategory: 'MR DIY' } }));
    expect(result.code).toBe('EXCESSIVE_RETURN');
    expect(vendor.rows).toHaveLength(2);
  });

  it('rejects product deletion when inventory remains', () => {
    const dashboard = createSheet([['Kode', 'Nama', 'Vendor', 'Fin', 'Sanding'], ['SKU-1', 'Produk', 0, 0, 3]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard });
    const result = JSON.parse(gas.handleDeleteProduct({ data: { kodeRawBody: 'SKU-1' } }));
    expect(result.code).toBe('STOCK_NOT_EMPTY');
    expect(dashboard.rows[1][4]).toBe(3);
  });

  it('rejects vendor deletion while vendor inventory remains', () => {
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 4]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects });
    const result = JSON.parse(gas.handleDeleteVendor({ data: { namaVendor: 'ARIS', tipeVendor: 'Finishing' } }));
    expect(result.code).toBe('STOCK_NOT_EMPTY');
    expect(vendor.rows[1][2]).toBe(4);
  });

  it('does not delete a reserved product column as a vendor', () => {
    const vendor = createSheet([['Kode', 'Nama Produk', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const rejects = createSheet([['Kode', 'Nama Produk', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects });
    const result = JSON.parse(gas.handleDeleteVendor({ data: { namaVendor: 'Nama Produk', tipeVendor: 'Finishing' } }));
    expect(result.code).toBe('VENDOR_NOT_FOUND');
    expect(vendor.rows[1][1]).toBe('Produk');
  });

  it('accepts internal stage aliases and transfers stock to their canonical stage', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 10, 0]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Internal: log });
    const result = JSON.parse(gas.handleLogInternal({ data: { kodeRawBody: 'SKU-1', qty: 4, dariStage: 'AMPLAS', keStage: 'PREFIN' } }));
    expect(result.status).toBe('success');
    expect(dashboard.rows[1][4]).toBe(6);
    expect(dashboard.rows[1][5]).toBe(4);
  });

  it('accepts pre-finishing aliases when a finishing category is supplied', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 10, 0]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Internal: log });
    const result = JSON.parse(gas.handleLogInternal({ data: { kodeRawBody: 'SKU-1', qty: 4, dariStage: 'PRE-FINISHING', keStage: 'FIN', finishingCategory: 'MR DIY' } }));
    expect(result.status).toBe('success');
    expect(dashboard.rows[1][5]).toBe(6);
    expect(dashboard.rows[1][6]).toBe(4);
  });

  it('requires an explicit spreadsheet ID instead of falling back to another sheet', () => {
    const gas = loadGas({}, '');
    expect(() => gas.getTargetSpreadsheet()).toThrow('SHEET_ID');
  });

  it.each([-1, 1.5, '2pcs', true])('rejects invalid initial inventory %s before creating a product', (stokSanding) => {
    const dashboard = createSheet([['Kode', 'Nama', 'Vendor'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard });
    const result = JSON.parse(gas.handleAddProduct({ data: { kodeRawBody: 'SKU-2', namaProduk: 'Baru', stokSanding } }));
    expect(result.code).toBe('INVALID_PAYLOAD');
    expect(dashboard.rows).toHaveLength(2);
  });

  it('rejects duplicate product codes before changing inventory', () => {
    const dashboard = createSheet([['Kode', 'Nama', 'Vendor'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard });
    const result = JSON.parse(gas.handleAddProduct({ data: { kodeRawBody: 'sku-1', namaProduk: 'Baru' } }));
    expect(result.code).toBe('DUPLICATE');
    expect(dashboard.rows).toHaveLength(2);
  });

  it('rejects unknown vendor types before changing master data', () => {
    const master = createSheet([['Kode', 'Nama', 'Tipe']]);
    const gas = loadGas({ VENDOR_MASTER: master });
    const result = JSON.parse(gas.handleAddVendor({ data: { kodeVendor: 'V1', namaVendor: 'Vendor', tipeVendor: 'Lain' } }));
    expect(result.code).toBe('INVALID_PAYLOAD');
    expect(master.rows).toHaveLength(1);
  });

  it('allows the same vendor name in different vendor types', () => {
    const master = createSheet([['Kode', 'Nama', 'Kontak'], ['VPRE12', 'INHOUSE', 'PIC A']]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const rejects = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ VENDOR_MASTER: master, STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects });
    const result = JSON.parse(gas.handleAddVendor({ data: { kodeVendor: 'VFIN10', namaVendor: 'INHOUSE', tipeVendor: 'Finishing', contactPerson: 'PIC B' } }));
    expect(result.status).toBe('success');
    expect(master.rows[2][0]).toBe('VFIN10');
    expect(master.rows[2][2]).toBe('PIC B');
    expect(master.rows[2][3]).toBe('Finishing');
  });

  it('deletes the specified vendor type without deleting its namesake', () => {
    const master = createSheet([['Kode', 'Nama', 'Kontak'], ['VPRE12', 'INHOUSE', 'PIC A'], ['VFIN09', 'INHOUSE', 'PIC B']]);
    const vendor = createSheet([['Kode', 'Nama', 'INHOUSE'], ['SKU-1', 'Produk', 0]]);
    const rejects = createSheet([['Kode', 'Nama', 'INHOUSE'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ VENDOR_MASTER: master, STOK_PER_VENDOR_FIN: vendor, REJECT_PER_VENDOR_FIN: rejects });
    const result = JSON.parse(gas.handleDeleteVendor({ data: { namaVendor: 'INHOUSE', tipeVendor: 'Finishing' } }));
    expect(result.status).toBe('success');
    expect(master.rows).toHaveLength(2);
    expect(master.rows[1][0]).toBe('VPRE12');
    expect(vendor.rows[0]).toEqual(['Kode', 'Nama']);
  });

  it('reads vendor contact and type from both supported sheet layouts', () => {
    const master = createSheet([
      ['Kode', 'Nama', 'Kontak', 'Tipe'],
      ['VPRE01', 'Vendor A', 'PIC A', ''],
      ['VFIN01', 'Vendor B', 'Finishing', 'PIC B'],
      ['VFIN02', 'Vendor C', 'PIC C', 'Finishing'],
    ]);
    const gas = loadGas({ VENDOR_MASTER: master });
    const result = JSON.parse(gas.handleGetDataDashboard({}));
    expect(result.status).toBe('success');
    expect(result.data.vendors.map((item: { tipeVendor: string; pic: string }) => [item.tipeVendor, item.pic]))
      .toEqual([['Pre-Finishing', 'PIC A'], ['Finishing', 'PIC B'], ['Finishing', 'PIC C']]);
  });
});

describe('GAS atomic commit protocol', () => {
  function fixture() {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 10, 0]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Internal: log });
    const data = { noTransaksi: 'TX-001', kodeRawBody: 'SKU-1', qty: 4, dariStage: 'SANDING', keStage: 'PREFINISHING' };
    const post = (body: object) => JSON.parse(gas.doPost({ postData: { contents: JSON.stringify(body) } }));
    const auth = { keyId: 'form', token: gas.properties.GAS_AUTH_FORM_TOKEN };
    return { dashboard, log, gas, data, post, auth };
  }

  it('rejects unauthenticated requests before acquiring the lock', () => {
    const { gas, post, data } = fixture();
    expect(post({ action: 'LOG_INTERNAL', data }).code).toBe('UNAUTHORIZED');
    expect(gas.state.lockCalls).toBe(0);
    expect(gas.state.batches).toBe(0);
  });

  it('exposes only health status and time on the public endpoint', () => {
    const { gas } = fixture();
    const response = JSON.parse(gas.doGet({}));
    expect(Object.keys(response).sort()).toEqual(['status', 'timestamp']);
  });

  it('requires a stable transaction ID even on direct handler calls', () => {
    const { gas, data } = fixture();
    const { noTransaksi: _id, ...withoutId } = data;
    expect(JSON.parse(gas.rawHandleLogInternal({ data: withoutId })).code).toBe('INVALID_PAYLOAD');
    expect(gas.state.batches).toBe(0);
  });

  it('commits stock, journal, and ledger once and rejects key conflicts', () => {
    const { gas, dashboard, log, data, post, auth } = fixture();
    const request = { action: 'LOG_INTERNAL', auth, data };
    expect(post(request).status).toBe('success');
    expect(dashboard.rows[1][4]).toBe(6);
    expect(dashboard.rows[1][5]).toBe(4);
    expect(log.rows[1][1]).toBe('TX-001');
    expect(gas.sheets.INVENTORY_LEDGER.rows).toHaveLength(2);
    expect(gas.state.batches).toBe(1);
    expect(post(request).duplicate).toBe(true);
    expect(post({ ...request, data: { ...data, qty: 3 } }).code).toBe('IDEMPOTENCY_CONFLICT');
    expect(dashboard.rows[1][4]).toBe(6);
    expect(log.rows).toHaveLength(2);
    expect(gas.state.batches).toBe(1);
  });

  it('does not commit stock when its journal is missing', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 10]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 0]]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor });
    const response = JSON.parse(gas.handleLogFinishing({ data: {
      noTransaksi: 'TX-2', kodeRawBody: 'SKU-1', vendor: 'ARIS', qty: 1, aksi: 'KIRIM', sourceStage: 'SANDING',
    } }));
    expect(response.code).toBe('SHEET_NOT_FOUND');
    expect(dashboard.rows[1][4]).toBe(10);
    expect(gas.state.batches).toBe(0);
  });

  it('atomically rolls back stock and marks the original log void, including retries', () => {
    const { gas, dashboard, log, data, post, auth } = fixture();
    expect(post({ action: 'LOG_INTERNAL', auth, data }).status).toBe('success');
    const rollback = { data: { noTransaksi: 'TX-001', sheetName: 'LOG_Internal', sheetRow: 2 } };
    expect(JSON.parse(gas.handleRollbackTransaction(rollback)).status).toBe('success');
    expect(dashboard.rows[1][4]).toBe(10);
    expect(dashboard.rows[1][5]).toBe(0);
    expect(log.rows[1][9]).toMatch(/^VOID/);
    expect(gas.sheets.INVENTORY_LEDGER.rows).toHaveLength(3);
    expect(JSON.parse(gas.handleRollbackTransaction(rollback)).duplicate).toBe(true);
    expect(gas.state.batches).toBe(2);
  });

  it.each(['LOG_Penjualan', 'PENJUALAN'])('restores the trusted sale category in %s despite forged notes and rejects the original retry', (sheetName) => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 0, 0, 0, 0, 0, 8, 9]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Buyer', 'Qty', 'PIC', 'Keterangan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, [sheetName]: log });
    const data = { noTransaksi: 'SALE-1', kodeRawBody: 'SKU-1', qty: 4, finishingCategory: 'PENDOPO', keterangan: '[Warna MR DIY] [Warna PENDOPO]' };
    expect(JSON.parse(gas.handleLogPenjualan({ data })).status).toBe('success');
    expect(JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'SALE-1', sheetName, sheetRow: 2 } })).status).toBe('success');
    expect(dashboard.rows[1][10]).toBe(8);
    expect(dashboard.rows[1][11]).toBe(9);
    expect(JSON.parse(gas.handleLogPenjualan({ data })).code).toBe('ALREADY_VOID');
    expect(gas.state.batches).toBe(2);
  });

  it('uses ledger category for an internal transaction even when its note contains another category', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 8, 0, 0]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Internal: log });
    const data = { noTransaksi: 'INT-CAT', kodeRawBody: 'SKU-1', qty: 4, dariStage: 'PREFINISHING', keStage: 'FINISHING', finishingCategory: 'PENDOPO', keterangan: '[Warna MR DIY]' };
    expect(JSON.parse(gas.handleLogInternal({ data })).status).toBe('success');
    expect(JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'INT-CAT', sheetName: 'LOG_Internal' } })).status).toBe('success');
    expect(dashboard.rows[1].slice(5, 8)).toEqual([8, 0, 0]);
  });

  it('uses ledger category for finishing receipts despite a forged note', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 0, 0, 0, 0, 0]]);
    const vendor = createSheet([['Kode', 'Nama', 'ARIS'], ['SKU-1', 'Produk', 8]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Vendor', 'Aksi', 'Qty', 'Asal', 'PIC', 'Keterangan']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, STOK_PER_VENDOR_FIN: vendor, LOG_Finishing: log });
    const data = { noTransaksi: 'FIN-CAT', kodeRawBody: 'SKU-1', qty: 4, vendor: 'ARIS', aksi: 'TERIMA', finishingCategory: 'PENDOPO', keterangan: '[Finishing MR DIY]' };
    expect(JSON.parse(gas.handleLogFinishing({ data })).status).toBe('success');
    expect(JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'FIN-CAT', sheetName: 'LOG_Finishing' } })).status).toBe('success');
    expect(dashboard.rows[1].slice(8, 10)).toEqual([0, 0]);
    expect(vendor.rows[1][2]).toBe(8);
  });

  it('fails closed for a legacy sale whose only category is an untrusted note', () => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 0, 0, 0, 0, 0, 0, 2, 3]]);
    const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Buyer', 'Qty', 'PIC', 'Keterangan'],
      ['date', 'OLD', 'SKU-1', 'Produk', 'Buyer', 4, 'PIC', '[Warna MR DIY]']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Penjualan: log });
    expect(JSON.parse(gas.handleRollbackTransaction({ data: { noTransaksi: 'OLD', sheetName: 'LOG_Penjualan' } })).status).toBe('error');
    expect(dashboard.rows[1].slice(10, 12)).toEqual([2, 3]);
    expect(gas.state.batches).toBe(0);
  });

  it.each([['en_US', ','], ['id_ID', ';']])('writes dashboard formulas with the %s locale separator', (locale, separator) => {
    const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk']]);
    const gas = loadGas({ DASHBOARD_STOK: dashboard }, 'test-sheet', locale);
    expect(JSON.parse(gas.repairAllDashboardFormulas({ data: { noTransaksi: 'REPAIR' } })).status).toBe('success');
    expect(dashboard.getRange(2, 3).getFormula()).toContain(`$C$2:$C${separator} `);
  });

  it('rejects an invalid opname as a whole before committing any item', () => {
    const { gas, dashboard } = fixture();
    const response = JSON.parse(gas.handleSetInventoryInitialBalances({ data: {
      noTransaksi: 'OP-1', items: [{ kodeRawBody: 'SKU-1', stokSanding: '2pcs' }],
    } }));
    expect(response.code).toBe('INVALID_PAYLOAD');
    expect(dashboard.rows[1][4]).toBe(10);
    expect(gas.state.batches).toBe(0);
  });

  it('refuses to mutate malformed or overflowing stock values', () => {
    for (const value of ['2pcs', Number.MAX_SAFE_INTEGER]) {
      const dashboard = createSheet([['Kode', 'Nama'], ['SKU-1', 'Produk', 0, 0, 10, value]]);
      const log = createSheet([['Tanggal', 'No', 'Kode', 'Nama', 'Dari', 'Ke', 'Qty', 'PIC', 'Keterangan']]);
      const gas = loadGas({ DASHBOARD_STOK: dashboard, LOG_Internal: log });
      const response = JSON.parse(gas.handleLogInternal({ data: {
        noTransaksi: 'TX-INVALID', kodeRawBody: 'SKU-1', qty: 1, dariStage: 'SANDING', keStage: 'PREFINISHING',
      } }));
      expect(response.status).toBe('error');
      expect(dashboard.rows[1][4]).toBe(10);
      expect(dashboard.rows[1][5]).toBe(value);
      expect(gas.state.batches).toBe(0);
    }
  });

  it('retains idempotency through reset and never repeats an old transaction', () => {
    const { gas, dashboard, data, post, auth } = fixture();
    const request = { action: 'LOG_INTERNAL', auth, data };
    expect(post(request).status).toBe('success');
    expect(JSON.parse(gas.handleResetInventoryBalances({ data: { noTransaksi: 'RESET-1' } })).status).toBe('success');
    expect(post(request).duplicate).toBe(true);
    expect(dashboard.rows[1][4]).toBe(0);
    expect(dashboard.rows[1][5]).toBe(0);
    expect(gas.state.batches).toBe(2);
  });

  it('commits opname stock, its journal ID, and ledger together', () => {
    const { gas, dashboard, log } = fixture();
    const request = { data: { noTransaksi: 'OP-2', items: [{ kodeRawBody: 'SKU-1', stokSanding: 8, stokPreFin: 2 }] } };
    expect(JSON.parse(gas.handleSetInventoryInitialBalances(request)).status).toBe('success');
    expect(dashboard.rows[1][4]).toBe(8);
    expect(dashboard.rows[1][5]).toBe(2);
    expect(log.rows[1][1]).toBe('OP-2');
    expect(gas.sheets.INVENTORY_LEDGER.rows).toHaveLength(2);
    expect(JSON.parse(gas.handleSetInventoryInitialBalances(request)).duplicate).toBe(true);
    expect(gas.state.batches).toBe(1);
  });

  it.each([true, false])('only blocks rollback after opname affecting its SKU: %s', (sameSku) => {
    const { gas, dashboard, data, post, auth } = fixture();
    dashboard.rows.push(['SKU-2', 'Lain', 0, 0, 2, 0]);
    expect(post({ action: 'LOG_INTERNAL', auth, data }).status).toBe('success');
    const sku = sameSku ? 'SKU-1' : 'SKU-2';
    expect(JSON.parse(gas.handleSetInventoryInitialBalances({ data: {
      noTransaksi: 'OP-BOUNDARY', items: [{ kodeRawBody: sku, stokPreFin: 6 }],
    } })).status).toBe('success');
    const result = JSON.parse(gas.handleRollbackTransaction({ data: {
      noTransaksi: 'TX-001', sheetName: 'LOG_Internal', sheetRow: 2,
    } }));
    expect(result.code).toBe(sameSku ? 'ROLLBACK_RECONCILIATION_REQUIRED' : 'OK');
  });

  it('commits dashboard setup and reset in one batch', () => {
    const { gas, dashboard } = fixture();
    const response = JSON.parse(gas.handleSetupTransactionFlow({ data: { noTransaksi: 'SETUP-1', confirmReset: true } }));
    expect(response.status).toBe('success');
    expect(dashboard.rows[0][4]).toBe('Sanding');
    expect(dashboard.rows[1][4]).toBe(0);
    expect(gas.state.batches).toBe(1);
  });

  it('initializes the ledger without touching existing stock', () => {
    const { gas, dashboard } = fixture();
    delete gas.sheets.INVENTORY_LEDGER;
    expect(JSON.parse(gas.initializeInventoryLedger()).status).toBe('success');
    expect(gas.sheets.INVENTORY_LEDGER.rows[0]).toEqual(['ID', 'HASH', 'ACTION', 'RESPONSE', 'SCOPE']);
    expect(dashboard.rows[1][4]).toBe(10);
    expect(gas.state.batches).toBe(1);
  });

  it.each(['before', 'after'])('fences every writer after an uncertain %s commit', (failure) => {
    const { gas, dashboard, log, data, post, auth } = fixture();
    gas.state.failure = failure;
    expect(post({ action: 'LOG_INTERNAL', auth, data }).code).toBe('PENDING_UNKNOWN');
    expect(dashboard.rows[1][4]).toBe(failure === 'after' ? 6 : 10);
    expect(log.rows).toHaveLength(failure === 'after' ? 2 : 1);
    expect(gas.properties.INVENTORY_COMMIT_FENCE).toBeTruthy();
    gas.state.failure = '';
    expect(post({ action: 'LOG_INTERNAL', auth, data }).code).toBe('PENDING_UNKNOWN');
    const adminAuth = { keyId: 'admin', token: gas.properties.GAS_AUTH_ADMIN_TOKEN };
    expect(post({ action: 'RESET_INVENTORY_BALANCES', auth: adminAuth, data: { noTransaksi: 'RESET-1' } }).code).toBe('PENDING_UNKNOWN');
    expect(gas.state.batches).toBe(1);
  });

  it('does not allow the lower-level mutation helper to bypass the transaction', () => {
    const { gas, dashboard } = fixture();
    const result = gas.rawExecuteAtomicStockMutation({ getSheetByName: () => dashboard }, 'SKU-1', 5, 6, 4);
    expect(result.errorCode).toBe('TRANSACTION_REQUIRED');
    expect(dashboard.rows[1][4]).toBe(10);
  });

  it('rejects unauthorized roles and hides system errors', () => {
    const { gas, post, auth } = fixture();
    expect(post({ auth, action: 'RESET_INVENTORY_BALANCES', data: { noTransaksi: 'R-1' } }).code).toBe('FORBIDDEN');
    gas.properties.SHEET_ID = '';
    const admin = { keyId: 'admin', token: gas.properties.GAS_AUTH_ADMIN_TOKEN };
    const response = post({ auth: admin, action: 'RESET_INVENTORY_BALANCES', data: { noTransaksi: 'R-1' } });
    expect(response.code).toBe('SYSTEM_ERROR');
    expect(response.message).not.toContain('SHEET_ID');
  });
});

describe('target spreadsheet switching', () => {
  function fixture() {
    const names: Record<string, number> = {
      DASHBOARD_STOK: 14, VENDOR_MASTER: 6, DB_Master: 2,
      LOG_Internal: 9, LOG_PreFinishing: 10, LOG_Finishing: 10,
      LOG_REJECT: 9, LOG_Penjualan: 8,
      STOK_PER_VENDOR_PRE: 2, STOK_PER_VENDOR_FIN: 2, REJECT_PER_VENDOR_FIN: 2,
    };
    const make = () => Object.fromEntries(Object.entries(names).map(([name, width]) =>
      [name, createSheet([Array.from({ length: width }, (_, index) => `${name}-${index}`)], name)]));
    const gas = loadGas(make());
    const targetSheets: Record<string, MockSheet> = { ...make(), INVENTORY_LEDGER: createSheet([['ID', 'HASH', 'ACTION', 'RESPONSE', 'SCOPE']], 'INVENTORY_LEDGER') };
    gas.targets['new-sheet'] = {
      getId: () => 'new-sheet', getSpreadsheetLocale: () => 'en_US',
      getSheets: () => Object.values(targetSheets),
      getSheetByName: (name: string) => targetSheets[name] ?? null,
    };
    const call = (action: string, data: Record<string, unknown> = {}, role = 'admin') => JSON.parse(gas.doPost({
      postData: { contents: JSON.stringify({ action, data, auth: { keyId: role, token: gas.properties[`GAS_AUTH_${role.toUpperCase()}_TOKEN`] } }) },
    }));
    return { gas, targetSheets, call };
  }

  it('checks access, schema, fence and preserves the target without writes', () => {
    const { gas, targetSheets, call } = fixture();
    const set = (sheetId: string) => call('SET_TARGET_SPREADSHEET', { sheetId, expectedTargetGeneration: '0' });
    gas.state.access = 'view';
    expect(set('new-sheet').code).toBe('TARGET_UNAVAILABLE');
    gas.state.access = 'edit';
    expect(set('bad id').code).toBe('INVALID_PAYLOAD');
    expect(set('missing').code).toBe('TARGET_UNAVAILABLE');
    targetSheets.INVENTORY_LEDGER.rows[0][0] = 'bad';
    expect(set('new-sheet').code).toBe('INVALID_TARGET_SCHEMA');
    targetSheets.INVENTORY_LEDGER.rows[0][0] = 'ID';
    const log = targetSheets.LOG_Internal;
    delete targetSheets.LOG_Internal;
    expect(set('new-sheet').code).toBe('INVALID_TARGET_SCHEMA');
    targetSheets.LOG_Internal = log;
    targetSheets.DASHBOARD_STOK.rows[0][4] = 'wrong';
    expect(set('new-sheet').code).toBe('INVALID_TARGET_SCHEMA');
    targetSheets.DASHBOARD_STOK.rows[0][4] = 'DASHBOARD_STOK-4';
    targetSheets.STOK_PER_VENDOR_FIN.rows[0].push('Vendor A');
    expect(set('new-sheet').code).toBe('INVALID_TARGET_SCHEMA');
    targetSheets.REJECT_PER_VENDOR_FIN.rows[0].push('Vendor A');
    gas.properties.INVENTORY_COMMIT_FENCE = 'pending';
    expect(set('new-sheet').code).toBe('PENDING_UNKNOWN');
    delete gas.properties.INVENTORY_COMMIT_FENCE;
    const before = JSON.stringify(targetSheets);
    expect(set('new-sheet')).toMatchObject({ status: 'success', data: { sheetId: 'new-sheet', targetGeneration: 'generation-1' } });
    expect(JSON.stringify(targetSheets)).toBe(before);
    expect(gas.state.batches).toBe(0);
    expect(call('GET_TARGET_SPREADSHEET').data).toMatchObject({ sheetId: 'new-sheet', targetGeneration: 'generation-1' });
    expect(call('SET_TARGET_SPREADSHEET', { sheetId: 'new-sheet', expectedTargetGeneration: 'generation-1' }).data.targetGeneration).toBe('generation-1');
    expect(set('new-sheet').code).toBe('TARGET_CHANGED');
  });

  it('fences old or unbound writes and serializes reads and switches', () => {
    const { gas, call } = fixture();
    expect(call('GET_DATA_DASHBOARD', {}, 'bot').data.targetGeneration).toBe('0');
    expect(call('READ_FORM_SHEET', { worksheet: 'DASHBOARD_STOK', existsOnly: true }, 'form').detail.targetGeneration).toBe('0');
    const original = gas.targets['test-sheet'].getSheetByName;
    let racingResult = '';
    gas.targets['test-sheet'].getSheetByName = (name: string) => {
      if (!racingResult) racingResult = call('SET_TARGET_SPREADSHEET', { sheetId: 'new-sheet', expectedTargetGeneration: '0' }).code;
      return original(name);
    };
    expect(call('GET_DATA_DASHBOARD', {}, 'bot').data.targetGeneration).toBe('0');
    expect(racingResult).toBe('LOCK_TIMEOUT');
    gas.targets['test-sheet'].getSheetByName = original;
    expect(call('SET_TARGET_SPREADSHEET', { sheetId: 'new-sheet', expectedTargetGeneration: '0' }).status).toBe('success');
    expect(call('LOG_INTERNAL', { noTransaksi: 'new', expectedTargetGeneration: 'generation-1' }, 'form').code).not.toBe('TARGET_CHANGED');
    for (const expectedTargetGeneration of [undefined, '0']) {
      expect(call('LOG_INTERNAL', { noTransaksi: 'old', expectedTargetGeneration }, 'form').code).toBe('TARGET_CHANGED');
    }
    gas.state.locked = true;
    expect(call('SET_TARGET_SPREADSHEET', { sheetId: 'test-sheet', expectedTargetGeneration: 'generation-1' }).code).toBe('LOCK_TIMEOUT');
    expect(call('LOG_INTERNAL', { noTransaksi: 'locked', expectedTargetGeneration: 'generation-1' }, 'form').code).toBe('LOCK_TIMEOUT');
    expect(call('GET_DATA_DASHBOARD', {}, 'bot').code).toBe('LOCK_TIMEOUT');
    gas.state.locked = false;
    expect(gas.state.batches).toBe(0);
    expect(call('SET_TARGET_SPREADSHEET', { sheetId: 'test-sheet', expectedTargetGeneration: 'generation-1' }).data.targetGeneration).toBe('generation-2');
    expect(call('LOG_INTERNAL', { noTransaksi: 'old-again', expectedTargetGeneration: '0' }, 'form').code).toBe('TARGET_CHANGED');
  });
});
