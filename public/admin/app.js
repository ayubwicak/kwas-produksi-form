const dashboardFetch = window.fetch.bind(window);
let dashboardCsrf = "";
const mutationLockKey = "dashboard.pendingMutation";
let dashboardGeneration = null;
let generationChanged = false;
const reconciliationMessage = "Hasil mutasi belum pasti. Jangan kirim ulang; hentikan penulis dan lakukan rekonsiliasi jurnal serta saldo sebelum membuka kunci.";

function showMutationLock() {
  const pending = localStorage.getItem(mutationLockKey);
  if (!pending) {
    document.getElementById("mutationLockNotice")?.remove();
    return;
  }
  if (document.getElementById("mutationLockNotice")) return;
  const notice = document.createElement("div");
  notice.id = "mutationLockNotice";
  notice.setAttribute("role", "alert");
  const text = document.createElement("p");
  text.textContent = `${reconciliationMessage} ID: ${pending}`;
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Buka kunci setelah rekonsiliasi";
  button.addEventListener("click", async () => {
    if (!navigator.locks?.request) {
      showToast("Web Locks tidak tersedia; pembukaan kunci diblokir.", "error");
      return;
    }
    if (window.prompt("Setelah rekonsiliasi selesai dan penulis lama berhenti, ketik ID transaksi untuk membuka kunci:") !== pending) return;
    await navigator.locks.request(mutationLockKey, { ifAvailable: true }, lock => {
      if (!lock) {
        showToast("Mutasi masih berlangsung; pembukaan kunci diblokir.", "error");
        return;
      }
      if (localStorage.getItem(mutationLockKey) === pending) localStorage.removeItem(mutationLockKey);
      notice.remove();
      showMutationLock();
    });
  });
  notice.append(text, button);
  document.body.prepend(notice);
}

window.fetch = async (input, options = {}) => {
  const method = (options.method || "GET").toUpperCase();
  if (typeof input === "string" && input.startsWith("/api/")) input = `/api/admin/${input.slice(5)}`;
  const headers = new Headers(options.headers || {});
  const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (!mutation) {
    const response = await dashboardFetch(input, { ...options, headers });
    if (response.ok && typeof input === "string" && input.startsWith("/api/admin/dashboard")) {
      const data = (await response.clone().json()).data;
      const incoming = data?.targetGeneration;
      if (typeof incoming !== "string" || !incoming) generationChanged = true;
      else if (dashboardGeneration === null) dashboardGeneration = incoming;
      else if (dashboardGeneration !== incoming) generationChanged = true;
    }
    if (response.status === 401) location.assign("/admin/login");
    return response;
  }
  const nonInventorySetting = input === "/api/admin/config" || input === "/api/admin/config/test";
  if (!nonInventorySetting) {
    if (!dashboardGeneration || generationChanged) {
      throw new Error("Target spreadsheet belum siap atau telah berubah. Muat ulang halaman dan periksa data sebelum mengubahnya.");
    }
    headers.set("X-Target-Generation", dashboardGeneration);
  }
  if (!navigator.locks?.request) {
    throw new Error("Web Locks tidak tersedia; mutasi diblokir untuk mencegah transaksi ganda.");
  }
  return navigator.locks.request(mutationLockKey, { ifAvailable: true }, async lock => {
    if (!lock) throw new Error("Mutasi lain sedang berlangsung; tunggu hasilnya sebelum mencoba lagi.");
    if (localStorage.getItem(mutationLockKey)) {
      showMutationLock();
      throw new Error(reconciliationMessage);
    }
    const id = crypto.randomUUID();
    localStorage.setItem(mutationLockKey, id);
    headers.set("X-CSRF-Token", dashboardCsrf);
    headers.set("X-Transaction-Id", id);
    try {
      const response = await dashboardFetch(input, { ...options, headers });
      if (response.status === 401) location.assign("/admin/login");
      const result = await response.clone().json();
      if (response.ok && (result.success === true || result.status === "success")) {
        if (localStorage.getItem(mutationLockKey) === id) localStorage.removeItem(mutationLockKey);
      } else {
        showMutationLock();
      }
      return response;
    } catch {
      showMutationLock();
      throw new Error(reconciliationMessage);
    }
  });
};
window.addEventListener("storage", showMutationLock);
showMutationLock();

// ==========================================
// KWaS COMMAND — Dashboard Engine (API-backed)
// ==========================================

let cachedProducts = [];
let cachedVendors = [];
let cachedLogs = [];
let cachedVendorMatrix = { pre: {}, fin: {}, reject: {}, preVendors: [], finVendors: [], rejectVendors: [] };

let currentTab = "whatsapp";
let activeHighlight = "all";
let isBulkMode = false;
let bulkDraft = {};          // key: "RB102001__wipSanding" -> newVal
let activePopover = null;    // { code, colKey }
let activePanelCode = null;  // SKU yang sedang dibuka di Panel Edit 1 Produk
let isSavingPanel = false;   // true selama batch simpan panel masih berjalan
let isSavingData = false;    // true selama simpan inline/bulk masih berjalan
let pendingDashboardRefresh = false; // refresh tertunda karena user sedang mengedit
let lastDashboardSignature = null;   // sidik isi data terakhir yang sudah dirender

// True selama ada penyimpanan yang belum selesai. Refresh latar belakang
// ditahan agar respons lama tidak menimpa angka yang baru diisi user
// (penyebab angka tampil lalu hilang sebentar).
function isSaveInProgress() {
  return isSavingPanel || isSavingData;
}

// Nilai yang baru disimpan dan belum dikonfirmasi oleh pembacaan server.
// Selama respons server masih berisi nilai lama, respons itu diabaikan agar
// angka yang baru diisi tidak sempat "hilang" lalu muncul lagi.
let saveExpectations = []; // { code, field, value, until }

function normCode(value) {
  return String(value || "").trim().toUpperCase();
}

function recordSaveExpectation(code, field, value, ttlMs = 15000) {
  const key = normCode(code);
  saveExpectations = saveExpectations.filter(
    (e) => !(e.code === key && e.field === field)
  );
  saveExpectations.push({
    code: key,
    field,
    value: num(value),
    until: Date.now() + ttlMs
  });
}

function clearSaveExpectations(code) {
  const key = normCode(code);
  saveExpectations = saveExpectations.filter((e) => e.code !== key);
}

// Nilai sebuah field pada data yang baru diterima, dihitung dengan sumber yang
// sama seperti tabel: V. PRE / V. FIN / REJECT = jumlah matriks vendor.
function incomingFieldValue(products, matrix, code, field) {
  const key = normCode(code);
  if (field === "vendorPre" || field === "vendorFin" || field === "totalReject") {
    const m = field === "vendorPre" ? "pre" : field === "vendorFin" ? "fin" : "reject";
    const byCode = (matrix && matrix[m]) || {};
    const row = byCode[key];
    if (row) {
      return Object.keys(row).reduce((sum, v) => sum + num(row[v]), 0);
    }
  }
  const p = (products || []).find((x) => normCode(x.kodeRawBody) === key);
  return p ? num(p[field]) : null;
}

// True bila respons masih belum memuat perubahan yang baru disimpan.
function dashboardResponseIsStale(products, matrix) {
  const now = Date.now();
  saveExpectations = saveExpectations.filter((e) => e.until > now);
  let stale = false;
  saveExpectations = saveExpectations.filter((e) => {
    const value = incomingFieldValue(products, matrix, e.code, e.field);
    if (value === null) return true;          // produk belum ada; tunggu
    if (value === e.value) return false;      // sudah terkonfirmasi
    stale = true;
    return true;                              // belum terkonfirmasi
  });
  return stale;
}

// Draft edit matriks vendor. Dipisah dari DOM supaya nilai tidak hilang saat
// daftar vendor difilter/diurutkan ulang.
let matrixDraft = null;      // { pre: {vendor: qty}, fin: {...}, reject: {...} }
let matrixOriginal = null;   // snapshot saat panel dibuka (untuk deteksi perubahan)
let matrixFilter = { pre: "", fin: "", reject: "" };
let matrixOnlyStock = { pre: false, fin: false, reject: false };
let matrixUnregistered = { pre: {}, fin: {}, reject: {} }; // vendor read-only (tidak ada di header)
let activeMatrixTab = "pre"; // tab aktif panel vendor (pre / fin / reject)

// ==========================================
// 1. COLUMN DEFINITIONS & COLOR SYSTEM
// ==========================================
// matrix: "pre" | "fin" | "reject" -> kolom agregat SUMIF yang diedit PER VENDOR.
//   Dashboard menyimpan total (kolom C/D/M) sebagai formula SUMIF dari matriks,
//   jadi menulis angka langsung ke sel itu akan menghapus distribusi per-vendor.
//   Kolom bertanda `matrix` membuka editor per-vendor dan menulis ke matriks.
const EDITABLE_COLS = [
  {
    key: "wipSanding", payloadKey: "stokSanding", label: "SANDING", group: "awal",
    pill: "bg-amber-100 text-amber-800",
    desc: "Barang mentah di tahap amplas internal sebelum pre-finishing."
  },
  {
    key: "wipPreFin", payloadKey: "stokPreFin", label: "PREFIN", group: "awal",
    pill: "bg-amber-100 text-amber-800",
    desc: "Stok internal yang sudah selesai pre-finishing, siap ke finishing."
  },
  {
    key: "vendorPre", label: "V. PRE", group: "vendor",
    matrix: "pre", matrixVendorsKey: "preVendors",
    pill: "bg-indigo-100 text-indigo-800",
    desc: "Total stok yang sedang dikerjakan di vendor Pre-Finishing. Diisi per vendor, total dihitung otomatis oleh formula SUMIF."
  },
  {
    key: "vendorFin", label: "V. FIN", group: "vendor",
    matrix: "fin", matrixVendorsKey: "finVendors",
    pill: "bg-indigo-100 text-indigo-800",
    desc: "Total stok yang sedang dikerjakan di vendor Finishing. Diisi per vendor, total dihitung otomatis oleh formula SUMIF."
  },
  {
    key: "wipFinMrDiy", payloadKey: "stokFinMrDiy", label: "FIN MR DIY", group: "finishing",
    pill: "bg-sky-100 text-sky-800",
    desc: "Barang selesai finishing khusus standar buyer MR DIY."
  },
  {
    key: "wipFinPendopo", payloadKey: "stokFinPendopo", label: "FIN PENDOPO", group: "finishing",
    pill: "bg-sky-100 text-sky-800",
    desc: "Barang selesai finishing khusus standar buyer Pendopo."
  },
  {
    key: "wipSiapPackingMrDiy", payloadKey: "stokSiapPackingMrDiy", label: "SIAP MR DIY", group: "packing",
    pill: "bg-teal-100 text-teal-800",
    desc: "Lolos QC dan siap masuk antrean packing MR DIY."
  },
  {
    key: "wipSiapPackingPendopo", payloadKey: "stokSiapPackingPendopo", label: "SIAP PENDOPO", group: "packing",
    pill: "bg-teal-100 text-teal-800",
    desc: "Lolos QC dan siap masuk antrean packing Pendopo."
  },
  {
    key: "wipPackingMrDiy", payloadKey: "stokPackingMrDiy", label: "PACK MR DIY", group: "packing",
    pill: "bg-emerald-100 text-emerald-800",
    desc: "Sudah dikemas rapi (finished goods) siap kirim ke MR DIY."
  },
  {
    key: "wipPackingPendopo", payloadKey: "stokPackingPendopo", label: "PACK PENDOPO", group: "packing",
    pill: "bg-emerald-100 text-emerald-800",
    desc: "Sudah dikemas rapi (finished goods) siap kirim ke Pendopo."
  },
  {
    key: "totalReject", label: "REJECT", group: "reject",
    matrix: "reject", matrixVendorsKey: "rejectVendors",
    pill: "bg-rose-100 text-rose-700",
    desc: "Barang rusak/cacat dari vendor finishing. Diisi per vendor, total dihitung otomatis oleh formula SUMIF (tidak dihitung ke Total Aset)."
  }
];

// Kartu berwarna per kolom untuk Panel Edit 1 Produk
const PANEL_CARD_STYLE = {
  awal: {
    card: "bg-amber-50/70 border-amber-200",
    title: "text-amber-900",
    descCls: "text-amber-800/80",
    btn: "bg-amber-100 text-amber-800 hover:bg-amber-200"
  },
  vendor: {
    card: "bg-indigo-50/70 border-indigo-200",
    title: "text-indigo-900",
    descCls: "text-indigo-800/80",
    btn: "bg-indigo-100 text-indigo-800 hover:bg-indigo-200"
  },
  finishing: {
    card: "bg-sky-50/70 border-sky-200",
    title: "text-sky-900",
    descCls: "text-sky-800/80",
    btn: "bg-sky-100 text-sky-800 hover:bg-sky-200"
  },
  packing: {
    card: "bg-emerald-50/70 border-emerald-200",
    title: "text-emerald-900",
    descCls: "text-emerald-800/80",
    btn: "bg-emerald-100 text-emerald-800 hover:bg-emerald-200"
  },
  reject: {
    card: "bg-rose-50/70 border-rose-200",
    title: "text-rose-900",
    descCls: "text-rose-800/80",
    btn: "bg-rose-100 text-rose-800 hover:bg-rose-200"
  }
};

const PANEL_MATRIX_COLS = EDITABLE_COLS.filter((col) => col.matrix);


