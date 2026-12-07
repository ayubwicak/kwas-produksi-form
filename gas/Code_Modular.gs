// Code_Modular.gs — Google Apps Script Mutasi Tertutup (Closed-Loop Inventory Engine)
// CV Karya Wahana Sentosa — Implementasi Spesifikasi Teknis Level Produksi
// Kepatuhan: Exact mapping, atomic transactions, strict validation

/**
 * ============================================================================
 * 1. KONSTANTA GLOBAL & PEMETAAN KOLOM (EXACT MAPPING)
 * ============================================================================
 */

/**
 * Konfigurasi Posisi Kolom pada Sheet DASHBOARD_STOK (1-indexed)
 * Sesuai urutan header:
 * Kolom A: Kode Raw Body
 * Kolom B: Nama Produk
 * Kolom C: Barang di Vendor Pre-Finishing (Formula SUMIF)
 * Kolom D: Barang di Vendor Finishing (Formula SUMIF)
 * Kolom E: Sanding
 * Kolom F: PreFinishing
 * Kolom G-H: Finishing MR DIY / Pendopo
 * Kolom I-J: SiapPacking MR DIY / Pendopo
 * Kolom K-L: Packing MR DIY / Pendopo
 * Kolom M: Reject Vendor Finishing (Formula SUMIF)
 * Kolom N: Total Aset Barang (Formula Total)
 */
const DASHBOARD_CONFIG = {
  SHEET_NAME: "DASHBOARD_STOK",
  HEADER_ROW: 1,
  DATA_START_ROW: 2,
  COLUMNS: {
    KODE_RB: 1,            // Kolom A
    NAMA_PRODUK: 2,        // Kolom B
    VENDOR_PRE_TOTAL: 3,   // Kolom C (Barang di Vendor Pre-Finishing)
    VENDOR_FIN_TOTAL: 4,   // Kolom D (Barang di Vendor Finishing)
    WIP_SANDING: 5,        // Kolom E
    WIP_PREFINISHING: 6,   // Kolom F
    WIP_FINISHING_MRDIY: 7,
    WIP_FINISHING_PENDOPO: 8,
    WIP_SIAP_PACKING_MRDIY: 9,
    WIP_SIAP_PACKING_PENDOPO: 10,
    WIP_PACKING_MRDIY: 11,
    WIP_PACKING_PENDOPO: 12,
    TOTAL_REJECT: 13,
    TOTAL_ASET: 14
  }
};

/**
 * Normalisasi Alias Tahapan Internal ke Indeks Kolom DASHBOARD_STOK
 */
const INTERNAL_STAGE_MAP = {
  "SANDING": DASHBOARD_CONFIG.COLUMNS.WIP_SANDING,
  "AMPLAS": DASHBOARD_CONFIG.COLUMNS.WIP_SANDING,

  "PREFIN": DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING,
  "PREFINISHING": DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING,
  "PRE-FINISHING": DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING,

  "FIN": "FINISHING",
  "FINISHING": "FINISHING",

  "SIAPPACKING": "SIAPPACKING",
  "SIAP PACKING": "SIAPPACKING",
  "SIAP-PACKING": "SIAPPACKING",

  "PACK": "PACKING",
  "PACKING": "PACKING"
};

const INTERNAL_STAGE_TRANSITIONS = {
  "SANDING": "PREFINISHING",
  "PREFINISHING": "FINISHING",
  "FINISHING": "SIAPPACKING",
  "SIAPPACKING": "PACKING"
};

var FINISHING_CATEGORY_COLUMNS = {
  "MR DIY": {
    FINISHING: DASHBOARD_CONFIG.COLUMNS.WIP_FINISHING_MRDIY,
    SIAPPACKING: DASHBOARD_CONFIG.COLUMNS.WIP_SIAP_PACKING_MRDIY,
    PACKING: DASHBOARD_CONFIG.COLUMNS.WIP_PACKING_MRDIY
  },
  "PENDOPO": {
    FINISHING: DASHBOARD_CONFIG.COLUMNS.WIP_FINISHING_PENDOPO,
    SIAPPACKING: DASHBOARD_CONFIG.COLUMNS.WIP_SIAP_PACKING_PENDOPO,
    PACKING: DASHBOARD_CONFIG.COLUMNS.WIP_PACKING_PENDOPO
  }
};

/**
 * Konfigurasi Sheet STOK_PER_VENDOR_PRE. Kolom vendor dibaca dari header.
 */
const VENDOR_PRE_CONFIG = {
  SHEET_NAME: "STOK_PER_VENDOR_PRE",
  HEADER_ROW: 1,
  KODE_RB_COL: 1
};

/**
 * Konfigurasi Sheet STOK_PER_VENDOR_FIN. Kolom vendor dibaca dari header.
 */
const VENDOR_FIN_CONFIG = {
  SHEET_NAME: "STOK_PER_VENDOR_FIN",
  HEADER_ROW: 1,
  KODE_RB_COL: 1
};

/**
 * Konfigurasi Sheet Matriks Akumulasi Reject per Vendor Finishing
 */
const REJECT_VENDOR_FIN_CONFIG = {
  SHEET_NAME: "REJECT_PER_VENDOR_FIN",
  HEADER_ROW: 1,
  KODE_RB_COL: 1,
  NAMA_PRODUK_COL: 2
};

/**
 * ============================================================================
 * 2. STANDARD ERROR CODES (ENUM)
 * ============================================================================
 */

const ERROR_CODES = {
  INVALID_PAYLOAD: "Struktur JSON data permintaan tidak valid.",
  LOCK_TIMEOUT: "Sistem sedang sibuk memproses transaksi lain. Coba lagi dalam beberapa detik.",
  PRODUCT_NOT_FOUND: "Kode produk tidak terdaftar dalam database master.",
  INVALID_STAGE: "Nama tahapan stasiun tidak dikenali sistem.",
  VENDOR_NOT_FOUND: "Nama vendor tidak terdaftar di sheet matriks.",
  INSUFFICIENT_STOCK: "Stok barang di pos asal tidak mencukupi untuk mutasi.",
  EXCESSIVE_RETURN: "Kuantitas penerimaan melebihi saldo barang yang ada di vendor.",
  NEGATIVE_QUANTITY: "Kuantitas transaksi harus bernilai angka positif lebih dari nol.",
  SHEET_NOT_FOUND: "Sheet target tidak ditemukan di spreadsheet.",
  COLUMN_NOT_FOUND: "Kolom target tidak ditemukan di sheet."
};

/**
 * ============================================================================
 * 3. UTILITY FUNCTIONS (HELPER)
 * ============================================================================
 */
var inventoryTransaction = null;
var inventoryResponse = null;

// All writes are planned in memory; only the final Sheets API batch touches the workbook.
function inventoryCellValue(value, formula) {
  if (formula) return { formulaValue: value };
  if (value === "" || value === null || value === undefined) return null;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new Error("Invalid cell value");
    return { numberValue: value };
  }
  if (typeof value === "boolean") return { boolValue: value };
  if (value instanceof Date) value = value.toISOString();
  return { stringValue: String(value) };
}

function inventoryCanonical(value) {
  if (Array.isArray(value)) return "[" + value.map(inventoryCanonical).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(function(key) {
      return JSON.stringify(key) + ":" + inventoryCanonical(value[key]);
    }).join(",") + "}";
  }
  return JSON.stringify(value);
}

function inventoryHash(value) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256, inventoryCanonical(value), Utilities.Charset.UTF_8
  ));
}
function inventoryScope(action, data) {
  function normalize(value) { return String(value || "").trim().toUpperCase(); }
  var skus = action === "SET_INVENTORY_INITIAL_BALANCES" && Array.isArray(data.items)
    ? data.items.map(function(item) { return normalize(item && item.kodeRawBody); })
    : [normalize(data.kodeRawBody || data.sku)];
  var vendors = [normalize(data.vendor || data.namaVendor)].filter(String);
  if (action === "LOG_PRE_FINISHING" && /^(MAMPIR|LANJUT)$/.test(normalize(data.aksi))) vendors.push("INHOUSE");
  var category = normalizeFinishingCategory(data.finishingCategory ||
    (action === "LOG_FINISHING" ? data.buyer : data.warna));
  if (category && ["LOG_INTERNAL", "LOG_FINISHING", "LOG_PENJUALAN"].indexOf(action) !== -1) {
    return { skus: skus.filter(String), vendors: vendors, category: category,
      qty: parseInputQuantity(data.qty) };
  }
  return { skus: skus.filter(String), vendors: vendors };
}


function inventoryPlanSpreadsheet(real, transaction) {
  var sheets = {};
  var usedIds = {};
  real.getSheets().forEach(function(sheet) { usedIds[sheet.getSheetId()] = true; });

  function guarded(fn) {
    return function() {
      try { return fn.apply(this, arguments); }
      catch (error) { transaction.failed = true; throw error; }
    };
  }

  function planSheet(base, name, id) {
    var maxRows = base ? base.getMaxRows() : 1000;
    var maxCols = base ? base.getMaxColumns() : 26;
    var lastRow = base ? base.getLastRow() : 0;
    var lastCol = base ? base.getLastColumn() : 0;
    var values = lastRow && lastCol ? base.getRange(1, 1, lastRow, lastCol).getValues() : [];
    var formulas = lastRow && lastCol ? base.getRange(1, 1, lastRow, lastCol).getFormulas() : [];

    function ensureSize(row, col) {
      if (row > maxRows) {
        transaction.requests.push({ appendDimension: { sheetId: id, dimension: "ROWS", length: row - maxRows } });
        maxRows = row;
      }
      if (col > maxCols) {
        transaction.requests.push({ appendDimension: { sheetId: id, dimension: "COLUMNS", length: col - maxCols } });
        maxCols = col;
      }
    }
    function usedRow() {
      for (var r = values.length - 1; r >= 0; r--) {
        for (var c = 0; c < (values[r] || []).length; c++) {
          if (values[r][c] !== "" && values[r][c] != null || formulas[r] && formulas[r][c]) return r + 1;
        }
      }
      return 0;
    }
    function usedCol() {
      var max = 0;
      values.forEach(function(row, r) {
        row.forEach(function(value, c) {
          if (value !== "" && value != null || formulas[r] && formulas[r][c]) max = Math.max(max, c + 1);
        });
      });
      return max;
    }
    function range(row, col, height, width) {
      if (typeof row === "string") {
        var match = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/i.exec(row);
        if (!match) throw new Error("Unsupported range");
        function index(letters) {
          return letters.toUpperCase().split("").reduce(function(n, letter) { return n * 26 + letter.charCodeAt(0) - 64; }, 0);
        }
        col = index(match[1]); row = Number(match[2]);
        width = match[3] ? index(match[3]) - col + 1 : 1;
        height = match[4] ? Number(match[4]) - row + 1 : 1;
      }
      height = height || 1; width = width || 1;
      if (row < 1 || col < 1 || height < 1 || width < 1) throw new Error("Invalid range");
      function read(source) {
        return Array.from({ length: height }, function(_, r) {
          return Array.from({ length: width }, function(_, c) {
            var line = source[row - 1 + r];
            return line && line[col - 1 + c] != null ? line[col - 1 + c] : "";
          });
        });
      }
      function write(input, isFormula) {
        if (input.length !== height || input.some(function(line) { return line.length !== width; })) throw new Error("Invalid dimensions");
        ensureSize(row + height - 1, col + width - 1);
        var rows = input.map(function(line, r) {
          return { values: line.map(function(value, c) {
            var cell = inventoryCellValue(value, isFormula);
            var ri = row - 1 + r, ci = col - 1 + c;
            if (!values[ri]) values[ri] = [];
            if (!formulas[ri]) formulas[ri] = [];
            values[ri][ci] = isFormula ? "" : value;
            formulas[ri][ci] = isFormula ? value : "";
            return cell ? { userEnteredValue: cell } : {};
          }) };
        });
        transaction.requests.push({ updateCells: {
          start: { sheetId: id, rowIndex: row - 1, columnIndex: col - 1 },
          rows: rows, fields: "userEnteredValue"
        } });
        transaction.touched[name] = true;
      }
      var api = {
        getValues: guarded(function() { return read(values); }),
        getValue: guarded(function() {
          var value = read(values)[0][0];
          var stockCell = row >= 2 && (
            name === DASHBOARD_CONFIG.SHEET_NAME && col >= 5 && col <= 12 ||
            [VENDOR_PRE_CONFIG.SHEET_NAME, VENDOR_FIN_CONFIG.SHEET_NAME, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME].indexOf(name) !== -1 && col >= 3
          );
          if (stockCell && value !== "" &&
              ((typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value.trim()))) ||
               !Number.isSafeInteger(Number(value)) || Number(value) < 0)) {
            throw new Error("Invalid stock");
          }
          return value;
        }),
        getFormula: guarded(function() { return read(formulas)[0][0]; }),
        setValue: guarded(function(value) { write([[value]], false); return api; }),
        setValues: guarded(function(input) { write(input, false); return api; }),
        setFormula: guarded(function(value) { write([[value]], true); return api; }),
        clearContent: guarded(function() {
          write(Array.from({ length: height }, function() { return Array(width).fill(""); }), false);
          return api;
        }),
        setFontWeight: guarded(function(weight) {
          ensureSize(row + height - 1, col + width - 1);
          transaction.requests.push({ repeatCell: {
            range: { sheetId: id, startRowIndex: row - 1, endRowIndex: row - 1 + height,
              startColumnIndex: col - 1, endColumnIndex: col - 1 + width },
            cell: { userEnteredFormat: { textFormat: { bold: weight === "bold" } } },
            fields: "userEnteredFormat.textFormat.bold"
          } });
          return api;
        }),
        setBackground: guarded(function(color) {
          if (!/^#[0-9a-f]{6}$/i.test(color)) throw new Error("Invalid color");
          ensureSize(row + height - 1, col + width - 1);
          transaction.requests.push({ repeatCell: {
            range: { sheetId: id, startRowIndex: row - 1, endRowIndex: row - 1 + height,
              startColumnIndex: col - 1, endColumnIndex: col - 1 + width },
            cell: { userEnteredFormat: { backgroundColor: {
              red: parseInt(color.slice(1, 3), 16) / 255,
              green: parseInt(color.slice(3, 5), 16) / 255,
              blue: parseInt(color.slice(5, 7), 16) / 255
            } } }, fields: "userEnteredFormat.backgroundColor"
          } });
          return api;
        })
      };
      return api;
    }
    return {
      getName: function() { return name; },
      getSheetId: function() { return id; },
      getLastRow: guarded(usedRow),
      getLastColumn: guarded(usedCol),
      getMaxColumns: function() { return maxCols; },
      getRange: guarded(range),
      appendRow: guarded(function(row) { range(usedRow() + 1, 1, 1, row.length).setValues([row]); }),
      deleteRow: guarded(function(row) {
        transaction.requests.push({ deleteDimension: { range: { sheetId: id, dimension: "ROWS", startIndex: row - 1, endIndex: row } } });
        values.splice(row - 1, 1); formulas.splice(row - 1, 1); maxRows--;
        transaction.touched[name] = true;
      }),
      deleteColumn: guarded(function(col) {
        transaction.requests.push({ deleteDimension: { range: { sheetId: id, dimension: "COLUMNS", startIndex: col - 1, endIndex: col } } });
        values.forEach(function(row) { row.splice(col - 1, 1); });
        formulas.forEach(function(row) { row.splice(col - 1, 1); });
        maxCols--; transaction.touched[name] = true;
      })
    };
  }
  return {
    getSpreadsheetLocale: guarded(function() { return real.getSpreadsheetLocale(); }),
    getSheetByName: guarded(function(name) {
      if (sheets[name]) return sheets[name];
      var base = real.getSheetByName(name);
      return base ? (sheets[name] = planSheet(base, name, base.getSheetId())) : null;
    }),
    insertSheet: guarded(function(name) {
      if (this.getSheetByName(name)) throw new Error("Sheet already exists");
      var id;
      do { id = Math.floor(Math.random() * 2000000000); } while (usedIds[id]);
      usedIds[id] = true;
      transaction.requests.push({ addSheet: { properties: { sheetId: id, title: name } } });
      return (sheets[name] = planSheet(null, name, id));
    })
  };
}
// Run once from the Apps Script editor after enabling the Sheets advanced service.
// Existing sheets and data are not modified; an uncertain result leaves the fence set.
function initializeInventoryLedger() {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); }
  catch (error) { return jsonResponse({ status: "error", code: "LOCK_TIMEOUT", message: ERROR_CODES.LOCK_TIMEOUT }); }
  try {
    var properties = PropertiesService.getScriptProperties();
    if (properties.getProperty("INVENTORY_COMMIT_FENCE")) {
      return jsonResponse({ status: "error", code: "PENDING_UNKNOWN", message: "Rekonsiliasi fence diperlukan." });
    }
    var ss = getTargetSpreadsheet();
    if (ss.getSheetByName("INVENTORY_LEDGER")) {
      return jsonResponse({ status: "error", code: "LEDGER_EXISTS", message: "Ledger sudah tersedia dan tidak diubah." });
    }
    var ids = {};
    ss.getSheets().forEach(function(sheet) { ids[sheet.getSheetId()] = true; });
    var id;
    do { id = Math.floor(Math.random() * 2000000000); } while (ids[id]);
    properties.setProperty("INVENTORY_COMMIT_FENCE", JSON.stringify({ action: "INITIALIZE_LEDGER" }));
    try {
      Sheets.Spreadsheets.batchUpdate({ requests: [
        { addSheet: { properties: { sheetId: id, title: "INVENTORY_LEDGER" } } },
        { updateCells: { start: { sheetId: id, rowIndex: 0, columnIndex: 0 },
          rows: [{ values: ["ID", "HASH", "ACTION", "RESPONSE", "SCOPE"].map(function(value) {
            return { userEnteredValue: { stringValue: value } };
          }) }], fields: "userEnteredValue" } }
      ] }, ss.getId());
    } catch (error) {
      return jsonResponse({ status: "error", code: "PENDING_UNKNOWN", message: "Hasil inisialisasi belum pasti dan memerlukan rekonsiliasi." });
    }
    properties.deleteProperty("INVENTORY_COMMIT_FENCE");
    return jsonResponse({ status: "success", code: "OK", message: "Ledger inventori disiapkan." });
  } catch (error) {
    return jsonResponse({ status: "error", code: "SYSTEM_ERROR", message: "Inisialisasi ledger gagal." });
  } finally {
    lock.releaseLock();
  }
}


