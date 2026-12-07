/** Autentikasi antar-server. Token disimpan pada Script Properties, bukan di kode. */
function authorizeGasRequest(payload) {
  var invalid = { status: "error", code: "UNAUTHORIZED", message: "Autentikasi tidak valid." };
  if (!payload || typeof payload !== "object" || !payload.auth || typeof payload.auth !== "object") return invalid;

  var keyId = payload.auth.keyId;
  var supplied = payload.auth.token;
  if (typeof keyId !== "string" || typeof supplied !== "string") return invalid;

  var keys = { form: "GAS_AUTH_FORM_TOKEN", bot: "GAS_AUTH_BOT_TOKEN", admin: "GAS_AUTH_ADMIN_TOKEN" };
  if (!Object.prototype.hasOwnProperty.call(keys, keyId)) return invalid;

  var properties = PropertiesService.getScriptProperties();
  var expected = properties.getProperty(keys[keyId]);
  if (typeof expected !== "string" || expected.length < 32 || expected.length > 256 ||
      supplied.length < 32 || supplied.length > 256) return invalid;
  var keyIds = Object.keys(keys);
  for (var k = 0; k < keyIds.length; k++) {
    if (keyIds[k] !== keyId && properties.getProperty(keys[keyIds[k]]) === expected) return invalid;
  }

  var expectedHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, expected, Utilities.Charset.UTF_8);
  var suppliedHash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, supplied, Utilities.Charset.UTF_8);
  var difference = 0;
  for (var i = 0; i < expectedHash.length; i++) difference |= expectedHash[i] ^ suppliedHash[i];
  if (difference !== 0) return invalid;

  var action = typeof payload.action === "string" ? payload.action.trim().toUpperCase() : "";
  var reports = ["LOG_PENJUALAN", "LOG_PRE_FINISHING", "LOG_PREFINISHING", "LOG_FINISHING", "LOG_INTERNAL", "LOG_REJECT"];
  var adminActions = ["GET_TARGET_SPREADSHEET", "SET_TARGET_SPREADSHEET", "ADD_VENDOR", "DELETE_VENDOR", "ADD_PRODUCT", "DELETE_PRODUCT", "ROLLBACK_TRANSACTION", "RESET_INVENTORY_BALANCES", "SET_INVENTORY_INITIAL_BALANCES", "SET_VENDOR_MATRIX", "SETUP_TRANSACTION_FLOW", "REPAIR_DASHBOARD_FORMULAS"];
  var permitted = reports.indexOf(action) !== -1 ||
    (keyId === "form" && action === "READ_FORM_SHEET") ||
    ((keyId === "bot" || keyId === "admin") && action === "GET_DATA_DASHBOARD") ||
    (keyId === "admin" && adminActions.indexOf(action) !== -1);
  if (!permitted) return { status: "error", code: "FORBIDDEN", message: "Aksi tidak diizinkan." };
  return null;
}