// ==========================================
// 2. SMALL UTILITIES
// ==========================================
function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function num(value) {
  return Number(value) || 0;
}

function fmt(value) {
  return num(value).toLocaleString("id-ID");
}

// Baca respons API dengan aman. Server yang belum di-restart bisa mengembalikan
// index.html (fallback SPA) untuk endpoint baru, sehingga `res.json()` gagal
// dengan pesan "Unexpected token '<'". Helper ini mengubahnya menjadi pesan
// yang bisa ditindaklanjuti.
async function readJsonResponse(res) {
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const looksHtml = /^\s*</.test(text);
    const hint = looksHtml
      ? "Server mengembalikan halaman HTML, bukan JSON. Kemungkinan server lokal belum di-restart sehingga endpoint baru belum aktif."
      : "Respons server tidak valid (bukan JSON).";
    throw new Error(`${hint} (HTTP ${res.status})`);
  }
  if (!res.ok && data && typeof data === "object" && !data.message) {
    data.message = `Permintaan gagal (HTTP ${res.status}).`;
  }
  return data;
}

function refreshIcons() {
  if (window.lucide && typeof window.lucide.createIcons === "function") {
    window.lucide.createIcons();
  }
}

function getActivePIC() {
  const el = document.getElementById("active-pic-input");
  return (el && el.value.trim()) || "Admin Dashboard Web";
}

// Total aset = seluruh saldo WIP + saldo vendor (REJECT tidak dihitung).
function recalcTotalAset(prod) {
  if (!prod) return 0;
  prod.totalAset = num(prod.vendorPre) + num(prod.vendorFin) +
    num(prod.wipSanding) + num(prod.wipPreFin) +
    num(prod.wipFinMrDiy) + num(prod.wipFinPendopo) +
    num(prod.wipSiapPackingMrDiy) + num(prod.wipSiapPackingPendopo) +
    num(prod.wipPackingMrDiy) + num(prod.wipPackingPendopo);
  return prod.totalAset;
}

// ==========================================
// 2b. VENDOR MATRIX HELPERS (V.PRE / V.FIN / REJECT)
// ==========================================
// Matriks: cachedVendorMatrix[matrix][KODE_RB][NAMA_VENDOR] = qty
function getMatrixVendors(matrix) {
  const list = (cachedVendorMatrix[`${matrix}Vendors`] || []).filter((v) => String(v || "").trim() !== "");
  if (list.length) return list;

  // Fallback: bila respons GAS belum memuat header matriks (mis. GAS belum
  // di-redeploy), pakai daftar vendor dari VENDOR_MASTER sesuai tipenya.
  const wantPre = matrix === "pre";
  return cachedVendors
    .filter((v) => {
      const tipe = String(v.tipeVendor || "").toLowerCase();
      return wantPre ? tipe.includes("pre") : tipe.includes("fin");
    })
    .map((v) => String(v.namaVendor || "").trim())
    .filter(Boolean);
}

function getMatrixValue(code, matrix, vendorName) {
  const byCode = cachedVendorMatrix[matrix] || {};
  const row = byCode[String(code || "").trim().toUpperCase()] || {};
  return num(row[vendorName]);
}

function getMatrixTotal(code, matrix) {
  const byCode = cachedVendorMatrix[matrix] || {};
  const row = byCode[String(code || "").trim().toUpperCase()] || {};
  return Object.keys(row).reduce((sum, v) => sum + num(row[v]), 0);
}

// Jumlah vendor yang punya saldo > 0 (dipakai badge ringkas di tabel).
function countActiveVendors(code, matrix) {
  const byCode = cachedVendorMatrix[matrix] || {};
  const row = byCode[String(code || "").trim().toUpperCase()] || {};
  return Object.keys(row).filter((v) => num(row[v]) > 0).length;
}

// True bila baris produk ini ada di matriks vendor.
function matrixHasRow(code, matrix) {
  const byCode = cachedVendorMatrix[matrix] || {};
  return Object.prototype.hasOwnProperty.call(byCode, String(code || "").trim().toUpperCase());
}

// Sel tabel, kartu metrik, dan drawer memakai angka yang sama: jumlah saldo
// seluruh vendor pada baris produk itu. Kolom C/D/M di DASHBOARD_STOK hanya
// dipakai bila data matriks belum tersedia (mis. GAS belum di-redeploy).
function normalizeTotalsFromVendorMatrix() {
  cachedProducts.forEach((p) => {
    if (isMatrixDataAvailable("pre") && matrixHasRow(p.kodeRawBody, "pre")) {
      p.vendorPre = getMatrixTotal(p.kodeRawBody, "pre");
    }
    if (isMatrixDataAvailable("fin") && matrixHasRow(p.kodeRawBody, "fin")) {
      p.vendorFin = getMatrixTotal(p.kodeRawBody, "fin");
    }
    if (isMatrixDataAvailable("reject") && matrixHasRow(p.kodeRawBody, "reject")) {
      p.totalReject = getMatrixTotal(p.kodeRawBody, "reject");
    }
    recalcTotalAset(p);
  });
}

// ==========================================
// 2c. MATRIX DRAFT STATE (EDIT VENDOR LEBIH MUDAH)
// ==========================================// Semua edit matriks ditampung di `matrixDraft` lebih dulu. Keuntungannya:
// nilai tidak hilang saat daftar difilter/diurutkan, dan user bisa mengisi
// banyak vendor sekaligus lalu menyimpan sekali klik.

function initMatrixDraft(code) {
  matrixDraft = { pre: {}, fin: {}, reject: {} };
  matrixOriginal = { pre: {}, fin: {}, reject: {} };
  matrixUnregistered = { pre: {}, fin: {}, reject: {} };
  matrixFilter = { pre: "", fin: "", reject: "" };
  matrixOnlyStock = { pre: false, fin: false, reject: false };

  ["pre", "fin", "reject"].forEach((matrix) => {
    const registered = getMatrixVendors(matrix);
    const registeredSet = new Set(registered.map((v) => String(v).toUpperCase()));

    // Vendor yang punya saldo di sheet tapi namanya tidak ada di header
    // (mis. kolom baru / salah ketik header). Tetap ditampilkan agar total
    // panel cocok dengan SUMIF, tapi read-only karena tidak bisa ditulis.
    const row = (cachedVendorMatrix[matrix] || {})[String(code).toUpperCase()] || {};
    const extras = Object.keys(row)
      .filter((v) => !registeredSet.has(String(v).toUpperCase()))
      .sort();

    extras.forEach((vendorName) => { matrixUnregistered[matrix][vendorName] = true; });

    registered.concat(extras).forEach((vendorName) => {
      const val = getMatrixValue(code, matrix, vendorName);
      matrixDraft[matrix][vendorName] = val;
      matrixOriginal[matrix][vendorName] = val;
    });
  });
}

// True bila vendor ini tidak terdaftar di header sheet matriks (read-only).
function isUnregisteredVendor(matrix, vendorName) {
  return !!(matrixUnregistered && matrixUnregistered[matrix] && matrixUnregistered[matrix][vendorName]);
}

// True bila data matriks untuk jenis ini tersedia sama sekali (ada minimal satu
// baris produk). Dipakai untuk mencegah peringatan selisih palsu ketika GAS
// belum di-redeploy sehingga `vendorMatrix` kosong total.
function isMatrixDataAvailable(matrix) {
  const byCode = cachedVendorMatrix[matrix] || {};
  return Object.keys(byCode).length > 0;
}

// Selisih antara total SUMIF di dashboard dan jumlah rincian vendor yang
// terbaca. Bila tidak 0, ada data yang tidak bisa dijelaskan oleh panel —
// user harus tahu daripada melihat angka yang tidak cocok.
// Mengembalikan 0 bila snapshot belum tersedia (panel belum dibuka) atau bila
// data matriks belum ada, supaya tabel tidak memunculkan peringatan palsu.
function getMatrixMismatch(col, prod) {
  const detailTotal = getOriginalTotal(col.matrix);
  if (detailTotal === null) return 0;
  if (!isMatrixDataAvailable(col.matrix)) return 0;
  return num(prod[col.key]) - detailTotal;
}

// Nilai yang sedang diedit (draft bila ada, jika tidak dari cache).
function getDraftValue(matrix, vendorName) {
  if (matrixDraft && matrixDraft[matrix] && Object.prototype.hasOwnProperty.call(matrixDraft[matrix], vendorName)) {
    return num(matrixDraft[matrix][vendorName]);
  }
  return matrixDraft && activePanelCode
    ? getMatrixValue(activePanelCode, matrix, vendorName)
    : 0;
}

function getDraftTotal(matrix) {
  if (!matrixDraft || !matrixDraft[matrix]) return 0;
  return Object.keys(matrixDraft[matrix]).reduce((sum, v) => sum + num(matrixDraft[matrix][v]), 0);
}

function setDraftValue(matrix, vendorName, value) {
  if (!matrixDraft) return;
  if (!matrixDraft[matrix]) matrixDraft[matrix] = {};
  matrixDraft[matrix][vendorName] = Math.max(0, parseInt(value, 10) || 0);
}

function adjustDraftValue(matrix, vendorName, delta) {
  const curr = getDraftValue(matrix, vendorName);
  setDraftValue(matrix, vendorName, curr + delta);
  syncMatrixRowInputs(matrix, vendorName);
  updateMatrixCardTotals(matrix);
  updatePanelLiveTotal();
}

// Seluruh vendor yang tampil di panel: yang terdaftar di header + yang hanya
// muncul di data sheet (read-only).
function getAllMatrixVendors(matrix) {
  const registered = getMatrixVendors(matrix);
  const extras = Object.keys((matrixUnregistered && matrixUnregistered[matrix]) || {});
  return registered.concat(extras.filter((v) => !registered.includes(v)));
}

// Daftar vendor yang ditampilkan: difilter pencarian + opsi "hanya ada stok".
function getVisibleMatrixVendors(matrix) {
  const all = getAllMatrixVendors(matrix);
  const q = String(matrixFilter[matrix] || "").trim().toLowerCase();
  const onlyStock = matrixOnlyStock[matrix];

  return all.filter((vendorName) => {
    if (onlyStock && getDraftValue(matrix, vendorName) <= 0) return false;
    if (!q) return true;
    return String(vendorName).toLowerCase().includes(q);
  });
}

// Berapa vendor yang berubah dibanding snapshot awal.
function countMatrixDirty(matrix) {
  if (!matrixDraft || !matrixOriginal) return 0;
  let n = 0;
  Object.keys(matrixDraft[matrix] || {}).forEach((vendorName) => {
    if (isUnregisteredVendor(matrix, vendorName)) return;
    const now = num(matrixDraft[matrix][vendorName]);
    const before = num((matrixOriginal[matrix] || {})[vendorName]);
    if (now !== before) n++;
  });
  return n;
}

function countAllMatrixDirty() {
  return ["pre", "fin", "reject"].reduce((sum, m) => sum + countMatrixDirty(m), 0);
}

// Total dari snapshot awal (bukan draft). Dipakai untuk mendeteksi selisih
// antara total SUMIF di dashboard dan jumlah rincian vendor yang terbaca.
// Mengembalikan null bila panel belum dibuka (snapshot belum ada) — pemanggil
// WAJIB memperlakukan null sebagai "tidak diketahui", bukan sebagai 0.
function getOriginalTotal(matrix) {
  if (!matrixOriginal || !matrixOriginal[matrix]) return null;
  return Object.keys(matrixOriginal[matrix]).reduce(
    (sum, v) => sum + num(matrixOriginal[matrix][v]), 0
  );
}

// Jumlah perubahan vendor yang belum disimpan. Dipakai untuk mencegah user
// menutup panel dan kehilangan isian.
function countPanelDirty() {
  return countAllMatrixDirty();
}

// Nama sheet matriks — dipakai pada pesan peringatan selisih total.
const MATRIX_SHEET_NAME = {
  pre: "STOK_PER_VENDOR_PRE",
  fin: "STOK_PER_VENDOR_FIN",
  reject: "REJECT_PER_VENDOR_FIN"
};

// Terapkan perubahan lokal agar UI langsung konsisten tanpa menunggu fetch.
function applyMatrixDraft(code, matrix, draft) {
  const key = String(code || "").trim().toUpperCase();
  if (!cachedVendorMatrix[matrix]) cachedVendorMatrix[matrix] = {};
  cachedVendorMatrix[matrix][key] = Object.assign({}, cachedVendorMatrix[matrix][key] || {}, draft);

  const prod = cachedProducts.find(
    (p) => String(p.kodeRawBody || "").trim().toUpperCase() === key
  );
  if (prod) {
    const total = getMatrixTotal(code, matrix);
    if (matrix === "pre") prod.vendorPre = total;
    else if (matrix === "fin") prod.vendorFin = total;
    else if (matrix === "reject") prod.totalReject = total;
    recalcTotalAset(prod);
  }
}