// The fence is persistent across executions. An uncertain API response is never retried automatically.
// Reconcile under maintenance: stop all writers, establish that the old request cannot
// still commit, and compare ledger, journal and balances. Only then may an administrator
// remove INVENTORY_COMMIT_FENCE. A missing ledger row alone is not proof of failure.
function runInventoryAction(action, payload, handler) {
  var data = payload && payload.data;
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      typeof data.noTransaksi !== "string" || !data.noTransaksi.trim()) {
    return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "ID transaksi stabil wajib diisi." });
  }
  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); }
  catch (error) { return jsonResponse({ status: "error", code: "LOCK_TIMEOUT", message: ERROR_CODES.LOCK_TIMEOUT }); }
  try {
    var properties = PropertiesService.getScriptProperties();
    if (properties.getProperty("INVENTORY_COMMIT_FENCE")) {
      return jsonResponse({ status: "error", code: "PENDING_UNKNOWN", message: "Transaksi tertunda memerlukan rekonsiliasi sebelum penulisan." });
    }
    // Legacy requests are accepted only until the first switch. Afterwards every
    // writer must carry the generation captured before its work was queued.
    var generation = properties.getProperty("TARGET_GENERATION") || "0";
    if ((data.expectedTargetGeneration != null && data.expectedTargetGeneration !== generation) ||
        (generation !== "0" && data.expectedTargetGeneration !== generation)) {
      return jsonResponse({ status: "error", code: "TARGET_CHANGED", message: "Spreadsheet telah berubah; muat ulang dan periksa transaksi." });
    }
    var real = getTargetSpreadsheet();
    var ledger = real.getSheetByName("INVENTORY_LEDGER");
    if (!ledger) return jsonResponse({ status: "error", code: "LEDGER_NOT_FOUND", message: "Ledger inventori belum disiapkan." });
    var header = ledger.getRange(1, 1, 1, 5).getValues()[0];
    if (header.join("|") !== "ID|HASH|ACTION|RESPONSE|SCOPE") {
      return jsonResponse({ status: "error", code: "INVALID_LEDGER", message: "Struktur ledger inventori tidak valid." });
    }
    var id = JSON.stringify([action === "ROLLBACK_TRANSACTION" ? "rollback" : "transaction", data.noTransaksi.trim()]);
    var hash = inventoryHash({ action: action, data: data });
    var rows = ledger.getLastRow() > 1 ? ledger.getRange(2, 1, ledger.getLastRow() - 1, 5).getValues() : [];
    for (var i = 0; i < rows.length; i++) {
      if (String(rows[i][0]) !== id) continue;
      if (rows[i][1] !== hash) return jsonResponse({ status: "error", code: "IDEMPOTENCY_CONFLICT", message: "ID transaksi sudah digunakan untuk data berbeda." });
      if (action !== "ROLLBACK_TRANSACTION" && rows.some(function(row) {
        return String(row[0]) === JSON.stringify(["rollback", data.noTransaksi.trim()]);
      })) return jsonResponse({ status: "error", code: "ALREADY_VOID", message: "Transaksi ini sudah dibatalkan." });
      var previous = JSON.parse(rows[i][3]);
      previous.duplicate = true;
      return jsonResponse(previous);
    }
    if (action === "ROLLBACK_TRANSACTION") {
      var originalId = JSON.stringify(["transaction", data.noTransaksi.trim()]);
      var original = -1;
      for (var r = 0; r < rows.length; r++) {
        if (String(rows[r][0]) === originalId) original = r;
      }
      var originalScope = original < 0 ? null : JSON.parse(rows[original][4]);
      for (var b = original + 1; b < rows.length; b++) {
        var boundaryAction = String(rows[b][2]);
        if (["RESET_INVENTORY_BALANCES", "SETUP_TRANSACTION_FLOW", "SET_INVENTORY_INITIAL_BALANCES",
          "SET_VENDOR_MATRIX", "DELETE_PRODUCT", "DELETE_VENDOR"].indexOf(boundaryAction) === -1) continue;
        var boundaryScope = JSON.parse(rows[b][4]);
        var uncertain = !originalScope || !Array.isArray(originalScope.skus) || !originalScope.skus.length ||
          !Array.isArray(originalScope.vendors);
        var affectsAll = boundaryAction === "RESET_INVENTORY_BALANCES" || boundaryAction === "SETUP_TRANSACTION_FLOW";
        var affectsSku = (boundaryAction === "SET_INVENTORY_INITIAL_BALANCES" || boundaryAction === "SET_VENDOR_MATRIX" || boundaryAction === "DELETE_PRODUCT") &&
          (!Array.isArray(boundaryScope.skus) || !boundaryScope.skus.length ||
            originalScope && originalScope.skus.some(function(sku) { return boundaryScope.skus.indexOf(sku) !== -1; }));
        var affectsVendor = boundaryAction === "DELETE_VENDOR" &&
          (!Array.isArray(boundaryScope.vendors) || !boundaryScope.vendors.length ||
            originalScope && originalScope.vendors.some(function(vendor) { return boundaryScope.vendors.indexOf(vendor) !== -1; }));
        if (uncertain || affectsAll || affectsSku || affectsVendor) {
          return jsonResponse({ status: "error", code: "ROLLBACK_RECONCILIATION_REQUIRED",
            message: "Transaksi mendahului perubahan terkait dan memerlukan rekonsiliasi." });
        }
      }
      var txOriginal = original < 0 ? null : { action: String(rows[original][2]), scope: originalScope };
    }
    var tx = { requests: [], touched: {}, failed: false, original: typeof txOriginal === "undefined" ? null : txOriginal };
    tx.spreadsheet = inventoryPlanSpreadsheet(real, tx);
    inventoryTransaction = tx;
    inventoryResponse = null;
    var result = handler(payload);
    var response = inventoryResponse;
    inventoryTransaction = null;
    if (tx.failed || !response) return jsonResponse({ status: "error", code: "SYSTEM_ERROR", message: "Transaksi tidak dapat disiapkan." });
    if (response.status !== "success") return result;
    if (tx.errorResponse) return jsonResponse(tx.errorResponse);
    var journalNames = {
      LOG_PENJUALAN: ["LOG_Penjualan", "PENJUALAN"],
      LOG_INTERNAL: ["LOG_Internal"],
      LOG_PRE_FINISHING: ["LOG_PreFinishing", "LOG_PRE_FINISHING"],
      LOG_FINISHING: ["LOG_Finishing", "LOG_FINISHING"],
      LOG_REJECT: ["LOG_REJECT"],
      SET_INVENTORY_INITIAL_BALANCES: ["LOG_Internal", "MUTASI_INTERNAL"]
    };
    if (journalNames[action] && !journalNames[action].some(function(name) { return tx.touched[name]; })) {
      return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: "Jurnal transaksi tidak tersedia." });
    }
    var ledgerPlan = tx.spreadsheet.getSheetByName("INVENTORY_LEDGER");
    var scope = inventoryScope(action, data);
    if (tx.audit) scope.audit = tx.audit;
    ledgerPlan.getRange(ledgerPlan.getLastRow() + 1, 1, 1, 5).setValues([[id, hash, action, JSON.stringify(response), JSON.stringify(scope)]]);
    properties.setProperty("INVENTORY_COMMIT_FENCE", JSON.stringify({ id: id, hash: hash }));
    try {
      Sheets.Spreadsheets.batchUpdate({ requests: tx.requests }, real.getId());
    } catch (error) {
      return jsonResponse({ status: "error", code: "PENDING_UNKNOWN", message: "Hasil transaksi belum pasti dan memerlukan rekonsiliasi." });
    }
    properties.deleteProperty("INVENTORY_COMMIT_FENCE");
    return result;
  } catch (error) {
    return jsonResponse({ status: "error", code: "SYSTEM_ERROR", message: "Transaksi tidak dapat diproses." });
  } finally {
    inventoryTransaction = null;
    inventoryResponse = null;
    lock.releaseLock();
  }
}


function jsonResponse(obj) {
  if (obj && obj.code === "SYSTEM_ERROR") obj.message = "Terjadi kesalahan sistem.";
  if (inventoryTransaction) {
    inventoryResponse = obj;
    if (obj && obj.status === "error") inventoryTransaction.errorResponse = obj;
  }
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getFormattedToday() {
  var now = new Date();
  var d = ("0" + now.getDate()).slice(-2);
  var m = ("0" + (now.getMonth() + 1)).slice(-2);
  var y = now.getFullYear();
  return d + "/" + m + "/" + y;
}

/**
 * Helper: Mencari indeks kolom berdasarkan header di Baris 1 (1-indexed dinamis)
 */
function findColumnByHeader(sheet, headerName) {
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  var target = String(headerName).trim().toUpperCase();
  for (var c = 0; c < headers.length; c++) {
    if (String(headers[c]).trim().toUpperCase() === target) {
      return c + 1;
    }
  }
  return -1;
}

function validateQuantity(qty) {
  if (typeof qty !== "number" || !Number.isSafeInteger(qty) || qty <= 0) {
    return { valid: false, code: "NEGATIVE_QUANTITY" };
  }
  return { valid: true };
}

function parseInputQuantity(value) {
  if (typeof value !== "number" &&
      (typeof value !== "string" || !/^\d+$/.test(value.trim()))) return 0;
  var qty = Number(value);
  return validateQuantity(qty).valid ? qty : 0;
}

function getTargetSpreadsheet() {
  if (inventoryTransaction) return inventoryTransaction.spreadsheet;
  var id = String(PropertiesService.getScriptProperties().getProperty("SHEET_ID") || "").trim();
  if (!id) throw new Error("Script Property SHEET_ID belum diatur.");
  return SpreadsheetApp.openById(id);
}

// The current workbook supplies the established fixed-column schema. Vendor
// columns are dynamic, so their names may differ between companies.
function validateTargetSpreadsheet(current, target) {
  var fixed = {
    DASHBOARD_STOK: 14, VENDOR_MASTER: 6, DB_Master: 2,
    LOG_Internal: 9, LOG_PreFinishing: 10, LOG_Finishing: 10,
    LOG_REJECT: 9, LOG_Penjualan: 8
  };
  var matrices = ["STOK_PER_VENDOR_PRE", "STOK_PER_VENDOR_FIN", "REJECT_PER_VENDOR_FIN"];
  var names = Object.keys(fixed).concat(matrices, ["INVENTORY_LEDGER"]);
  for (var i = 0; i < names.length; i++) {
    var name = names[i], source = current.getSheetByName(name), sheet = target.getSheetByName(name);
    if (!source || !sheet) return false;
    var width = name === "INVENTORY_LEDGER" ? 5 : (fixed[name] || 2);
    if (source.getLastColumn() < width || sheet.getLastColumn() < width) return false;
    var expected = source.getRange(1, 1, 1, width).getValues()[0].map(function(v) { return String(v).trim(); });
    var actual = sheet.getRange(1, 1, 1, width).getValues()[0].map(function(v) { return String(v).trim(); });
    if (expected.some(function(v, index) { return !v || v !== actual[index]; })) return false;
    if (name === "INVENTORY_LEDGER" && actual.join("|") !== "ID|HASH|ACTION|RESPONSE|SCOPE") return false;
    if (matrices.indexOf(name) !== -1 && sheet.getLastColumn() > 2) {
      var vendors = sheet.getRange(1, 3, 1, sheet.getLastColumn() - 2).getValues()[0].map(function(v) {
        return String(v).trim().toUpperCase();
      });
      if (vendors.some(function(v, index) { return !v || vendors.indexOf(v) !== index; })) return false;
    }
  }
  var fin = target.getSheetByName("STOK_PER_VENDOR_FIN");
  var reject = target.getSheetByName("REJECT_PER_VENDOR_FIN");
  var finNames = fin.getLastColumn() > 2 ? fin.getRange(1, 3, 1, fin.getLastColumn() - 2).getValues()[0] : [];
  var rejectNames = reject.getLastColumn() > 2 ? reject.getRange(1, 3, 1, reject.getLastColumn() - 2).getValues()[0] : [];
  return finNames.map(String).map(function(v) { return v.trim().toUpperCase(); }).sort().join("|") ===
    rejectNames.map(String).map(function(v) { return v.trim().toUpperCase(); }).sort().join("|");
}

function handleTargetSpreadsheet(payload, set) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); }
  catch (error) { return jsonResponse({ status: "error", code: "LOCK_TIMEOUT", message: ERROR_CODES.LOCK_TIMEOUT }); }
  try {
    var properties = PropertiesService.getScriptProperties();
    var currentId = properties.getProperty("SHEET_ID") || "";
    var generation = properties.getProperty("TARGET_GENERATION") || "0";
    if (!set) return jsonResponse({ status: "success", data: { sheetId: currentId, targetGeneration: generation } });
    var data = payload.data || {};
    if (typeof data.sheetId !== "string" || !/^[A-Za-z0-9_-]+$/.test(data.sheetId)) {
      return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "ID spreadsheet tidak valid." });
    }
    if (properties.getProperty("INVENTORY_COMMIT_FENCE")) {
      return jsonResponse({ status: "error", code: "PENDING_UNKNOWN", message: "Rekonsiliasi fence diperlukan sebelum mengganti spreadsheet." });
    }
    if (data.expectedTargetGeneration !== generation) {
      return jsonResponse({ status: "error", code: "TARGET_CHANGED", message: "Target telah berubah; muat ulang sebelum mengganti." });
    }
    if (data.sheetId === currentId) return jsonResponse({ status: "success", data: { sheetId: currentId, targetGeneration: generation } });
    var current, target;
    try {
      current = SpreadsheetApp.openById(currentId);
      target = SpreadsheetApp.openById(data.sheetId);
      var access = DriveApp.getFileById(data.sheetId).getAccess(Session.getEffectiveUser());
      if (access !== DriveApp.Permission.OWNER && access !== DriveApp.Permission.EDIT) throw new Error("not writable");
    } catch (error) { return jsonResponse({ status: "error", code: "TARGET_UNAVAILABLE", message: "Spreadsheet tidak dapat dibuka untuk penulisan." }); }
    if (!validateTargetSpreadsheet(current, target)) {
      return jsonResponse({ status: "error", code: "INVALID_TARGET_SCHEMA", message: "Sheet atau header target tidak sesuai dengan skema aktif." });
    }
    generation = Utilities.getUuid();
    properties.setProperties({ SHEET_ID: data.sheetId, TARGET_GENERATION: generation });
    return jsonResponse({ status: "success", data: { sheetId: data.sheetId, targetGeneration: generation } });
  } catch (error) {
    return jsonResponse({ status: "error", code: "SYSTEM_ERROR", message: "Pengaturan target gagal." });
  } finally { lock.releaseLock(); }
}

// Serialize reads with switches so the generation describes the returned data.
function readWithTargetGeneration(handler, payload) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(30000); }
  catch (error) { return jsonResponse({ status: "error", code: "LOCK_TIMEOUT", message: ERROR_CODES.LOCK_TIMEOUT }); }
  try { return handler(payload); }
  finally { lock.releaseLock(); }
}

function hasNonzeroStock(values) {
  return values.some(function(row) {
    return row.some(function(value) {
      return value !== "" && value !== null && (!Number.isFinite(Number(value)) || Number(value) !== 0);
    });
  });
}

function vendorTypeFromMaster(code, typeC, typeD) {
  var normalizedCode = String(code || "").trim().toUpperCase();
  var columnC = String(typeC || "").trim().toUpperCase();
  var columnD = String(typeD || "").trim().toUpperCase();
  var codeType = normalizedCode.indexOf("VPRE") === 0 ? "Pre-Finishing" :
    normalizedCode.indexOf("VFIN") === 0 ? "Finishing" : "";
  var cType = columnC === "PRE-FINISHING" ? "Pre-Finishing" :
    columnC === "FINISHING" ? "Finishing" : "";
  var dType = columnD === "PRE-FINISHING" ? "Pre-Finishing" :
    columnD === "FINISHING" ? "Finishing" : "";
  if ((cType && dType && cType !== dType) ||
      (codeType && cType && codeType !== cType) ||
      (codeType && dType && codeType !== dType)) return "";
  return codeType || cType || dType;
}