// `silent` dipakai saat dipanggil dari Panel Edit: toast & refetch ditangani
// pemanggil agar satu kali simpan hanya memunculkan satu notifikasi.
async function submitVendorMatrix(code, matrix, values, expectedValues, catatan, silent = false) {
  try {
    const res = await fetch("/api/inventory/vendor-matrix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kodeRawBody: code,
        matrix,
        values,
        expectedValues,
        catatan: catatan || "Edit Saldo Vendor (Dashboard Web)",
        pic: getActivePIC()
      })
    });
    const json = await readJsonResponse(res);
    if (res.status === 409) json.message = "Data vendor berubah sejak panel dibuka. Muat ulang data sebelum mencoba lagi.";
    if (!silent) {
      showToast(json.message || (json.success ? "Saldo vendor tersimpan." : "Gagal menyimpan saldo vendor."), json.success ? "success" : "error");
      loadDashboardData(true, true);
    }
    return json;
  } catch (err) {
    if (!silent) {
      showToast("Gagal menyimpan saldo vendor: " + err.message, "error");
      loadDashboardData(true, true);
    }
    return { success: false, message: err.message };
  }
}

// ==========================================
// 3. TOAST & CONFIRM DIALOG
// ==========================================
function showToast(message, type = "success") {
  const stack = document.getElementById("toastStack");
  if (!stack) return;

  const styles = {
    success: { bg: "bg-emerald-600", icon: "check-circle-2" },
    error: { bg: "bg-rose-600", icon: "alert-circle" },
    info: { bg: "bg-slate-900", icon: "info" }
  };
  const cfg = styles[type] || styles.success;

  const toast = document.createElement("div");
  toast.className = `toast-enter pointer-events-auto flex items-start gap-2.5 px-4 py-3 rounded-xl shadow-lg text-xs font-bold text-white ${cfg.bg}`;
  toast.innerHTML = `
    <i data-lucide="${cfg.icon}" class="w-4 h-4 shrink-0 mt-0.5"></i>
    <span class="leading-snug">${escapeHtml(message)}</span>
  `;
  stack.appendChild(toast);
  refreshIcons();

  setTimeout(() => {
    toast.style.transition = "all 0.25s ease";
    toast.style.opacity = "0";
    toast.style.transform = "translateX(100%)";
    setTimeout(() => toast.remove(), 250);
  }, 4000);
}

function showConfirm({
  title = "Konfirmasi Aksi",
  message = "",
  confirmText = "Lanjutkan",
  tag = "ACTION REQUIRED",
  destruct = true
} = {}) {
  return new Promise((resolve) => {
    const modal = document.getElementById("modalConfirm");
    const titleEl = document.getElementById("confirmTitle");
    const msgEl = document.getElementById("confirmMessage");
    const tagEl = document.getElementById("confirmTag");
    const okBtn = document.getElementById("confirmOkBtn");
    const cancelBtn = document.getElementById("confirmCancelBtn");

    if (!modal || !okBtn || !cancelBtn) {
      resolve(window.confirm(message || title));
      return;
    }

    if (titleEl) titleEl.innerText = title;
    if (msgEl) msgEl.innerText = message;
    if (tagEl) tagEl.innerText = tag;
    okBtn.innerText = confirmText;
    okBtn.className = `flex-1 py-2.5 rounded-xl text-xs font-bold text-white cursor-pointer ${
      destruct ? "bg-rose-600 hover:bg-rose-700" : "bg-indigo-600 hover:bg-indigo-700"
    }`;

    modal.classList.add("show");

    function cleanup(result) {
      modal.classList.remove("show");
      okBtn.removeEventListener("click", onOk);
      cancelBtn.removeEventListener("click", onCancel);
      resolve(result);
    }
    function onOk() { cleanup(true); }
    function onCancel() { cleanup(false); }

    okBtn.addEventListener("click", onOk);
    cancelBtn.addEventListener("click", onCancel);
  });
}

// ==========================================
// 4. MODAL & TAB NAVIGATION
// ==========================================
function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add("show");
  if (id === "modalVendor") autoSuggestVendorCode();
  refreshIcons();
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.remove("show");
}

function switchTab(tab) {
  currentTab = tab;
  closeInlinePopover();

  ["whatsapp", "inventori", "vendor", "ledger"].forEach((t) => {
    const view = document.getElementById(`view-${t}`);
    if (view) view.classList.toggle("hidden", t !== tab);

    const btn = document.getElementById(`tab-btn-${t}`);
    if (btn) btn.classList.toggle("active", t === tab);
  });

  if (tab !== "inventori") {
    loadDashboardData();
  }
  refreshIcons();
}

function autoSuggestVendorCode() {
  const tipeEl = document.getElementById("vendTipe");
  const kodeEl = document.getElementById("vendKode");
  if (!tipeEl || !kodeEl) return;

  const isPre = tipeEl.value.includes("Pre");
  const prefix = isPre ? "VPRE" : "VFIN";

  let maxNum = 0;
  cachedVendors.forEach((v) => {
    const code = String(v.kodeVendor || "").trim().toUpperCase();
    if (code.startsWith(prefix)) {
      const numPart = parseInt(code.replace(prefix, ""), 10);
      if (!isNaN(numPart) && numPart > maxNum) maxNum = numPart;
    }
  });

  kodeEl.value = `${prefix}${String(maxNum + 1).padStart(2, "0")}`;
}

// ==========================================
// 5. WHATSAPP STATUS POLLING
// ==========================================
let currentDataVersion = 0;

async function pollWAStatus() {
  try {
    const res = await fetch("/api/wa/status");
    const data = await res.json();

    // Auto-reload data jika ada mutasi via WA tanpa mengganggu inline editing
    if (data.dataVersion !== undefined) {
      if (currentDataVersion === 0) {
        currentDataVersion = data.dataVersion;
      } else if (data.dataVersion !== currentDataVersion) {
        currentDataVersion = data.dataVersion;
        // Jadwalkan refresh; digabung bila ada beberapa mutasi beruntun.
        scheduleDashboardRefresh();
      }
    }

    const beacon = document.getElementById("pulseBeacon");
    const text = document.getElementById("statusText");
    const qrImg = document.getElementById("qrImage");
    const pendingChamber = document.getElementById("chamberPending");
    const connectedChamber = document.getElementById("chamberConnected");
    const waUserDetail = document.getElementById("waUserDetail");

    if (text) text.innerText = (data.status || "OFFLINE").toUpperCase();

    if (data.status === "Connected") {
      if (beacon) beacon.className = "w-2 h-2 rounded-full bg-emerald-500";
      if (qrImg) qrImg.style.display = "none";
      if (pendingChamber) pendingChamber.style.display = "none";
      if (connectedChamber) {
        connectedChamber.style.display = "flex";
        connectedChamber.classList.add("flex");
      }
      if (waUserDetail) {
        let userStr = data.user ? `Nomor: ${data.user.id.split(":")[0] || data.user.id}` : "Gateway Terkoneksi";
        if (data.queue) {
          userStr += ` • Antrean: ${data.queue.pending} pending, ${data.queue.processed} sukses`;
        }
        waUserDetail.innerText = userStr;
      }
    } else if (data.status === "Scan QR" && data.qrImage) {
      if (beacon) beacon.className = "w-2 h-2 rounded-full bg-amber-500 animate-pulse";
      if (pendingChamber) pendingChamber.style.display = "none";
      if (connectedChamber) connectedChamber.style.display = "none";
      if (qrImg) {
        qrImg.style.display = "block";
        qrImg.src = data.qrImage;
      }
    } else {
      if (beacon) beacon.className = "w-2 h-2 rounded-full bg-slate-300";
      if (qrImg) qrImg.style.display = "none";
      if (connectedChamber) connectedChamber.style.display = "none";
      if (pendingChamber) pendingChamber.style.display = "flex";
    }

    // Jalankan refresh yang sempat tertunda karena user sedang mengedit.
    if (pendingDashboardRefresh && !activePanelCode && !activePopover && !isSaveInProgress()) {
      pendingDashboardRefresh = false;
      loadDashboardData(true);
    }
  } catch (err) {
    console.error("Gagal polling WA status:", err);
  }
}


async function restartWA() {
  const ok = await showConfirm({
    title: "Restart Socket WhatsApp",
    message: "Muat ulang koneksi soket Baileys? Proses ini akan memutus koneksi sementara selama beberapa detik.",
    confirmText: "Restart Sekarang",
    tag: "SOCKET REBOOT",
    destruct: false
  });
  if (!ok) return;

  try {
    const res = await fetch("/api/wa/restart", { method: "POST" });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

async function logoutWA() {
  const ok = await showConfirm({
    title: "Revoke Sesi WhatsApp",
    message: "Putuskan autentikasi akun WhatsApp dari gateway? Sesi lama akan dihapus dan matriks QR baru akan dibuat.",
    confirmText: "Putuskan Sesi",
    tag: "REVOKE AUTH",
    destruct: true
  });
  if (!ok) return;

  try {
    const res = await fetch("/api/wa/logout", { method: "POST" });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
    pollWAStatus();
  } catch (e) {
    showToast("Error: " + e.message, "error");
  }
}

// ==========================================
// 6. LOAD DASHBOARD DATA
// ==========================================
function updateHeroMetrics() {
  const totalAsset = cachedProducts.reduce((sum, p) => sum + num(p.totalAset), 0);
  const heroAsset = document.getElementById("heroAssetVal");
  const heroSku = document.getElementById("heroSkuVal");
  if (heroAsset) heroAsset.innerText = totalAsset.toLocaleString("id-ID");
  if (heroSku) heroSku.innerText = String(cachedProducts.length);
}

function updateKPICards() {
  let total = 0, vendor = 0, finishing = 0, packing = 0, reject = 0;

  cachedProducts.forEach((p) => {
    total += num(p.totalAset);
    vendor += num(p.vendorPre) + num(p.vendorFin);
    finishing += num(p.wipFinMrDiy) + num(p.wipFinPendopo);
    packing += num(p.wipSiapPackingMrDiy) + num(p.wipSiapPackingPendopo) +
      num(p.wipPackingMrDiy) + num(p.wipPackingPendopo);
    reject += num(p.totalReject);
  });

  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.innerText = fmt(val);
  };
  set("kpi-val-total", total);
  set("kpi-val-vendor", vendor);
  set("kpi-val-finishing", finishing);
  set("kpi-val-packing", packing);
  set("kpi-val-reject", reject);
}

async function loadDashboardData(silent = false, forceFresh = false) {
  try {
    const res = await fetch(forceFresh ? "/api/dashboard?fresh=1" : "/api/dashboard");
    const json = await res.json();
    if (!json.success) {
      console.warn("Gagal fetch data:", json.message);
      return;
    }

    // Tolak respons yang lebih lama dari mutasi yang sudah diketahui. Saat
    // beberapa refresh berjalan bersamaan, respons lama bisa datang terakhir
    // dan menimpa angka baru — inilah yang membuat data sempat "hilang".
    const responseVersion = typeof json.version === "number" ? json.version : null;
    if (responseVersion !== null) {
      const firstLoad = !cachedProducts.length;
      if (firstLoad) {
        currentDataVersion = Math.max(currentDataVersion, responseVersion);
      } else if (currentDataVersion === 0) {
        currentDataVersion = responseVersion;
      } else if (responseVersion < currentDataVersion) {
        // Data usang; biarkan tampilan optimistis/terbaru tetap tampil.
        return;
      } else {
        currentDataVersion = responseVersion;
      }
    }

    const { products, vendors, recentLogs, vendorMatrix } = json.data;

    // Jangan timpa angka yang baru disimpan dengan respons yang masih berisi
    // nilai lama (mis. GAS belum selesai propagasi). Tunggu lewat polling
    // berikutnya; tampilan optimistis tetap dipertahankan.
    if (dashboardResponseIsStale(products, vendorMatrix)) {
      pendingDashboardRefresh = true;
      return;
    }

    pendingDashboardRefresh = false;
    cachedProducts = products || [];
    cachedVendors = vendors || [];
    cachedLogs = recentLogs || [];
    cachedVendorMatrix = Object.assign(
      { pre: {}, fin: {}, reject: {}, preVendors: [], finVendors: [], rejectVendors: [] },
      vendorMatrix || {}
    );

    // Satu sumber angka: total kolom vendor dihitung dari rincian matriks
    // vendor, bukan dari kolom C/D/M yang bisa berisi formula usang.
    normalizeTotalsFromVendorMatrix();

    updateHeroMetrics();
    updateKPICards();

    // Render hanya bila isi data benar-benar berubah (atau pemanggil minta
    // render penuh). Tanpa ini polling 20 detik akan membangun ulang seluruh
    // tabel terus-menerus walau tidak ada perubahan.
    const signature = JSON.stringify({
      p: cachedProducts,
      v: cachedVendors,
      l: cachedLogs,
      m: cachedVendorMatrix
    });
    const changed = signature !== lastDashboardSignature;
    lastDashboardSignature = signature;

    if (!silent || changed) {
      renderProducts(getFilteredProducts());
      renderVendors(cachedVendors);
      renderLogs(cachedLogs);
    }
  } catch (err) {
    console.error("Error loading dashboard data:", err);
  }
}

// Gabungkan beberapa notifikasi mutasi beruntun (mis. simpan multi-batch)
// menjadi satu kali fetch, dan tunda bila user sedang mengedit.
let dashboardRefreshTimer = null;
function scheduleDashboardRefresh() {
  if (dashboardRefreshTimer) return;
  dashboardRefreshTimer = setTimeout(() => {
    dashboardRefreshTimer = null;
    if (!activePanelCode && !activePopover && !isSaveInProgress()) {
      loadDashboardData(true);
    } else {
      pendingDashboardRefresh = true;
    }
  }, 150);
}

// ==========================================
// 7. MASTER INVENTORI TABLE
// ==========================================
function matchesProductQuery(product, query) {
  const tokens = String(query || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = `${product.kodeRawBody || ""} ${product.namaProduk || ""}`.toLowerCase();
  return tokens.every((tok) => haystack.includes(tok));
}

function getFilteredProducts() {
  const q = document.getElementById("inventorySearch")?.value || "";
  return cachedProducts.filter((p) => matchesProductQuery(p, q));
}

function filterProducts() {
  const searchEl = document.getElementById("inventorySearch");
  const clearBtn = document.getElementById("inventorySearchClear");
  if (clearBtn) {
    clearBtn.style.display = searchEl && searchEl.value.trim() ? "block" : "none";
  }
  renderProducts(getFilteredProducts());
}

function clearProductSearch() {
  const searchEl = document.getElementById("inventorySearch");
  if (searchEl) {
    searchEl.value = "";
    searchEl.focus();
  }
  filterProducts();
}

function renderProducts(list) {
  const tbody = document.getElementById("productTableBody");
  if (!tbody) return;

  const rowInfo = document.getElementById("inventory-row-info");
  if (rowInfo) rowInfo.innerText = `${list.length} dari ${cachedProducts.length} SKU ditampilkan`;

  if (!list.length) {
    const q = (document.getElementById("inventorySearch")?.value || "").trim();
    const msg = q
      ? `Produk "<strong>${escapeHtml(q)}</strong>" tidak ditemukan.`
      : "Belum ada SKU produk terdaftar di Master Sheets.";
    tbody.innerHTML = `<tr><td colspan="15" class="py-10 text-center text-slate-400">${msg}</td></tr>`;
    refreshIcons();
    return;
  }

  tbody.innerHTML = list.map((p) => {
    const code = p.kodeRawBody;
    const productIndex = cachedProducts.indexOf(p);

    const cellsHtml = EDITABLE_COLS.map((col) => {
      const dimmed = (activeHighlight !== "all" && activeHighlight !== col.group) ? "opacity-25" : "opacity-100";

      if (isBulkMode) {
        // Kolom matriks (V. PRE / V. FIN / REJECT) tidak ikut mode ketik langsung,
        // karena satu sel = total dari banyak vendor. Harus lewat Panel Edit.
        if (col.matrix) {
          return `
            <td class="py-2 px-1.5 text-center transition-opacity ${dimmed}" title="Diisi per vendor — buka Panel Edit produk">
              <span class="inline-flex items-center justify-center min-w-[2.5rem] px-2 py-1 rounded-lg font-mono font-bold text-xs ${col.pill}">${num(p[col.key])}</span>
            </td>`;
        }
        const draftKey = `${code}__${col.key}`;
        const hasDraft = Object.prototype.hasOwnProperty.call(bulkDraft, draftKey);
        const val = hasDraft ? bulkDraft[draftKey] : num(p[col.key]);
        const ringCls = hasDraft
          ? "border-amber-500 bg-amber-50 ring-2 ring-amber-200"
          : "border-slate-200 bg-white focus:border-indigo-500";
        return `
          <td class="py-1.5 px-1.5 text-center transition-opacity ${dimmed}">
            <input type="number" min="0" value="${val}"
              oninput="handleBulkInput(cachedProducts[${productIndex}].kodeRawBody, '${col.key}', this.value)"
              class="w-16 py-1 px-1.5 text-center font-mono text-xs font-bold rounded-lg border ${ringCls} outline-none transition-all">
          </td>`;
      }

      const val = num(p[col.key]);

      // Kolom matriks: total dari SUMIF per-vendor. Klik membuka Panel Edit
      // produk pada bagian vendor yang bersangkutan.
      if (col.matrix) {
        const activeCount = countActiveVendors(code, col.matrix);
        const badge = val > 0
          ? `<span class="inline-flex items-center justify-center min-w-[2.5rem] px-2 py-1 rounded-lg font-mono font-bold text-xs ${col.pill} group-hover/cell:ring-2 group-hover/cell:ring-indigo-400 transition-all">${val}</span>`
          : `<span class="inline-flex items-center justify-center min-w-[2.5rem] px-2 py-1 rounded-lg font-mono text-xs text-slate-300 group-hover/cell:bg-slate-100 group-hover/cell:text-slate-600 transition-all">0</span>`;
        const subLabel = activeCount > 0
          ? `<span class="block text-[9px] font-bold text-slate-400 leading-none mt-0.5">${activeCount} vendor</span>`
          : "";
        return `
          <td data-matrix-cell="true" data-code="${escapeHtml(code)}" data-col="${col.key}"
            onclick="openProductPanel(cachedProducts[${productIndex}].kodeRawBody, '${col.key}')"
            title="Total ${val} dari ${activeCount} vendor — klik untuk edit per vendor"
            class="py-2 px-1.5 text-center cursor-pointer group/cell transition-opacity ${dimmed}">
            ${badge}${subLabel}
          </td>`;
      }

      const badge = val > 0
        ? `<span class="inline-flex items-center justify-center min-w-[2.5rem] px-2 py-1 rounded-lg font-mono font-bold text-xs ${col.pill} group-hover/cell:ring-2 group-hover/cell:ring-indigo-400 transition-all">${val}</span>`
        : `<span class="inline-flex items-center justify-center min-w-[2.5rem] px-2 py-1 rounded-lg font-mono text-xs text-slate-300 group-hover/cell:bg-slate-100 group-hover/cell:text-slate-600 transition-all">0</span>`;

      return `
        <td data-editable-cell="true" data-code="${escapeHtml(code)}" data-col="${col.key}"
          onclick="openInlinePopover(event, cachedProducts[${productIndex}].kodeRawBody, '${col.key}')"
          class="py-2 px-1.5 text-center cursor-pointer group/cell transition-opacity ${dimmed}">
          ${badge}
        </td>`;
    });

    // Susun: 10 kolom WIP/vendor -> TOTAL ASET -> REJECT
    const beforeTotal = cellsHtml.slice(0, 10).join("");
    const rejectCell = cellsHtml[10];

    const actionCell = `<div class="inline-flex items-center gap-1">
           <button onclick="openProductPanel(cachedProducts[${productIndex}].kodeRawBody)" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-indigo-50 text-indigo-700 hover:bg-indigo-600 hover:text-white transition-colors cursor-pointer">
             <i data-lucide="sliders-horizontal" class="w-3 h-3"></i>
             <span>Edit</span>
           </button>
           <button onclick="deleteProduct(cachedProducts[${productIndex}].kodeRawBody, cachedProducts[${productIndex}].namaProduk)" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white transition-colors cursor-pointer">Hapus</button>
         </div>`;

    return `
      <tr class="hover:bg-slate-50/80 transition-colors">
        <td class="py-2.5 px-3.5 font-mono font-bold text-slate-900 sticky left-0 bg-white z-10 border-r border-slate-100">${escapeHtml(code)}</td>
        <td class="py-2.5 px-3.5 font-semibold text-slate-700 border-r border-slate-100">${escapeHtml(p.namaProduk)}</td>
        ${beforeTotal}
        <td class="py-2.5 px-3 text-right font-mono font-extrabold text-slate-950 bg-slate-100/70">${fmt(p.totalAset)}</td>
        ${rejectCell}
        <td class="py-2 px-2.5 text-center sticky right-0 bg-white z-10 border-l border-slate-100">${actionCell}</td>
      </tr>`;
  }).join("");

  refreshIcons();
}

// ==========================================
// 8. PANEL EDIT 1 PRODUK (DESAIN: KARTU PER TAHAP)
// ==========================================
// Posisi scroll halaman sebelum drawer dibuka, untuk dipulihkan saat ditutup.
let drawerScrollY = 0;

// Kunci scroll halaman di belakang drawer. body diposisikan fixed dengan
// offset top negatif agar tampilan halaman tidak meloncat saat scrollbar
// hilang; posisi aslinya dicatat untuk dipulihkan.
function lockPageScroll() {
  if (document.body.classList.contains("drawer-open")) return;
  drawerScrollY = window.scrollY || window.pageYOffset || 0;
  document.body.style.top = `-${drawerScrollY}px`;
  document.body.classList.add("drawer-open");
}

// Lepas kunci dan kembalikan halaman ke posisi scroll semula.
function unlockPageScroll() {
  if (!document.body.classList.contains("drawer-open")) return;
  document.body.classList.remove("drawer-open");
  document.body.style.top = "";
  window.scrollTo(0, drawerScrollY);
}

function openProductPanel(code, focusColKey) {
  const prod = cachedProducts.find((p) => p.kodeRawBody === code);
  if (!prod) return;

  closeInlinePopover();
  activePanelCode = code;
  activeMatrixTab = "pre";
  initMatrixDraft(code);

  // Bila panel dibuka dari sel V. PRE / V. FIN / REJECT, langsung tampilkan
  // tab yang sesuai.
  const focusCol = focusColKey ? EDITABLE_COLS.find((c) => c.key === focusColKey) : null;
  if (focusCol && focusCol.matrix) activeMatrixTab = focusCol.matrix;

  document.getElementById("panel-sku-badge").textContent = prod.kodeRawBody;
  document.getElementById("panel-prod-name").textContent = prod.namaProduk;
  document.getElementById("panel-pic-input").value = getActivePIC();
  document.getElementById("panel-note-input").value = "";

  renderPanelBody(prod);

  document.getElementById("product-panel-backdrop").classList.remove("hidden");
  document.getElementById("product-panel").classList.remove("translate-x-full");
  lockPageScroll();
  refreshIcons();
}

// Panel Edit sekarang hanya berisi editor saldo per vendor (V. PRE / V. FIN /
// REJECT). Tab, total, pencarian, dan isi cepat tetap di atas; hanya daftar
// vendor yang menggulir di dalam kartu.
function renderPanelBody(prod) {
  const container = document.getElementById("panel-cards-container");
  if (!container) return;

  const matrixCols = PANEL_MATRIX_COLS;
  if (!matrixCols.some((c) => c.matrix === activeMatrixTab)) {
    activeMatrixTab = matrixCols[0] ? matrixCols[0].matrix : "pre";
  }
  const activeCol = matrixCols.find((c) => c.matrix === activeMatrixTab) || matrixCols[0];
  if (!activeCol) {
    container.innerHTML = "";
    return;
  }

  const tabs = matrixCols.map((col) => {
    const isActive = col.matrix === activeCol.matrix;
    const dirty = countMatrixDirty(col.matrix);
    const total = getDraftTotal(col.matrix);
    const badge = dirty > 0
      ? `<span id="mx-tab-dirty-${col.matrix}" class="ml-1 px-1.5 py-0.5 rounded bg-amber-400 text-[9px] font-extrabold text-amber-950">${dirty}</span>`
      : `<span id="mx-tab-dirty-${col.matrix}" class="hidden"></span>`;
    return `
      <button type="button" onclick="switchMatrixTab('${col.matrix}')"
        class="flex-1 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-xl text-[11px] font-extrabold cursor-pointer transition-colors ${
          isActive ? "bg-indigo-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"
        }">
        <span>${col.label}</span>
        <span id="mx-tab-total-${col.matrix}" class="font-mono ${isActive ? "text-indigo-100" : "text-slate-400"}">${total.toLocaleString("id-ID")}</span>
        ${badge}
      </button>`;
  }).join("");

  container.innerHTML = `
    <div class="shrink-0 flex items-center gap-1 p-1 rounded-xl bg-white border border-slate-200">${tabs}</div>
    <div class="flex-1 min-h-0 flex flex-col">
      ${renderMatrixPanelCard(activeCol, prod, PANEL_CARD_STYLE[activeCol.group] || PANEL_CARD_STYLE.vendor)}
    </div>`;

  updatePanelLiveTotal();
  refreshIcons();
}

// Pindah tab V. PRE <-> V. FIN <-> REJECT. Draft tetap aman karena disimpan
// di state, bukan di DOM.
function switchMatrixTab(matrix) {
  activeMatrixTab = matrix;
  const prod = cachedProducts.find((p) => p.kodeRawBody === activePanelCode);
  if (!prod) return;
  renderPanelBody(prod);
}

// Kartu editor per-vendor untuk V. PRE / V. FIN / REJECT.
// Dirancang agar pengisian banyak vendor cepat: ada pencarian, filter "hanya
// yang ada stok", tombol +/- per baris, aksi massal, dan penanda perubahan.
function renderMatrixPanelCard(col, prod, style) {
  const matrix = col.matrix;
  const vendors = getAllMatrixVendors(matrix);
  const visible = getVisibleMatrixVendors(matrix);
  const dirtyCount = countMatrixDirty(matrix);
  const total = getDraftTotal(matrix);
  const mismatch = getMatrixMismatch(col, prod);
  const unregisteredCount = Object.keys(matrixUnregistered[matrix] || {}).length;

  // Jangan tampilkan peringatan selisih bila data matriks belum tersedia sama
  // sekali (mis. GAS belum di-redeploy) — itu bukan kesalahan user.
  // unused: only kept for future possible use
  const showMismatch = mismatch !== 0 && isMatrixDataAvailable(matrix);

  const rowsHtml = visible.length
    ? visible.map((vendorName) => renderMatrixRow(matrix, vendorName, style)).join("")
    : `<div class="py-4 text-center text-[11px] font-semibold text-slate-400">
         ${vendors.length === 0
            ? "Belum ada vendor terdaftar di matriks ini."
            : "Tidak ada vendor yang cocok dengan filter."}
       </div>`;

  const dirtyBadge = `<span id="mx-dirty-${matrix}" class="${dirtyCount > 0
    ? "px-1.5 py-0.5 rounded bg-amber-400/90 text-[9px] font-extrabold uppercase tracking-wide text-amber-950"
    : "hidden"}">${dirtyCount > 0 ? `${dirtyCount} berubah` : ""}</span>`;

  const filterActive = matrixFilter[matrix] || matrixOnlyStock[matrix];

  // Peringatan selisih total dashboard vs rincian vendor telah dihapus dari UI.
  // Nilai hanya digunakan untuk catatan developer di console.warn, bukan ditampilkan.
  const mismatchHtml = "";

  const unregisteredHtml = unregisteredCount > 0
    ? `<div class="mx-3.5 px-2.5 py-2 rounded-xl bg-slate-100 border border-slate-300 text-[10px] font-semibold text-slate-600 leading-snug shrink-0">
         <span class="font-extrabold">${unregisteredCount} vendor di luar header sheet</span> ditampilkan sebagai read-only
         (tidak bisa diubah dari sini). Tambahkan kolomnya di header sheet bila perlu diedit.
       </div>`
    : "";

  return `
    <div class="rounded-2xl border-2 ${style.card} flex flex-col gap-2.5 overflow-hidden flex-1 min-h-0" data-matrix-card="${matrix}">
      <!-- Header: label + total + penanda perubahan -->
      <div class="px-3.5 pt-3 flex items-center justify-between gap-2 shrink-0">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="text-xs font-extrabold uppercase tracking-wider ${style.title}">${col.label}</span>
          ${dirtyBadge}
        </div>
        <span class="px-1.5 py-0.5 rounded bg-white/70 text-[9px] font-bold uppercase tracking-wide text-slate-500 shrink-0">${vendors.length} Vendor</span>
      </div>

      ${mismatchHtml}
      ${unregisteredHtml}

      <!-- Total besar + aksi massal -->
      <div class="px-3.5 flex items-center gap-2 shrink-0">
        <div class="flex-1 flex items-baseline gap-1.5 px-3 py-2 rounded-xl bg-white border border-slate-200">
          <span class="text-[10px] font-extrabold uppercase tracking-wider text-slate-400">Total</span>
          <span class="font-mono text-xl font-extrabold text-slate-950 leading-none" id="panel-mx-total-${matrix}">${total.toLocaleString("id-ID")}</span>
        </div>
        <button type="button" onclick="resetMatrixDraft('${matrix}')"
          title="Kembalikan semua nilai ke kondisi awal (belum disimpan)"
          class="h-9 px-2.5 rounded-xl bg-white border border-slate-200 text-[10px] font-bold text-slate-600 hover:bg-slate-100 cursor-pointer shrink-0">
          Reset
        </button>
        <button type="button" onclick="zeroMatrixDraft('${matrix}')"
          title="Set semua vendor ke 0"
          class="h-9 px-2.5 rounded-xl bg-white border border-slate-200 text-[10px] font-bold text-rose-600 hover:bg-rose-50 cursor-pointer shrink-0">
          Nolkan
        </button>
      </div>

      <!-- Pencarian + filter -->
      <div class="px-3.5 flex items-center gap-2 shrink-0">
        <div class="relative flex-1">
          <i data-lucide="search" class="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none"></i>
          <input type="text" value="${escapeHtml(matrixFilter[matrix] || "")}"
            oninput="setMatrixFilter('${matrix}', this.value)"
            placeholder="Cari vendor..."
            class="w-full h-8 pl-8 pr-7 text-[11px] font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg outline-none focus:border-indigo-500">
          ${matrixFilter[matrix] ? `
            <button type="button" onclick="setMatrixFilter('${matrix}', '')"
              class="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer">
              <i data-lucide="x" class="w-3 h-3"></i>
            </button>` : ""}
        </div>
        <button type="button" onclick="toggleMatrixOnlyStock('${matrix}')"
          title="Sembunyikan vendor yang saldonya 0"
          class="h-8 px-2.5 rounded-lg border text-[10px] font-bold cursor-pointer shrink-0 transition-colors ${
            matrixOnlyStock[matrix]
              ? "bg-indigo-600 text-white border-indigo-600"
              : "bg-white text-slate-600 border-slate-200 hover:bg-slate-100"
          }">
          Ada Stok
        </button>
      </div>

      <!-- Isi cepat: satu angka untuk semua vendor yang sedang tampil -->
      <div class="px-3.5 flex items-center gap-1.5 shrink-0">
        <span class="text-[9px] font-extrabold uppercase tracking-wider text-slate-400 shrink-0">Isi cepat</span>
        <input type="number" min="0" inputmode="numeric" id="mx-fill-${matrix}" placeholder="0"
          onkeydown="if(event.key==='Enter'){fillVisibleMatrix('${matrix}', this.value); this.select();}"
          class="w-16 h-7 text-center font-mono text-xs font-bold text-slate-900 bg-white border border-slate-200 rounded-md outline-none focus:border-indigo-500">
        <button type="button" onclick="fillVisibleMatrix('${matrix}', document.getElementById('mx-fill-${matrix}').value)"
          class="h-7 px-2.5 rounded-md bg-white border border-slate-200 text-[10px] font-bold text-slate-700 hover:bg-slate-100 cursor-pointer">
          Terapkan ke ${visible.filter((v) => !isUnregisteredVendor(matrix, v)).length} vendor
        </button>
      </div>

      <!-- Daftar vendor -->
      <div class="px-3.5 pb-0.5 shrink-0">
        <div class="flex items-center justify-between text-[9px] font-extrabold uppercase tracking-wider text-slate-400 px-0.5 pb-1">
          <span>Vendor</span>
          <span class="pr-0.5">Saldo</span>
        </div>
      </div>
      <!-- Daftar vendor: satu-satunya area yang menggulir. Toolbar di atas dan
           catatan di bawah tetap terlihat. -->
      <div data-vendor-list="true" class="flex-1 min-h-0 overflow-y-auto overscroll-contain custom-scrollbar px-3.5 space-y-1 pb-1">
        ${rowsHtml}
      </div>

      <p class="px-3.5 pb-3 text-[10px] font-medium text-slate-500 leading-snug shrink-0">
        ${filterActive ? `<span class="font-bold text-slate-600">Filter aktif</span> &mdash; total tetap menghitung seluruh vendor. ` : ""}
        Total dihitung otomatis oleh formula SUMIF di Google Sheets. Mengubah angka di sini hanya mengubah saldo vendor terkait &mdash; distribusi vendor lain tetap aman.
      </p>
    </div>`;
}

// Satu baris vendor: nama + tombol -/+ + input angka.
// Vendor di luar header sheet dirender read-only agar total tetap cocok
// dengan SUMIF dan user tahu kenapa angkanya tidak bisa diubah.
function renderMatrixRow(matrix, vendorName, style) {
  const val = getDraftValue(matrix, vendorName);
  const before = num((matrixOriginal[matrix] || {})[vendorName]);
  const changed = val !== before;
  const safeAttr = escapeHtml(vendorName).replace(/"/g, "&quot;");
  const rowId = matrixRowId(matrix, vendorName);

  if (isUnregisteredVendor(matrix, vendorName)) {
    return `
      <div id="${rowId}" data-matrix-row="${safeAttr}"
        class="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border bg-slate-50 border-dashed border-slate-300"
        title="Vendor ini ada di data sheet tetapi tidak ada di header — tidak bisa diubah dari dashboard">
        <i data-lucide="lock" class="w-3 h-3 text-slate-400 shrink-0"></i>
        <span class="flex-1 min-w-0 text-[11px] font-bold truncate text-slate-500" title="${safeAttr}">${escapeHtml(vendorName)}</span>
        <span class="w-16 h-7 flex items-center justify-center font-mono text-xs font-bold text-slate-500 bg-slate-100 rounded-md shrink-0">${val}</span>
      </div>`;
  }

  return `
    <div id="${rowId}" data-matrix-row="${safeAttr}"
      class="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border transition-colors ${
        changed ? "bg-amber-50 border-amber-300" : "bg-white border-slate-200"
      }">
      <span class="flex-1 min-w-0 text-[11px] font-bold truncate ${changed ? "text-amber-900" : "text-slate-700"}"
        title="${safeAttr}">${escapeHtml(vendorName)}</span>
      ${changed ? `<span class="text-[9px] font-mono font-bold text-amber-700 shrink-0">${before}&rarr;</span>` : ""}
      <button type="button" onclick="adjustDraftValue('${matrix}', this.parentElement.dataset.matrixRow, -1)"
        class="w-7 h-7 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm leading-none cursor-pointer shrink-0">&minus;</button>
      <input type="number" min="0" inputmode="numeric" value="${val}"
        data-matrix="${matrix}" data-vendor="${safeAttr}"
        oninput="onMatrixInput('${matrix}', this.dataset.vendor, this.value)"
        onfocus="this.select()"
        class="w-16 h-7 text-center font-mono text-xs font-extrabold rounded-md border outline-none transition-colors shrink-0 ${
          changed
            ? "text-amber-900 border-amber-400 bg-white focus:border-amber-600"
            : "text-slate-950 border-slate-200 bg-white focus:border-indigo-500"
        }">
      <button type="button" onclick="adjustDraftValue('${matrix}', this.parentElement.dataset.matrixRow, 1)"
        class="w-7 h-7 rounded-md bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-sm leading-none cursor-pointer shrink-0">+</button>
    </div>`;
}

function matrixRowId(matrix, vendorName) {
  const slug = String(vendorName).replace(/[^A-Za-z0-9]/g, "_");
  return `mx-row-${matrix}-${slug}`;
}

// Ketik langsung di input vendor.
function onMatrixInput(matrix, vendorName, rawValue) {
  setDraftValue(matrix, vendorName, rawValue);
  const row = document.getElementById(matrixRowId(matrix, vendorName));
  if (row) {
    const changed = num(matrixDraft[matrix][vendorName]) !== num((matrixOriginal[matrix] || {})[vendorName]);
    row.className = `flex items-center gap-1.5 px-2 py-1.5 rounded-lg border transition-colors ${
      changed ? "bg-amber-50 border-amber-300" : "bg-white border-slate-200"
    }`;
    const input = row.querySelector ? row.querySelector("input") : null;
    if (input) {
      input.className = `w-16 h-7 text-center font-mono text-xs font-extrabold rounded-md border outline-none transition-colors shrink-0 ${
        changed
          ? "text-amber-900 border-amber-400 bg-white focus:border-amber-600"
          : "text-slate-950 border-slate-200 bg-white focus:border-indigo-500"
      }`;
    }
  }
  updateMatrixCardTotals(matrix);
  updatePanelLiveTotal();
}

// Sinkronkan input baris setelah tombol +/- diklik.
function syncMatrixRowInputs(matrix, vendorName) {
  const row = document.getElementById(matrixRowId(matrix, vendorName));
  if (!row || !row.querySelector) return;
  const input = row.querySelector("input");
  if (input) input.value = String(getDraftValue(matrix, vendorName));
}

// Perbarui total kartu + badge perubahan tanpa render ulang seluruh panel.
function updateMatrixCardTotals(matrix) {
  const totalEl = document.getElementById(`panel-mx-total-${matrix}`);
  if (totalEl) totalEl.textContent = getDraftTotal(matrix).toLocaleString("id-ID");

  const tabTotalEl = document.getElementById(`mx-tab-total-${matrix}`);
  if (tabTotalEl) tabTotalEl.textContent = getDraftTotal(matrix).toLocaleString("id-ID");

  const dirtyCount = countMatrixDirty(matrix);

  const badge = document.getElementById(`mx-dirty-${matrix}`);
  if (badge) {
    if (dirtyCount > 0) {
      badge.textContent = `${dirtyCount} berubah`;
      badge.className = "px-1.5 py-0.5 rounded bg-amber-400/90 text-[9px] font-extrabold uppercase tracking-wide text-amber-950";
    } else {
      badge.textContent = "";
      badge.className = "hidden";
    }
  }

  const tabBadge = document.getElementById(`mx-tab-dirty-${matrix}`);
  if (tabBadge) {
    if (dirtyCount > 0) {
      tabBadge.textContent = String(dirtyCount);
      tabBadge.className = "ml-1 px-1.5 py-0.5 rounded bg-amber-400 text-[9px] font-extrabold text-amber-950";
    } else {
      tabBadge.textContent = "";
      tabBadge.className = "hidden";
    }
  }
}

function setMatrixFilter(matrix, value) {
  matrixFilter[matrix] = value || "";
  rerenderMatrixCard(matrix);
}

function toggleMatrixOnlyStock(matrix) {
  matrixOnlyStock[matrix] = !matrixOnlyStock[matrix];
  rerenderMatrixCard(matrix);
}

// Render ulang satu kartu saja (draft tetap aman karena disimpan di state).
function rerenderMatrixCard(matrix) {
  const col = EDITABLE_COLS.find((c) => c.matrix === matrix);
  const prod = cachedProducts.find((p) => p.kodeRawBody === activePanelCode);
  if (!col || !prod) return;

  const card = document.querySelector(`[data-matrix-card="${matrix}"]`);
  if (!card || !card.parentElement) return;

  const wrapper = document.createElement("div");
  wrapper.innerHTML = renderMatrixPanelCard(col, prod, PANEL_CARD_STYLE[col.group] || PANEL_CARD_STYLE.awal);
  const fresh = wrapper.firstElementChild;
  if (fresh) card.parentElement.replaceChild(fresh, card);

  // Kembalikan fokus ke kotak pencarian agar mengetik terasa mulus.
  const searchInput = document.querySelector(`[data-matrix-card="${matrix}"] input[type="text"]`);
  if (searchInput && matrixFilter[matrix]) {
    searchInput.focus();
    const len = searchInput.value.length;
    if (searchInput.setSelectionRange) searchInput.setSelectionRange(len, len);
  }
  refreshIcons();
  updatePanelLiveTotal();
}

// Aksi massal: kembalikan ke kondisi awal.
function resetMatrixDraft(matrix) {
  if (!matrixOriginal || !matrixOriginal[matrix]) return;
  Object.keys(matrixOriginal[matrix]).forEach((vendorName) => {
    matrixDraft[matrix][vendorName] = num(matrixOriginal[matrix][vendorName]);
  });
  rerenderMatrixCard(matrix);
  showToast(`Draft ${matrix.toUpperCase()} dikembalikan ke nilai awal.`, "info");
}

// Aksi massal: nolkan semua vendor (vendor read-only dilewati).
function zeroMatrixDraft(matrix) {
  let n = 0;
  Object.keys(matrixDraft[matrix] || {}).forEach((vendorName) => {
    if (isUnregisteredVendor(matrix, vendorName)) return;
    matrixDraft[matrix][vendorName] = 0;
    n++;
  });
  rerenderMatrixCard(matrix);
  showToast(`${n} vendor ${matrix.toUpperCase()} diset 0 (belum disimpan).`, "info");
}

// Isi cepat satu nilai ke semua vendor yang tampil (hasil filter).
function fillVisibleMatrix(matrix, value) {
  const target = Math.max(0, parseInt(value, 10) || 0);
  const visible = getVisibleMatrixVendors(matrix).filter((v) => !isUnregisteredVendor(matrix, v));
  visible.forEach((vendorName) => { matrixDraft[matrix][vendorName] = target; });
  rerenderMatrixCard(matrix);
  showToast(`${visible.length} vendor ${matrix.toUpperCase()} diset ${target}.`, "info");
}

function forceCloseProductPanel() {
  const backdrop = document.getElementById("product-panel-backdrop");
  const panel = document.getElementById("product-panel");
  if (backdrop) backdrop.classList.add("hidden");
  if (panel) panel.classList.add("translate-x-full");
  unlockPageScroll();
  activePanelCode = null;
  matrixDraft = null;
  matrixOriginal = null;
  matrixUnregistered = { pre: {}, fin: {}, reject: {} };
}

// Tutup panel dengan pengaman: bila masih ada isian yang belum disimpan,
// minta konfirmasi dulu supaya pekerjaan user tidak hilang tanpa sengaja
// (mis. karena klik area gelap di luar panel).
async function closeProductPanel() {
  if (!activePanelCode) {
    forceCloseProductPanel();
    return;
  }

  const dirty = countPanelDirty();
  if (dirty > 0) {
    const ok = await showConfirm({
      title: "Buang Perubahan?",
      message: `Masih ada ${dirty} perubahan yang belum disimpan. Menutup panel akan membuang perubahan tersebut.`,
      confirmText: "Ya, Buang",
      tag: "UNSAVED CHANGES",
      destruct: true
    });
    if (!ok) return;
  }
  forceCloseProductPanel();
}

// Total live panel = saldo WIP internal (tidak diubah dari panel) + total
// matriks vendor (pre, fin). REJECT tidak dihitung ke total aset.
function updatePanelLiveTotal() {
  const prod = cachedProducts.find((p) => p.kodeRawBody === activePanelCode);
  let sum = 0;

  EDITABLE_COLS.forEach((c) => {
    if (!c.matrix) sum += num(prod ? prod[c.key] : 0);
  });

  ["pre", "fin", "reject"].forEach((matrix) => {
    const matrixTotal = getDraftTotal(matrix);
    const totalEl = document.getElementById(`panel-mx-total-${matrix}`);
    if (totalEl) totalEl.textContent = matrixTotal.toLocaleString("id-ID");
    if (matrix !== "reject") sum += matrixTotal;
  });

  const totalEl = document.getElementById("panel-live-total");
  if (totalEl) totalEl.textContent = sum.toLocaleString("id-ID");

  updatePanelDirtyIndicator();
}

// Tampilkan jumlah perubahan yang belum disimpan di footer panel.
function updatePanelDirtyIndicator() {
  const el = document.getElementById("panel-dirty-indicator");
  if (!el) return;
  const n = countPanelDirty();
  if (n > 0) {
    el.textContent = `${n} perubahan belum disimpan`;
    el.className = "text-[10px] font-bold text-amber-700 bg-amber-100 px-2 py-0.5 rounded-md";
  } else {
    el.textContent = "";
    el.className = "";
  }
}

// Kumpulkan nilai matriks yang berubah, dibandingkan dengan snapshot awal panel.
// Membaca dari draft state (bukan DOM) supaya perubahan pada vendor yang sedang
// tersembunyi oleh filter tetap ikut tersimpan.
function collectMatrixChanges(prod) {
  const changes = {};
  if (!matrixDraft || !matrixOriginal) return changes;

  ["pre", "fin", "reject"].forEach((matrix) => {
    const draft = {};
    let dirty = false;

    Object.keys(matrixDraft[matrix] || {}).forEach((vendorName) => {
      // Vendor read-only tidak punya kolom di sheet, jangan pernah dikirim.
      if (isUnregisteredVendor(matrix, vendorName)) return;
      const newVal = num(matrixDraft[matrix][vendorName]);
      const oldVal = num((matrixOriginal[matrix] || {})[vendorName]);
      if (newVal !== oldVal) {
        draft[vendorName] = newVal;
        dirty = true;
      }
    });

    if (dirty) changes[matrix] = draft;
  });
  return changes;
}

async function saveProductPanel() {
  const prod = cachedProducts.find((p) => p.kodeRawBody === activePanelCode);
  if (!prod) return;

  const panelPic = (document.getElementById("panel-pic-input").value || getActivePIC()).trim();
  const panelNote = (document.getElementById("panel-note-input").value || "").trim();
  const picInput = document.getElementById("active-pic-input");
  if (picInput) picInput.value = panelPic;

  // Kolom matriks per-vendor (V. PRE / V. FIN / REJECT). Panel ini hanya
  // menyunting saldo vendor; kolom WIP internal tetap diedit langsung di tabel.
  const matrixChanges = collectMatrixChanges(prod);
  const matrixKeys = Object.keys(matrixChanges);
  const expectedByMatrix = Object.fromEntries(matrixKeys.map(matrix => [
    matrix,
    Object.fromEntries(Object.keys(matrixChanges[matrix]).map(vendor => [vendor, num(matrixOriginal[matrix][vendor])]))
  ]));

  if (!matrixKeys.length) {
    forceCloseProductPanel();
    showToast("Tidak ada perubahan angka.", "info");
    return;
  }

  // Snapshot untuk rollback bila penyimpanan gagal. Tanpa ini tabel akan
  // terus menampilkan angka yang sebenarnya tidak tersimpan di Sheets.
  const beforeProd = JSON.parse(JSON.stringify(prod));
  const beforeMatrix = {};
  matrixKeys.forEach((matrix) => {
    beforeMatrix[matrix] = JSON.parse(JSON.stringify(cachedVendorMatrix[matrix] || {}));
  });

  // Optimistic update agar UI langsung responsif
  matrixKeys.forEach((matrix) => applyMatrixDraft(prod.kodeRawBody, matrix, matrixChanges[matrix]));
  recalcTotalAset(prod);
  renderProducts(getFilteredProducts());
  updateHeroMetrics();
  updateKPICards();

  // Kunci nilai baru sampai server mengonfirmasinya, supaya respons lama tidak
  // sempat mengembalikan angka ke kondisi sebelumnya.
  const MATRIX_FIELD = { pre: "vendorPre", fin: "vendorFin", reject: "totalReject" };
  matrixKeys.forEach((matrix) => {
    recordSaveExpectation(
      prod.kodeRawBody,
      MATRIX_FIELD[matrix],
      getMatrixTotal(prod.kodeRawBody, matrix)
    );
  });

  forceCloseProductPanel();

  const note = panelNote || "Edit Saldo Vendor (Web)";
  const results = [];
  isSavingPanel = true;
  for (const matrix of matrixKeys) {
    const result = await submitVendorMatrix(prod.kodeRawBody, matrix, matrixChanges[matrix], expectedByMatrix[matrix], note, true);
    results.push(result);
    if (!result || !result.success) break;
  }


  {
    isSavingPanel = false;
    const failed = results.filter((r) => !r || !r.success);
    const total = matrixKeys.length;

    if (!failed.length) {
      showToast(`${prod.kodeRawBody}: ${matrixKeys.length} matriks vendor berhasil diperbarui!`, "success");
      loadDashboardData(true, true);
      return;
    }

    // --- GAGAL: kembalikan tampilan ke kondisi sebelum simpan ---
    clearSaveExpectations(prod.kodeRawBody);
    Object.keys(beforeProd).forEach((k) => { prod[k] = beforeProd[k]; });
    matrixKeys.forEach((matrix) => { cachedVendorMatrix[matrix] = beforeMatrix[matrix]; });
    renderProducts(getFilteredProducts());
    updateHeroMetrics();
    updateKPICards();

    const reason = failed[0] && failed[0].message ? failed[0].message : "tidak diketahui";
    if (failed.length === total) {
      showToast(`Gagal menyimpan: ${reason}`, "error");
    } else {
      showToast(`${results.length - failed.length}/${total} batch tersimpan; penyimpanan dihentikan: ${reason}`, "error");
    }
    // Ambil ulang dari server supaya tampilan pasti sesuai isi Sheets.
    loadDashboardData(false, true);
  }
}

// ==========================================
// 9. INLINE CELL POPOVER EDITOR
// ==========================================
function openInlinePopover(event, code, colKey) {
  event.stopPropagation();

  const prod = cachedProducts.find((p) => p.kodeRawBody === code);
  const col = EDITABLE_COLS.find((c) => c.key === colKey);
  if (!prod || !col) return;

  if (col.matrix) {
    closeInlinePopover();
    openProductPanel(code, colKey);
    return;
  }

  activePopover = { code, colKey };

  const pop = document.getElementById("inline-popover");
  document.getElementById("pop-sku").textContent = `${prod.kodeRawBody} · ${prod.namaProduk}`;
  document.getElementById("pop-col-label").textContent = `Kolom: ${col.label}`;
  document.getElementById("pop-col-desc").textContent = col.desc;

  const input = document.getElementById("pop-input");
  input.value = num(prod[colKey]);

  const rect = event.currentTarget.getBoundingClientRect();
  const popW = 288;
  const popH = 235;
  let left = rect.left + rect.width / 2 - popW / 2;
  let top = rect.bottom + 6;

  if (left + popW > window.innerWidth - 12) left = window.innerWidth - popW - 12;
  if (left < 12) left = 12;
  if (top + popH > window.innerHeight - 12) top = rect.top - popH - 6;

  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.classList.remove("hidden");

  setTimeout(() => { input.focus(); input.select(); }, 10);
}

function closeInlinePopover() {
  const pop = document.getElementById("inline-popover");
  if (pop) pop.classList.add("hidden");
  activePopover = null;
}

function adjustPopoverVal(delta) {
  const input = document.getElementById("pop-input");
  const curr = parseInt(input.value, 10) || 0;
  input.value = Math.max(0, curr + delta);
  input.focus();
}

function handlePopoverKeydown(e) {
  if (e.key === "Enter") {
    e.preventDefault();
    saveInlinePopover(false);
  } else if (e.key === "Escape") {
    closeInlinePopover();
  } else if (e.key === "Tab") {
    e.preventDefault();
    saveInlinePopover(true);
  }
}

function saveInlinePopover(moveToNext) {
  if (!activePopover) return;

  const { code, colKey } = activePopover;
  const col = EDITABLE_COLS.find((c) => c.key === colKey);
  const prod = cachedProducts.find((p) => p.kodeRawBody === code);
  const newVal = Math.max(0, parseInt(document.getElementById("pop-input").value, 10) || 0);

  if (!col || !prod || col.matrix) {
    closeInlinePopover();
    return;
  }

  const oldVal = num(prod[colKey]);
  if (oldVal === newVal) {
    if (moveToNext) focusNextEditableCell(code, colKey);
    else closeInlinePopover();
    return;
  }

  // Optimistic update
  prod[colKey] = newVal;
  recalcTotalAset(prod);
  renderProducts(getFilteredProducts());
  updateHeroMetrics();
  updateKPICards();

  closeInlinePopover();
  showToast(`${prod.kodeRawBody} · ${col.label}: ${oldVal} → ${newVal}`, "success");

  // Tahan refresh latar belakang selama penyimpanan dan kunci nilai baru
  // sampai server mengonfirmasinya.
  isSavingData = true;
  recordSaveExpectation(code, colKey, newVal);
  submitOpnameItems(
    [{ kodeRawBody: code, [col.payloadKey]: newVal }],
    "Edit Sel Langsung Tabel Master",
    null,
    true
  ).then((json) => {
    isSavingData = false;
    if (!json || !json.success) {
      // Gagal: lepaskan kunci lalu tarik ulang data asli untuk rollback.
      clearSaveExpectations(code);
      loadDashboardData(false, true);
    }
    if (moveToNext) focusNextEditableCell(code, colKey);
  });
}

function focusNextEditableCell(code, colKey) {
  const idx = EDITABLE_COLS.findIndex((c) => c.key === colKey);
  for (let i = idx + 1; i < EDITABLE_COLS.length; i++) {
    if (EDITABLE_COLS[i].matrix) continue;
    const nextCell = [...document.querySelectorAll("[data-editable-cell]")].find(cell => cell.dataset.code === String(code) && cell.dataset.col === EDITABLE_COLS[i].key);
    if (nextCell) {
      nextCell.click();
      return;
    }
  }
}

// ==========================================
// 10. MODE KETIK LANGSUNG (BULK EDIT)
// ==========================================
function toggleBulkMode() {
  isBulkMode = document.getElementById("bulk-mode-toggle").checked;
  closeInlinePopover();

  const wrapper = document.getElementById("bulk-toggle-wrapper");
  const track = document.getElementById("bulk-switch-track");
  const thumb = document.getElementById("bulk-switch-thumb");

  if (isBulkMode) {
    wrapper.className = "inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl border-2 border-indigo-500 bg-indigo-50/70 cursor-pointer transition-all select-none";
    track.className = "w-9 h-5 rounded-full bg-indigo-600 relative transition-colors";
    thumb.className = "w-4 h-4 rounded-full bg-white shadow-sm absolute top-0.5 left-0.5 translate-x-4 transition-transform";
  } else {
    wrapper.className = "inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl border-2 border-slate-200 bg-white hover:border-slate-300 cursor-pointer transition-all select-none";
    track.className = "w-9 h-5 rounded-full bg-slate-200 relative transition-colors";
    thumb.className = "w-4 h-4 rounded-full bg-white shadow-sm absolute top-0.5 left-0.5 transition-transform";
    bulkDraft = {};
    updateBulkFloatingBar();
  }
  renderProducts(getFilteredProducts());
}

function handleBulkInput(code, colKey, rawVal) {
  const val = Math.max(0, parseInt(rawVal, 10) || 0);
  const prod = cachedProducts.find((p) => p.kodeRawBody === code);
  const key = `${code}__${colKey}`;

  if (prod && num(prod[colKey]) === val) {
    delete bulkDraft[key];
  } else {
    bulkDraft[key] = val;
  }
  updateBulkFloatingBar();
}

function updateBulkFloatingBar() {
  const count = Object.keys(bulkDraft).length;
  const bar = document.getElementById("bulk-floating-bar");
  const counter = document.getElementById("bulk-change-count");
  if (counter) counter.textContent = count;

  if (!bar) return;
  if (count > 0) {
    bar.classList.remove("hidden");
    bar.classList.add("flex");
  } else {
    bar.classList.add("hidden");
    bar.classList.remove("flex");
  }
}

function discardBulkChanges() {
  bulkDraft = {};
  updateBulkFloatingBar();
  renderProducts(getFilteredProducts());
  showToast("Perubahan massal dibatalkan.", "info");
}

function commitBulkChanges() {
  const entries = Object.entries(bulkDraft);
  if (entries.length === 0) return;

  // Gabungkan perubahan per SKU menjadi satu item opname
  const byCode = {};
  entries.forEach(([key, newVal]) => {
    const [code, colKey] = key.split("__");
    const col = EDITABLE_COLS.find((c) => c.key === colKey);
    if (!col || col.matrix) return;
    if (!byCode[code]) byCode[code] = { kodeRawBody: code };
    byCode[code][col.payloadKey] = newVal;
  });

  const items = Object.values(byCode);
  if (!items.length) {
    bulkDraft = {};
    updateBulkFloatingBar();
    return;
  }

  bulkDraft = {};
  updateBulkFloatingBar();

  // Optimistic update + kunci nilai agar tabel tidak berkedip saat respons
  // server yang masih lama datang.
  entries.forEach(([key, newVal]) => {
    const [code, colKey] = key.split("__");
    const prod = cachedProducts.find((p) => normCode(p.kodeRawBody) === normCode(code));
    if (prod) {
      prod[colKey] = newVal;
      recalcTotalAset(prod);
    }
    recordSaveExpectation(code, colKey, newVal);
  });
  renderProducts(getFilteredProducts());
  updateHeroMetrics();
  updateKPICards();

  showToast(`Menyimpan ${entries.length} perubahan kolom...`, "info");
  isSavingData = true;
  submitOpnameItems(items, "Mode Ketik Langsung (Bulk)", null, true).then((json) => {
    isSavingData = false;
    if (!json || !json.success) {
      Object.values(byCode).forEach((it) => clearSaveExpectations(it.kodeRawBody));
      loadDashboardData(false, true);
    }
    isBulkMode = false;
    const toggle = document.getElementById("bulk-mode-toggle");
    if (toggle) toggle.checked = false;
    toggleBulkMode();
  });
}

// ==========================================
// 11. KPI GROUP HIGHLIGHT
// ==========================================
function toggleGroupHighlight(group) {
  activeHighlight = activeHighlight === group ? "all" : group;

  document.querySelectorAll(".kpi-card").forEach((c) => c.classList.remove("active"));
  const activeCard = document.getElementById(`kpi-card-${activeHighlight}`);
  if (activeCard) activeCard.classList.add("active");

  renderProducts(getFilteredProducts());
}

// ==========================================
// 12. SALDO WIP / OPNAME (API)
// ==========================================
async function submitOpnameItems(items, catatan, pic, silent = false) {
  try {
    const res = await fetch("/api/inventory/opname", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items, catatan, pic: pic || getActivePIC() })
    });
    const json = await readJsonResponse(res);
    if (!silent) {
      showToast(json.message || (json.success ? "Saldo tersimpan." : "Gagal menyimpan saldo."), json.success ? "success" : "error");
      loadDashboardData(true, true);
    }
    return json;
  } catch (err) {
    if (!silent) {
      showToast("Gagal menyimpan ke Google Sheets: " + err.message, "error");
      loadDashboardData(true, true);
    }
    return { success: false, message: err.message };
  }
}