function normalizeFinishingCategory(value) {
  var normalized = String(value || "").trim().toUpperCase();
  if (/^(MR\s*DIY|MRDIY|MR\.DIY|DIY)$/.test(normalized)) return "MR DIY";
  if (/^(PENDOPO|PENDPO|PNDP)$/.test(normalized)) return "PENDOPO";
  return "";
}

function getInternalStageColumn(stage, finishingCategory) {
  // INTERNAL_STAGE_MAP menghasilkan indeks numerik untuk Sanding/PreFinishing,
  // tetapi kunci string untuk tahap berwarna. Terima keduanya.
  if (stage === "SANDING" || stage === DASHBOARD_CONFIG.COLUMNS.WIP_SANDING) return DASHBOARD_CONFIG.COLUMNS.WIP_SANDING;
  if (stage === "PREFINISHING" || stage === DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING) return DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING;

  var category = normalizeFinishingCategory(finishingCategory);
  return category && FINISHING_CATEGORY_COLUMNS[category]
    ? FINISHING_CATEGORY_COLUMNS[category][stage] || 0
    : 0;
}

function getFinishingSendSourceColumn(value) {
  var source = String(value || "").trim().toUpperCase();
  if (source === "SANDING" || source === "AMPLAS") {
    return DASHBOARD_CONFIG.COLUMNS.WIP_SANDING;
  }
  if (source === "PREFIN" || source === "PREFINISHING" || source === "PRE-FINISHING") {
    return DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING;
  }
  return 0;
}


function executePreVendorTransit(ss, kodeRB, sourceVendor, targetVendor, qty) {
  if (!inventoryTransaction || ss !== inventoryTransaction.spreadsheet) {
    return { success: false, errorCode: "TRANSACTION_REQUIRED", message: "Mutasi harus melalui transaksi inventori." };
  }
  var qtyCheck = validateQuantity(qty);
  if (!qtyCheck.valid) {
    return { success: false, errorCode: qtyCheck.code, message: ERROR_CODES[qtyCheck.code] };
  }

  var vendorSheet = ss.getSheetByName(VENDOR_PRE_CONFIG.SHEET_NAME);
  if (!vendorSheet) {
    return {
      success: false,
      errorCode: "SHEET_NOT_FOUND",
      message: ERROR_CODES.SHEET_NOT_FOUND + " (" + VENDOR_PRE_CONFIG.SHEET_NAME + ")"
    };
  }

  var sourceName = String(sourceVendor || "").trim().toUpperCase();
  var targetName = String(targetVendor || "").trim().toUpperCase();
  if (!sourceName || !targetName || sourceName === targetName) {
    return {
      success: false,
      errorCode: "INVALID_PAYLOAD",
      message: "Vendor asal dan tujuan transit harus berbeda."
    };
  }

  var sourceCol = findColumnByHeader(vendorSheet, sourceName);
  var targetCol = findColumnByHeader(vendorSheet, targetName);
  if (sourceCol < 3 || targetCol < 3) {
    return {
      success: false,
      errorCode: "VENDOR_NOT_FOUND",
      message: ERROR_CODES.VENDOR_NOT_FOUND + " (" + (sourceCol < 3 ? sourceName : targetName) + ")"
    };
  }

  var productRow = findRowByProductCode(vendorSheet, kodeRB, VENDOR_PRE_CONFIG.KODE_RB_COL);
  if (productRow === -1) {
    return {
      success: false,
      errorCode: "INSUFFICIENT_STOCK",
      message: ERROR_CODES.INSUFFICIENT_STOCK
    };
  }

  var sourceVal = parseInt(vendorSheet.getRange(productRow, sourceCol).getValue()) || 0;
  if (sourceVal < qty) {
    return {
      success: false,
      errorCode: "INSUFFICIENT_STOCK",
      message: ERROR_CODES.INSUFFICIENT_STOCK,
      detail: { kodeRB: kodeRB, stokTersedia: sourceVal, diminta: qty, kekurangan: qty - sourceVal }
    };
  }

  var targetVal = parseInt(vendorSheet.getRange(productRow, targetCol).getValue()) || 0;
  vendorSheet.getRange(productRow, sourceCol).setValue(sourceVal - qty);
  vendorSheet.getRange(productRow, targetCol).setValue(targetVal + qty);

  return {
    success: true,
    sourceRemaining: sourceVal - qty,
    targetCurrent: targetVal + qty
  };
}

/**
 * ============================================================================
 * 4. CORE FUNCTIONS (MAIN ENGINE)
 * ============================================================================
 */

/**
 * Mencari indeks baris (1-indexed) produk berdasarkan Kode Raw Body.
 */
function findRowByProductCode(sheet, kodeRB, colIndex) {
  return findProductRow(sheet, kodeRB, colIndex, DASHBOARD_CONFIG.DATA_START_ROW);
}

function findProductRow(sheet, kodeRB, colIndex, startRow) {
  colIndex = colIndex || 1;
  startRow = startRow || 2;
  var lastRow = sheet.getLastRow();
  if (lastRow < startRow) return -1;
  var numRows = lastRow - startRow + 1;
  var range = sheet.getRange(startRow, colIndex, numRows, 1);
  var values = range.getValues();
  
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]).trim().toUpperCase() === String(kodeRB).trim().toUpperCase()) {
      return startRow + i;
    }
  }
  return -1;
}

/**
 * Mengeksekusi mutasi inventori tertutup dengan validasi saldo ketat.
 */
function executeAtomicStockMutation(ss, kodeRB, sourceCol, targetCol, qty, vendorOptions) {
  if (!inventoryTransaction || ss !== inventoryTransaction.spreadsheet) {
    return { success: false, errorCode: "TRANSACTION_REQUIRED", message: "Mutasi harus melalui transaksi inventori." };
  }
  var qtyCheck = validateQuantity(qty);
  if (!qtyCheck.valid) {
    return {
      success: false,
      errorCode: qtyCheck.code,
      message: ERROR_CODES[qtyCheck.code]
    };
  }

  try {
    var dashboardSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
    if (!dashboardSheet) {
      return {
        success: false,
        errorCode: "SHEET_NOT_FOUND",
        message: ERROR_CODES.SHEET_NOT_FOUND + " (DASHBOARD_STOK)"
      };
    }

    var productRow = findRowByProductCode(dashboardSheet, kodeRB, DASHBOARD_CONFIG.COLUMNS.KODE_RB);
    if (productRow === -1) {
      return {
        success: false,
        errorCode: "PRODUCT_NOT_FOUND",
        message: ERROR_CODES.PRODUCT_NOT_FOUND + " Kode: " + kodeRB
      };
    }

    // Mutasi internal dashboard (kolom ke kolom)
    if (sourceCol > 0 && targetCol > 0) {
      var sourceCell = dashboardSheet.getRange(productRow, sourceCol);
      var targetCell = dashboardSheet.getRange(productRow, targetCol);
      var sourceVal = parseInt(sourceCell.getValue()) || 0;

      if (sourceVal < qty) {
        return {
          success: false,
          errorCode: "INSUFFICIENT_STOCK",
          message: ERROR_CODES.INSUFFICIENT_STOCK,
          detail: {
            kodeRB: kodeRB,
            stokTersedia: sourceVal,
            diminta: qty,
            kekurangan: qty - sourceVal
          }
        };
      }

      sourceCell.setValue(sourceVal - qty);
      var targetVal = parseInt(targetCell.getValue()) || 0;
      targetCell.setValue(targetVal + qty);

      return {
        success: true,
        message: "Mutasi berhasil dari kolom " + sourceCol + " ke kolom " + targetCol,
        sourceRemaining: sourceVal - qty,
        targetCurrent: targetVal + qty
      };
    }

    // Mutasi penjualan keluar (mengurangi stok pack, tanpa target kolom / vendor)
    if (sourceCol > 0 && targetCol === 0 && !vendorOptions) {
      var dashSourceVal = parseInt(dashboardSheet.getRange(productRow, sourceCol).getValue()) || 0;
      if (dashSourceVal < qty) {
        return {
          success: false,
          errorCode: "INSUFFICIENT_STOCK",
          message: ERROR_CODES.INSUFFICIENT_STOCK,
          detail: {
            kodeRB: kodeRB,
            stokTersedia: dashSourceVal,
            diminta: qty,
            kekurangan: qty - dashSourceVal
          }
        };
      }

      dashboardSheet.getRange(productRow, sourceCol).setValue(dashSourceVal - qty);

      return {
        success: true,
        message: "Pengurangan stok berhasil.",
        sourceRemaining: dashSourceVal - qty
      };
    }

    // Penerimaan dari luar tanpa saldo sumber internal (mis. pembelian dari vendor pre).
    if (sourceCol === 0 && targetCol > 0 && !vendorOptions) {
      var incomingTargetVal = parseInt(dashboardSheet.getRange(productRow, targetCol).getValue()) || 0;
      dashboardSheet.getRange(productRow, targetCol).setValue(incomingTargetVal + qty);

      return {
        success: true,
        message: "Penerimaan stok berhasil.",
        targetCurrent: incomingTargetVal + qty
      };
    }

    // Mutasi ke/dari vendor
    if (sourceCol > 0 && targetCol === 0 && vendorOptions) {
      var vendorSheetName = vendorOptions.sheetName;
      var vendorName = (vendorOptions.vendorName || "").toUpperCase();
      var action = (vendorOptions.action || "").toUpperCase();

      var vendorSheet = ss.getSheetByName(vendorSheetName);
      if (!vendorSheet) {
        return {
          success: false,
          errorCode: "SHEET_NOT_FOUND",
          message: ERROR_CODES.SHEET_NOT_FOUND + " (" + vendorSheetName + ")"
        };
      }

      var vendorConfig = vendorSheetName === VENDOR_PRE_CONFIG.SHEET_NAME ? VENDOR_PRE_CONFIG : VENDOR_FIN_CONFIG;
      var vendorCol = findColumnByHeader(vendorSheet, vendorName);

      if (vendorCol < 3) {
        return {
          success: false,
          errorCode: "VENDOR_NOT_FOUND",
          message: ERROR_CODES.VENDOR_NOT_FOUND + " (" + vendorName + ")"
        };
      }

      var vendorProductRow = findRowByProductCode(vendorSheet, kodeRB, vendorConfig.KODE_RB_COL);

      if (action === "KIRIM") {
        var skipDeduct = vendorOptions.skipDeduct === true;
        var dashSourceVal = parseInt(dashboardSheet.getRange(productRow, sourceCol).getValue()) || 0;

        if (!skipDeduct) {
          if (dashSourceVal < qty) {
            return {
              success: false,
              errorCode: "INSUFFICIENT_STOCK",
              message: ERROR_CODES.INSUFFICIENT_STOCK,
              detail: {
                kodeRB: kodeRB,
                stokTersedia: dashSourceVal,
                diminta: qty,
                kekurangan: qty - dashSourceVal
              }
            };
          }
        }

        if (vendorProductRow === -1) {
          vendorProductRow = vendorSheet.getLastRow() + 1;
          vendorSheet.getRange(vendorProductRow, vendorConfig.KODE_RB_COL).setValue(kodeRB);
        }
        if (!skipDeduct) {
          dashboardSheet.getRange(productRow, sourceCol).setValue(dashSourceVal - qty);
        }

        var vendorVal = parseInt(vendorSheet.getRange(vendorProductRow, vendorCol).getValue()) || 0;
        vendorSheet.getRange(vendorProductRow, vendorCol).setValue(vendorVal + qty);

        var msgDeduct = skipDeduct 
          ? " (Bahan vendor: stok internal tidak dipotong)." 
          : " (Stok internal dipotong " + qty + " pcs).";

        return {
          success: true,
          message: "Kirim ke vendor berhasil. Stok " + vendorName + " bertambah " + qty + " pcs" + msgDeduct,
          sourceRemaining: skipDeduct ? dashSourceVal : dashSourceVal - qty,
          vendorCurrent: vendorVal + qty
        };
      }

      if (action === "TERIMA") {
        if (vendorProductRow === -1) {
          return {
            success: false,
            errorCode: "EXCESSIVE_RETURN",
            message: ERROR_CODES.EXCESSIVE_RETURN
          };
        }
        var vendorSourceVal = parseInt(vendorSheet.getRange(vendorProductRow, vendorCol).getValue()) || 0;
        if (vendorSourceVal < qty) {
          return {
            success: false,
            errorCode: "EXCESSIVE_RETURN",
            message: ERROR_CODES.EXCESSIVE_RETURN,
            detail: {
              kodeRB: kodeRB,
              vendor: vendorName,
              stokVendor: vendorSourceVal,
              diminta: qty,
              kekurangan: qty - vendorSourceVal
            }
          };
        }

        var receivingTargetCol = (vendorSheetName === VENDOR_PRE_CONFIG.SHEET_NAME)
          ? DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING
          : vendorOptions.receivingTargetCol;
        if (!receivingTargetCol) {
          return {
            success: false,
            errorCode: "INVALID_PAYLOAD",
            message: "Kategori Warna MR DIY atau Pendopo wajib dipilih saat menerima dari vendor finishing."
          };
        }

        vendorSheet.getRange(vendorProductRow, vendorCol).setValue(vendorSourceVal - qty);

        var dashTargetVal = parseInt(dashboardSheet.getRange(productRow, receivingTargetCol).getValue()) || 0;
        dashboardSheet.getRange(productRow, receivingTargetCol).setValue(dashTargetVal + qty);

        var targetLabel = (vendorSheetName === VENDOR_PRE_CONFIG.SHEET_NAME) ? "PreFinishing" : "SiapPacking";

        return {
          success: true,
          message: "Terima dari vendor berhasil. Stok " + targetLabel + " bertambah " + qty + " pcs.",
          vendorRemaining: vendorSourceVal - qty,
          targetCurrent: dashTargetVal + qty
        };
      }
    }

    return {
      success: false,
      errorCode: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD
    };

  } catch (error) {
    return {
      success: false,
      errorCode: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    };
  }
}

/**
 * ============================================================================
 * 5. WEBHOOK HANDLERS (MAIN ENTRY POINTS)
 * ============================================================================
 */

function doGet(e) {
  return jsonResponse({ status: "active", timestamp: new Date().toISOString() });
}