// ==========================================
// 13. PRODUK (TAMBAH / HAPUS)
// ==========================================
async function submitProduct(e) {
  e.preventDefault();

  const kodeRB = document.getElementById("prodKodeRB").value.trim().toUpperCase();
  const nama = document.getElementById("prodNama").value.trim();
  const kategori = document.getElementById("prodKategori").value.trim();
  const buyer = document.getElementById("prodBuyer").value.trim();
  const stokSanding = parseInt(document.getElementById("prodStokSanding").value, 10) || 0;

  // Optimistic UI insert
  cachedProducts.unshift({
    kodeRawBody: kodeRB,
    namaProduk: nama,
    wipSanding: stokSanding,
    wipPreFin: 0,
    vendorPre: 0,
    vendorFin: 0,
    wipFinMrDiy: 0,
    wipFinPendopo: 0,
    wipSiapPackingMrDiy: 0,
    wipSiapPackingPendopo: 0,
    wipPackingMrDiy: 0,
    wipPackingPendopo: 0,
    totalReject: 0,
    totalAset: stokSanding
  });
  renderProducts(getFilteredProducts());
  updateHeroMetrics();
  updateKPICards();
  closeModal("modalProduct");
  document.getElementById("formProduct").reset();

  try {
    const res = await fetch("/api/products", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kodeRawBody: kodeRB, namaProduk: nama, kategori, buyer, stokSanding })
    });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
    loadDashboardData(true);
  } catch (err) {
    showToast("Error: " + err.message, "error");
    loadDashboardData();
  }
}