function doPost(e) {
  var payload;
  try {
    if (!e || !e.postData || !e.postData.contents) throw new Error("invalid request");
    payload = JSON.parse(e.postData.contents);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("invalid request");
    var denial = authorizeGasRequest(payload);
    if (denial !== null) {
      return jsonResponse(denial && denial.status === "error"
        ? denial : { status: "error", code: "UNAUTHORIZED", message: "Akses ditolak." });
    }
  } catch (error) {
    return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: ERROR_CODES.INVALID_PAYLOAD });
  }

  try {
    var action = String(payload.action || "").toUpperCase();


    if (action === "GET_TARGET_SPREADSHEET") {
      return handleTargetSpreadsheet(payload, false);
    } else if (action === "SET_TARGET_SPREADSHEET") {
      return handleTargetSpreadsheet(payload, true);
    } else if (action === "LOG_PENJUALAN") {
      return handleLogPenjualan(payload);
    } else if (action === "LOG_PRE_FINISHING" || action === "LOG_PREFINISHING") {
      return handleLogPreFinishing(payload);
    } else if (action === "LOG_FINISHING") {
      return handleLogFinishing(payload);
    } else if (action === "LOG_INTERNAL") {
      return handleLogInternal(payload);
    } else if (action === "LOG_REJECT") {
      return handleLogReject(payload);
    } else if (action === "ADD_VENDOR") {
      return handleAddVendor(payload);
    } else if (action === "DELETE_VENDOR") {
      return handleDeleteVendor(payload);
    } else if (action === "ADD_PRODUCT") {
      return handleAddProduct(payload);
    } else if (action === "DELETE_PRODUCT") {
      return handleDeleteProduct(payload);
    } else if (action === "READ_FORM_SHEET") {
      return readWithTargetGeneration(handleReadFormSheet, payload);
    } else if (action === "GET_DATA_DASHBOARD") {
      return readWithTargetGeneration(handleGetDataDashboard, payload);
    } else if (action === "ROLLBACK_TRANSACTION") {
      return handleRollbackTransaction(payload);
    } else if (action === "RESET_INVENTORY_BALANCES") {
      return handleResetInventoryBalances(payload);
    } else if (action === "SET_INVENTORY_INITIAL_BALANCES") {
      return handleSetInventoryInitialBalances(payload);
    } else if (action === "SET_VENDOR_MATRIX") {
      return handleSetVendorMatrix(payload);
    } else if (action === "SETUP_TRANSACTION_FLOW") {
      return handleSetupTransactionFlow(payload);
    } else if (action === "REPAIR_DASHBOARD_FORMULAS") {
      return repairAllDashboardFormulas(payload);
    } else {
      return jsonResponse({
        status: "error",
        code: "INVALID_PAYLOAD",
        message: "Action tidak dikenali."
      });
    }

  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/** Hanya sheet yang digunakan form; batas eksplisit mencegah respons besar terpotong. */
function handleReadFormSheet(payload) {
  var data = payload.data || {};
  var allowed = [
    "DASHBOARD_STOK", "VENDOR_MASTER", "STOK_PER_VENDOR_PRE", "STOK_PER_VENDOR_FIN",
    "VENDOR_PRE", "VENDOR_FIN", "Table4", "Table5",
    "LOG_Internal", "LOG_PreFinishing", "LOG_Finishing", "LOG_REJECT", "LOG_Penjualan"
  ];
  if (typeof data.worksheet !== "string" || allowed.indexOf(data.worksheet) < 0 ||
      (data.existsOnly !== true && data.existsOnly !== false)) {
    return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Permintaan sheet tidak diizinkan." });
  }
  var ss = getTargetSpreadsheet();
  var sheet = ss.getSheetByName(data.worksheet);
  var generation = PropertiesService.getScriptProperties().getProperty("TARGET_GENERATION") || "0";
  if (!sheet) return jsonResponse({ status: "success", exists: false, detail: { targetGeneration: generation } });
  if (data.existsOnly) return jsonResponse({ status: "success", exists: true, detail: { targetGeneration: generation } });
  var rows = sheet.getLastRow();
  var cols = Math.min(sheet.getLastColumn(), 702);
  if (rows > 100000 || rows * cols > 1000000) {
    return jsonResponse({ status: "error", code: "SHEET_TOO_LARGE", message: "Worksheet terlalu besar untuk dibaca." });
  }
  var values = rows && cols ? (Sheets.Spreadsheets.Values.get(ss.getId(),
    "'" + data.worksheet + "'!A:ZZ", {
      valueRenderOption: "UNFORMATTED_VALUE", dateTimeRenderOption: "FORMATTED_STRING"
    }).values || []) : [];
  var result = { status: "success", exists: true, values: values, detail: { targetGeneration: generation } };
  if (JSON.stringify(result).length > 5000000) {
    return jsonResponse({ status: "error", code: "SHEET_TOO_LARGE", message: "Worksheet terlalu besar untuk dibaca." });
  }
  return jsonResponse(result);
}

/**
 * Handler: #JUAL (Penjualan ke Buyer)
 */
function handleLogPenjualan(payload) {
  if (!inventoryTransaction) return runInventoryAction("LOG_PENJUALAN", payload, handleLogPenjualan);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeRB = data.kodeRawBody;
  var qty = parseInputQuantity(data.qty);
  var finishingCategory = normalizeFinishingCategory(data.finishingCategory || data.warna);

  if (!kodeRB || qty <= 0) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD
    });
  }
  if (!finishingCategory) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "#JUAL wajib mengisi Warna: MR DIY / Pendopo."
    });
  }

  var result = executeAtomicStockMutation(
    ss,
    kodeRB,
    getInternalStageColumn("PACKING", finishingCategory),
    0,
    qty
  );

  if (!result.success) {
    return jsonResponse({
      status: "error",
      code: result.errorCode,
      message: result.message,
      detail: result.detail || {}
    });
  }

  try {
    var txnSheet = ss.getSheetByName("LOG_Penjualan") || ss.getSheetByName("PENJUALAN");
    if (txnSheet) {
      var lastRow = txnSheet.getLastRow();
      var noTransJual = data.noTransaksi || ("TR-JUAL-" + new Date().getTime());
      txnSheet.getRange(lastRow + 1, 1).setValue(data.tanggal || getFormattedToday());
      txnSheet.getRange(lastRow + 1, 2).setValue(noTransJual);
      txnSheet.getRange(lastRow + 1, 3).setValue(data.kodeRawBody || "");
      txnSheet.getRange(lastRow + 1, 4).setValue(data.namaProduk || "");
      txnSheet.getRange(lastRow + 1, 5).setValue(data.buyer || "");
      txnSheet.getRange(lastRow + 1, 6).setValue(qty);
      txnSheet.getRange(lastRow + 1, 7).setValue(data.pic || "-");
      var saleTag = "[Warna " + finishingCategory + "]";
      var saleNote = String(data.keterangan || "");
      txnSheet.getRange(lastRow + 1, 8).setValue(
        saleNote.indexOf(saleTag) === -1 ? [saleTag, saleNote].filter(String).join(" ") : saleNote
      );
    }
  } catch (e) {
    inventoryTransaction.failed = true;
  }

  return jsonResponse({
    status: "success",
    code: "OK",
    noTransaksi: noTransJual || data.noTransaksi || "",
    stokPackingSisa: result.sourceRemaining,
    message: "Penjualan berhasil dicatat. Stok Packing berkurang " + qty + " pcs."
  });
}

/**
 * Handler: #INT (Sanding -> PreFinishing -> Finishing -> SiapPacking -> Packing)
 */
function handleLogInternal(payload) {
  if (!inventoryTransaction) return runInventoryAction("LOG_INTERNAL", payload, handleLogInternal);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeRB = data.kodeRawBody || data.sku;
  var qty = parseInputQuantity(data.qty);
  var dariStageKey = String(data.dariStage || "").trim().toUpperCase();
  var keStageKey = String(data.keStage || "").trim().toUpperCase();

  if (!kodeRB || qty <= 0 || !dariStageKey || !keStageKey) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD + " Pastikan kode produk, qty (>0), dariStage, dan keStage terisi."
    });
  }

  var sourceCol = INTERNAL_STAGE_MAP[dariStageKey];
  var targetCol = INTERNAL_STAGE_MAP[keStageKey];

  if (!sourceCol || !targetCol) {
    return jsonResponse({
      status: "error",
      code: "INVALID_STAGE",
      message: ERROR_CODES.INVALID_STAGE + " (Dari: '" + data.dariStage + "', Ke: '" + data.keStage + "')"
    });
  }
  var sourceStage = sourceCol === DASHBOARD_CONFIG.COLUMNS.WIP_SANDING ? "SANDING" :
    sourceCol === DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING ? "PREFINISHING" : sourceCol;
  var targetStage = targetCol === DASHBOARD_CONFIG.COLUMNS.WIP_SANDING ? "SANDING" :
    targetCol === DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING ? "PREFINISHING" : targetCol;
  if (INTERNAL_STAGE_TRANSITIONS[sourceStage] !== targetStage) {
    return jsonResponse({
      status: "error",
      code: "INVALID_STAGE",
      message: "Mutasi internal harus mengikuti alur Sanding → PreFinishing → Finishing → SiapPacking → Packing."
    });
  }
  var finishingCategory = normalizeFinishingCategory(data.finishingCategory || data.warna);
  if ((sourceStage !== "SANDING" || targetStage !== "PREFINISHING") && !finishingCategory) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "#INT pada tahap Finishing, SiapPacking, atau Packing wajib mengisi Warna: MR DIY / Pendopo."
    });
  }
  sourceCol = getInternalStageColumn(sourceCol, finishingCategory);
  targetCol = getInternalStageColumn(targetCol, finishingCategory);

  var result = executeAtomicStockMutation(
    ss,
    kodeRB,
    sourceCol,
    targetCol,
    qty,
    null
  );

  if (!result.success) {
    return jsonResponse({
      status: "error",
      code: result.errorCode,
      message: result.message,
      detail: result.detail || {}
    });
  }

  try {
    var txnSheet = ss.getSheetByName("LOG_Internal");
    if (!txnSheet) {
      txnSheet = ss.insertSheet("LOG_Internal");
      txnSheet.appendRow(["Tanggal", "No Transaksi", "Kode SKU", "Nama Produk", "Dari Stage", "Ke Stage", "Qty", "PIC", "Keterangan"]);
    }
    var lastRow = txnSheet.getLastRow();
    var noTrans = data.noTransaksi || ("TR-INT-" + new Date().getTime());
    txnSheet.getRange(lastRow + 1, 1).setValue(data.tanggal || getFormattedToday());
    txnSheet.getRange(lastRow + 1, 2).setValue(noTrans);
    txnSheet.getRange(lastRow + 1, 3).setValue(kodeRB);
    txnSheet.getRange(lastRow + 1, 4).setValue(data.namaProduk || "");
    txnSheet.getRange(lastRow + 1, 5).setValue(data.dariStage);
    txnSheet.getRange(lastRow + 1, 6).setValue(data.keStage);
    txnSheet.getRange(lastRow + 1, 7).setValue(qty);
    txnSheet.getRange(lastRow + 1, 8).setValue(data.pic || "-");
    var categoryTag = finishingCategory ? "[Warna " + finishingCategory + "]" : "";
    var internalNote = String(data.keterangan || "");
    txnSheet.getRange(lastRow + 1, 9).setValue(
      categoryTag && internalNote.indexOf(categoryTag) === -1
        ? [categoryTag, internalNote].filter(String).join(" ")
        : internalNote
    );
  } catch (e) {
    inventoryTransaction.failed = true;
  }

  return jsonResponse({
    status: "success",
    code: "OK",
    noTransaksi: noTrans,
    sourceRemaining: result.sourceRemaining,
    targetCurrent: result.targetCurrent,
    message: "Mutasi internal berhasil: " + data.dariStage + " ➔ " + data.keStage + " (" + qty + " pcs)."
  });
}

/**
 * Handler: #PRE
 * - Bahan Vendor: hanya Terima langsung ke PreFinishing.
 * - Bahan Kwas: Kirim menambah saldo vendor tanpa memotong stok internal,
 *   lalu Terima kembali ke PreFinishing.
 */
function handleLogPreFinishing(payload) {
  if (!inventoryTransaction) return runInventoryAction("LOG_PRE_FINISHING", payload, handleLogPreFinishing);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeRB = data.kodeRawBody;
  var vendor = data.vendor;
  var qty = parseInputQuantity(data.qty);
  var aksi = (data.aksi || "").toUpperCase();
  var sumberBahan = (data.sumberBahan || "").toUpperCase();
  var isVendorMaterial = sumberBahan === "VENDOR";
  var isKwasMaterial = sumberBahan === "KWAS";
  var isTransit = aksi === "MAMPIR" || aksi === "LANJUT";

  if (!kodeRB || !vendor || qty <= 0) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD
    });
  }
  if (!isTransit && ((!isVendorMaterial && !isKwasMaterial) ||
      (isVendorMaterial && aksi !== "TERIMA") ||
      (isKwasMaterial && aksi !== "KIRIM" && aksi !== "TERIMA"))) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "#PRE: Bahan Vendor hanya boleh Aksi: Terima; Bahan Kwas boleh Aksi: Kirim atau Terima."
    });
  }
  var action = aksi;
  var result;

  if (aksi === "MAMPIR") {
    result = executePreVendorTransit(ss, kodeRB, vendor, "INHOUSE", qty);
  } else if (aksi === "LANJUT") {
    result = executePreVendorTransit(ss, kodeRB, "INHOUSE", vendor, qty);
  } else if (isVendorMaterial) {
    result = executeAtomicStockMutation(
      ss,
      kodeRB,
      0,
      DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING,
      qty,
      null
    );
  } else {
    result = executeAtomicStockMutation(
      ss,
      kodeRB,
      DASHBOARD_CONFIG.COLUMNS.WIP_SANDING,
      0,
      qty,
      {
        sheetName: VENDOR_PRE_CONFIG.SHEET_NAME,
        vendorName: vendor,
        action: action,
        skipDeduct: action === "KIRIM"
      }
    );
  }

  if (!result.success) {
    return jsonResponse({
      status: "error",
      code: result.errorCode,
      message: result.message,
      detail: result.detail || {}
    });
  }

  try {
    var txnSheet = ss.getSheetByName("LOG_PreFinishing") || ss.getSheetByName("LOG_PRE_FINISHING");
    if (txnSheet) {
      var lastRow = txnSheet.getLastRow();
      var noTransPre = data.noTransaksi || ("TR-PRE-" + new Date().getTime());
      txnSheet.getRange(lastRow + 1, 1).setValue(data.tanggal || getFormattedToday());
      txnSheet.getRange(lastRow + 1, 2).setValue(noTransPre);
      txnSheet.getRange(lastRow + 1, 3).setValue(data.kodeRawBody || "");
      txnSheet.getRange(lastRow + 1, 4).setValue(data.namaProduk || "");
      txnSheet.getRange(lastRow + 1, 5).setValue(data.vendor || "");
      txnSheet.getRange(lastRow + 1, 6).setValue(aksi);
      txnSheet.getRange(lastRow + 1, 7).setValue(qty);
      txnSheet.getRange(lastRow + 1, 8).setValue(isTransit ? "Transit Vendor" : (isVendorMaterial ? "Vendor" : "Kwas"));
      txnSheet.getRange(lastRow + 1, 9).setValue(data.pic || "-");
      txnSheet.getRange(lastRow + 1, 10).setValue(data.keterangan || "");
    }
  } catch (e) {
    inventoryTransaction.failed = true;
  }

  return jsonResponse({
    status: "success",
    code: "OK",
    noTransaksi: noTransPre || data.noTransaksi || "",
    message: aksi === "MAMPIR"
      ? "Barang mampir berhasil dicatat. Saldo " + vendor + " berkurang dan saldo INHOUSE bertambah " + qty + " pcs."
      : aksi === "LANJUT"
        ? "Barang lanjut berhasil dicatat. Saldo INHOUSE berkurang dan saldo " + vendor + " bertambah " + qty + " pcs."
      : isVendorMaterial
      ? "Pembelian dari vendor berhasil dicatat. Stok PreFinishing bertambah " + qty + " pcs."
      : action === "KIRIM"
        ? "Pengiriman bahan Kwas ke vendor berhasil dicatat. Stok internal tidak dipotong."
        : "Penerimaan bahan Kwas dari vendor berhasil dicatat. Stok PreFinishing bertambah " + qty + " pcs."
  });
}

/**
 * Handler: #FIN (Terima dari Vendor Finishing)
 */
function handleLogFinishing(payload) {
  if (!inventoryTransaction) return runInventoryAction("LOG_FINISHING", payload, handleLogFinishing);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeRB = data.kodeRawBody;
  var vendor = data.vendor;
  var qty = parseInputQuantity(data.qty);
  var aksi = (data.aksi || "").toUpperCase();
  var finishingCategory = normalizeFinishingCategory(data.finishingCategory || data.buyer);

  if (!kodeRB || !vendor || qty <= 0) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD
    });
  }
  if (aksi === "TERIMA" && !finishingCategory) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "#FIN Aksi Terima wajib mengisi Warna: MR DIY / Pendopo."
    });
  }
  if (aksi !== "KIRIM" && aksi !== "TERIMA") {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "#FIN Aksi harus Kirim atau Terima."
    });
  }

  var action = aksi;
  var finSourceCol = aksi === "KIRIM"
    ? getFinishingSendSourceColumn(data.sourceStage || data.sumberBahan || data.material)
    : DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING;
  if (aksi === "KIRIM" && !finSourceCol) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "#FIN Aksi Kirim wajib mengisi Asal: Sanding atau PreFinishing."
    });
  }

  var result = executeAtomicStockMutation(
    ss,
    kodeRB,
    finSourceCol,
    0,
    qty,
    {
      sheetName: VENDOR_FIN_CONFIG.SHEET_NAME,
      vendorName: vendor,
      action: action,
      receivingTargetCol: getInternalStageColumn("SIAPPACKING", finishingCategory)
    }
  );

  if (!result.success) {
    return jsonResponse({
      status: "error",
      code: result.errorCode,
      message: result.message,
      detail: result.detail || {}
    });
  }

  try {
    var txnSheet = ss.getSheetByName("LOG_Finishing") || ss.getSheetByName("LOG_FINISHING");
    if (txnSheet) {
      var lastRow = txnSheet.getLastRow();
      var noTransFin = data.noTransaksi || ("TR-FIN-" + new Date().getTime());
      txnSheet.getRange(lastRow + 1, 1).setValue(data.tanggal || getFormattedToday());
      txnSheet.getRange(lastRow + 1, 2).setValue(noTransFin);
      txnSheet.getRange(lastRow + 1, 3).setValue(data.kodeRawBody || "");
      txnSheet.getRange(lastRow + 1, 4).setValue(data.namaProduk || "");
      txnSheet.getRange(lastRow + 1, 5).setValue(data.vendor || "");
      txnSheet.getRange(lastRow + 1, 6).setValue(aksi);
      txnSheet.getRange(lastRow + 1, 7).setValue(qty);
      var matVal = aksi === "TERIMA" ? "-" :
        (finSourceCol === DASHBOARD_CONFIG.COLUMNS.WIP_SANDING ? "Sanding" : "PreFinishing");
      txnSheet.getRange(lastRow + 1, 8).setValue(matVal);
      txnSheet.getRange(lastRow + 1, 9).setValue(data.pic || "-");
      var finCategoryTag = finishingCategory ? "[Finishing " + finishingCategory + "]" : "";
      var finNote = String(data.keterangan || "");
      txnSheet.getRange(lastRow + 1, 10).setValue(
        finCategoryTag && finNote.indexOf(finCategoryTag) === -1
          ? [finCategoryTag, finNote].filter(String).join(" ")
          : finNote
      );
    }
  } catch (e) {
    inventoryTransaction.failed = true;
  }

  return jsonResponse({
    status: "success",
    code: "OK",
    noTransaksi: noTransFin || data.noTransaksi || "",
    stokSiapPacking: result.targetCurrent,
    message: "Log Finishing berhasil. Stok SiapPacking bertambah " + qty + " pcs."
  });
}

/**
 * Handler: #REJECT (Pencatatan Mandiri: Lapor Reject di Vendor & Tarik/Kirim ke Pabrik)
 */