async function deleteProduct(kodeRB, nama) {
  const ok = await showConfirm({
    title: "Hapus SKU Master",
    message: `Hapus SKU "${nama}" (${kodeRB}) secara permanen dari seluruh sheet (DASHBOARD_STOK, DB_Master, STOK_PER_VENDOR_PRE)?`,
    confirmText: "Hapus SKU",
    tag: "DELETE PRODUCT",
    destruct: true
  });
  if (!ok) return;

  cachedProducts = cachedProducts.filter((p) => p.kodeRawBody !== kodeRB);
  renderProducts(getFilteredProducts());
  updateHeroMetrics();
  updateKPICards();

  try {
    const res = await fetch(`/api/products/${kodeRB}`, { method: "DELETE" });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
    loadDashboardData(true);
  } catch (err) {
    showToast("Error: " + err.message, "error");
    loadDashboardData();
  }
}

// ==========================================
// 14. RESET SALDO BULANAN
// ==========================================
async function resetMonthlyBalances() {
  const ok = await showConfirm({
    title: "Reset Siklus Bulanan",
    message: "PERINGATAN OPERASIONAL: Seluruh angka saldo stok (DASHBOARD_STOK & Holding Vendor) akan di-nolkan (0), dan SELURUH LOG TRANSAKSI (Internal, PreFin, Fin, Penjualan) akan dibersihkan untuk memulai bulan baru. Master nama produk, kategori, vendor, dan rumus formula TETAP UTUH. Lanjutkan?",
    confirmText: "Reset Siklus Bulan Baru",
    tag: "MONTHLY CYCLE RESET",
    destruct: true
  });
  if (!ok) return;

  try {
    const res = await fetch("/api/inventory/reset-balances", { method: "POST" });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
    if (json.success) loadDashboardData();
  } catch (err) {
    showToast("Error: " + err.message, "error");
  }
}