function handleLogReject(payload) {
  if (!inventoryTransaction) return runInventoryAction("LOG_REJECT", payload, handleLogReject);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeRB = data.kodeRawBody;
  var vendor = data.vendor;
  var qty = parseInputQuantity(data.qty);
  var aksi = (data.aksi || "LAPOR").toUpperCase(); // "LAPOR" atau "TARIK" / "KIRIM"

  if (!kodeRB || !vendor || qty <= 0) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD
    });
  }

  var vFinSheet = ss.getSheetByName(VENDOR_FIN_CONFIG.SHEET_NAME);
  var rejMatriksSheet = ss.getSheetByName(REJECT_VENDOR_FIN_CONFIG.SHEET_NAME);
  var dashSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);

  // Pastikan sheet matriks REJECT_PER_VENDOR_FIN sudah ada
  if (!rejMatriksSheet && vFinSheet) {
    try {
      rejMatriksSheet = ss.insertSheet(REJECT_VENDOR_FIN_CONFIG.SHEET_NAME);
      var lastCol = vFinSheet.getLastColumn();
      var lastRow = vFinSheet.getLastRow();
      if (lastCol > 0 && lastRow > 0) {
        var headerValues = vFinSheet.getRange(1, 1, 1, lastCol).getValues();
        headerValues[0][0] = "Kode Raw Body";
        headerValues[0][1] = "Nama Produk";
        rejMatriksSheet.getRange(1, 1, 1, lastCol).setValues(headerValues);
        rejMatriksSheet.getRange(1, 1, 1, lastCol).setFontWeight("bold").setBackground("#fef3c7");

        var prodCodes = vFinSheet.getRange(2, 1, lastRow - 1, 2).getValues();
        rejMatriksSheet.getRange(2, 1, lastRow - 1, 2).setValues(prodCodes);

        var zeroMatrix = [];
        for (var zr = 0; zr < lastRow - 1; zr++) {
          var zeroRow = [];
          for (var zc = 3; zc <= lastCol; zc++) zeroRow.push(0);
          zeroMatrix.push(zeroRow);
        }
        if (lastCol >= 3) {
          rejMatriksSheet.getRange(2, 3, lastRow - 1, lastCol - 2).setValues(zeroMatrix);
        }
      }
    } catch (e) {
      inventoryTransaction.failed = true;
    }
  }

  if (!vFinSheet || !rejMatriksSheet || !dashSheet) {
    return jsonResponse({
      status: "error",
      code: "SHEET_NOT_FOUND",
      message: "Sheet stok vendor, reject, dan dashboard wajib tersedia."
    });
  }
  if (findColumnByHeader(vFinSheet, vendor) < 3 || findColumnByHeader(rejMatriksSheet, vendor) < 3) {
    return jsonResponse({
      status: "error",
      code: "VENDOR_NOT_FOUND",
      message: ERROR_CODES.VENDOR_NOT_FOUND
    });
  }
  if (findRowByProductCode(vFinSheet, kodeRB, VENDOR_FIN_CONFIG.KODE_RB_COL) === -1 ||
      findRowByProductCode(dashSheet, kodeRB, DASHBOARD_CONFIG.COLUMNS.KODE_RB) === -1 ||
      ((aksi === "TARIK" || aksi === "KIRIM") &&
       findRowByProductCode(rejMatriksSheet, kodeRB, REJECT_VENDOR_FIN_CONFIG.KODE_RB_COL) === -1)) {
    return jsonResponse({
      status: "error",
      code: "PRODUCT_NOT_FOUND",
      message: ERROR_CODES.PRODUCT_NOT_FOUND
    });
  }

  // TAHAP 1: AKSI "LAPOR" (Barang reject masih berada di vendor)
  if (aksi === "LAPOR") {
    // 1. Kurangi Saldo Vendor di STOK_PER_VENDOR_FIN (karena barang sudah rusak/bukan stok siap finishing)
    if (vFinSheet) {
      var vCol = findColumnByHeader(vFinSheet, vendor);
      var vRow = findRowByProductCode(vFinSheet, kodeRB, VENDOR_FIN_CONFIG.KODE_RB_COL);
      if (vCol !== -1 && vRow !== -1) {
        var curVal = parseInt(vFinSheet.getRange(vRow, vCol).getValue()) || 0;
        if (curVal < qty) {
          return jsonResponse({
            status: "error",
            code: "EXCESSIVE_RETURN",
            message: "Qty reject (" + qty + ") melebihi saldo barang yang ada di vendor (" + curVal + ").",
            detail: { stokVendor: curVal, diminta: qty }
          });
        }
        vFinSheet.getRange(vRow, vCol).setValue(curVal - qty);
      }
    }

    // 2. Tambahkan Saldo Reject di REJECT_PER_VENDOR_FIN
    if (rejMatriksSheet) {
      var rCol = findColumnByHeader(rejMatriksSheet, vendor);
      var rRow = findRowByProductCode(rejMatriksSheet, kodeRB, REJECT_VENDOR_FIN_CONFIG.KODE_RB_COL);
      if (rRow === -1) {
        rRow = rejMatriksSheet.getLastRow() + 1;
        rejMatriksSheet.getRange(rRow, 1).setValue(kodeRB);
        rejMatriksSheet.getRange(rRow, 2).setValue(data.namaProduk || "");
      }
      if (rCol !== -1 && rRow !== -1) {
        var curRej = parseInt(rejMatriksSheet.getRange(rRow, rCol).getValue()) || 0;
        rejMatriksSheet.getRange(rRow, rCol).setValue(curRej + qty);
      }
    }

    // 3. Pastikan Formula TOTAL_REJECT di DASHBOARD_STOK (Kolom M) tetap aktif menghitung seluruh kolom matriks
    if (dashSheet) {
      var dRow = findProductRow(dashSheet, kodeRB, DASHBOARD_CONFIG.COLUMNS.KODE_RB, DASHBOARD_CONFIG.DATA_START_ROW);
      if (dRow !== -1) {
        var curCell = dashSheet.getRange(dRow, DASHBOARD_CONFIG.COLUMNS.TOTAL_REJECT);
        if (!curCell.getFormula()) {
          var rejEndCol = columnIndexToLetter(Math.max(rejMatriksSheet ? rejMatriksSheet.getMaxColumns() : 3, 3));
          setVendorMatrixSumFormula(curCell, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME, rejEndCol, dRow);
        }
      }
    }

    // 4. Catat ke LOG_REJECT
    try {
      var rejLog = ss.getSheetByName("LOG_REJECT");
      if (!rejLog) {
        rejLog = ss.insertSheet("LOG_REJECT");
        rejLog.appendRow([
          "Tanggal", "No Transaksi", "Kode Raw Body", "Nama Produk", 
          "Vendor Asal", "Aksi", "Qty Reject", "PIC", "Alasan Kerusakan"
        ]);
        rejLog.getRange("A1:I1").setFontWeight("bold").setBackground("#fee2e2");
      }
      var nr = rejLog.getLastRow() + 1;
      rejLog.getRange(nr, 1).setValue(data.tanggal || getFormattedToday());
      rejLog.getRange(nr, 2).setValue(data.noTransaksi || "");
      rejLog.getRange(nr, 3).setValue(kodeRB);
      rejLog.getRange(nr, 4).setValue(data.namaProduk || "");
      rejLog.getRange(nr, 5).setValue(vendor);
      rejLog.getRange(nr, 6).setValue("LAPOR_DI_VENDOR");
      rejLog.getRange(nr, 7).setValue(qty);
      rejLog.getRange(nr, 8).setValue(data.pic || "-");
      rejLog.getRange(nr, 9).setValue(data.alasan || data.keterangan || "Lapor Reject");
    } catch (e) {
      inventoryTransaction.failed = true;
    }

    return jsonResponse({
      status: "success",
      code: "OK",
      noTransaksi: data.noTransaksi || "",
      message: "Laporan reject berhasil dicatat. Saldo reject " + vendor + " bertambah " + qty + " pcs (Fisik masih di vendor)."
    });
  }

  // TAHAP 2: AKSI "TARIK" / "KIRIM" (Barang reject fisik dikirim/diambil ke pabrik untuk repair)
  if (aksi === "TARIK" || aksi === "KIRIM") {
    // 1. Kurangi Saldo Reject di REJECT_PER_VENDOR_FIN
    if (rejMatriksSheet) {
      var rCol = findColumnByHeader(rejMatriksSheet, vendor);
      var rRow = findRowByProductCode(rejMatriksSheet, kodeRB, REJECT_VENDOR_FIN_CONFIG.KODE_RB_COL);
      if (rCol !== -1 && rRow !== -1) {
        var curRej = parseInt(rejMatriksSheet.getRange(rRow, rCol).getValue()) || 0;
        if (curRej < qty) {
          return jsonResponse({
            status: "error",
            code: "EXCESSIVE_RETURN",
            message: "Barang reject yang ditarik (" + qty + ") melebihi saldo reject di vendor (" + curRej + ").",
            detail: { saldoReject: curRej, diminta: qty }
          });
        }
        rejMatriksSheet.getRange(rRow, rCol).setValue(curRej - qty);
      }
    }

    // 2. Tambah Stok Masuk Pabrik: WIP_PREFINISHING (untuk repair/pengerjaan ulang)
    if (dashSheet) {
      var dRow = findProductRow(dashSheet, kodeRB, DASHBOARD_CONFIG.COLUMNS.KODE_RB, DASHBOARD_CONFIG.DATA_START_ROW);
      if (dRow !== -1) {
        var curPreFin = parseInt(dashSheet.getRange(dRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).getValue()) || 0;
        dashSheet.getRange(dRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).setValue(curPreFin + qty);
      }
    }

    // 3. Catat ke LOG_REJECT
    try {
      var rejLog = ss.getSheetByName("LOG_REJECT");
      if (rejLog) {
        var nr = rejLog.getLastRow() + 1;
        rejLog.getRange(nr, 1).setValue(data.tanggal || getFormattedToday());
        rejLog.getRange(nr, 2).setValue(data.noTransaksi || "");
        rejLog.getRange(nr, 3).setValue(kodeRB);
        rejLog.getRange(nr, 4).setValue(data.namaProduk || "");
        rejLog.getRange(nr, 5).setValue(vendor);
        rejLog.getRange(nr, 6).setValue("DIAMBIL_KE_PABRIK");
        rejLog.getRange(nr, 7).setValue(qty);
        rejLog.getRange(nr, 8).setValue(data.pic || "-");
        rejLog.getRange(nr, 9).setValue(data.alasan || data.keterangan || "Tarik Reject ke Pabrik");
      }
    } catch (e) {
      inventoryTransaction.failed = true;
    }

    return jsonResponse({
      status: "success",
      code: "OK",
      noTransaksi: data.noTransaksi || "",
      message: "Barang reject berhasil ditarik ke pabrik. Stok WIP - PreFinishing bertambah " + qty + " pcs."
    });
  }

  return jsonResponse({
    status: "error",
    code: "INVALID_ACTION",
    message: "Aksi tidak dikenali. Pilih: Lapor atau Tarik."
  });
}

/**
 * Handler: ADD_VENDOR (Tambah vendor baru ke VENDOR_MASTER)
 */