// ==========================================
// 15. VENDOR (LIST / TAMBAH / HAPUS)
// ==========================================
function renderVendors(list) {
  const tbody = document.getElementById("vendorTableBody");
  if (!tbody) return;

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-slate-400">Belum ada vendor terdaftar di Master Sheets.</td></tr>`;
    refreshIcons();
    return;
  }

  tbody.innerHTML = list.map((v, index) => {
    const isPre = String(v.tipeVendor).includes("Pre");
    const badge = isPre
      ? "bg-indigo-50 text-indigo-700 border-indigo-100"
      : "bg-sky-50 text-sky-700 border-sky-100";

    return `
      <tr class="hover:bg-slate-50/80 transition-colors">
        <td class="py-2.5 px-4 font-mono font-bold text-slate-900">${escapeHtml(v.kodeVendor)}</td>
        <td class="py-2.5 px-4 font-semibold text-slate-800">${escapeHtml(v.namaVendor)}</td>
        <td class="py-2.5 px-4">
          <span class="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold border ${badge}">${escapeHtml(v.tipeVendor)}</span>
        </td>
        <td class="py-2.5 px-4 text-slate-600">${escapeHtml(v.pic || "-")}</td>
        <td class="py-2.5 px-4 font-mono text-slate-600">${escapeHtml(v.noHp || "-")}</td>
        <td class="py-2.5 px-4 text-slate-600">${escapeHtml(v.alamat || "-")}</td>
        <td class="py-2.5 px-4 text-right">
          <button onclick="deleteVendor(cachedVendors[${index}].namaVendor, cachedVendors[${index}].tipeVendor)" class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white transition-colors cursor-pointer">Hapus</button>
        </td>
      </tr>`;
  }).join("");

  refreshIcons();
}

async function submitVendor(e) {
  e.preventDefault();

  const tipeVendor = document.getElementById("vendTipe").value;
  const kodeVendor = document.getElementById("vendKode").value.trim().toUpperCase();
  const namaVendor = document.getElementById("vendNama").value.trim();
  const contactPerson = document.getElementById("vendPIC").value.trim();
  const rawNoHp = document.getElementById("vendNoHp").value.trim();
  const alamat = document.getElementById("vendAlamat").value.trim();

  // Normalisasi nomor telepon ke standar internasional 62...
  let noHp = "";
  if (rawNoHp) {
    const cleaned = rawNoHp.replace(/\D/g, "");
    if (cleaned.startsWith("62")) noHp = cleaned;
    else if (cleaned.startsWith("0")) noHp = "62" + cleaned.slice(1);
    else noHp = "62" + cleaned;
  }

  try {
    const res = await fetch("/api/vendors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kodeVendor, namaVendor, tipeVendor, contactPerson, noHp, alamat })
    });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
    if (json.success) {
      closeModal("modalVendor");
      document.getElementById("formVendor").reset();
      loadDashboardData();
    }
  } catch (err) {
    showToast("Error: " + err.message, "error");
  }
}

async function deleteVendor(namaVendor, tipeVendor) {
  const ok = await showConfirm({
    title: "Hapus Entitas Vendor",
    message: `Hapus entitas vendor "${namaVendor}" (${tipeVendor}) dari sistem dan kolom STOK_PER_VENDOR?`,
    confirmText: "Hapus Vendor",
    tag: "DELETE VENDOR",
    destruct: true
  });
  if (!ok) return;

  try {
    const res = await fetch("/api/vendors", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ namaVendor, tipeVendor })
    });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
    if (json.success) loadDashboardData();
  } catch (err) {
    showToast("Error: " + err.message, "error");
  }
}