function handleAddVendor(payload) {
  if (!inventoryTransaction) return runInventoryAction("ADD_VENDOR", payload, handleAddVendor);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeVendor = data.kodeVendor;
  var namaVendor = data.namaVendor;
  var tipeVendor = data.tipeVendor;

  if (!kodeVendor || !namaVendor || !tipeVendor) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD
    });
  }
  if (tipeVendor !== "Pre-Finishing" && tipeVendor !== "Finishing") {
    return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Tipe vendor harus Pre-Finishing atau Finishing." });
  }

  try {
    var vendorMasterSheet = ss.getSheetByName("VENDOR_MASTER");
    if (!vendorMasterSheet) {
      return jsonResponse({
        status: "error",
        code: "SHEET_NOT_FOUND",
        message: ERROR_CODES.SHEET_NOT_FOUND + " (VENDOR_MASTER)"
      });
    }
    var matrixNames = tipeVendor === "Pre-Finishing"
      ? [VENDOR_PRE_CONFIG.SHEET_NAME]
      : [VENDOR_FIN_CONFIG.SHEET_NAME, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME];
    for (var m = 0; m < matrixNames.length; m++) {
      if (!ss.getSheetByName(matrixNames[m])) {
        return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: "Sheet stok tidak tersedia: " + matrixNames[m] });
      }
    }
    if (vendorMasterSheet.getLastRow() > 1) {
      var existingVendors = vendorMasterSheet.getRange(2, 1, vendorMasterSheet.getLastRow() - 1, 4).getValues();
      for (var v = 0; v < existingVendors.length; v++) {
        var existingType = vendorTypeFromMaster(existingVendors[v][0], existingVendors[v][2], existingVendors[v][3]);
        if (String(existingVendors[v][0]).trim().toUpperCase() === String(kodeVendor).trim().toUpperCase() ||
            (String(existingVendors[v][1]).trim().toUpperCase() === String(namaVendor).trim().toUpperCase() &&
             (!existingType || existingType === tipeVendor))) {
          return jsonResponse({ status: "error", code: "DUPLICATE", message: "Kode atau nama vendor sudah terdaftar." });
        }
      }
    }

    var lastRow = vendorMasterSheet.getLastRow();
    vendorMasterSheet.getRange(lastRow + 1, 1).setValue(kodeVendor);
    vendorMasterSheet.getRange(lastRow + 1, 2).setValue(namaVendor);
    vendorMasterSheet.getRange(lastRow + 1, 3).setValue(data.contactPerson || "");
    vendorMasterSheet.getRange(lastRow + 1, 4).setValue(tipeVendor);
    vendorMasterSheet.getRange(lastRow + 1, 5).setValue(data.noHp || "");
    vendorMasterSheet.getRange(lastRow + 1, 6).setValue(data.alamat || "");

    // SINKRONISASI MATRIKS: Tambahkan kolom baru di sheet matriks terkait jika belum ada
    var targetMatrixSheets = tipeVendor === "Pre-Finishing" 
      ? [VENDOR_PRE_CONFIG.SHEET_NAME] 
      : [VENDOR_FIN_CONFIG.SHEET_NAME, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME];

    targetMatrixSheets.forEach(function(mName) {
      var matrixSheet = ss.getSheetByName(mName);
      if (matrixSheet) {
        var existingCol = findColumnByHeader(matrixSheet, namaVendor);
        if (existingCol === -1) {
          var newCol = matrixSheet.getLastColumn() + 1;
          matrixSheet.getRange(1, newCol).setValue(namaVendor);
          // Inisialisasi saldo 0 untuk setiap baris produk yang ada
          var maxRows = matrixSheet.getLastRow();
          if (maxRows > 1) {
            var zeroRange = matrixSheet.getRange(2, newCol, maxRows - 1, 1);
            var zeroes = [];
            for (var z = 0; z < maxRows - 1; z++) {
              zeroes.push([0]);
            }
            zeroRange.setValues(zeroes);
          }
        }
      }
    });

    // SINKRONISASI FORMULA: pasang ulang formula dashboard (C/D/L) agar kolom
    // vendor baru ikut terhitung — cegah kasus "kolom yatim" seperti DOLO
    repairDashboardFormulas(ss);

    return jsonResponse({
      status: "success",
      code: "OK",
      message: "Vendor berhasil ditambahkan: " + namaVendor + " (" + kodeVendor + ")"
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/**
 * Handler: ADD_PRODUCT (Tambah produk baru ke DB_MASTER & DASHBOARD_STOK)
 */
function handleAddProduct(payload) {
  if (!inventoryTransaction) return runInventoryAction("ADD_PRODUCT", payload, handleAddProduct);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeRB = data.kodeRawBody;
  var namaProduk = data.namaProduk;
  var kategori = data.kategori;
  var buyer = data.buyer;

  if (!kodeRB || !namaProduk) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: ERROR_CODES.INVALID_PAYLOAD
    });
  }
  var initialStock = data.stokSanding == null || data.stokSanding === "" ? 0 : Number(data.stokSanding);
  if ((data.stokSanding != null && data.stokSanding !== "" &&
       typeof data.stokSanding !== "number" && typeof data.stokSanding !== "string") ||
      !Number.isSafeInteger(initialStock) || initialStock < 0 ||
      (typeof data.stokSanding === "string" && data.stokSanding !== "" && !/^\d+$/.test(data.stokSanding.trim()))) {
    return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Stok awal harus berupa bilangan bulat tidak negatif." });
  }

  try {
    // Add to DASHBOARD_STOK
    var dashboardSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
    if (!dashboardSheet) {
      return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: ERROR_CODES.SHEET_NOT_FOUND + " (DASHBOARD_STOK)" });
    }
    var existingMaster = ss.getSheetByName("DB_Master");
    if (findProductRow(dashboardSheet, kodeRB, 1, 2) !== -1 ||
        (existingMaster && findProductRow(existingMaster, kodeRB, 1, 2) !== -1)) {
      return jsonResponse({ status: "error", code: "DUPLICATE", message: "Kode produk sudah terdaftar." });
    }
    if (dashboardSheet) {
      var lastRow = dashboardSheet.getLastRow();
      var r = lastRow + 1;
      dashboardSheet.getRange(r, DASHBOARD_CONFIG.COLUMNS.KODE_RB).setValue(kodeRB);
      dashboardSheet.getRange(r, DASHBOARD_CONFIG.COLUMNS.NAMA_PRODUK).setValue(namaProduk);
      
        dashboardSheet.getRange(r, DASHBOARD_CONFIG.COLUMNS.WIP_SANDING).setValue(initialStock);
        dashboardSheet.getRange(r, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).setValue(0);
        dashboardSheet.getRange(r, DASHBOARD_CONFIG.COLUMNS.WIP_FINISHING_MRDIY, 1, 6).setValues([[0, 0, 0, 0, 0, 0]]);
        repairDashboardFormulas(ss);
    }

    // Add to DB_Master if exists
    try {
      var dbMasterSheet = ss.getSheetByName("DB_Master");
      if (dbMasterSheet) {
        var masterLastRow = dbMasterSheet.getLastRow();
        dbMasterSheet.getRange(masterLastRow + 1, 1).setValue(kodeRB);
        dbMasterSheet.getRange(masterLastRow + 1, 2).setValue(namaProduk);
        dbMasterSheet.getRange(masterLastRow + 1, 3).setValue(kategori || "");
        dbMasterSheet.getRange(masterLastRow + 1, 4).setValue(buyer || "");
      }
    } catch (e) {
      inventoryTransaction.failed = true;
    }

    return jsonResponse({
      status: "success",
      code: "OK",
      message: "Produk berhasil ditambahkan: " + namaProduk + " (" + kodeRB + ")"
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/**
 * Handler: DELETE_PRODUCT (Hapus produk dari DB_Master & DASHBOARD_STOK)
 */
function handleDeleteProduct(payload) {
  if (!inventoryTransaction) return runInventoryAction("DELETE_PRODUCT", payload, handleDeleteProduct);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var kodeRB = (data.kodeRawBody || "").trim().toUpperCase();

  if (!kodeRB) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "Kode Raw Body wajib diisi untuk menghapus produk."
    });
  }

  try {
    var stockSheets = [DASHBOARD_CONFIG.SHEET_NAME, VENDOR_PRE_CONFIG.SHEET_NAME,
      VENDOR_FIN_CONFIG.SHEET_NAME, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME];
    for (var i = 0; i < stockSheets.length; i++) {
      var stockSheet = ss.getSheetByName(stockSheets[i]);
      if (!stockSheet || stockSheet.getLastColumn() < 3) {
        return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: "Sheet stok tidak tersedia: " + stockSheets[i] });
      }
      var stockRow = findProductRow(stockSheet, kodeRB, 1, 2);
      if (stockRow !== -1 && hasNonzeroStock(stockSheet.getRange(stockRow, 3, 1, stockSheet.getLastColumn() - 2).getValues())) {
        return jsonResponse({ status: "error", code: "STOCK_NOT_EMPTY", message: "Produk masih memiliki saldo atau data stok tidak valid di " + stockSheets[i] + "." });
      }
    }
    var deletedSheets = [];

    // Hapus dari DASHBOARD_STOK
    var dashboardSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
    if (dashboardSheet) {
      var dRow = findProductRow(dashboardSheet, kodeRB, DASHBOARD_CONFIG.COLUMNS.KODE_RB, DASHBOARD_CONFIG.DATA_START_ROW);
      if (dRow !== -1) {
        dashboardSheet.deleteRow(dRow);
        deletedSheets.push("DASHBOARD_STOK");
      }
    }

    // Hapus dari DB_Master
    var dbMasterSheet = ss.getSheetByName("DB_Master");
    if (dbMasterSheet) {
      var mRow = findProductRow(dbMasterSheet, kodeRB, 1, 2);
      if (mRow !== -1) {
        dbMasterSheet.deleteRow(mRow);
        deletedSheets.push("DB_Master");
      }
    }

    // Hapus baris di matriks vendor
    [VENDOR_PRE_CONFIG.SHEET_NAME, VENDOR_FIN_CONFIG.SHEET_NAME, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME].forEach(function(vSheetName) {
      var s = ss.getSheetByName(vSheetName);
      if (s) {
        var vRow = findProductRow(s, kodeRB, 1, 2);
        if (vRow !== -1) {
          s.deleteRow(vRow);
          deletedSheets.push(vSheetName);
        }
      }
    });

    return jsonResponse({
      status: "success",
      code: "OK",
      message: "Produk " + kodeRB + " berhasil dihapus dari: " + deletedSheets.join(", ")
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/**
 * Handler: DELETE_VENDOR (Hapus vendor dari VENDOR_MASTER & matriks kolom)
 */
function handleDeleteVendor(payload) {
  if (!inventoryTransaction) return runInventoryAction("DELETE_VENDOR", payload, handleDeleteVendor);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var namaVendor = (data.namaVendor || "").trim();
  var tipeVendor = data.tipeVendor; // "Pre-Finishing" atau "Finishing"

  if (!namaVendor) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "Nama vendor wajib diisi."
    });
  }
  if (tipeVendor !== "Pre-Finishing" && tipeVendor !== "Finishing") {
    return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Tipe vendor harus Pre-Finishing atau Finishing." });
  }


  try {
    var vendorMatrices = tipeVendor === "Pre-Finishing"
      ? [VENDOR_PRE_CONFIG.SHEET_NAME]
      : [VENDOR_FIN_CONFIG.SHEET_NAME, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME];
    for (var m = 0; m < vendorMatrices.length; m++) {
      var checkSheet = ss.getSheetByName(vendorMatrices[m]);
      if (!checkSheet) {
        return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: "Sheet stok tidak tersedia: " + vendorMatrices[m] });
      }
      var checkCol = findColumnByHeader(checkSheet, namaVendor);
      if (checkCol < 3) {
        return jsonResponse({ status: "error", code: "VENDOR_NOT_FOUND", message: "Kolom vendor tidak ditemukan di " + vendorMatrices[m] + "." });
      }
      if (checkCol > 2 && checkSheet.getLastRow() > 1 &&
          hasNonzeroStock(checkSheet.getRange(2, checkCol, checkSheet.getLastRow() - 1, 1).getValues())) {
        return jsonResponse({ status: "error", code: "STOCK_NOT_EMPTY", message: "Vendor masih memiliki saldo atau data stok tidak valid di " + vendorMatrices[m] + "." });
      }
    }
    // 1. Hapus dari VENDOR_MASTER
    var vendorMasterSheet = ss.getSheetByName("VENDOR_MASTER");
    if (!vendorMasterSheet) {
      return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: "VENDOR_MASTER tidak ditemukan." });
    }
    var lastRow = vendorMasterSheet.getLastRow();
    var matchedRow = 0;
    if (lastRow > 1) {
      var vals = vendorMasterSheet.getRange(2, 1, lastRow - 1, 4).getValues();
      for (var i = 0; i < vals.length; i++) {
        if (String(vals[i][1]).trim().toUpperCase() !== namaVendor.toUpperCase()) continue;
        var rowType = vendorTypeFromMaster(vals[i][0], vals[i][2], vals[i][3]);
        if (!rowType || (rowType === tipeVendor && matchedRow)) {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Tipe atau identitas vendor tidak dapat dipastikan." });
        }
        if (rowType === tipeVendor) matchedRow = i + 2;
      }
    }
    if (!matchedRow) {
      return jsonResponse({ status: "error", code: "VENDOR_NOT_FOUND", message: ERROR_CODES.VENDOR_NOT_FOUND });
    }
    vendorMasterSheet.deleteRow(matchedRow);

    // 2. Hapus kolom di sheet matriks terkait
    var targetMatrixSheets = tipeVendor === "Pre-Finishing"
      ? [VENDOR_PRE_CONFIG.SHEET_NAME]
      : [VENDOR_FIN_CONFIG.SHEET_NAME, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME];

    targetMatrixSheets.forEach(function(mName) {
      var matrixSheet = ss.getSheetByName(mName);
      if (matrixSheet) {
        var col = findColumnByHeader(matrixSheet, namaVendor);
        if (col !== -1) {
          matrixSheet.deleteColumn(col);
        }
      }
    });

    return jsonResponse({
      status: "success",
      code: "OK",
      message: "Vendor " + namaVendor + " berhasil dihapus."
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/**
 * An absolute vendor adjustment is committed with its audit in INVENTORY_LEDGER.
 * That ledger is not cleared by monthly reset or transaction rollback.
 */
function handleSetVendorMatrix(payload) {
  if (!inventoryTransaction) return runInventoryAction("SET_VENDOR_MATRIX", payload, handleSetVendorMatrix);
  var data = payload.data;
  var configs = { pre: VENDOR_PRE_CONFIG, fin: VENDOR_FIN_CONFIG, reject: REJECT_VENDOR_FIN_CONFIG };
  var matrix = typeof data.matrix === "string" ? data.matrix.trim().toLowerCase() : "";
  var code = typeof data.kodeRawBody === "string" ? data.kodeRawBody.trim().toUpperCase() : "";
  var values = data.values, expected = data.expectedValues;
  function invalid(message) { return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: message }); }
  function number(value) {
    if (typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value))) return null;
    var parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  if (!code || !Object.prototype.hasOwnProperty.call(configs, matrix) ||
      !values || typeof values !== "object" || Array.isArray(values) ||
      !expected || typeof expected !== "object" || Array.isArray(expected) ||
      (data.pic != null && typeof data.pic !== "string") || (data.catatan != null && typeof data.catatan !== "string")) {
    return invalid("Parameter matriks tidak valid.");
  }
  var keys = Object.keys(values);
  if (!keys.length || keys.length !== Object.keys(expected).length ||
      keys.some(function(key) { return !Object.prototype.hasOwnProperty.call(expected, key); })) {
    return invalid("Snapshot vendor harus lengkap dan sesuai dengan nilai baru.");
  }
  var sheet = getTargetSpreadsheet().getSheetByName(configs[matrix].SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2 || sheet.getLastColumn() < 3) {
    return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: "Matriks vendor tidak tersedia." });
  }
  var headers = sheet.getRange(1, 3, 1, sheet.getLastColumn() - 2).getValues()[0];
  var productCodes = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1).getValues();
  var matchingRows = [];
  productCodes.forEach(function(row, index) {
    if (String(row[0] || "").trim().toUpperCase() === code) matchingRows.push(index + 2);
  });
  if (matchingRows.length !== 1) return invalid("Produk tidak ditemukan atau tidak unik pada matriks.");
  var changes = [];
  for (var i = 0; i < keys.length; i++) {
    var key = keys[i], columns = [];
    headers.forEach(function(header, index) { if (String(header || "").trim() === key) columns.push(index + 3); });
    var next = number(values[key]), old = number(expected[key]);
    if (!key || columns.length !== 1 || next === null || old === null) return invalid("Vendor atau saldo tidak valid.");
    var cell = sheet.getRange(matchingRows[0], columns[0]);
    if (cell.getFormula()) return invalid("Saldo vendor tidak boleh berupa formula.");
    var currentValue = cell.getValue();
    var current = currentValue === "" ? 0 : number(currentValue);
    if (current === null) return invalid("Saldo vendor tersimpan tidak valid.");
    if (current !== old) return jsonResponse({ status: "error", code: "CONFLICT", message: "Saldo vendor telah berubah; muat ulang data." });
    changes.push({ vendor: key, before: current, after: next, column: columns[0] });
  }
  changes.forEach(function(change) { sheet.getRange(matchingRows[0], change.column).setValue(change.after); });
  inventoryTransaction.audit = {
    matrix: matrix, kodeRawBody: code, noTransaksi: data.noTransaksi.trim(),
    pic: data.pic || "", catatan: data.catatan || "",
    changes: changes.map(function(change) { return { vendor: change.vendor, before: change.before, after: change.after }; })
  };
  return jsonResponse({ status: "success", code: "OK", message: "Saldo vendor diperbarui.", updated: changes.length });
}

/**
 * Handler: GET_DATA_DASHBOARD (Mengambil ringkasan produk, vendor, dan log terbaru untuk Web UI)
 */