// ==========================================
// 16. AUDIT LEDGER (JURNAL MUTASI) & ROLLBACK
// ==========================================
function renderLogs(list) {
  const tbody = document.getElementById("logTableBody");
  if (!tbody) return;

  const q = (document.getElementById("ledgerSearch")?.value || "").toLowerCase();
  const filtered = (list || []).filter((l) =>
    `${l.noTransaksi || ""} ${l.type || ""} ${l.kodeRawBody || ""} ${l.namaProduk || ""} ${l.detail1 || ""} ${l.detail2 || ""} ${l.detail3 || ""}`.toLowerCase().includes(q)
  );

  const summary = document.getElementById("ledger-summary-text");
  if (summary) summary.innerText = `${filtered.length} entri tercatat`;

  const countPill = document.getElementById("ledger-count-pill");
  if (countPill) countPill.textContent = String((list || []).length);

  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="9" class="py-10 text-center text-slate-400">Belum ada mutasi tercatat di jurnal.</td></tr>`;
    refreshIcons();
    return;
  }

  tbody.innerHTML = (window.renderedLogs = filtered).map((l, index) => {
    const isVoid = String(l.status).includes("VOID");

    let dateStr = l.tanggal;
    try {
      if (l.tanggal) {
        const d = new Date(l.tanggal);
        if (!isNaN(d.getTime())) {
          dateStr = d.toLocaleDateString("id-ID", { day: "2-digit", month: "2-digit", year: "numeric" });
        }
      }
    } catch (e) { /* keep raw */ }

    const typeBadge = isVoid
      ? "bg-slate-100 text-slate-500 border-slate-200"
      : "bg-indigo-50 text-indigo-700 border-indigo-100";

    return `
      <tr class="hover:bg-slate-50/80 transition-colors ${isVoid ? "opacity-60 bg-rose-50/40" : ""}">
        <td class="py-2.5 px-4 font-mono text-[11px] text-slate-600">${escapeHtml(dateStr || "-")}</td>
        <td class="py-2.5 px-4 font-mono font-bold text-slate-900">${escapeHtml(l.noTransaksi || "-")}</td>
        <td class="py-2.5 px-4">
          <span class="px-2 py-0.5 rounded-md text-[10px] font-mono font-bold border ${typeBadge}">#${escapeHtml(l.type || "-")}</span>
        </td>
        <td class="py-2.5 px-4 text-slate-700">
          ${escapeHtml(l.namaProduk || "-")}
          <span class="font-mono text-[10px] text-slate-400">(${escapeHtml(l.kodeRawBody || "-")})</span>
        </td>
        <td class="py-2.5 px-4 font-mono text-[11px] text-slate-600">${escapeHtml(l.detail1 || "-")} &rarr; ${escapeHtml(l.detail2 || "-")}</td>
        <td class="py-2.5 px-4 text-right font-mono font-extrabold text-slate-900">${fmt(l.qty)}</td>
        <td class="py-2.5 px-4 text-[11px] text-slate-500 max-w-[220px] truncate" title="${escapeHtml(l.detail3 || "-")}">${escapeHtml(l.detail3 || "-")}</td>
        <td class="py-2.5 px-4">
          <span class="font-mono text-[10px] font-bold ${isVoid ? "text-rose-600" : "text-emerald-600"}">
            ${isVoid ? "DIBATALKAN" : "SETTLED"}
          </span>
        </td>
        <td class="py-2.5 px-4 text-right">
          ${isVoid ? `<span class="text-slate-300">-</span>` : `
            <button onclick="rollbackTransaction(renderedLogs[${index}].sheetName, renderedLogs[${index}].noTransaksi, renderedLogs[${index}].sheetRow)"
              class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white transition-colors cursor-pointer">Rollback</button>
          `}
        </td>
      </tr>`;
  }).join("");

  refreshIcons();
}

async function rollbackTransaction(sheetName, noTransaksi, sheetRow) {
  const ok = await showConfirm({
    title: "Rollback Mutasi",
    message: `Batalkan transaksi ${noTransaksi || "#" + sheetRow}? Saldo stok yang terpotong/bertambah pada mutasi ini akan dikembalikan secara otomatis ke posisi semula.`,
    confirmText: "Rollback Transaksi",
    tag: "ROLLBACK INVENTORY",
    destruct: true
  });
  if (!ok) return;

  try {
    const res = await fetch("/api/transactions/rollback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sheetName, noTransaksi, sheetRow })
    });
    const json = await res.json();
    showToast(json.message, json.success ? "success" : "error");
    if (json.success) loadDashboardData();
  } catch (err) {
    showToast("Error: " + err.message, "error");
  }
}

// ==========================================
// 17. PANDUAN FORMAT WHATSAPP (COPY)
// ==========================================
let activeProtoFormat = "form";
let activeFinSub = "mrdiy";

function switchProtoTab(format, btn) {
  activeProtoFormat = format;
  document.querySelectorAll(".proto-pill").forEach((p) => p.classList.remove("active"));
  if (btn) btn.classList.add("active");
  document.body.classList.toggle("quick-mode", format === "quick");
}

function switchFinSub(sub, btn) {
  activeFinSub = sub;
  const card = document.querySelector('.proto-bento-card[data-proto="FIN"]');
  if (!card) return;

  card.querySelectorAll(".proto-sub-pill").forEach((p) => p.classList.remove("active"));
  if (btn) btn.classList.add("active");

  const mrdiyPane = card.querySelector(".proto-fin-mrdiy");
  const pendopoPane = card.querySelector(".proto-fin-pendopo");

  if (sub === "pendopo") {
    if (mrdiyPane) mrdiyPane.classList.add("sub-hidden");
    if (pendopoPane) pendopoPane.classList.remove("sub-hidden");
  } else {
    if (mrdiyPane) mrdiyPane.classList.remove("sub-hidden");
    if (pendopoPane) pendopoPane.classList.add("sub-hidden");
  }
}

let helpGuideText = "";
let helpGuideTrigger = null;

async function getHelpGuide() {
  if (helpGuideText) return helpGuideText;
  const response = await fetch("/api/help");
  if (!response.ok) throw new Error("Panduan tidak dapat dimuat.");
  const data = await response.json();
  helpGuideText = data.text || "";
  if (!helpGuideText) throw new Error("Panduan kosong.");
  return helpGuideText;
}

async function copyFullGuide() {
  try {
    copyProtoTemplate(await getHelpGuide());
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function showHelpGuide() {
  const output = document.getElementById("helpGuideText");
  helpGuideTrigger = document.activeElement;
  if (output) output.textContent = "Memuat panduan...";
  openModal("modalHelp");

  try {
    if (output) output.textContent = await getHelpGuide();
  } catch (error) {
    if (output) output.textContent = error.message;
  }
}

function closeHelpGuide() {
  closeModal("modalHelp");
  if (helpGuideTrigger && typeof helpGuideTrigger.focus === "function") helpGuideTrigger.focus();
  helpGuideTrigger = null;
}

function copyActiveProto(btn, tag) {
  const card = btn.closest(".proto-bento-card");
  if (!card) return;

  let activeSnippet = null;
  if (tag === "#FIN") {
    const pane = activeFinSub === "pendopo"
      ? card.querySelector(".proto-fin-pendopo")
      : card.querySelector(".proto-fin-mrdiy");
    if (pane) {
      activeSnippet = activeProtoFormat === "quick"
        ? pane.querySelector(".snippet-quick code")
        : pane.querySelector(".snippet-form code");
    }
  }

  if (!activeSnippet) {
    activeSnippet = activeProtoFormat === "quick"
      ? card.querySelector(".snippet-quick code")
      : card.querySelector(".snippet-form code");
  }

  if (activeSnippet) copyProtoTemplate(activeSnippet.innerText.trim());
}

function copyProtoTemplate(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => showToast("Template format disalin ke clipboard!", "success"))
      .catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
    showToast("Template format disalin!", "success");
  } catch (e) {
    showToast("Gagal menyalin otomatis", "error");
  }
  document.body.removeChild(ta);
}

// ==========================================
// 18. PENGATURAN & KONEKSI GAS
// ==========================================
let displayedTargetGeneration = null;
async function loadGroupSettings() {
  const input = document.getElementById("settingAllowedGroups");
  const button = document.getElementById("btnSaveGroups");
  const status = document.getElementById("groupStatus");
  input.disabled = true;
  button.disabled = true;
  status.textContent = "Memuat pengaturan grup…";
  try {
    const response = await fetch("/api/config");
    const result = await response.json();
    if (!response.ok || !result.success || typeof result.config?.allowedGroups !== "string") throw new Error(result.message || "Gagal memuat pengaturan grup.");
    input.value = result.config.allowedGroups;
    input.disabled = false;
    button.disabled = false;
    status.textContent = "";
  } catch (error) {
    status.textContent = error.message;
  }
}

async function saveGroupSettings(event) {
  event.preventDefault();
  const button = document.getElementById("btnSaveGroups");
  const status = document.getElementById("groupStatus");
  button.disabled = true;
  status.textContent = "Menyimpan pengaturan grup…";
  try {
    const response = await fetch("/api/config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ allowedGroups: document.getElementById("settingAllowedGroups").value.trim() }),
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || "Gagal menyimpan pengaturan grup.");
    status.textContent = result.message || "Pengaturan grup berhasil disimpan.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function testGasConnection() {
  const button = document.getElementById("btnTestConfig");
  const status = document.getElementById("groupStatus");
  button.disabled = true;
  status.textContent = "Menguji koneksi Google Sheets…";
  try {
    const response = await fetch("/api/config/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    const result = await response.json();
    if (!response.ok || !result.success) throw new Error(result.message || "Gagal menguji koneksi.");
    status.textContent = result.message || "Koneksi berhasil.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function loadSettings() {
  const status = document.getElementById("sheetStatus");
  displayedTargetGeneration = null;
  status.textContent = "Memuat spreadsheet…";
  try {
    const response = await fetch("/api/config/sheet");
    const result = await response.json();
    if (!response.ok || result.success === false) throw new Error(result.message || "Gagal memuat spreadsheet.");
    const config = result.data || result.config || result;
    if (typeof config.targetGeneration !== "string" || !config.targetGeneration) throw new Error("Generasi spreadsheet tidak tersedia.");
    document.getElementById("settingSheetId").value = config.sheetId || "";
    displayedTargetGeneration = config.targetGeneration;
    status.textContent = "";
  } catch (error) {
    status.textContent = error.message;
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const input = document.getElementById("settingSheetId");
  const status = document.getElementById("sheetStatus");
  const value = input.value.trim();
  const match = value.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([a-zA-Z0-9_-]+)(?:[/?#].*)?$/);
  const sheetId = match ? match[1] : value;
  if (!/^[a-zA-Z0-9_-]+$/.test(sheetId)) {
    status.textContent = "Masukkan ID atau URL Google Sheets yang valid.";
    return;
  }
  if (!displayedTargetGeneration) {
    status.textContent = "Muat ulang pengaturan sebelum mengganti spreadsheet.";
    return;
  }
  const expectedTargetGeneration = displayedTargetGeneration;
  const confirmed = await showConfirm({
    title: "Ganti spreadsheet semua layanan?",
    message: "Dashboard, bot, dan layanan lain akan memakai spreadsheet baru setelah validasi. Data tidak direset.",
    confirmText: "Ganti spreadsheet",
  });
  if (!confirmed) return;
  const button = document.getElementById("btnSaveConfig");
  button.disabled = true;
  status.textContent = "Memvalidasi dan menyimpan spreadsheet…";
  try {
    const response = await fetch("/api/config/sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sheetId, expectedTargetGeneration }),
    });
    const result = await response.json();
    if (response.status === 409) {
      displayedTargetGeneration = null;
      throw new Error("Target telah berubah. Muat ulang halaman dan periksa target sebelum mencoba lagi.");
    }
    if (!response.ok || (result.success !== true && result.status !== "success")) throw new Error(result.message || "Gagal mengganti spreadsheet.");
    generationChanged = true;
    input.value = sheetId;
    status.textContent = "Spreadsheet berhasil diganti.";
    showToast("Spreadsheet berhasil diganti.", "success");
    loadDashboardData(true);
    await loadSettings();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

// ==========================================
// 19. BOOTSTRAP
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
  refreshIcons();

  // Tutup popover saat klik di luar sel editable
  document.addEventListener("click", (e) => {
    const pop = document.getElementById("inline-popover");
    if (!pop || pop.classList.contains("hidden")) return;
    if (!pop.contains(e.target) && !e.target.closest("[data-editable-cell]")) {
      closeInlinePopover();
    }
  });

  // Tutup modal saat klik backdrop
  document.querySelectorAll(".dialog-backdrop").forEach((backdrop) => {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) backdrop.classList.remove("show");
    });
  });

  // Esc menutup popover & modal teratas
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    closeInlinePopover();
    const openDialogs = document.querySelectorAll(".dialog-backdrop.show");
    if (openDialogs.length) {
      openDialogs[openDialogs.length - 1].classList.remove("show");
      return;
    }
    if (activePanelCode) closeProductPanel();
  });
});

// Polling replaces streaming on the hosted dashboard.
fetch("/api/session").then(async response => {
  if (!response.ok) {
    location.assign("/admin/login");
    return;
  }
  dashboardCsrf = (await response.json()).csrf;
  setInterval(pollWAStatus, 3000);
  setInterval(() => {
    if (!activePanelCode && !activePopover && !isSaveInProgress() && !Object.keys(bulkDraft).length) loadDashboardData(true);
  }, 3000);
  pollWAStatus();
  loadDashboardData();
  loadGroupSettings();
  loadSettings();
}).catch(() => location.assign("/admin/login"));