function handleGetDataDashboard(payload) {
  var ss = getTargetSpreadsheet();

  try {
    var result = {
      targetGeneration: PropertiesService.getScriptProperties().getProperty("TARGET_GENERATION") || "0",
      products: [],
      vendors: [],
      recentLogs: [],
      vendorMatrix: { pre: {}, fin: {}, reject: {}, preVendors: [], finVendors: [], rejectVendors: [] }
    };

    [
      ["pre", VENDOR_PRE_CONFIG.SHEET_NAME],
      ["fin", VENDOR_FIN_CONFIG.SHEET_NAME],
      ["reject", REJECT_VENDOR_FIN_CONFIG.SHEET_NAME]
    ].forEach(function(entry) {
      var sheet = ss.getSheetByName(entry[1]);
      if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 3) return;
      var rows = sheet.getRange(1, 1, sheet.getLastRow(), sheet.getLastColumn()).getValues();
      var names = rows[0].slice(2).map(function(name) { return String(name || "").trim(); });
      result.vendorMatrix[entry[0] + "Vendors"] = names.filter(String);
      rows.slice(1).forEach(function(row) {
        var code = String(row[0] || "").trim().toUpperCase();
        if (!code) return;
        var values = {};
        names.forEach(function(name, index) {
          if (name) values[name] = row[index + 2] === "" ? 0 : row[index + 2];
        });
        result.vendorMatrix[entry[0]][code] = values;
      });
    });

    // Ambil produk dari DASHBOARD_STOK
    var dashSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
    if (dashSheet) {
      var lastRow = dashSheet.getLastRow();
      if (lastRow >= 2) {
        var numCols = Math.min(dashSheet.getLastColumn(), 14);
        var pData = dashSheet.getRange(2, 1, lastRow - 1, numCols).getValues();
        for (var i = 0; i < pData.length; i++) {
          var row = pData[i];
          if (row[0]) {
            result.products.push({
              kodeRawBody: String(row[0]),
              namaProduk: String(row[1] || ""),
              vendorPre: Number(row[2]) || 0,
              vendorFin: Number(row[3]) || 0,
              wipSanding: Number(row[4]) || 0,
              wipPreFin: Number(row[5]) || 0,
              wipFinMrDiy: Number(row[6]) || 0,
              wipFinPendopo: Number(row[7]) || 0,
              wipSiapPackingMrDiy: Number(row[8]) || 0,
              wipSiapPackingPendopo: Number(row[9]) || 0,
              wipPackingMrDiy: Number(row[10]) || 0,
              wipPackingPendopo: Number(row[11]) || 0,
              totalReject: Number(row[12]) || 0,
              totalAset: Number(row[13]) || 0
            });
          }
        }
      }
    }

    // Ambil vendor dari VENDOR_MASTER
    var vmSheet = ss.getSheetByName("VENDOR_MASTER");
    if (vmSheet && vmSheet.getLastRow() >= 2) {
      var vData = vmSheet.getRange(2, 1, vmSheet.getLastRow() - 1, 6).getValues();
      for (var v = 0; v < vData.length; v++) {
        var kVal = String(vData[v][0] || "").trim();
        var nVal = String(vData[v][1] || "").trim();
        if (!nVal) continue;
        if (nVal.toUpperCase() === "NAMA VENDOR" || nVal.toUpperCase() === "NAMA" || kVal.toUpperCase() === "KODE VENDOR") continue;

        var columnC = String(vData[v][2] || "").trim();
        var columnD = String(vData[v][3] || "").trim();
        var cIsType = /^(PRE-FINISHING|FINISHING)$/i.test(columnC);
        var tVal = vendorTypeFromMaster(kVal, columnC, columnD);
        var cVal = cIsType ? columnD : columnC;

        result.vendors.push({
          kodeVendor: kVal,
          namaVendor: nVal,
          tipeVendor: tVal,
          pic: cVal,
          noHp: String(vData[v][4] || ""),
          alamat: String(vData[v][5] || "")
        });
      }
    }

    // Ambil 40 log transaksi terbaru dari log sheets
    var logSheets = [
      { names: ["LOG_Internal", "MUTASI_INTERNAL"], type: "INT" },
      { names: ["LOG_PreFinishing", "LOG_PRE_FINISHING", "PRE_FINISHING"], type: "PRE" },
      { names: ["LOG_Finishing", "LOG_FINISHING", "FINISHING"], type: "FIN" },
      { names: ["LOG_Penjualan", "PENJUALAN", "PENJUALAN_GUDANG"], type: "JUAL" },
      { names: ["LOG_Reject", "LOG_REJECT"], type: "REJECT" }
    ];

    logSheets.forEach(function(ls) {
      var sheet = null;
      for (var sIdx = 0; sIdx < ls.names.length; sIdx++) {
        sheet = ss.getSheetByName(ls.names[sIdx]);
        if (sheet) break;
      }

      if (sheet && sheet.getLastRow() >= 2) {
        var lRow = sheet.getLastRow();
        var startR = Math.max(2, lRow - 40);
        var count = lRow - startR + 1;
        var numCols = Math.max(sheet.getLastColumn(), 9);
        var logStatusCol = findColumnByHeader(sheet, "Status");
        var lData = sheet.getRange(startR, 1, count, numCols).getValues();
        for (var rIdx = lData.length - 1; rIdx >= 0; rIdx--) {
          var item = lData[rIdx];
          var rawId = String(item[1] || item[0] || "");
          if (rawId) {
            result.recentLogs.push({
              sheetName: sheet.getName(),
              sheetRow: startR + rIdx,
              type: ls.type,
              tanggal: item[0],
              noTransaksi: String(item[1] || ("TR-" + (startR + rIdx))),
              kodeRawBody: String(item[2] || "-"),
              namaProduk: String(item[3] || "-"),
              detail1: String(item[4] || "-"), // vendor/dari/buyer
              detail2: String(item[5] || "-"), // aksi/ke/status
              qty: Number(item[ls.type === "JUAL" ? 5 : 6]) || 0,
              detail3: String(item[7] || ""), // keterangan/bahan
              status: logStatusCol > 0 ? String(item[logStatusCol - 1] || "SETTLED") : "SETTLED"
            });
          }
        }
      }
    });

    // Urutkan berdasarkan waktu transaksi terbaru
    result.recentLogs.sort(function(a, b) {
      var timeA = new Date(a.tanggal).getTime() || 0;
      var timeB = new Date(b.tanggal).getTime() || 0;
      return timeB - timeA;
    });

    return jsonResponse({
      status: "success",
      code: "OK",
      data: result
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/**
 * Handler: ROLLBACK_TRANSACTION (Membatalkan transaksi & membalikkan stok)
 */
function handleRollbackTransaction(payload) {
  if (!inventoryTransaction) return runInventoryAction("ROLLBACK_TRANSACTION", payload, handleRollbackTransaction);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var noTransaksi = (data.noTransaksi || "").trim();
  var sheetName = data.sheetName;
  var sheetRow = parseInt(data.sheetRow) || 0;

  if (!noTransaksi && !sheetRow) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "ID Transaksi atau Baris Sheet wajib ditentukan."
    });
  }

  var rollbackSheets = ["LOG_Internal", "LOG_PreFinishing", "LOG_PRE_FINISHING",
    "LOG_Finishing", "LOG_FINISHING", "LOG_Penjualan", "PENJUALAN", "LOG_Reject", "LOG_REJECT"];
  if (rollbackSheets.indexOf(sheetName) === -1) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "Sheet tidak mendukung pembatalan transaksi."
    });
  }

  try {
    var targetSheet = ss.getSheetByName(sheetName);
    if (!targetSheet) {
      return jsonResponse({
        status: "error",
        code: "SHEET_NOT_FOUND",
        message: "Sheet log tidak ditemukan: " + sheetName
      });
    }

    // Cari baris jika tidak ada sheetRow
    var rowToRollback = sheetRow;
    if (rowToRollback <= 1) {
      var lastR = targetSheet.getLastRow();
      var idVals = targetSheet.getRange(2, 2, lastR - 1, 1).getValues();
      for (var i = 0; i < idVals.length; i++) {
        if (String(idVals[i][0]).trim() === noTransaksi) {
          rowToRollback = i + 2;
          break;
        }
      }
    }

    if (rowToRollback <= 1 || rowToRollback > targetSheet.getLastRow()) {
      return jsonResponse({
        status: "error",
        code: "TRANSACTION_NOT_FOUND",
        message: "Transaksi tidak ditemukan di log."
      });
    }

    var rowVals = targetSheet.getRange(rowToRollback, 1, 1, targetSheet.getLastColumn()).getValues()[0];
    if (noTransaksi && String(rowVals[1] || "").trim() !== noTransaksi) {
      return jsonResponse({
        status: "error",
        code: "TRANSACTION_NOT_FOUND",
        message: "ID transaksi tidak sesuai dengan baris yang dipilih."
      });
    }
    var kodeRB = String(rowVals[2]);
    var isSale = sheetName === "LOG_Penjualan" || sheetName === "PENJUALAN";
    var qty = Number(rowVals[isSale ? 5 : 6]) || 0;
    var original = inventoryTransaction.original;
    var expectedAction = isSale ? "LOG_PENJUALAN" : sheetName === "LOG_Internal" ? "LOG_INTERNAL" :
      sheetName === "LOG_Finishing" || sheetName === "LOG_FINISHING" ? "LOG_FINISHING" : "";
    var scope = original && original.scope;
    var category = original && original.action === expectedAction && scope && Array.isArray(scope.skus) &&
      scope.skus.length === 1 && scope.skus[0] === kodeRB.trim().toUpperCase() && scope.qty === qty
      ? normalizeFinishingCategory(scope.category) : "";
    if (!validateQuantity(qty).valid) {
      return jsonResponse({
        status: "error",
        code: "INVALID_PAYLOAD",
        message: "Kuantitas pada log transaksi tidak valid."
      });
    }
    var statusCol = findColumnByHeader(targetSheet, "Status");
    var legacyStatus = String(rowVals[rowVals.length - 1] || "");
    var currentStatus = statusCol === -1 ? legacyStatus : String(rowVals[statusCol - 1] || "");
    if (statusCol === -1) statusCol = targetSheet.getLastColumn() + 1;

    // Cek jika sudah pernah di-rollback
    if (currentStatus.indexOf("VOID") !== -1 || currentStatus.indexOf("BATAL") !== -1) {
      return jsonResponse({
        status: "error",
        code: "ALREADY_VOID",
        message: "Transaksi ini sudah dibatalkan sebelumnya."
      });
    }

    var dashboardSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
    var pRow = findProductRow(dashboardSheet, kodeRB, DASHBOARD_CONFIG.COLUMNS.KODE_RB, DASHBOARD_CONFIG.DATA_START_ROW);
    if (pRow === -1) {
      return jsonResponse({
        status: "error",
        code: "PRODUCT_NOT_FOUND",
        message: "Produk " + kodeRB + " tidak ditemukan di dashboard stok."
      });
    }

    // BALIKKAN SALDO BERDASARKAN JENIS SHEET
    if (sheetName === "LOG_Internal") {
      var dariStage = String(rowVals[4] || "").toUpperCase();
      var keStage = String(rowVals[5] || "").toUpperCase();
      var sourceCol = INTERNAL_STAGE_MAP[dariStage];
      var targetCol = INTERNAL_STAGE_MAP[keStage];
      var internalCategory = category;
      sourceCol = getInternalStageColumn(sourceCol, internalCategory);
      targetCol = getInternalStageColumn(targetCol, internalCategory);

      if (!sourceCol || !targetCol) {
        return jsonResponse({
          status: "error",
          code: "INVALID_STAGE",
          message: "Tahap atau kategori warna transaksi tidak dapat ditentukan untuk rollback."
        });
      }
      var sVal = Number(dashboardSheet.getRange(pRow, sourceCol).getValue()) || 0;
      var tVal = Number(dashboardSheet.getRange(pRow, targetCol).getValue()) || 0;
      if (tVal < qty) {
        return jsonResponse({
          status: "error",
          code: "INSUFFICIENT_STOCK",
          message: "Saldo tujuan tidak mencukupi untuk rollback. Batalkan transaksi lanjutan terlebih dahulu."
        });
      }
      dashboardSheet.getRange(pRow, sourceCol).setValue(sVal + qty);
      dashboardSheet.getRange(pRow, targetCol).setValue(tVal - qty);
    } else if (sheetName === "LOG_PreFinishing" || sheetName === "LOG_PRE_FINISHING") {
      var vendorPre = String(rowVals[4] || "");
      var aksiPre = String(rowVals[5] || "").toUpperCase();
      var bahanPre = String(rowVals[7] || "").toUpperCase();

      if (bahanPre === "TRANSIT VENDOR") {
        if (aksiPre !== "MAMPIR" && aksiPre !== "LANJUT") {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Aksi transit tidak dikenali untuk rollback." });
        }
        var transitRollback = aksiPre === "MAMPIR"
          ? executePreVendorTransit(ss, kodeRB, "INHOUSE", vendorPre, qty)
          : executePreVendorTransit(ss, kodeRB, vendorPre, "INHOUSE", qty);
        if (!transitRollback.success) {
          return jsonResponse({
            status: "error",
            code: transitRollback.errorCode,
            message: transitRollback.message,
            detail: transitRollback.detail || {}
          });
        }
      } else if (bahanPre === "KWAS") {
        var vPreSheet = ss.getSheetByName(VENDOR_PRE_CONFIG.SHEET_NAME);
        if (!vPreSheet) {
          return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: ERROR_CODES.SHEET_NOT_FOUND });
        }
        var vColPre = findColumnByHeader(vPreSheet, vendorPre);
        var vRowPre = findProductRow(vPreSheet, kodeRB, VENDOR_PRE_CONFIG.KODE_RB_COL, 2);
        if (vColPre < 3 || vRowPre === -1) {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Vendor atau produk tidak ditemukan pada matriks pre-finishing." });
        }
        var vCurPre = Number(vPreSheet.getRange(vRowPre, vColPre).getValue()) || 0;
        if (aksiPre === "KIRIM") {
          if (vCurPre < qty) {
            return jsonResponse({ status: "error", code: "INSUFFICIENT_STOCK", message: "Saldo vendor tidak mencukupi untuk rollback." });
          }
          vPreSheet.getRange(vRowPre, vColPre).setValue(vCurPre - qty);
        } else if (aksiPre === "TERIMA") {
          var preCurKwas = Number(dashboardSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).getValue()) || 0;
          if (preCurKwas < qty) {
            return jsonResponse({ status: "error", code: "INSUFFICIENT_STOCK", message: "Saldo PreFinishing tidak mencukupi untuk rollback." });
          }
          vPreSheet.getRange(vRowPre, vColPre).setValue(vCurPre + qty);
          dashboardSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).setValue(preCurKwas - qty);
        } else {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Aksi pre-finishing tidak dikenali untuk rollback." });
        }
      } else if (bahanPre === "VENDOR" && aksiPre === "TERIMA") {
        var preCur = Number(dashboardSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).getValue()) || 0;
        if (preCur < qty) {
          return jsonResponse({ status: "error", code: "INSUFFICIENT_STOCK", message: "Saldo PreFinishing tidak mencukupi untuk rollback." });
        }
        dashboardSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).setValue(preCur - qty);
      } else {
        return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Jenis bahan pre-finishing tidak dikenali untuk rollback." });
      }
    } else if (sheetName === "LOG_Finishing" || sheetName === "LOG_FINISHING") {
      var vendorFin = String(rowVals[4] || "");
      var aksiFin = String(rowVals[5] || "").toUpperCase();
      var vFinSheet = ss.getSheetByName(VENDOR_FIN_CONFIG.SHEET_NAME);
      if (!vFinSheet) {
        return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: ERROR_CODES.SHEET_NOT_FOUND });
      }
      var vColFin = findColumnByHeader(vFinSheet, vendorFin);
      var vRowFin = findProductRow(vFinSheet, kodeRB, 1, 2);
      if (vColFin < 3 || vRowFin === -1) {
        return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Vendor atau produk tidak ditemukan pada matriks finishing." });
      }
      var vCurFin = Number(vFinSheet.getRange(vRowFin, vColFin).getValue()) || 0;

      if (aksiFin === "KIRIM") {
        var rollFinCol = getFinishingSendSourceColumn(rowVals[7]);
        if (!rollFinCol) {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Asal transaksi #FIN Kirim tidak dikenali saat rollback." });
        }
        if (vCurFin < qty) {
          return jsonResponse({ status: "error", code: "INSUFFICIENT_STOCK", message: "Saldo vendor tidak mencukupi untuk rollback." });
        }
        var curFinOrig = Number(dashboardSheet.getRange(pRow, rollFinCol).getValue()) || 0;
        vFinSheet.getRange(vRowFin, vColFin).setValue(vCurFin - qty);
        dashboardSheet.getRange(pRow, rollFinCol).setValue(curFinOrig + qty);
      } else if (aksiFin === "TERIMA") {
        var finCategory = category;
        var siapPackingCol = getInternalStageColumn("SIAPPACKING", finCategory);
        if (!siapPackingCol) {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Kategori warna transaksi tidak ditemukan untuk rollback." });
        }
        var siapPackingCur = Number(dashboardSheet.getRange(pRow, siapPackingCol).getValue()) || 0;
        if (siapPackingCur < qty) {
          return jsonResponse({ status: "error", code: "INSUFFICIENT_STOCK", message: "Saldo SiapPacking tidak mencukupi untuk rollback." });
        }
        vFinSheet.getRange(vRowFin, vColFin).setValue(vCurFin + qty);
        dashboardSheet.getRange(pRow, siapPackingCol).setValue(siapPackingCur - qty);
      } else {
        return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Aksi finishing tidak dikenali untuk rollback." });
      }
    } else if (isSale) {
      var salePackingCol = getInternalStageColumn("PACKING", category);
      if (!salePackingCol) {
        return jsonResponse({
          status: "error",
          code: "INVALID_PAYLOAD",
          message: "Kategori warna transaksi penjualan tidak tersedia; rollback otomatis tidak aman."
        });
      }
      var packCurJ = Number(dashboardSheet.getRange(pRow, salePackingCol).getValue()) || 0;
      dashboardSheet.getRange(pRow, salePackingCol).setValue(packCurJ + qty);
    } else if (sheetName === "LOG_Reject" || sheetName === "LOG_REJECT") {
      var vendorRej = String(rowVals[4] || "");
      var aksiRej = String(rowVals[5] || "").toUpperCase();

      var rejSheet = ss.getSheetByName(REJECT_VENDOR_FIN_CONFIG.SHEET_NAME);
      if (!rejSheet) {
        return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: ERROR_CODES.SHEET_NOT_FOUND });
      }
      var rCol = findColumnByHeader(rejSheet, vendorRej);
      var rRow = findProductRow(rejSheet, kodeRB, 1, 2);
      if (rCol < 3 || rRow === -1) {
        return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Vendor atau produk tidak ditemukan pada matriks reject." });
      }
      var curR = Number(rejSheet.getRange(rRow, rCol).getValue()) || 0;
      if (aksiRej.indexOf("LAPOR") !== -1) {
        var vFinSheet = ss.getSheetByName(VENDOR_FIN_CONFIG.SHEET_NAME);
        if (!vFinSheet) {
          return jsonResponse({ status: "error", code: "SHEET_NOT_FOUND", message: ERROR_CODES.SHEET_NOT_FOUND });
        }
        var vfCol = findColumnByHeader(vFinSheet, vendorRej);
        var vfRow = findProductRow(vFinSheet, kodeRB, 1, 2);
        if (vfCol < 3 || vfRow === -1) {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Vendor atau produk tidak ditemukan pada matriks finishing." });
        }
        if (curR < qty) {
          return jsonResponse({ status: "error", code: "INSUFFICIENT_STOCK", message: "Saldo reject tidak mencukupi untuk rollback." });
        }
        var curVF = Number(vFinSheet.getRange(vfRow, vfCol).getValue()) || 0;
        rejSheet.getRange(rRow, rCol).setValue(curR - qty);
        vFinSheet.getRange(vfRow, vfCol).setValue(curVF + qty);
      } else if (aksiRej === "DIAMBIL_KE_PABRIK") {
        var preCurR = Number(dashboardSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).getValue()) || 0;
        if (preCurR < qty) {
          return jsonResponse({ status: "error", code: "INSUFFICIENT_STOCK", message: "Saldo PreFinishing tidak mencukupi untuk rollback." });
        }
        rejSheet.getRange(rRow, rCol).setValue(curR + qty);
        dashboardSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).setValue(preCurR - qty);
      } else {
        return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Aksi reject tidak dikenali untuk rollback." });
      }
    }

    // Tandai status baris transaksi sebagai VOID/BATAL
    targetSheet.getRange(1, statusCol).setValue("Status");
    targetSheet.getRange(rowToRollback, statusCol).setValue("VOID / DIBATALKAN (" + getFormattedToday() + ")");

    return jsonResponse({
      status: "success",
      code: "OK",
      message: "Transaksi " + (noTransaksi || "#" + rowToRollback) + " berhasil dibatalkan dan saldo stok telah dikembalikan."
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/**
 * Handler: RESET_INVENTORY_BALANCES (Reset bulanan seluruh angka saldo ke 0, master SKU & vendor tetap utuh)
 */
function columnIndexToLetter(colIndex) {
  var letter = "";
  var temp = colIndex;
  while (temp > 0) {
    var rem = (temp - 1) % 26;
    letter = String.fromCharCode(65 + rem) + letter;
    temp = Math.floor((temp - 1) / 26);
  }
  return letter || "C";
}

function setVendorMatrixSumFormula(cell, sheetName, maxColLetter, rowNum) {
  if (!inventoryTransaction) throw new Error("Mutasi harus melalui transaksi inventori.");
  var rangeStr = sheetName + "!$C$2:$" + maxColLetter;
  var critRange = sheetName + "!$A$2:$A";
  var locale = getTargetSpreadsheet().getSpreadsheetLocale().replace(/_/g, "-");
  var decimal = new Intl.NumberFormat(locale).format(1.1);
  var separator = decimal.indexOf(",") !== -1 ? ";" : decimal.indexOf(".") !== -1 ? "," : "";
  if (!separator) throw new Error("Locale spreadsheet tidak didukung.");
  cell.setFormula("=IFERROR(SUM(FILTER(" + rangeStr + separator + " " + critRange + "=$A" + rowNum + "))" + separator + " 0)");
}

function repairAllDashboardFormulas(payload) {
  if (!inventoryTransaction) return runInventoryAction("REPAIR_DASHBOARD_FORMULAS", payload, repairAllDashboardFormulas);
  var ss = getTargetSpreadsheet();
  var repairedRows = repairDashboardFormulas(ss);
  return jsonResponse({ status: "success", code: "OK", repairedRows: repairedRows,
    message: "Formula DASHBOARD_STOK berhasil diperbaiki untuk " + repairedRows + " baris produk." });
}

/**
 * Pasang ulang formula dashboard (kolom C=vendorPre, D=vendorFin, M=totalReject, N=totalAset)
 * di seluruh baris DASHBOARD_STOK. Menggunakan SUM(FILTER(...)) agar seluruh kolom vendor (C..akhir)
 * ikut terjumlahkan — bukan hanya kolom C seperti SUMIF(A:A, crit, C:Z).
 */
function repairDashboardFormulas(ss) {
  if (!inventoryTransaction || ss !== inventoryTransaction.spreadsheet) throw new Error("Mutasi harus melalui transaksi inventori.");
  var dashSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
  if (!dashSheet) return 0;
  var lastRow = dashSheet.getLastRow();
  if (lastRow < DASHBOARD_CONFIG.DATA_START_ROW) return 0;

  var preSheet = ss.getSheetByName(VENDOR_PRE_CONFIG.SHEET_NAME);
  var finSheet = ss.getSheetByName(VENDOR_FIN_CONFIG.SHEET_NAME);
  var rejSheet = ss.getSheetByName(REJECT_VENDOR_FIN_CONFIG.SHEET_NAME);
  var preEndCol = columnIndexToLetter(Math.max(preSheet ? preSheet.getMaxColumns() : 3, 3));
  var finEndCol = columnIndexToLetter(Math.max(finSheet ? finSheet.getMaxColumns() : 3, 3));
  var rejEndCol = columnIndexToLetter(Math.max(rejSheet ? rejSheet.getMaxColumns() : 3, 3));

  for (var fRow = DASHBOARD_CONFIG.DATA_START_ROW; fRow <= lastRow; fRow++) {
    // Kolom C: Barang di Vendor Pre-Finishing (matriks STOK_PER_VENDOR_PRE)
    var cellC = dashSheet.getRange(fRow, DASHBOARD_CONFIG.COLUMNS.VENDOR_PRE_TOTAL);
    setVendorMatrixSumFormula(cellC, VENDOR_PRE_CONFIG.SHEET_NAME, preEndCol, fRow);

    // Kolom D: Barang di Vendor Finishing (matriks STOK_PER_VENDOR_FIN)
    var cellD = dashSheet.getRange(fRow, DASHBOARD_CONFIG.COLUMNS.VENDOR_FIN_TOTAL);
    setVendorMatrixSumFormula(cellD, VENDOR_FIN_CONFIG.SHEET_NAME, finEndCol, fRow);

    // Kolom M: Reject Vendor Finishing (matriks REJECT_PER_VENDOR_FIN)
    var cellJ = dashSheet.getRange(fRow, DASHBOARD_CONFIG.COLUMNS.TOTAL_REJECT);
    setVendorMatrixSumFormula(cellJ, REJECT_VENDOR_FIN_CONFIG.SHEET_NAME, rejEndCol, fRow);

    // Kolom N: Total Aset = vendor pre + vendor fin + seluruh tahap internal (reject tidak dihitung)
    dashSheet.getRange(fRow, DASHBOARD_CONFIG.COLUMNS.TOTAL_ASET).setFormula(
      '=SUM(C' + fRow + ':L' + fRow + ')'
    );
  }
  return lastRow - DASHBOARD_CONFIG.DATA_START_ROW + 1;
}

/**
 * Mengganti struktur DASHBOARD_STOK ke alur transaksi saat ini.
 * Saldo dan jurnal tidak dipindahkan karena sistem belum dipakai; SKU dan nama produk dipertahankan.
 */
function handleSetupTransactionFlow(payload) {
  if (!inventoryTransaction) return runInventoryAction("SETUP_TRANSACTION_FLOW", payload, handleSetupTransactionFlow);
  var data = payload.data || {};
  if (data.confirmReset !== true) {
    return jsonResponse({
      status: "error",
      code: "CONFIRMATION_REQUIRED",
      message: "Setup alur baru akan mengosongkan saldo dashboard. Kirim confirmReset: true untuk melanjutkan."
    });
  }

  var ss = getTargetSpreadsheet();
  var dashSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
  if (!dashSheet) {
    return jsonResponse({
      status: "error",
      code: "SHEET_NOT_FOUND",
      message: ERROR_CODES.SHEET_NOT_FOUND + " (DASHBOARD_STOK)"
    });
  }

  var headers = [[
    "Kode Raw Body", "Nama Produk", "Vendor Pre-Finishing", "Vendor Finishing", "Sanding",
    "PreFinishing", "Finishing MR DIY", "Finishing Pendopo",
    "SiapPacking MR DIY", "SiapPacking Pendopo",
    "Packing MR DIY", "Packing Pendopo",
    "Reject Vendor Finishing", "Total Aset"
  ]];
  var lastRow = Math.max(dashSheet.getLastRow(), DASHBOARD_CONFIG.DATA_START_ROW);
  var lastCol = Math.max(dashSheet.getLastColumn(), headers[0].length);
  dashSheet.getRange(1, 1, 1, lastCol).clearContent();
  dashSheet.getRange(1, 1, 1, headers[0].length).setValues(headers).setFontWeight("bold");
  if (lastRow >= DASHBOARD_CONFIG.DATA_START_ROW) {
    dashSheet.getRange(
      DASHBOARD_CONFIG.DATA_START_ROW,
      DASHBOARD_CONFIG.COLUMNS.VENDOR_PRE_TOTAL,
      lastRow - DASHBOARD_CONFIG.DATA_START_ROW + 1,
      lastCol - DASHBOARD_CONFIG.COLUMNS.VENDOR_PRE_TOTAL + 1
    ).clearContent();
  }
  handleResetInventoryBalances({ data: {} });

  return jsonResponse({
    status: "success",
    code: "OK",
    message: "DASHBOARD_STOK telah diatur ulang dengan Finishing, SiapPacking, dan Packing terpisah MR DIY/Pendopo (14 kolom)."
  });
}

function setupTransactionFlowDashboard(payload) {
  return handleSetupTransactionFlow(payload || {});
}

function handleResetInventoryBalances(payload) {
  if (!inventoryTransaction) return runInventoryAction("RESET_INVENTORY_BALANCES", payload, handleResetInventoryBalances);
  var ss = getTargetSpreadsheet();

  try {
    var clearedSheets = [];

    // 1. Reset saldo dashboard, formula vendor pre/finishing/reject/total tetap aktif.
    var dashSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
    if (dashSheet) {
      var lastRow = dashSheet.getLastRow();
      if (lastRow >= DASHBOARD_CONFIG.DATA_START_ROW) {
        var numRows = lastRow - DASHBOARD_CONFIG.DATA_START_ROW + 1;
        
        // Zero out internal stages: Sanding, PreFinishing, dan jalur MR DIY/Pendopo.
        var zeroWip = [];
        for (var w = 0; w < numRows; w++) {
          zeroWip.push([0, 0, 0, 0, 0, 0, 0, 0]);
        }
        dashSheet.getRange(DASHBOARD_CONFIG.DATA_START_ROW, DASHBOARD_CONFIG.COLUMNS.WIP_SANDING, numRows, 8).setValues(zeroWip);

        // Pastikan formula vendor pre, vendor finishing, reject, dan total aset dipasang ulang.
        repairDashboardFormulas(ss);

        clearedSheets.push(DASHBOARD_CONFIG.SHEET_NAME);
      }
    }

    // 2. Reset matriks saldo vendor di STOK_PER_VENDOR_PRE (Kolom C ke kanan)
    var vPreSheet = ss.getSheetByName(VENDOR_PRE_CONFIG.SHEET_NAME);
    if (vPreSheet) {
      var lastRowPre = vPreSheet.getLastRow();
      var lastColPre = vPreSheet.getLastColumn();
      if (lastRowPre >= 2 && lastColPre >= 3) {
        var rowsPre = lastRowPre - 1;
        var colsPre = lastColPre - 2;
        var zeroPre = [];
        for (var zp = 0; zp < rowsPre; zp++) {
          var rowZ = [];
          for (var cp = 0; cp < colsPre; cp++) rowZ.push(0);
          zeroPre.push(rowZ);
        }
        vPreSheet.getRange(2, 3, rowsPre, colsPre).setValues(zeroPre);
        clearedSheets.push(VENDOR_PRE_CONFIG.SHEET_NAME);
      }
    }

    // 3. Reset matriks saldo vendor di STOK_PER_VENDOR_FIN (Kolom C ke kanan)
    var vFinSheet = ss.getSheetByName(VENDOR_FIN_CONFIG.SHEET_NAME);
    if (vFinSheet) {
      var lastRowFin = vFinSheet.getLastRow();
      var lastColFin = vFinSheet.getLastColumn();
      if (lastRowFin >= 2 && lastColFin >= 3) {
        var rowsFin = lastRowFin - 1;
        var colsFin = lastColFin - 2;
        var zeroFin = [];
        for (var zf = 0; zf < rowsFin; zf++) {
          var rowZF = [];
          for (var cf = 0; cf < colsFin; cf++) rowZF.push(0);
          zeroFin.push(rowZF);
        }
        vFinSheet.getRange(2, 3, rowsFin, colsFin).setValues(zeroFin);
        clearedSheets.push(VENDOR_FIN_CONFIG.SHEET_NAME);
      }
    }

    // 4. Reset matriks saldo reject di REJECT_PER_VENDOR_FIN (Kolom C ke kanan)
    var rejSheet = ss.getSheetByName(REJECT_VENDOR_FIN_CONFIG.SHEET_NAME);
    if (rejSheet) {
      var lastRowRej = rejSheet.getLastRow();
      var lastColRej = rejSheet.getLastColumn();
      if (lastRowRej >= 2 && lastColRej >= 3) {
        var rowsRej = lastRowRej - 1;
        var colsRej = lastColRej - 2;
        var zeroRej = [];
        for (var zr = 0; zr < rowsRej; zr++) {
          var rowZR = [];
          for (var cr = 0; cr < colsRej; cr++) rowZR.push(0);
          zeroRej.push(rowZR);
        }
        rejSheet.getRange(2, 3, rowsRej, colsRej).setValues(zeroRej);
        clearedSheets.push(REJECT_VENDOR_FIN_CONFIG.SHEET_NAME);
      }
    }

    // 5. Reset seluruh sheet Log Mutasi Transaksi (Hapus baris data log, baris 1 header tetap utuh)
    var logSheetAliases = [
      ["LOG_Internal", "MUTASI_INTERNAL"],
      ["LOG_PreFinishing", "LOG_PRE_FINISHING", "PRE_FINISHING"],
      ["LOG_Finishing", "LOG_FINISHING", "FINISHING"],
      ["LOG_Penjualan", "PENJUALAN", "PENJUALAN_GUDANG"],
      ["LOG_Reject", "LOG_REJECT"]
    ];

    logSheetAliases.forEach(function(aliases) {
      aliases.forEach(function(name) {
        var lSheet = ss.getSheetByName(name);
        if (lSheet) {
          var lLastRow = lSheet.getLastRow();
          if (lLastRow >= 2) {
            var lLastCol = Math.max(lSheet.getLastColumn(), 1);
            lSheet.getRange(2, 1, lLastRow - 1, lLastCol).clearContent();
            clearedSheets.push(lSheet.getName());
          }
        }
      });
    });

    return jsonResponse({
      status: "success",
      code: "OK",
      message: "Reset bulanan tuntas! Saldo angka dinolkan dan riwayat log transaksi direset bersih. Master SKU, vendor, dan rumus formula tetap aman.",
      clearedSheets: clearedSheets
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}

/**
 * Handler: SET_INVENTORY_INITIAL_BALANCES (Input Opname / Saldo Awal Bulanan)
 */
function handleSetInventoryInitialBalances(payload) {
  if (!inventoryTransaction) return runInventoryAction("SET_INVENTORY_INITIAL_BALANCES", payload, handleSetInventoryInitialBalances);
  var ss = getTargetSpreadsheet();

  var data = payload.data || {};
  var items = data.items || [];
  var note = data.catatan || "Opname Awal Bulan";
  var pic = data.pic || "Dashboard Web";

  if (!Array.isArray(items) || !items.length) {
    return jsonResponse({
      status: "error",
      code: "INVALID_PAYLOAD",
      message: "Daftar produk saldo awal tidak boleh kosong."
    });
  }

  try {
    var dashSheet = ss.getSheetByName(DASHBOARD_CONFIG.SHEET_NAME);
    if (!dashSheet) {
      return jsonResponse({
        status: "error",
        code: "SHEET_NOT_FOUND",
        message: "Sheet DASHBOARD_STOK tidak ditemukan."
      });
    }
    var fields = ["stokSanding", "stokPreFin", "stokFinMrDiy", "stokFinPendopo",
      "stokSiapPackingMrDiy", "stokSiapPackingPendopo", "stokPackingMrDiy", "stokPackingPendopo"];
    var seen = {};
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var code = item && typeof item.kodeRawBody === "string" ? item.kodeRawBody.trim().toUpperCase() : "";
      if (!code || seen[code]) return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Kode produk opname tidak valid atau berulang." });
      seen[code] = true;
      if (findProductRow(dashSheet, code, DASHBOARD_CONFIG.COLUMNS.KODE_RB, DASHBOARD_CONFIG.DATA_START_ROW) < 0) {
        return jsonResponse({ status: "error", code: "PRODUCT_NOT_FOUND", message: ERROR_CODES.PRODUCT_NOT_FOUND });
      }
      for (var f = 0; f < fields.length; f++) {
        var value = item[fields[f]];
        if (value == null || value === "") continue;
        if ((typeof value !== "number" && (typeof value !== "string" || !/^\d+$/.test(value.trim()))) ||
            !Number.isSafeInteger(Number(value)) || Number(value) < 0) {
          return jsonResponse({ status: "error", code: "INVALID_PAYLOAD", message: "Saldo opname harus bilangan bulat tidak negatif." });
        }
      }
    }


    var updatedCount = 0;
    var timestamp = new Date();

    items.forEach(function(item) {
      var kodeRB = (item.kodeRawBody || "").toString().trim();
      if (!kodeRB) return;

      var pRow = findProductRow(dashSheet, kodeRB, DASHBOARD_CONFIG.COLUMNS.KODE_RB, DASHBOARD_CONFIG.DATA_START_ROW);
      if (pRow <= 0) return;

      var stokSanding = parseInt(item.stokSanding, 10);
      var stokPreFin = parseInt(item.stokPreFin, 10);
      var stokFinMrDiy = parseInt(item.stokFinMrDiy, 10);
      var stokFinPendopo = parseInt(item.stokFinPendopo, 10);
      var stokSiapPackingMrDiy = parseInt(item.stokSiapPackingMrDiy, 10);
      var stokSiapPackingPendopo = parseInt(item.stokSiapPackingPendopo, 10);
      var stokPackingMrDiy = parseInt(item.stokPackingMrDiy, 10);
      var stokPackingPendopo = parseInt(item.stokPackingPendopo, 10);

      if (!isNaN(stokSanding)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_SANDING).setValue(Math.max(0, stokSanding));
      if (!isNaN(stokPreFin)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PREFINISHING).setValue(Math.max(0, stokPreFin));
      if (!isNaN(stokFinMrDiy)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_FINISHING_MRDIY).setValue(Math.max(0, stokFinMrDiy));
      if (!isNaN(stokFinPendopo)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_FINISHING_PENDOPO).setValue(Math.max(0, stokFinPendopo));
      if (!isNaN(stokSiapPackingMrDiy)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_SIAP_PACKING_MRDIY).setValue(Math.max(0, stokSiapPackingMrDiy));
      if (!isNaN(stokSiapPackingPendopo)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_SIAP_PACKING_PENDOPO).setValue(Math.max(0, stokSiapPackingPendopo));
      if (!isNaN(stokPackingMrDiy)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PACKING_MRDIY).setValue(Math.max(0, stokPackingMrDiy));
      if (!isNaN(stokPackingPendopo)) dashSheet.getRange(pRow, DASHBOARD_CONFIG.COLUMNS.WIP_PACKING_PENDOPO).setValue(Math.max(0, stokPackingPendopo));

      // CATATAN: vendorFin / rejectFin TIDAK disentuh di sini.
      // Matriks STOK_PER_VENDOR_FIN dan REJECT_PER_VENDOR_FIN
      // hanya boleh berubah lewat transaksi berlog (#FIN, #REJECT, rollback).
      // Alasan: web hanya menyimpan total, sedangkan sheet menyimpan distribusi
      // per-vendor — menimpa total dari web akan menghapus distribusi tersebut.

      updatedCount++;
    });

    // Catat satu entri log opname ke LOG_Internal jika sheet tersedia
    try {
      var logSheet = ss.getSheetByName("LOG_Internal") || ss.getSheetByName("MUTASI_INTERNAL");
      if (logSheet) {
        logSheet.appendRow([
          timestamp,
          data.noTransaksi,
          items.map(function(i){ return i.kodeRawBody; }).join(", "),
          "-",
          "DASHBOARD",
          "OPNAME",
          updatedCount,
          pic,
          note
        ]);
      }
    } catch (eLog) {
      inventoryTransaction.failed = true;
    }

    return jsonResponse({
      status: "success",
      code: "OK",
      message: "Berhasil memperbarui saldo awal opname untuk " + updatedCount + " produk SKU.",
      updatedCount: updatedCount
    });
  } catch (error) {
    return jsonResponse({
      status: "error",
      code: "SYSTEM_ERROR",
      message: "Terjadi kesalahan sistem."
    });
  }
}