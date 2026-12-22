const API = "modernapi.php";
const APP_VERSION = "78";
// Debug: update/refresh timing. Toggle in browser console: window.DEBUG_UPDATES=false
window.DEBUG_UPDATES = true;
function dbgU(...a) { if (window.DEBUG_UPDATES) console.log("[UPD]", new Date().toISOString(), ...a); }
let brokerUrl = "ws://127.0.0.1:3077";
const BROKER_MISS_GRACE_MS = 6000;
const DEBUG_BROKER = false;
let VOUCHER_API_URL = "";
let PICKUP_URL = ""; // Pickup-App (Warenausgabe), Link im Menü; kommt aus config.json "pickup_url"
const VOUCHER_REDEEM_PATTERNS = ["Gutschein einlösen", "Gutschein einloesen"];
const VOUCHER_SELL_PATTERNS = ["Gutschein (Kauf)", "Gutschein(Kauf)", "Gutschein Kauf"];
const VOUCHER_VARIABLE_PATTERN = "XXX Gutschein";

const els = {
  loginScreen: document.getElementById("login-screen"),
  startScreen: document.getElementById("start-screen"),
  orderScreen: document.getElementById("order-screen"),
  paydeskScreen: document.getElementById("paydesk-screen"),

  loginUser: document.getElementById("login-user"),
  loginPass: document.getElementById("login-pass"),
  loginBtn: document.getElementById("login-btn"),
  loginClear: document.getElementById("login-clear"),
  loginHint: document.getElementById("login-hint"),

  statusUser: document.getElementById("status-user"),
  statusBroker: document.getElementById("status-broker"),
  statusDisplay: document.getElementById("status-display"),
  statusOnline: document.getElementById("status-online"),
  statusSync: document.getElementById("status-sync"),
  statusVersion: document.getElementById("status-version"),

  orderUser: document.getElementById("order-user"),
  orderBroker: document.getElementById("order-broker"),
  orderOnline: document.getElementById("order-online"),
  orderSync: document.getElementById("order-sync"),
  orderVersion: document.getElementById("order-version"),

  paydeskUser: document.getElementById("paydesk-user"),
  paydeskOnline: document.getElementById("paydesk-online"),
  paydeskSync: document.getElementById("paydesk-sync"),

  tablesGrid: document.getElementById("tables-grid"),
  orderTableLabel: document.getElementById("order-table-label"),
  categoryRow: document.getElementById("category-row"),
  productsGrid: document.getElementById("products-grid"),
  orderItems: document.getElementById("order-items"),
  orderCartSum: document.getElementById("order-cart-sum"),

  paydeskTables: document.getElementById("paydesk-tables"),
  paydeskLeft: document.getElementById("paydesk-left"),
  paydeskOpen: document.getElementById("paydesk-open"),
  paydeskReceipt: document.getElementById("paydesk-receipt"),
  paydeskTotal: document.getElementById("paydesk-total"),
  paydeskPayments: document.getElementById("paydesk-payments"),
  paydeskTableLabel: document.getElementById("paydesk-table-label"),
  paydeskTableName: document.getElementById("paydesk-table-name"),
  paydeskOpenTitle: document.getElementById("paydesk-open-title"),
  paydeskAddAll: document.getElementById("paydesk-add-all"),
  paydeskClear: document.getElementById("paydesk-clear-receipt"),
  paydeskHost: document.getElementById("paydesk-host"),

  productModal: document.getElementById("product-modal"),
  modalTitle: document.getElementById("modal-title"),
  modalQty: document.getElementById("modal-qty"),
  modalNote: document.getElementById("modal-note"),
  modalTogo: document.getElementById("modal-togo"),
  modalExtras: document.getElementById("modal-extras"),
  modalAdd: document.getElementById("modal-add"),
  modalClose: document.getElementById("modal-close"),

  priceModal: document.getElementById("price-modal"),
  priceTitle: document.getElementById("price-title"),
  priceValue: document.getElementById("price-value"),
  priceKeypad: document.getElementById("price-keypad"),
  priceCancel: document.getElementById("price-cancel"),
  priceConfirm: document.getElementById("price-confirm"),

  confirmModal: document.getElementById("confirm-modal"),
  confirmTitle: document.getElementById("confirm-title"),
  confirmBody: document.getElementById("confirm-body"),
  confirmActions: document.getElementById("confirm-actions"),

  menuModal: document.getElementById("menu-modal"),
  menuItems: document.getElementById("menu-items"),
  menuClose: document.getElementById("menu-close"),
  recordsModal: document.getElementById("records-modal"),
  recordsTitle: document.getElementById("records-title"),
  recordsBody: document.getElementById("records-body"),
  recordsClose: document.getElementById("records-close"),
  startMessageBody: document.getElementById("start-message-body"),
  keyboard: document.getElementById("keyboard"),

  // Voucher modals
  voucherModal: document.getElementById("voucher-modal"),
  voucherModalTitle: document.getElementById("voucher-modal-title"),
  voucherNumberInput: document.getElementById("voucher-number-input"),
  voucherInputSection: document.getElementById("voucher-input-section"),
  voucherResultSection: document.getElementById("voucher-result-section"),
  voucherResult: document.getElementById("voucher-result"),
  voucherActions: document.getElementById("voucher-actions"),
  voucherScanBtn: document.getElementById("voucher-scan-btn"),
  voucherScannerContainer: document.getElementById("voucher-scanner-container"),
  voucherQrReader: document.getElementById("voucher-qr-reader"),
  voucherScanStop: document.getElementById("voucher-scan-stop"),
  voucherSellModal: document.getElementById("voucher-sell-modal"),
  voucherSellInfo: document.getElementById("voucher-sell-info"),
  voucherSellResult: document.getElementById("voucher-sell-result"),
  voucherSellActions: document.getElementById("voucher-sell-actions")
};

const state = {
  users: [],
  user: null,
  config: null,
  menu: null,
  rooms: null,
  selectedTable: null,
  selectedType: null,
  typeStack: [],
  cartByTable: {},
  orderExisting: [],
  payments: [],
  paydeskItems: [],
  paydeskOpen: [],
  paydeskReceipt: [],
  paydeskTable: null,
  paydeskMode: "list",
  paydeskHost: false,
  paydeskPrint: false,
  maxTableLabelWidth: 0,
  notDelivered: [],
  keyboardMode: "num",
  lastSync: "-",
  cancelUnpaidCode: "",
  discounts: { d1: 0, d2: 0, d3: 0, n1: "Rabatt 1", n2: "Rabatt 2", n3: "Rabatt 3" },
  modalExtrasSelected: [],
  localConfig: { singleExtraImmediate: true },
  userPrefs: { preferimgmobile: 0 },
  tableLayout: null,
  brokerWs: null,
  brokerId: null,
  clientName: null,
  deviceId: null,
  displayUpdateTimer: null,
  displayActivity: false,
  displaySeq: 0,
  brokerLabel: "OK",
  brokerReconnectTimer: null,
  brokerRegisteredAsUnknown: false,
  brokerRegisteredAsPos: false,
  brokerRegistrationRetryTimer: null,
  displayConnected: false,
  clientPollMs: 120000,
  lastServerVersion: null,
  lastServerVersionAt: 0,
  lastBrokerUpdateAt: 0,
  // Two dirty flags for the broker-driven refresh model.
  // TABLES -> start screen tiles; MENU -> product catalog/prices.
  dirty: { tables: false, menu: false },
  // Guard against overlapping refresh_tables fetches on bursts.
  refreshingTables: false,
  priceEntry: null,
  orderSending: false,
  // Voucher state
  voucherProd: null,
  voucherMode: null,
  voucherExpectedCents: 0,
  voucherSellAmountCents: 0,
  voucherCheckedAmountCents: 0,
  voucherVariableProd: null,
  // ZVT Payment state
  zvtEnabled: false,
  terminals: [],
  selectedTerminal: null, // { id, name } or null (manual mode)
  paymentInProgress: null // { requestId, amountMinor, terminalId, state }

};

// Expose for on-device debugging (e.g., iPad Web Inspector)
globalThis.__osState = state; window.__osState = state;

function markDisplayActivity() {
  state.displayActivity = true;
  scheduleDisplayUpdate();
}

const RECORD_ACTIONS = [
  "Bestellung",
  "Rechnung",
  "Artikelstorno",
  "Rechnungsstorno",
  "Rechnungs- und Artikelstorno",
  "Tischwechsel Produktentfernung",
  "Tischwechsel Produktbuchung",
  "Lieferbon",
  "Storno Lieferbon",
  "Storno Lieferbon und Artikel"
];

function escapeHtml(value) {
  const str = value == null ? "" : String(value);
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function show(screen) {
  [els.loginScreen, els.startScreen, els.orderScreen, els.paydeskScreen].forEach(s => s.classList.add("hidden"));
  screen.classList.remove("hidden");
  if (screen !== els.startScreen && els.startMessageBody) {
    els.startMessageBody.textContent = "";
  }
  if (screen === els.startScreen && els.startMessageBody && els.startMessageBody.textContent.trim() === "") {
    els.startMessageBody.textContent = "Bereit.";
  }
  if (screen === els.startScreen) {
    sendDisplayIdle();
    // Focus-driven refresh: fetch if TABLES is dirty, otherwise render local.
    refreshStartScreen("focus");
  }
}

// Start-screen refresh policy:
//  - Always render immediately from local state (instant, consistent).
//  - If TABLES is dirty (a change happened), fetch fresh data then re-render
//    and clear the flag. Overlapping fetches are coalesced via a guard.
async function refreshStartScreen(reason) {
  // Instant local render so the screen is never blank/stuck.
  renderTables();
  if (!state.dirty.tables) {
    dbgU("startScreen render-from-local (not dirty), reason=", reason);
    return;
  }
  if (state.refreshingTables) {
    dbgU("startScreen fetch skipped (already refreshing), reason=", reason);
    return;
  }
  state.refreshingTables = true;
  try {
    dbgU("startScreen FETCH (dirty), reason=", reason);
    const ok = await refreshTables();   // fetches refresh_tables + renderTables
    if (ok) state.dirty.tables = false; // clear ONLY after a successful refresh
  } finally {
    state.refreshingTables = false;
  }
}

async function api(cmd, body) {
  const res = await fetch(`${API}?cmd=${cmd}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {})
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start !== -1 && end !== -1 && end > start) {
      try {
        data = JSON.parse(text.slice(start, end + 1));
      } catch (_) {}
    }
    if (!data) {
      console.error("API JSON parse failed:", cmd, text);
      throw e;
    }
  }
  // Detect expired session — redirect to login instead of showing cryptic error
  if (data && data.status === "ERROR" && data.code === "2" && cmd !== "login" && cmd !== "session") {
    console.warn("Session expired, redirecting to login screen");
    state.user = null;
    show(els.loginScreen);
    els.loginHint.textContent = "Sitzung abgelaufen – bitte erneut anmelden";
  }
  return data;
}

// --- Double-submit protection ---------------------------------------------
// Prevents an action button from being triggered again while its backend/network
// operation is still running. Some actions (order, pay, print, table change)
// cause backend errors if sent twice before the reply, so the button is made
// untouchable from the first touch until the operation completes.
// Uses the same visual style as disableOrderButtons()/enableOrderButtons().
function setButtonBusy(el, busy) {
  if (!el) return;
  el.disabled = !!busy;
  el.style.opacity = busy ? "0.5" : "1";
  el.style.cursor = busy ? "not-allowed" : "pointer";
  if (busy) {
    el.setAttribute("aria-busy", "true");
    el.dataset.busy = "1";
  } else {
    el.removeAttribute("aria-busy");
    delete el.dataset.busy;
  }
}

// Wraps an async handler so the triggering button is disabled for the whole
// duration of the operation and re-enabled afterwards (even if it throws).
// If the button is already busy, the new invocation is ignored.
function guardButton(el, asyncFn) {
  return async function (...args) {
    if (el && el.dataset && el.dataset.busy === "1") return;
    setButtonBusy(el, true);
    try {
      return await asyncFn.apply(this, args);
    } finally {
      setButtonBusy(el, false);
    }
  };
}

async function init() {
  bindMenuButtons();
  bindLogin();
  bindModals();
  await loadServerConfig();
  await loadUsers();
  await checkSession();
  initBroker();
  startPolling();
}

function initBroker() {
  if (!brokerUrl) return;
  if (state.brokerWs) {
    if (state.brokerWs.readyState === WebSocket.OPEN) return;
    // Close stale connections (e.g. stuck in CONNECTING on iPad Safari)
    if (state.brokerWs.readyState === WebSocket.CONNECTING) {
      try { state.brokerWs.close(); } catch (_) {}
    }
  }
  showStatusMessage(`Broker connect ${brokerUrl}`);
  try {
    const ws = new WebSocket(brokerUrl);
    state.brokerWs = ws;
    let openHandled = false;
    let openProbe = null;
    const handleOpen = () => {
      if (openHandled) return;
      if (!state.brokerWs || state.brokerWs !== ws) return;
      if (ws.readyState !== WebSocket.OPEN) return;
      openHandled = true;
      if (openProbe) {
        clearInterval(openProbe);
        openProbe = null;
      }
      state.brokerLabel = "OK";
      [els.statusBroker, els.orderBroker].filter(Boolean).forEach(el => el.textContent = state.brokerLabel);
      showStatusMessage(`Broker open ${brokerUrl}`);
      if (DEBUG_BROKER) console.log("[BROKER] Socket opened, registering as unknown");
      registerBrokerUnknown();
      // Only register as POS if already logged in; otherwise wait for login
      if (state.user) {
        if (DEBUG_BROKER) console.log("[BROKER] User already logged in, registering as POS");
        registerBrokerClient();
      }
      if (state.brokerReconnectTimer) {
        clearTimeout(state.brokerReconnectTimer);
        state.brokerReconnectTimer = null;
      }
    };
    ws.onopen = () => {
      handleOpen();
    };
    // iOS standalone/PWA mode can be flaky with event delivery; probe readyState.
    openProbe = setInterval(handleOpen, 500);
    setTimeout(() => {
      if (openProbe) {
        clearInterval(openProbe);
        openProbe = null;
      }
    }, 10000);
    ws.onclose = () => {
      [els.statusBroker, els.orderBroker].filter(Boolean).forEach(el => el.textContent = "OFF");
      showStatusMessage(`Broker close ${brokerUrl}`);
      if (DEBUG_BROKER) console.log("[BROKER] Socket closed");
      scheduleBrokerReconnect();
    };
    ws.onerror = () => {
      [els.statusBroker, els.orderBroker].filter(Boolean).forEach(el => el.textContent = "OFF");
      showStatusMessage(`Broker error ${brokerUrl}`);
      if (DEBUG_BROKER) console.log("[BROKER] Socket error");
      scheduleBrokerReconnect();
    };
    ws.onmessage = async (evt) => {
      let payload = null;
      try { payload = JSON.parse(evt.data); } catch (_) { return; }
      if (payload && payload.type) {
        const scopeLabel = payload.scope ? String(payload.scope).toUpperCase() : "";
        showStatusMessage(`Broker event: ${payload.type}${scopeLabel ? " / " + scopeLabel : ""}`);
      }
      if (payload && payload.type === "REGISTERED") {
        state.brokerId = payload.id || null;
        state.clientName = payload.clientName || null;
        // Display client name instead of broker ID
        const label = state.clientName ? `Client: ${state.clientName}` : (payload.id ? `broker${payload.id}` : "OK");
        state.brokerLabel = label;
        if (DEBUG_BROKER) console.log(`[BROKER] REGISTERED received: id=${state.brokerId}, clientName=${state.clientName}, label=${label}`);
        [els.statusBroker, els.orderBroker].filter(Boolean).forEach(el => el.textContent = state.brokerLabel);
        // Payment v2: hand this POS's legacy session to the broker again (it may have restarted) so it can book
        // card payments. Cheap no-op for a v1 broker.
        if (state.user) api("session_announce", { device_id: ensureDeviceId() }).catch(() => {});
        return;
      }
      if (payload && payload.type === "DISPLAY_CONNECTED") {
        state.displayConnected = true;
        if (DEBUG_BROKER) console.log(`[BROKER] Display connected: id=${payload.displayId}`);
        updateStatus();
        return;
      }
      if (payload && payload.type === "DISPLAY_DISCONNECTED") {
        state.displayConnected = false;
        if (DEBUG_BROKER) console.log(`[BROKER] Display disconnected: id=${payload.displayId}`);
        updateStatus();
        return;
      }
      if (payload && payload.type === "UPDATE_REQUIRED") {
        state.lastBrokerUpdateAt = Date.now();
        // Broker sends a block of affected areas (values: TABLES / MENU).
        // Fall back to legacy single "scope" for older brokers.
        let areas = Array.isArray(payload.areas) ? payload.areas : [];
        if (areas.length === 0 && payload.scope) areas = [payload.scope];
        areas = areas.map(a => String(a).toUpperCase());
        const startVisible = els.startScreen && !els.startScreen.classList.contains("hidden");
        dbgU("UPDATE_REQUIRED recv areas=", areas.join(","), "event=", payload.event,
             "pushTs=", payload.ts, "latencyMs=", payload.ts ? (Date.now() - payload.ts) : "n/a",
             "startScreenVisible=", startVisible);
        // 1) Mark dirty flags for every affected area (loop, no if/else).
        for (const area of areas) {
          if (area.includes("MENU") || area.includes("PRICE")) {
            state.dirty.menu = true;
          } else { // TABLES (and anything else) affects the table view
            state.dirty.tables = true;
          }
        }
        // 2) Process now for whatever the current screen needs.
        //    MENU is consumed lazily on order-screen entry (not here).
        //    TABLES: if the start screen is in focus, refresh it live.
        if (state.dirty.tables && startVisible) {
          await refreshStartScreen("broker push");
        }
        // If an order screen is in focus, keep its submitted items fresh.
        await refreshOrderIfVisible();
        dbgU("UPDATE_REQUIRED handled; dirty=", JSON.stringify(state.dirty));
      }
      // --- ZVT Payment messages ---
      if (payload && payload.type === "TERMINAL_LIST") {
        if ((payload.terminals || []).some(t => t && t.v2)) {
          // payment engine v2 on the broker
          state.payV2 = true;
          v2ApplyTerminals(payload.terminals);
        } else {
          state.terminals = payload.terminals || [];
          // Restore saved terminal selection now that we have the list
          restoreTerminalSelection();
          renderTerminalSelector();
        }
      }
      // --- Payment engine v2 messages (PAY_*, TERMINALS, UNRESOLVED, Storno) ---
      if (payload && payload.type && handlePayV2Message(payload)) return;
      if (payload && payload.type === "PAYMENT_STATUS") {
        handlePaymentStatus(payload);
      }
      if (payload && payload.type === "PAYMENT_RESULT") {
        handlePaymentResult(payload);
      }
      if (payload && payload.type === "RECEIPT_PRINTED") {
        handleReceiptPrinted(payload);
      }
      if (payload && payload.type === "DISCOVERY_COMPLETE") {
        state.terminals = payload.terminals || state.terminals;
        renderTerminalSelector();
        showTerminalScanResult(payload.terminals);
      }
      // --- Kartenbelege (card receipts) ---
      if (payload && payload.type === "CARD_RECEIPT_LIST") {
        renderCardReceipts(payload.receipts);
      }
      // --- Kartenterminals Tagesabschluss (EOD) ---
      if (payload && payload.type === "EOD_PROGRESS") {
        handleEodProgress(payload);
      }
      if (payload && payload.type === "EOD_RESULT") {
        handleEodResult(payload);
      }
      if (payload && payload.type === "EOD_ALL_DONE") {
        handleEodAllDone(payload);
      }
      if (payload && payload.type === "CARD_RECEIPT_PRINTED") {
        if (!payload.success) showStatusMessage("Druck fehlgeschlagen: " + (payload.error || ""));
      }
      if (payload && payload.type === "PRINT_ALL_MERCHANT_DONE") {
        if (!els.confirmModal.classList.contains("hidden")) {
          if (!payload.success) {
            // Print error — do NOT archive. Show error, keep everything.
            els.confirmTitle.textContent = "Kartenbelege";
            els.confirmBody.innerHTML = `<p>Druck fehlgeschlagen: ${escapeHtml(payload.error || "")}</p>`;
            els.confirmActions.innerHTML = `<button class="primary" id="cr-ok">OK</button>`;
            document.getElementById("cr-ok").onclick = () => openCardReceiptsModal();
          } else if (payload.count === 0) {
            els.confirmTitle.textContent = "Kartenbelege";
            els.confirmBody.innerHTML = `<p>Keine Händlerbelege zu drucken.</p>`;
            els.confirmActions.innerHTML = `<button class="primary" id="cr-ok">OK</button>`;
            document.getElementById("cr-ok").onclick = () => els.confirmModal.classList.add("hidden");
          } else {
            // Printed OK — double-check with the user before archiving.
            els.confirmTitle.textContent = "Belege gedruckt?";
            els.confirmBody.innerHTML = `<p>${payload.count} Händlerbeleg(e) wurden gedruckt.<br>Sind alle korrekt ausgedruckt?</p>`;
            els.confirmActions.innerHTML = `
              <button class="ghost" id="cr-noarch">Nein</button>
              <button class="primary" id="cr-arch">Ja, archivieren</button>
            `;
            document.getElementById("cr-noarch").onclick = () => openCardReceiptsModal();
            document.getElementById("cr-arch").onclick = () => {
              state.brokerWs.send(JSON.stringify({ type: "ARCHIVE_MERCHANT_RECEIPTS" }));
              els.confirmBody.innerHTML = `<p>Wird archiviert…</p>`;
              els.confirmActions.innerHTML = "";
            };
          }
        }
      }
      if (payload && payload.type === "MERCHANT_RECEIPTS_ARCHIVED") {
        if (!els.confirmModal.classList.contains("hidden")) {
          els.confirmTitle.textContent = "Kartenbelege";
          els.confirmBody.innerHTML = `<p>${payload.archived || 0} Händlerbeleg(e) archiviert.<br>${payload.deletedCustomer || 0} Kundenbeleg(e) gelöscht.</p>`;
          els.confirmActions.innerHTML = `<button class="primary" id="cr-ok">OK</button>`;
          document.getElementById("cr-ok").onclick = () => els.confirmModal.classList.add("hidden");
        }
      }
      if (payload && payload.type === "MERCHANT_RECEIPT_DELETED") {
        // Refresh the list after a delete
        if (payload.success && state.brokerWs && state.brokerWs.readyState === WebSocket.OPEN) {
          state.brokerWs.send(JSON.stringify({ type: "LIST_CARD_RECEIPTS" }));
        }
      }
    };
  } catch (_) {
    // If the WebSocket constructor throws (invalid URL, mixed content, etc),
    // show OFF and keep retrying so the user sees the problem.
    [els.statusBroker, els.orderBroker].filter(Boolean).forEach(el => el.textContent = "OFF");
    scheduleBrokerReconnect();
  }
}

function scheduleBrokerReconnect() {
  if (state.brokerReconnectTimer) return;
  // Reset registration state when reconnecting
  state.brokerRegisteredAsUnknown = false;
  state.brokerRegisteredAsPos = false;
  if (state.brokerRegistrationRetryTimer) {
    clearTimeout(state.brokerRegistrationRetryTimer);
    state.brokerRegistrationRetryTimer = null;
  }
  state.brokerReconnectTimer = setTimeout(() => {
    state.brokerReconnectTimer = null;
    if (DEBUG_BROKER) console.log("[BROKER] Reconnecting...");
    initBroker();
  }, 3000);
}

function showStatusMessage(text) {
  if (!els.startMessageBody) return;
  const ts = new Date().toLocaleTimeString();
  els.startMessageBody.textContent = `${text} @ ${ts}`;
}

function ensureDeviceId() {
  if (state.deviceId) return state.deviceId;
  try {
    const existing = localStorage.getItem("modern_device_id");
    if (existing) {
      state.deviceId = existing;
      return state.deviceId;
    }
    const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
    state.deviceId = `POS-${rnd}`;
    localStorage.setItem("modern_device_id", state.deviceId);
    return state.deviceId;
  } catch (_) {
    // localStorage might be blocked; still generate a session-scoped id.
    const rnd = Math.random().toString(36).slice(2, 6).toUpperCase();
    state.deviceId = `POS-${rnd}`;
    return state.deviceId;
  }
}

function ensureClientName() {
  // The broker clientName is the user-chosen "POS-Name" (Lokale Konfiguration)
  // if set; otherwise it falls back to the stable random device id (POS-xxxx).
  // This is what the customer display remembers and reconnects to.
  ensureDeviceId();
  const configured = (state.localConfig && typeof state.localConfig.posName === "string")
    ? state.localConfig.posName.trim()
    : "";
  return configured || state.deviceId;
}

function registerBrokerUnknown() {
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) {
    if (DEBUG_BROKER) console.log("[BROKER] registerBrokerUnknown: socket not ready, will retry");
    return;
  }
  if (state.brokerRegisteredAsUnknown) {
    if (DEBUG_BROKER) console.log("[BROKER] registerBrokerUnknown: already registered");
    return;
  }
  // Register as unknown so we always get a broker id back (label becomes broker<N>).
  // Later, after login/bootstrap, registerBrokerClient() upgrades the role to "pos".
  const payload = {
    type: "REGISTER",
    role: "unknown",
    deviceId: ensureDeviceId()
  };
  try {
    if (DEBUG_BROKER) console.log("[BROKER] Sending REGISTER unknown:", payload);
    state.brokerWs.send(JSON.stringify(payload));
    state.brokerRegisteredAsUnknown = true;
  } catch (e) {
    if (DEBUG_BROKER) console.log("[BROKER] registerBrokerUnknown send failed:", e.message);
  }
}

function registerBrokerClient() {
  if (!state.user) {
    if (DEBUG_BROKER) console.log("[BROKER] registerBrokerClient: no user logged in yet");
    return;
  }
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) {
    // Socket not ready — schedule a retry so registration isn't silently lost
    if (DEBUG_BROKER) console.log("[BROKER] registerBrokerClient: socket not ready, scheduling retry");
    if (state.brokerRegistrationRetryTimer) clearTimeout(state.brokerRegistrationRetryTimer);
    state.brokerRegistrationRetryTimer = setTimeout(() => registerBrokerClient(), 1000);
    return;
  }
  if (state.brokerRegisteredAsPos) {
    if (DEBUG_BROKER) console.log("[BROKER] registerBrokerClient: already registered as POS");
    return;
  }
  ensureDeviceId();
  const clientName = ensureClientName();
  const payload = {
    type: "REGISTER",
    role: "pos",
    clientName: clientName,
    deviceId: state.deviceId,
    userId: state.user?.id || "",
    userName: state.user?.name || ""
  };
  try {
    if (DEBUG_BROKER) console.log("[BROKER] Sending REGISTER pos:", payload);
    state.brokerWs.send(JSON.stringify(payload));
    state.brokerRegisteredAsPos = true;
    // Request terminal list if ZVT enabled
    if (state.zvtEnabled) {
      state.brokerWs.send(JSON.stringify({ type: "REQUEST_TERMINALS" }));
    }
  } catch (e) {
    // Send failed — retry
    if (DEBUG_BROKER) console.log("[BROKER] registerBrokerClient send failed:", e.message);
    if (state.brokerRegistrationRetryTimer) clearTimeout(state.brokerRegistrationRetryTimer);
    state.brokerRegistrationRetryTimer = setTimeout(() => registerBrokerClient(), 1000);
  }
}

function bindMenuButtons() {
  document.querySelectorAll(".menu-btn").forEach(btn => {
    btn.addEventListener("click", guardButton(btn, async () => {
      const action = btn.dataset.action;
      await handleMenuAction(action, btn);
    }));
  });
}

function bindLogin() {
  els.loginBtn.addEventListener("click", guardButton(els.loginBtn, doLogin));
  els.loginClear.addEventListener("click", () => {
    els.loginPass.value = "";
  });
  buildKeyboard();
}

function bindModals() {
  if (els.modalClose) {
    els.modalClose.addEventListener("click", () => els.productModal.classList.add("hidden"));
  }
  els.modalAdd.addEventListener("click", addProductToCart);
  if (els.priceCancel) {
    els.priceCancel.addEventListener("click", () => {
      els.priceModal.classList.add("hidden");
      state.priceEntry = null;
    });
  }
  if (els.priceConfirm) {
    els.priceConfirm.addEventListener("click", () => {
      if (!state.priceEntry || !state.priceEntry.prod) return;
      // Voucher sell/variable mode — handled by their own onclick override
      if (state.priceEntry.mode === "voucher-sell-amount" || state.priceEntry.mode === "zvt-amount" || state.priceEntry.mode === "voucher-variable") return;
      if (!state.priceEntry.raw) {
        alert("Bitte Preis eingeben.");
        return;
      }
      const value = parsePriceEntry(state.priceEntry);
      const price = value.toFixed(2);
      const togo = state.selectedTable?.id === 0 ? 1 : 0;
      addToCartCustom(state.priceEntry.prod, [], "", 1, togo, price, true);
      els.priceModal.classList.add("hidden");
      state.priceEntry = null;
    });
  }
  if (els.priceKeypad) {
    window.priceKeyPress = handlePriceKey;
  }
  els.menuClose.addEventListener("click", () => els.menuModal.classList.add("hidden"));
  if (els.recordsClose) {
    els.recordsClose.addEventListener("click", () => els.recordsModal.classList.add("hidden"));
  }
  [els.productModal, els.confirmModal, els.menuModal, els.recordsModal, els.priceModal, els.voucherModal, els.voucherSellModal].filter(Boolean).forEach(modal => {
    modal.addEventListener("click", (e) => {
      if (e.target === modal) {
        modal.classList.add("hidden");
        if (modal === els.priceModal) state.priceEntry = null;
        // payment v2: a tap outside a RUNNING payment = "Abbrechen" (owner decision 2026-12-22); otherwise it hides the dialog
        if (modal === els.confirmModal && els.confirmBody.querySelector(".v2pay")) v2Backdrop();
        if (modal === els.confirmModal && els.confirmBody.querySelector(".v2rev") && v2.reversal) v2.reversal.hidden = true;
        if (modal === els.confirmModal && els.confirmBody.querySelector(".v2-list")) v2.listOpen = false;
      }
    });
  });
}

async function loadServerConfig() {
  // Load local config.json first (for ZVT and voucher settings)
  try {
    const cfgResp = await fetch("./config.json");
    if (cfgResp.ok) {
      const cfg = await cfgResp.json();
      if (cfg.voucher_enabled && cfg.voucher_api_url) VOUCHER_API_URL = cfg.voucher_api_url;
      if (cfg.pickup_url) PICKUP_URL = cfg.pickup_url;
      if (cfg.zvt_enabled) state.zvtEnabled = true;
    }
  } catch (_) {}

  // Load server config (broker URL etc)
  try {
    const data = await api("config", {});
    if (data.status === "OK" && data.broker_ws) {
      brokerUrl = data.broker_ws;
      if (brokerUrl && (brokerUrl.includes("127.0.0.1") || brokerUrl.includes("localhost"))) {
        try {
          const host = window.location.hostname;
          brokerUrl = brokerUrl.replace("127.0.0.1", host).replace("localhost", host);
        } catch (_) {}
      }
      // On HTTPS, use WSS via Apache proxy instead of direct ws:// connection
      if (window.location.protocol === "https:") {
        brokerUrl = `wss://${window.location.host}/broker-ws`;
      }
      if (Number.isFinite(Number(data.client_poll_interval_ms))) {
        state.clientPollMs = Math.max(10000, Number(data.client_poll_interval_ms));
      }
    }
  } catch (_) {}
}

async function loadUsers() {
  const data = await api("users", {});
  if (data.users) {
    state.users = data.users;
    renderLoginUsers();
  }
}

function renderLoginUsers() {
  if (!els.loginUser || els.loginUser.tagName !== "SELECT") return;
  const select = els.loginUser;
  select.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Benutzer wählen";
  placeholder.disabled = true;
  placeholder.selected = true;
  select.appendChild(placeholder);
  const list = (state.users || []).map((u) => {
    const id = u.id ?? u.userid ?? u.user_id ?? u.uid ?? u[0];
    const username = u.username ?? u.user ?? u.login ?? u.loginname ?? u.useridname;
    const name = username || u.name || u.fullname || u[1];
    return { id, name };
  }).filter(u => u.id !== undefined && u.id !== null && u.name);
  list.sort((a, b) => String(a.name).localeCompare(String(b.name), "de"));
  list.forEach(u => {
    const opt = document.createElement("option");
    opt.value = String(u.id);
    opt.textContent = u.name;
    select.appendChild(opt);
  });
}

async function checkSession() {
  const data = await api("session", {});
  if (data.loggedIn) {
    state.user = data.user;
    await bootstrap();
  } else {
    show(els.loginScreen);
  }
}

async function doLogin() {
  const userid = els.loginUser.value;
  const password = els.loginPass.value;
  if (!userid || !password) {
    els.loginHint.textContent = "Bitte Benutzer-ID und Passwort";
    return;
  }
  const res = await api("login", { userid, password, modus: 0, time: Math.floor(Date.now() / 1000), device_id: ensureDeviceId() });
  if (res.status === "YES") {
    // a newer app version on the server: reload once (the session stays logged in), so logout/login is enough to update
    if (await reloadIfNewVersion()) return;
    els.loginHint.textContent = "";
    resetClientState();
    await bootstrap();
    registerBrokerClient();
  } else {
    els.loginHint.textContent = "Login fehlgeschlagen";
  }
}

/**
 * Compare the running APP_VERSION with the app.js on the server (fetched past every cache). If the server has another
 * version, reload the page once and return true. Guarded per version in sessionStorage, so a reload that still delivers
 * the old file can never loop. Any error -> false (login continues normally).
 */
async function reloadIfNewVersion() {
  try {
    const res = await fetch("./app.js?nocache=" + Date.now(), { cache: "no-store" });
    if (!res.ok) return false;
    const m = (await res.text()).match(/const APP_VERSION = "([^"]+)"/);
    const server = m ? m[1] : null;
    if (!server || server === APP_VERSION) return false;
    const key = "reloaded_for_version";
    if (sessionStorage.getItem(key) === server) return false;
    sessionStorage.setItem(key, server);
    console.log(`[UPDATE] running ${APP_VERSION}, server has ${server}: reloading`);
    location.reload();
    return true;
  } catch (_) {
    return false;
  }
}

async function bootstrap() {
  const data = await api("bootstrap", {});
  if (data.status !== "OK") return;
  state.user = data.user;
  state.config = normalizeConfig(data.config);
  state.userPrefs = data.userprefs || { preferimgmobile: 0 };
  state.menu = data.menu;
  state.rooms = data.rooms;
  state.localConfig = loadLocalConfig();
  state.tableLayout = await loadTableLayout() || state.localConfig?.tableLayout || null;
  state.typeStack = [];
  state.selectedType = topLevelTypes()[0]?.id || null;
  state.cancelUnpaidCode = state.config?.cancelunpaidcode || "";
  const parsePct = (v) => {
    if (v === null || v === undefined) return 0;
    return parseFloat(String(v).replace(",", ".")) || 0;
  };
  state.discounts = {
    d1: parsePct(state.config?.discount1),
    d2: parsePct(state.config?.discount2),
    d3: parsePct(state.config?.discount3),
    n1: state.config?.discountname1 || "Rabatt 1",
    n2: state.config?.discountname2 || "Rabatt 2",
    n3: state.config?.discountname3 || "Rabatt 3"
  };
  updateStatus();
  renderTables();
  renderCategories();
  show(els.startScreen);
  // Ensure broker registration as POS after bootstrap
  if (DEBUG_BROKER) console.log("[BROKER] bootstrap complete, registering as POS");
  registerBrokerClient();
}

async function refreshMenuPrices() {
  const data = await api("refresh_menu", {});
  if (data.status !== "OK") return;
  state.menu = data.menu;
  renderCategories();
  renderProducts();
}

function updateStatus() {
  const name = state.user?.name || "-";
  [els.statusUser, els.orderUser, els.paydeskUser].filter(Boolean).forEach(el => el.textContent = name);
  [els.statusBroker, els.orderBroker].filter(Boolean).forEach(el => el.textContent = state.brokerLabel || "OK");
  [els.statusDisplay].filter(Boolean).forEach(el => el.textContent = state.displayConnected ? "OK" : "-");
  [els.statusOnline, els.orderOnline, els.paydeskOnline].filter(Boolean).forEach(el => el.textContent = "OK");
  [els.statusSync, els.orderSync, els.paydeskSync].filter(Boolean).forEach(el => el.textContent = state.lastSync);
  [els.statusVersion, els.orderVersion].filter(Boolean).forEach(el => el.textContent = APP_VERSION);
}

async function logClientError(message) {
  try {
    await api("log_client", { level: "ERROR", msg: message });
  } catch (_) {}
}

function showWarnPopup(message) {
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Hinweis";
  els.confirmBody.innerHTML = message;
  els.confirmActions.innerHTML = `<button class="primary" id="warn-ok">OK</button>`;
  els.confirmModal.classList.remove("hidden");
  els.confirmActions.querySelector("#warn-ok").onclick = () => {
    els.confirmModal.classList.add("hidden");
  };
}

function normalizeConfig(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed;
    } catch (_) {}
  }
  return {};
}

function topLevelTypes() {
  if (!state.menu?.types) return [];
  return state.menu.types.filter(t => Number(t.ref) === 0);
}

function childTypes(parentId) {
  if (!state.menu?.types) return [];
  return state.menu.types.filter(t => Number(t.ref) === Number(parentId));
}

function renderCategories() {
  const stack = state.typeStack || [];
  const btns = [];

  if (stack.length === 0) {
    const tops = topLevelTypes();
    btns.push(...tops.map(t => `<button class="category-btn down" data-cat="${t.id}">${t.name}</button>`));
  } else {
    const topId = stack[0];
    const currentId = stack[stack.length - 1];
    const top = state.menu?.types?.find(t => Number(t.id) === Number(topId));
    const current = state.menu?.types?.find(t => Number(t.id) === Number(currentId));

    btns.push(`<button class="category-btn up" data-cat="start">Kategorien</button>`);
    if (top) {
      btns.push(`<button class="category-btn up" data-cat="${top.id}">${top.name}</button>`);
    }
    if (current && (!top || Number(top.id) !== Number(current.id))) {
      btns.push(`<button class="category-btn current" data-cat="current">${current.name}</button>`);
    }

    const children = childTypes(currentId);
    btns.push(...children.map(t => `<button class="category-btn down" data-cat="${t.id}">${t.name}</button>`));
  }

  els.categoryRow.innerHTML = btns.join("");
  els.categoryRow.querySelectorAll(".category-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.cat;
      if (id === "start") {
        state.typeStack = [];
        state.selectedType = topLevelTypes()[0]?.id || null;
      } else if (id === "current") {
        return;
      } else {
        const numId = Number(id);
        if (stack.length === 0) {
          state.typeStack = [numId];
          state.selectedType = numId;
        } else if (Number(stack[0]) === numId) {
          state.typeStack = [numId];
          state.selectedType = numId;
        } else {
          state.typeStack = [...stack, numId];
          state.selectedType = numId;
        }
      }
      renderCategories();
      renderProducts();
    });
  });
  renderProducts();
}

function renderProducts() {
  if (!state.menu?.prods) return;
  const prods = state.menu.prods.filter(p => Number(p.ref) === Number(state.selectedType));
  const showImages = Number(state.userPrefs?.preferimgmobile || state.config?.preferimgmobile || 0) === 1;
  els.productsGrid.innerHTML = prods.map(p => `
    <div class="product-card" data-id="${p.id}">
      ${showImages && Number(p.prodimageid || 0) > 0 ? `<img class="product-img" src="../php/contenthandler.php?module=products&command=getprodimage&prodid=${p.id}&size=l" alt="">` : ""}
      <div><b>${p.longname || p.name}</b></div>
      <div>${p.price}</div>
    </div>
  `).join("");
  els.productsGrid.querySelectorAll(".product-card").forEach(el => {
    const id = Number(el.dataset.id);
    const prod = state.menu.prods.find(p => Number(p.id) === id);
    el.addEventListener("click", () => {
      if (!prod) {
        alert("Produkt nicht gefunden");
        return;
      }
      markDisplayActivity();

      // Voucher product detection
      const prodName = prod.longname || prod.shortname || prod.name || "";
      if (VOUCHER_API_URL) {
        if (isVoucherRedeem(prodName)) {
          openVoucherRedeemModal(prod);
          return;
        }
        if (isVoucherSell(prodName)) {
          openVoucherSellModal(prod);
          return;
        }
        if (isVoucherVariable(prodName)) {
          openPriceModalVoucher(prod);
          return;
        }
      }

      if (shouldEnterPrice(prod)) {
        openPriceModal(prod);
      } else if (!prod.extras || prod.extras.length === 0) {
        quickAddProduct(prod);
      } else {
        openProductModal(prod);
      }
    });
  });
}

function shouldEnterPrice(prod) {
  const unit = Number(prod.unit || 0);
  if (!Number.isFinite(unit) || unit === 0) return false;
  if (unit === 8 || unit === 9) return false;
  return true;
}

function renderTables() {
  if (!state.rooms?.roomstables) return;
  const cards = [];
  const layout = state.tableLayout;
  state.rooms.roomstables.forEach(room => {
    const roomLayout = (layout && layout.rooms && (layout.rooms[String(room.id)] || layout.rooms["default"])) || null;
    if (roomLayout && roomLayout.tables) {
      const cols = Number(roomLayout.cols || 4);
      cards.push(`<div class="room-title">${room.name}</div>`);
      cards.push(`<div class="tables-room-grid" style="grid-template-columns: repeat(${cols}, 1fr);">`);
      const extraTables = [];
      room.tables.forEach(t => {
        const code = getTableCode(t, roomLayout.tables);
        const pos = roomLayout.tables[String(t.id)] || roomLayout.tables[code] || {};
        const sum = t.pricesum || "0.00";
        const row = Number(pos.row || 0);
        const col = Number(pos.col || 0);
        const style = row > 0 && col > 0 ? `style="grid-row:${row};grid-column:${col};"` : "";
        const unpaid = Number(t.unpaidprodcount || 0) > 0 ? "unpaid" : "";
        const card = `
          <div class="table-card ${unpaid}" data-id="${t.id}" data-name="${t.name}" ${style}>
            <div class="name">${t.name}</div>
            <div class="meta">${sum}</div>
          </div>
        `;
        if (row > 0 && col > 0) {
          cards.push(card);
        } else {
          extraTables.push(card);
        }
      });
      cards.push(`</div>`);
      if (extraTables.length > 0) {
        cards.push(`<div class="tables-room-list">`);
        cards.push(extraTables.join(""));
        cards.push(`</div>`);
      }
    } else {
      cards.push(`<div class="room-title">${room.name}</div>`);
      cards.push(`<div class="tables-room-list">`);
      room.tables.forEach(t => {
        const sum = t.pricesum || "0.00";
        const unpaid = Number(t.unpaidprodcount || 0) > 0 ? "unpaid" : "";
        cards.push(`
          <div class="table-card ${unpaid}" data-id="${t.id}" data-name="${t.name}">
            <div class="name">${t.name}</div>
            <div class="meta">${sum}</div>
          </div>
        `);
      });
      cards.push(`</div>`);
      cards.push(`<div class="room-sep"></div>`);
    }
  });
  els.tablesGrid.innerHTML = cards.join("");
  const metas = Array.from(els.tablesGrid.querySelectorAll(".table-card .meta")).map(el => el.textContent.trim());
  els.tablesGrid.querySelectorAll(".table-card").forEach(el => {
    el.addEventListener("click", () => openOrderForTable({ id: Number(el.dataset.id), name: el.dataset.name }));
  });
  updateTableLabelWidth();
}

async function openOrderForTable(table) {
  state.selectedTable = table;
  els.orderTableLabel.textContent = table.name;
  if (state.maxTableLabelWidth > 0) {
    els.orderTableLabel.style.display = "inline-block";
    els.orderTableLabel.style.minWidth = `${state.maxTableLabelWidth}px`;
  }
  // Lazy MENU refresh: the menu/prices are only used here on the order screen,
  // so consume the dirty.menu flag on entry (full refresh_menu, then clear).
  if (state.dirty.menu) {
    dbgU("openOrderForTable: dirty.menu -> refreshMenuPrices");
    try { await refreshMenuPrices(); state.dirty.menu = false; } catch (_) {}
  }
  state.typeStack = [];
  state.selectedType = topLevelTypes()[0]?.id || null;
  loadCart(table.id);
  await fetchExistingOrders();
  await fetchNotDelivered();
  renderOrderItems();
  renderCategories();
  // Reset order sending flag and re-enable buttons when entering order screen
  state.orderSending = false;
  enableOrderButtons();
  // Table change is not available for ToGo (id 0) in either direction - see
  // TODO_TOGO_TABLECHANGE.md. Disable the "Tisch wechseln" button for ToGo.
  const isTogo = table.id === 0;
  document.querySelectorAll('[data-action="changetable"]').forEach(btn => {
    btn.disabled = isTogo;
    btn.style.opacity = isTogo ? "0.5" : "1";
    btn.style.cursor = isTogo ? "not-allowed" : "pointer";
  });
  show(els.orderScreen);
}

function loadCart(tableId) {
  const raw = localStorage.getItem(`cart_${tableId}`);
  state.cartByTable[tableId] = raw ? JSON.parse(raw) : [];
}

function saveCart(tableId) {
  localStorage.setItem(`cart_${tableId}`, JSON.stringify(state.cartByTable[tableId] || []));
}

async function fetchExistingOrders() {
  if (!state.selectedTable) return;
  const data = await api("paydesk_items", { tableid: state.selectedTable.id });
  if (data.status === "OK") {
    state.orderExisting = data.msg || [];
  } else {
    state.orderExisting = [];
  }
}

async function fetchNotDelivered() {
  if (!state.selectedTable) return;
  const data = await api("table_notdelivered", { tableid: state.selectedTable.id });
  if (Array.isArray(data)) {
    state.notDelivered = data;
  } else if (data.status === "OK" && Array.isArray(data.msg)) {
    state.notDelivered = data.msg;
  } else {
    state.notDelivered = [];
  }
}

function renderOrderItems() {
  const cart = state.cartByTable[state.selectedTable.id] || [];
  const existing = state.orderExisting || [];
  const parts = [];
  if (els.orderCartSum) {
    const sum = cart.reduce((s, it) => {
      const base = Number(it.price || 0);
      const changed = Number(it.changedPrice || 0);
      const hasChangedPrice = it.changedPrice !== undefined && it.changedPrice !== null && it.changedPrice !== "NO";
      const extrasList = normalizeExtras(it);
      const extrasSum = extrasList.reduce((acc, e) => acc + (Number(e.price || 0) * Number(e.amount || 1)), 0);
      const price = (hasChangedPrice && Math.abs(changed - base) > 0.0001) ? changed : base;
      const qty = Number(it.unitamount || 1);
      return s + ((Number(price || 0) + extrasSum) * qty);
    }, 0);
    els.orderCartSum.textContent = `Summe: ${sum.toFixed(2)} €`;
  }
  const cartGroups = groupCartItems(cart);
  cartGroups.forEach(g => {
  const extraLabels = [];
    normalizeExtras(g.item).forEach(e => extraLabels.push(`+ ${e.name}`));
    if (g.item.togo) extraLabels.push("+ ToGo");
    const base = Number(g.item.price || 0);
    const changed = Number(g.item.changedPrice || 0);
    const hasChangedPrice = g.item.changedPrice !== undefined && g.item.changedPrice !== null && g.item.changedPrice !== "NO";
    const suppressDiscount = g.item.priceEntry || Number(g.item.unit || 0) !== 0;
    if (g.item.discountPct && Number(g.item.discountPct) > 0 && !suppressDiscount) {
      const pct = Number(g.item.discountPct);
      const label = g.item.discountName ? `${g.item.discountName} ${Number.isInteger(pct) ? pct : pct.toFixed(1)}%` : `Rabatt ${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
      extraLabels.push(`+ ${label}`);
    } else if (!suppressDiscount && hasChangedPrice && base > 0 && Math.abs(changed - base) > 0.0001) {
      const pct = Math.max(0, Math.round(((base - changed) / base) * 1000) / 10);
      extraLabels.push(`+ Rabatt ${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`);
    }
    const extras = extraLabels.map(t => `<div class="order-extra">${t}</div>`).join("");
    const key = encodeURIComponent(cartKey(g.item));
    parts.push(`
      <div class="order-item new" data-cart="${g.item._id}">
        <div class="order-title"><b>${g.item.name}</b></div>
        ${extras}
        <div class="order-qty" data-key="${key}">
          <button type="button" class="mini" data-act="dec">-</button>
          <span class="order-count">${g.count}</span>
          <button type="button" class="mini" data-act="inc">+</button>
        </div>
      </div>
    `);
  });
  if (cartGroups.length > 0 && existing.length > 0) {
    parts.push(`<div class="order-separator"></div>`);
  }
  const existingGroups = groupExistingItems(existing);
  existingGroups.forEach(g => {
    const extraLabels = [];
    normalizeExtras(g.item).forEach(e => extraLabels.push(`+ ${e.name}`));
    if (isTogo(g.item)) extraLabels.push("+ ToGo");
    const extras = extraLabels.map(t => `<div class="order-extra">${t}</div>`).join("");
    parts.push(`<div class="order-item existing" data-queue="${g.item.id}"><b>${g.item.longname}</b> x${g.count}${extras}</div>`);
  });
  els.orderItems.innerHTML = parts.join("");
  els.orderItems.querySelectorAll(".order-qty button").forEach(btn => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const wrap = btn.closest(".order-qty");
      const key = decodeURIComponent(wrap.dataset.key || "");
      if (!key) return;
      const delta = btn.dataset.act === "inc" ? 1 : -1;
      adjustCartGroup(key, delta);
    });
  });
  els.orderItems.querySelectorAll(".order-item.new").forEach(el => {
    el.addEventListener("click", () => {
      const id = Number(el.dataset.cart);
      editCartItem(id);
    });
  });
  els.orderItems.querySelectorAll(".order-item.existing").forEach(el => {
    el.addEventListener("click", () => {
      const id = Number(el.dataset.queue);
      const item = (state.orderExisting || []).find(p => Number(p.id) === id);
      if (item) showExistingItemActions(item);
    });
  });
  scheduleDisplayUpdate();
}

function getMenuBasePrice(prodid) {
  const prod = (state.menu?.prods || []).find(p => Number(p.id) === Number(prodid));
  if (!prod) return 0;
  return Number(String(prod.price || "0").replace(",", ".")) || 0;
}

function matchDiscountName(pct) {
  const candidates = [
    { pct: Number(state.discounts.d1 || 0), name: state.discounts.n1 || "Rabatt 1" },
    { pct: Number(state.discounts.d2 || 0), name: state.discounts.n2 || "Rabatt 2" },
    { pct: Number(state.discounts.d3 || 0), name: state.discounts.n3 || "Rabatt 3" }
  ].filter(c => c.pct > 0);
  let best = null;
  candidates.forEach(c => {
    const diff = Math.abs(c.pct - pct);
    if (diff <= 0.5 && (!best || diff < best.diff)) best = { ...c, diff };
  });
  return best ? best.name : "Rabatt";
}

function adjustCartGroup(key, delta) {
  if (!state.selectedTable) return;
  const cart = state.cartByTable[state.selectedTable.id] || [];
  
  if (delta > 0) {
    // Plus button: find first matching item and create a copy with qty=1
    const idx = cart.findIndex(c => cartKey(c) === key);
    if (idx >= 0) {
      const original = cart[idx];
      const newItem = {
        ...original,
        unitamount: 1,  // Always qty=1 for backend
        ts: Date.now()  // New timestamp so it appears at top
      };
      cart.push(newItem);
      markDisplayActivity();
    }
  } else {
    // Minus button: find and delete the OLDEST item with matching key
    // (oldest = earliest timestamp = will be first in sorted order)
    let oldestIdx = -1;
    let oldestTs = Infinity;
    for (let i = 0; i < cart.length; i++) {
      if (cartKey(cart[i]) === key) {
        const ts = cart[i].ts || 0;
        if (ts < oldestTs) {
          oldestTs = ts;
          oldestIdx = i;
        }
      }
    }
    if (oldestIdx >= 0) {
      cart.splice(oldestIdx, 1);
      markDisplayActivity();
    }
  }
  
  state.cartByTable[state.selectedTable.id] = cart;
  saveCart(state.selectedTable.id);
  renderOrderItems();
}

function openProductModal(prod) {
  if (!prod) return;
  els.modalTitle.textContent = prod.longname || prod.name;
  if (els.modalQty) els.modalQty.value = 1;
  if (els.modalNote) els.modalNote.value = "";
  const extrasList = (prod.extras || []).map(e => ({
    id: Number(e.extraid || e.id),
    name: e.name,
    price: Number(e.price || 0)
  }));
  state.modalExtrasSelected = [];
  if (extrasList.length === 0) {
    els.modalExtras.innerHTML = "Keine Extras";
  } else {
    els.modalExtras.innerHTML = extrasList.map(e => `
      <button type="button" class="extra-btn" data-id="${e.id}" data-name="${e.name}" data-price="${e.price}">
        ${e.name} (+${e.price})
      </button>
    `).join("");
    els.modalExtras.querySelectorAll(".extra-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        const id = Number(btn.dataset.id);
        const name = btn.dataset.name;
        const price = Number(btn.dataset.price || 0);
        if (extrasList.length === 1 && state.localConfig?.singleExtraImmediate) {
          addToCart(prod, sanitizeExtras([{ id, name, price, amount: 1 }]), "", 1);
          els.productModal.classList.add("hidden");
          renderOrderItems();
          return;
        }
        if (btn.classList.contains("active")) {
          btn.classList.remove("active");
          state.modalExtrasSelected = state.modalExtrasSelected.filter(x => x.id !== id);
        } else {
          btn.classList.add("active");
          state.modalExtrasSelected.push({ id, name, price, amount: 1 });
        }
      });
    });
  }
  els.productModal.classList.remove("hidden");
  state.modalProduct = prod;
}

function openPriceModal(prod) {
  if (!prod) return;
  state.priceEntry = { prod, raw: "", negative: false };
  if (els.priceTitle) els.priceTitle.textContent = prod.longname || prod.name;
  updatePriceModalDisplay();
  window.priceKeyPress = handlePriceKey;
  els.priceModal.classList.remove("hidden");
}

function parsePriceEntry(entry) {
  if (!entry || !entry.raw) return 0;
  const normalized = entry.raw.replace(",", ".");
  const value = Number(normalized);
  if (!Number.isFinite(value)) return 0;
  return entry.negative ? -Math.abs(value) : value;
}

function updatePriceModalDisplay() {
  if (!state.priceEntry || !els.priceValue) return;
  const raw = state.priceEntry.raw || "";
  const sign = state.priceEntry.negative ? "-" : "";
  const display = raw ? `${sign}${raw}` : "0";
  els.priceValue.textContent = display;
}

function handlePriceKey(label, e) {
  if (e && e.preventDefault) e.preventDefault();
  if (!state.priceEntry) return;
  if (label === "Back") {
    state.priceEntry.raw = state.priceEntry.raw.slice(0, -1);
  } else if (label === "-") {
    state.priceEntry.negative = !state.priceEntry.negative;
  } else if (label === ",") {
    if (!state.priceEntry.raw.includes(",")) {
      state.priceEntry.raw = state.priceEntry.raw ? `${state.priceEntry.raw},` : "0,";
    }
  } else if (/^\d$/.test(label)) {
    const raw = state.priceEntry.raw;
    if (raw.includes(",")) {
      const [left, right] = raw.split(",");
      if (right.length >= 2) {
        updatePriceModalDisplay();
        return;
      }
      state.priceEntry.raw = `${left},${right}${label}`;
    } else if (raw.length < 9) {
      state.priceEntry.raw += label;
    }
  }
  updatePriceModalDisplay();
}
window.stornoKeyPress = handleStornoKey;
function handleStornoKey(label, e) {
  if (e && e.preventDefault) e.preventDefault();
  const input = document.getElementById("storno-code");
  if (!input) return;
  if (label === "Back") {
    input.value = input.value.slice(0, -1);
  } else {
    input.value = `${input.value || ""}${label}`;
  }
  const ev = new Event("input", { bubbles: true });
  input.dispatchEvent(ev);
  input.focus();
}

function quickAddProduct(prod) {
  addToCart(prod, [], "", 1);
}

function addProductToCart() {
  const prod = state.modalProduct;
  if (!prod) return;
  const qty = 1;
  const extras = Array.isArray(state.modalExtrasSelected) ? state.modalExtrasSelected : [];
  addToCart(prod, sanitizeExtras(extras), "", qty);
  els.productModal.classList.add("hidden");
  renderOrderItems();
}

function addToCart(prod, extras, option, qty, forceTogo) {
  const tableId = state.selectedTable.id;
  const nowTs = Date.now();
  const item = {
    _id: Date.now(),
    prodid: prod.id,
    name: prod.longname || prod.name,
    price: Number(prod.price || 0),
    unit: Number(prod.unit || 0),
    unitamount: 1,  // Always 1 - backend requirement
    togo: typeof forceTogo === "number" ? forceTogo : (state.selectedTable?.id === 0 ? 1 : 0),
    option: option || "",
    extras: sanitizeExtras(extras),
    ts: nowTs
  };
  state.cartByTable[tableId] = state.cartByTable[tableId] || [];
  const cart = state.cartByTable[tableId];
  cart.push(item);
  markDisplayActivity();
  saveCart(tableId);
  renderOrderItems();
}

function addToCartCustom(prod, extras, option, qty, togo, changedPrice, priceEntryFlag) {
  const tableId = state.selectedTable.id;
  const nowTs = Date.now();
  let normalizedChanged = changedPrice || "NO";
  const base = Number(prod.price || 0);
  const cp = Number(normalizedChanged);
  if (Number.isFinite(cp) && Math.abs(cp - base) <= 0.0001) {
    normalizedChanged = "NO";
  }
  const item = {
    _id: Date.now(),
    prodid: prod.id,
    name: prod.longname || prod.name,
    price: Number(prod.price || 0),
    unit: Number(prod.unit || 0),
    unitamount: 1,  // Always 1 - backend requirement
    togo: togo ? 1 : 0,
    option: option || "",
    extras: sanitizeExtras(extras),
    changedPrice: normalizedChanged,
    priceEntry: Boolean(priceEntryFlag),
    ts: nowTs
  };
  state.cartByTable[tableId] = state.cartByTable[tableId] || [];
  const cart = state.cartByTable[tableId];
  cart.push(item);
  markDisplayActivity();
  saveCart(tableId);
  renderOrderItems();
}

function resetClientState() {
  try {
    Object.keys(localStorage).forEach(k => {
      if (k.startsWith("cart_")) localStorage.removeItem(k);
    });
  } catch (_) {}
  state.user = null;
  state.config = null;
  state.menu = null;
  state.rooms = null;
  state.selectedTable = null;
  state.selectedType = null;
  state.typeStack = [];
  state.cartByTable = {};
  state.orderExisting = [];
  state.payments = [];
  state.paydeskItems = [];
  state.paydeskOpen = [];
  state.paydeskReceipt = [];
  state.paydeskTable = null;
  state.notDelivered = [];
  state.lastSync = "-";
  // Reset broker registration state so we can re-register after login
  state.brokerRegisteredAsPos = false;
  if (state.brokerRegistrationRetryTimer) {
    clearTimeout(state.brokerRegistrationRetryTimer);
    state.brokerRegistrationRetryTimer = null;
  }
  if (els.startMessageBody) {
    els.startMessageBody.textContent = "Bereit.";
  }
}

function cartKey(item) {
  const extras = (item.extras || []).map(e => `${e.id}:${e.amount || 1}`).sort().join("|");
  const changed = Number(item.changedPrice);
  const priceKey = Number.isFinite(changed) ? `cp:${changed.toFixed(2)}` : "cp:-";
  return [item.prodid, item.option || "", item.togo ? 1 : 0, priceKey, extras].join("#");
}

function normalizeExtras(item) {
  const extrasById = new Map((state.menu?.extras || []).map(e => [Number(e.id), { id: Number(e.id), name: e.name, price: Number(e.price || 0) }]));
  const extrasByName = new Map((state.menu?.extras || []).map(e => [String(e.name || "").toLowerCase(), { id: Number(e.id), name: e.name, price: Number(e.price || 0) }]));
  if (Array.isArray(item.extras) && item.extras.length > 0) {
    const byId = new Map((state.menu?.extras || []).map(e => [Number(e.id), e.name]));
    if (typeof item.extras[0] === "string") {
      return item.extras.map(s => {
        const m = String(s).match(/^\\s*(\\d+)\\s*x\\s*(.+)\\s*$/i);
        if (m) {
          const name = m[2].trim();
          const info = extrasByName.get(name.toLowerCase());
          const infoId = info && info.id != null ? info.id : null;
          const infoName = info && info.name ? info.name : null;
          const infoPrice = info && info.price ? info.price : 0;
          return { id: infoId !== null ? infoId : name, amount: Number(m[1]) || 1, name: infoName || name, price: infoPrice || 0 };
        }
        const name = String(s).trim();
        const info = extrasByName.get(name.toLowerCase());
        const infoId = info && info.id != null ? info.id : null;
        const infoName = info && info.name ? info.name : null;
        const infoPrice = info && info.price ? info.price : 0;
        return { id: (infoId !== null ? infoId : name) || "extra", amount: 1, name: infoName || name || "Extra", price: infoPrice || 0 };
      });
    }
    return item.extras.map(e => {
      const rawId = e.id != null ? e.id : e.extraid;
      const nameLookup = e.name ? extrasByName.get(String(e.name).toLowerCase()) : null;
      let id = rawId;
      if (id === undefined || id === null) {
        if (nameLookup && nameLookup.id != null) id = nameLookup.id;
        else id = e.name || "extra";
      }
      const name = e.name || byId.get(Number(rawId)) || (nameLookup && nameLookup.name) || (rawId ? `Extra ${rawId}` : "Extra");
      const info = extrasById.get(Number(rawId)) || nameLookup;
      return {
        id,
        amount: Number(e.amount || 1),
        name,
        price: info && info.price ? info.price : 0
      };
    });
  }
  const parseList = (val) => {
    if (Array.isArray(val)) return val;
    if (typeof val === "string") {
      return val.split(/[;,|]/).map(v => v.trim()).filter(Boolean);
    }
    return [];
  };
  const ids = parseList(item.extrasids);
  const amounts = parseList(item.extrasamounts);
  if (ids.length === 0) return [];
  const byId = new Map((state.menu?.extras || []).map(e => [Number(e.id), e.name]));
  return ids.map((id, idx) => ({
    id: Number(id),
    amount: Number(amounts[idx] || 1),
    name: byId.get(Number(id)) || `Extra ${id}`,
    price: Number((state.menu?.extras || []).find(e => Number(e.id) === Number(id))?.price || 0)
  }));
}

function sanitizeExtras(extras) {
  return (extras || [])
    .map(e => ({
      id: Number(e.id ?? e.extraid),
      name: e.name || "",
      price: Number(e.price || 0),
      amount: Number(e.amount || 1)
    }))
    .filter(e => Number.isFinite(e.id) && e.id > 0);
}

function mapExtrasToMenuIds(extras) {
  const norm = (v) => String(v || "").toLowerCase().replace(/\s+/g, " ").trim();
  const byName = new Map((state.menu?.extras || []).map(e => [norm(e.name), Number(e.id)]));
  return (extras || []).map(e => {
    let id = Number(e.id ?? e.extraid);
    if (!Number.isFinite(id)) {
      const mapped = byName.get(norm(e.name));
      if (Number.isFinite(mapped)) id = mapped;
    }
    return { ...e, id };
  });
}

function displayPriceLevel(name) {
  if (!name) return "";
  const trimmed = String(name).trim();
  if (trimmed === "A" || trimmed === "1") return state.discounts.n1 || trimmed;
  if (trimmed === "B" || trimmed === "2") return state.discounts.n2 || trimmed;
  if (trimmed === "C" || trimmed === "3") return state.discounts.n3 || trimmed;
  return trimmed;
}

function isTogo(item) {
  const v = item?.togo;
  if (v === true) return true;
  if (v === "true" || v === "yes") return true;
  return Number(v || 0) === 1;
}

function shouldShowPriceLevel(item) {
  if (!item || !item.pricelevelname) return false;
  const prod = state.menu?.prods?.find(p => Number(p.id) === Number(item.prodid));
  const unitVal = Number(item.unit || (prod ? prod.unit : 0) || 0);
  if (unitVal !== 0) return false;
  const trimmed = String(item.pricelevelname).trim();
  if (!prod) {
    return !["A", "B", "C", "1", "2", "3"].includes(trimmed);
  }
  const base = Number(prod.price || 0);
  const extrasList = normalizeExtras(item);
  const extrasSum = extrasList.reduce((sum, e) => sum + Number(e.price || 0) * Number(e.amount || 1), 0);
  const baseWithExtras = base + extrasSum;
  const price = Number(item.price || 0);
  if (["A", "B", "C", "1", "2", "3"].includes(trimmed) && extrasList.length > 0) {
    return false;
  }
  return Math.abs(baseWithExtras - price) > 0.0001;
}

function existingKey(item) {
  const extras = normalizeExtras(item).map(e => `${e.id}:${e.amount || 1}`).sort().join("|");
  const price = Number(item.price || 0);
  const priceKey = Number.isFinite(price) ? price.toFixed(2) : "";
  const level = item.pricelevelname || "";
  return [item.prodid, item.orderoption || "", isTogo(item) ? 1 : 0, priceKey, level, extras].join("#");
}

function existingKeyLoose(item) {
  const extras = normalizeExtras(item).map(e => `${e.id}:${e.amount || 1}`).sort().join("|");
  const price = Number(item.price || 0);
  const priceKey = Number.isFinite(price) ? price.toFixed(2) : "";
  return [item.prodid, item.orderoption || "", item.togo ? 1 : 0, priceKey, "", extras].join("#");
}

function groupCartItems(items) {
  const sorted = items.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const groups = [];
  sorted.forEach((it, idx) => {
    const key = cartKey(it);
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.count += Number(it.unitamount || 1);
    } else {
      groups.push({ key, item: it, count: Number(it.unitamount || 1), first: idx });
    }
  });
  return groups;
}

function groupExistingItems(items) {
  const groups = new Map();
  items.forEach((it, idx) => {
    const key = existingKey(it);
    if (!groups.has(key)) {
      groups.set(key, { key, item: it, count: 0, first: idx });
    }
    const g = groups.get(key);
    g.count += Number(it.unitamount || 1);
  });
  return Array.from(groups.values()).sort((a, b) => {
    const an = String(a.item.longname || a.item.name || "").toLowerCase();
    const bn = String(b.item.longname || b.item.name || "").toLowerCase();
    if (an < bn) return -1;
    if (an > bn) return 1;
    return a.first - b.first;
  });
}

function resetConfirmActionsLayout() {
  els.confirmActions.classList.remove("actions-3");
}

function showExistingItemActions(item) {
  resetConfirmActionsLayout();
  markDisplayActivity();
  els.confirmActions.classList.add("actions-3");
  const key = existingKey(item);
  const groupCount = (state.orderExisting || []).filter(p => existingKey(p) === key).reduce((s, p) => s + Number(p.unitamount || 1), 0);
  const titleExtras = [];
  normalizeExtras(item).forEach(e => titleExtras.push(`+ ${e.name}`));
  if (isTogo(item)) titleExtras.push("+ ToGo");
  if (item.orderoption) titleExtras.push(`+ ${item.orderoption}`);
  els.confirmTitle.textContent = `${item.longname} (${groupCount})`;
  const codeField = state.cancelUnpaidCode ? `
    <div class="storno-block">
      <input type="text" id="storno-code" class="storno-code" placeholder="Stornocode" inputmode="none" />
      <div class="price-keypad storno-keypad">
        <div class="keyboard-row">
          <button type="button" onclick="stornoKeyPress('1')">1</button>
          <button type="button" onclick="stornoKeyPress('2')">2</button>
          <button type="button" onclick="stornoKeyPress('3')">3</button>
        </div>
        <div class="keyboard-row">
          <button type="button" onclick="stornoKeyPress('4')">4</button>
          <button type="button" onclick="stornoKeyPress('5')">5</button>
          <button type="button" onclick="stornoKeyPress('6')">6</button>
        </div>
        <div class="keyboard-row">
          <button type="button" onclick="stornoKeyPress('7')">7</button>
          <button type="button" onclick="stornoKeyPress('8')">8</button>
          <button type="button" onclick="stornoKeyPress('9')">9</button>
        </div>
        <div class="keyboard-row">
          <button type="button" onclick="stornoKeyPress('0')">0</button>
          <button type="button" class="key-wide" onclick="stornoKeyPress('Back')">Back</button>
        </div>
      </div>
    </div>
  ` : "";
  els.confirmBody.innerHTML = `
    ${titleExtras.length ? `<div class="edit-row">${titleExtras.join("<br>")}</div>` : ""}
    <div class="edit-row"><b>Anzahl</b></div>
    <div class="edit-qty-row">
      <div class="edit-qty compact">
      <button class="ghost" id="qty-dec">-1</button>
      <input type="number" id="qty-val" class="qty-small" value="1" min="1" max="99" />
      <button class="ghost" id="qty-inc">+1</button>
      </div>
      ${codeField}
    </div>
  `;
  els.confirmActions.innerHTML = `
    <button class="ghost confirm-action" id="cancel">Abbrechen</button>
    <button class="ghost confirm-action" id="remove">Entfernen</button>
  `;
  els.confirmModal.classList.remove("hidden");

  const qtyVal = els.confirmBody.querySelector("#qty-val");
  const removeBtn = els.confirmActions.querySelector("#remove");
  const updateQtyButtons = () => {
    const q = Number(qtyVal.value || 1);
    els.confirmBody.querySelector("#qty-dec").disabled = q <= 1;
    els.confirmBody.querySelector("#qty-inc").disabled = q >= 99;
    removeBtn.disabled = q > groupCount;
  };
  updateQtyButtons();
  els.confirmBody.querySelector("#qty-dec").onclick = () => { qtyVal.value = Math.max(1, Number(qtyVal.value) - 1); updateQtyButtons(); };
  els.confirmBody.querySelector("#qty-inc").onclick = () => { qtyVal.value = Math.min(99, Number(qtyVal.value) + 1); updateQtyButtons(); };
  qtyVal.oninput = updateQtyButtons;

  els.confirmActions.querySelector("#cancel").onclick = () => {
    els.confirmModal.classList.add("hidden");
  };
  removeBtn.onclick = guardButton(removeBtn, async () => {
    const qty = Math.max(1, Math.min(groupCount, Number(qtyVal.value || 1)));
    if (state.cancelUnpaidCode) {
      const codeVal = els.confirmBody.querySelector("#storno-code")?.value || "";
      if (codeVal !== state.cancelUnpaidCode) {
        alert("Stornocode falsch");
        return;
      }
    }
    const keyLoose = existingKeyLoose(item);
    const source = state.orderExisting || [];
    const candidates = source.filter(p => {
      const k = existingKey({
        prodid: p.prodid,
        orderoption: p.orderoption,
        togo: p.togo,
        price: p.price,
        pricelevelname: p.pricelevelname || "",
        extras: p.extras
      });
      if (k === key || k === keyLoose) return true;
      const kl = existingKeyLoose({
        prodid: p.prodid,
        orderoption: p.orderoption,
        togo: p.togo,
        price: p.price,
        extras: p.extras
      });
      return kl === key || kl === keyLoose;
    });
    if (candidates.length === 0 && item.id) {
      await api("remove_product", { queueid: item.id, isPaid: item.isPaid, isCooking: item.isCooking, isReady: item.isready });
      await fetchNotDelivered();
      await fetchExistingOrders();
      renderOrderItems();
      els.confirmModal.classList.add("hidden");
      return;
    }
    for (let i = 0; i < Math.min(qty, candidates.length); i++) {
      const c = candidates[i];
      await api("remove_product", {
        queueid: c.id,
        isPaid: c.isPaid || c.ispaid || 0,
        isCooking: c.isCooking || c.iscooking || 0,
        isReady: c.isready || c.isReady || 0
      });
    }
    await fetchNotDelivered();
    await fetchExistingOrders();
    renderOrderItems();
    els.confirmModal.classList.add("hidden");
  });
}

function editCartItem(id) {
  resetConfirmActionsLayout();
  const cart = state.cartByTable[state.selectedTable.id] || [];
  const item = cart.find(c => c._id === id);
  if (!item) return;
  markDisplayActivity();
  const groupCount = cart.filter(c => cartKey(c) === cartKey(item)).reduce((sum, c) => sum + Number(c.unitamount || 1), 0);
  const basePrice = Number(item.price || 0);
  const existingChanged = item.changedPrice !== undefined && item.changedPrice !== null && item.changedPrice !== "NO";
  const disc1 = state.discounts.d1;
  const disc2 = state.discounts.d2;
  const disc3 = state.discounts.d3;
  const discName1 = state.discounts.n1;
  const discName2 = state.discounts.n2;
  const discName3 = state.discounts.n3;
  const formatPct = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2));

  els.confirmTitle.textContent = item.name;
  els.confirmBody.innerHTML = `
    <div class="edit-row"><b>${item.name}</b> (aktuell: ${groupCount})</div>
    <div class="edit-row"><b>Einzelpreis</b></div>
    <div id="price-val" class="price-display">${basePrice.toFixed(2)}</div>
    <div class="edit-row togo-line">
      <button type="button" class="ghost togo-btn" id="act-togo">${item.togo ? "ToGo ✓" : "ToGo"}</button>
    </div>
    <div class="edit-row"><b>Aktion</b></div>
    <div class="edit-actions">
      <button type="button" class="ghost disc-btn" id="disc1">${discName1} ${formatPct(disc1)}%</button>
      <button type="button" class="ghost disc-btn" id="disc2">${discName2} ${formatPct(disc2)}%</button>
      <button type="button" class="ghost disc-btn" id="disc3">${discName3} ${formatPct(disc3)}%</button>
    </div>
    <div class="edit-qty">
      <button class="ghost" id="qty-dec">-1</button>
      <input type="number" id="qty-val" value="1" min="1" max="${groupCount}" />
      <button class="ghost" id="qty-inc">+1</button>
      <span class="edit-qty-max">/ ${groupCount}</span>
    </div>
    <div class="edit-row"><b>Notiz</b></div>
    <input type="text" id="note-val" value="${item.option || ""}" />
  `;
  els.confirmActions.innerHTML = `
    <button class="ghost" id="cancel">Abbruch</button>
    <button class="primary" id="apply">Ändern</button>
  `;
  els.confirmModal.classList.remove("hidden");

  const qtyVal = els.confirmBody.querySelector("#qty-val");
  const updateQtyButtons = () => {
    const q = Number(qtyVal.value || 1);
    els.confirmBody.querySelector("#qty-dec").disabled = q <= 1;
    els.confirmBody.querySelector("#qty-inc").disabled = q >= groupCount;
  };
  updateQtyButtons();
  els.confirmBody.querySelector("#qty-dec").onclick = () => { qtyVal.value = Math.max(1, Number(qtyVal.value) - 1); updateQtyButtons(); };
  els.confirmBody.querySelector("#qty-inc").onclick = () => { qtyVal.value = Math.min(groupCount, Number(qtyVal.value) + 1); updateQtyButtons(); };

  const priceVal = els.confirmBody.querySelector("#price-val");
  let currentPrice = basePrice;
  let selectedDiscountPct = null;
  let selectedDiscountName = "";
  if (item.discountPct) {
    selectedDiscountPct = Number(item.discountPct);
    selectedDiscountName = item.discountName || "";
  } else if (existingChanged && basePrice > 0) {
    const changed = Number(item.changedPrice || 0);
    const pct = Math.max(0, Math.round(((basePrice - changed) / basePrice) * 1000) / 10);
    if (pct > 0) {
      selectedDiscountPct = pct;
      selectedDiscountName = matchDiscountName(pct);
    }
  }
  const setPrice = (val) => {
    currentPrice = Number(val);
    priceVal.textContent = currentPrice.toFixed(2);
  };
  if (existingChanged) {
    const val = Number(item.changedPrice || 0);
    if (!Number.isNaN(val)) setPrice(val);
  }
  const applyDiscount = (pct, name) => {
    if (selectedDiscountPct === pct) {
      selectedDiscountPct = null;
      selectedDiscountName = "";
      setPrice(basePrice);
      els.confirmBody.querySelectorAll(".disc-btn").forEach(b => b.classList.remove("active"));
      return;
    }
    setPrice(basePrice - basePrice * pct / 100);
    selectedDiscountPct = pct;
    selectedDiscountName = name || "";
    els.confirmBody.querySelectorAll(".disc-btn").forEach(b => b.classList.remove("active"));
    const btn = els.confirmBody.querySelector(`#disc${pct === disc1 ? "1" : pct === disc2 ? "2" : "3"}`);
    if (btn) btn.classList.add("active");
  };
  els.confirmBody.querySelector("#disc1").onclick = (e) => { e.preventDefault(); applyDiscount(disc1, discName1); };
  els.confirmBody.querySelector("#disc2").onclick = (e) => { e.preventDefault(); applyDiscount(disc2, discName2); };
  els.confirmBody.querySelector("#disc3").onclick = (e) => { e.preventDefault(); applyDiscount(disc3, discName3); };
  if (selectedDiscountPct) {
    let btn = null;
    if (Math.abs(selectedDiscountPct - disc1) <= 0.01) btn = els.confirmBody.querySelector("#disc1");
    else if (Math.abs(selectedDiscountPct - disc2) <= 0.01) btn = els.confirmBody.querySelector("#disc2");
    else if (Math.abs(selectedDiscountPct - disc3) <= 0.01) btn = els.confirmBody.querySelector("#disc3");
    if (btn) btn.classList.add("active");
  }

  let togoVal = item.togo ? 1 : 0;
  els.confirmBody.querySelector("#act-togo").onclick = () => {
    togoVal = togoVal ? 0 : 1;
    els.confirmBody.querySelector("#act-togo").textContent = togoVal ? "ToGo ✓" : "ToGo";
  };

  els.confirmActions.querySelector("#cancel").onclick = () => els.confirmModal.classList.add("hidden");
  els.confirmActions.querySelector("#apply").onclick = () => {
    const qty = Math.max(1, Math.min(groupCount, Number(qtyVal.value || 1)));
    const newNote = els.confirmBody.querySelector("#note-val").value.trim();
    const newPrice = Number.isFinite(currentPrice) ? Number(currentPrice) : Number(basePrice || 0);
    const changedPrice = Math.abs(newPrice - Number(item.price || 0)) > 0.0001 ? newPrice.toFixed(2) : "NO";
    const discountPct = selectedDiscountPct ? Number(selectedDiscountPct) : null;
    const discountName = discountPct ? (selectedDiscountName || "") : "";
    const newKey = cartKey({ ...item, option: newNote, togo: togoVal, changedPrice });
    const currentKey = cartKey(item);
    const hasChanges = newKey !== currentKey;

    // Backend requirement: every cart entry MUST be unitamount:1; quantity is
    // the number of entries (see v34 "Cart Plus/Minus" fix). So when the edit
    // changes something, we remove `qty` units from the original group and push
    // `qty` NEW single-unit entries carrying the change — never one entry with
    // unitamount>1 (that collapsed to a single booked unit on submit).
    let uidSeq = 0;
    const makeChangedUnit = () => {
      const now = Date.now();
      return {
        ...item,
        // numeric, unique per unit (handlers do Number(dataset.cart) + c._id===id)
        _id: now * 1000 + (uidSeq++),
        unitamount: 1,
        option: newNote,
        togo: togoVal,
        changedPrice,
        discountPct,
        discountName,
        ts: now
      };
    };

    if (qty < groupCount) {
      // reduce original group by qty, create qty new single-unit entries
      let remaining = qty;
      for (let i = 0; i < cart.length && remaining > 0; i++) {
        if (cartKey(cart[i]) !== currentKey) continue;
        const take = Math.min(remaining, Number(cart[i].unitamount || 1));
        cart[i].unitamount = Number(cart[i].unitamount || 1) - take;
        remaining -= take;
        if (cart[i].unitamount <= 0) {
          cart.splice(i, 1);
          i--;
        }
      }
      for (let i = 0; i < qty; i++) cart.unshift(makeChangedUnit());
    } else if (hasChanges) {
      // replace entire group with `total` single-unit entries, moved to top
      let total = 0;
      for (let i = cart.length - 1; i >= 0; i--) {
        if (cartKey(cart[i]) !== currentKey) continue;
        total += Number(cart[i].unitamount || 1);
        cart.splice(i, 1);
      }
      for (let i = 0; i < total; i++) cart.unshift(makeChangedUnit());
    }
    markDisplayActivity();
    state.cartByTable[state.selectedTable.id] = cart;
    saveCart(state.selectedTable.id);
    renderOrderItems();
    els.confirmModal.classList.add("hidden");
  };
}

async function handleMenuAction(action, btn) {
  if (action === "to-go") {
    openOrderForTable({ id: 0, name: "To-Go" });
  } else if (action === "paydesk") {
    const fromOrder = btn && btn.closest("#order-screen");
    const fromStart = btn && btn.closest("#start-screen");
    if (fromOrder && state.selectedTable) {
      const cart = state.cartByTable[state.selectedTable.id] || [];
      if (cart.length > 0) {
        await sendOrder(true, false);
      }
      await openPaydesk(state.selectedTable);
    } else if (fromStart) {
      await openPaydeskPicker();
    } else {
      await openPaydeskPicker();
    }
  } else if (action === "menu") {
    await openMenuModal();
  } else if (action === "logout") {
    if (state.selectedTable) {
      const cart = state.cartByTable[state.selectedTable.id] || [];
      if (cart.length > 0) {
        showUnsavedDialog(async () => {
          await doLogout();
        });
        return;
      }
    }
    await doLogout();
  } else if (action === "order") {
    if (state.paydeskTable) {
      openOrderForTable({ id: state.paydeskTable.id, name: state.paydeskTable.name });
    }
  } else if (action === "start") {
    if (state.selectedTable) {
      const cart = state.cartByTable[state.selectedTable.id] || [];
      if (cart.length > 0) {
        showUnsavedDialog();
        return;
      }
    }
    state.typeStack = [];
    state.selectedType = topLevelTypes()[0]?.id || null;
    renderCategories();
    show(els.startScreen);
  } else if (action === "send") {
    if (state.selectedTable) {
      const cart = state.cartByTable[state.selectedTable.id] || [];
      if (cart.length === 0) {
        state.typeStack = [];
        state.selectedType = topLevelTypes()[0]?.id || null;
        renderCategories();
        show(els.startScreen);
        return;
      }
    }
    await sendOrder(true, true);
  } else if (action === "workprint") {
    await sendOrder(true, false);
  } else if (action === "changetable") {
    await changeTableFlow();
  }
}

async function sendOrder(workprint, goStart) {
  const table = state.selectedTable;
  if (!table) return;
  
  // Prevent double-click on slow networks
  if (state.orderSending) return;
  state.orderSending = true;
  disableOrderButtons();
  
  const cart = state.cartByTable[table.id] || [];
  if (cart.length === 0) {
    state.orderSending = false;
    enableOrderButtons();
    return;
  }
  const prods = cart.map(c => ({
    name: c.name,
    option: c.option || "",
    extras: sanitizeExtras(c.extras).map(e => ({ id: e.id, name: e.name, amount: e.amount })),
    prodid: c.prodid,
    price: c.price,
    changedPrice: c.changedPrice || "NO",
    togo: c.togo,
    unit: c.unit,
    unitamount: c.unitamount,
    phase: 0,
    isminusarticle: 0
  }));
  const res = await api("order", { tableid: table.id, prods, print: workprint ? 1 : 0, payprinttype: "s", orderoption: "" });
  if (res.status === "OK") {
    state.cartByTable[table.id] = [];
    saveCart(table.id);
    await fetchExistingOrders();
    renderOrderItems();
    state.lastSync = new Date().toLocaleTimeString();
    updateStatus();
    // Cart is now empty — tell customer display immediately
    sendDisplayIdle();
    // Clear flag and re-enable buttons after successful order
    state.orderSending = false;
    enableOrderButtons();
    if (goStart) {
      setStartMessage(`Tisch ${table.name}: Bestellung abgeschickt`, cart);
      show(els.startScreen);
    }
  } else {
    const msg = res.msg || "Bestellung fehlgeschlagen";
    if (goStart) {
      setStartMessage(`Fehler: ${msg}`, []);
      show(els.startScreen);
    }
    alert(msg);
    // Re-enable buttons on error
    state.orderSending = false;
    enableOrderButtons();
  }
}

function disableOrderButtons() {
  // Disable "Arbeitsbon" and "Bestellung beenden" buttons
  document.querySelectorAll('[data-action="workprint"], [data-action="send"]').forEach(btn => {
    btn.disabled = true;
    btn.style.opacity = "0.5";
    btn.style.cursor = "not-allowed";
  });
  // Also disable modal add buttons (Bestellen in product modal and price modal)
  const modalAddBtn = document.getElementById("modal-add");
  const priceConfirmBtn = document.getElementById("price-confirm");
  if (modalAddBtn) {
    modalAddBtn.disabled = true;
    modalAddBtn.style.opacity = "0.5";
    modalAddBtn.style.cursor = "not-allowed";
  }
  if (priceConfirmBtn) {
    priceConfirmBtn.disabled = true;
    priceConfirmBtn.style.opacity = "0.5";
    priceConfirmBtn.style.cursor = "not-allowed";
  }
}

function enableOrderButtons() {
  // Re-enable "Arbeitsbon" and "Bestellung beenden" buttons
  document.querySelectorAll('[data-action="workprint"], [data-action="send"]').forEach(btn => {
    btn.disabled = false;
    btn.style.opacity = "1";
    btn.style.cursor = "pointer";
  });
  // Also re-enable modal add buttons
  const modalAddBtn = document.getElementById("modal-add");
  const priceConfirmBtn = document.getElementById("price-confirm");
  if (modalAddBtn) {
    modalAddBtn.disabled = false;
    modalAddBtn.style.opacity = "1";
    modalAddBtn.style.cursor = "pointer";
  }
  if (priceConfirmBtn) {
    priceConfirmBtn.disabled = false;
    priceConfirmBtn.style.opacity = "1";
    priceConfirmBtn.style.cursor = "pointer";
  }
}

function scheduleDisplayUpdate() {
  if (!state.brokerWs || state.brokerWs.readyState !== state.brokerWs.OPEN) return;
  if (state.displayUpdateTimer) clearTimeout(state.displayUpdateTimer);
  state.displayUpdateTimer = setTimeout(() => {
    sendDisplaySnapshot();
  }, 150);
}

function sendDisplaySnapshot() {
  if (!state.brokerWs || state.brokerWs.readyState !== state.brokerWs.OPEN) return;
  const activity = state.displayActivity ? "product" : null;
  state.displayActivity = false;
  if (els.paydeskScreen && !els.paydeskScreen.classList.contains("hidden")) {
    const payload = buildDisplayPaydesk();
    if (!payload) return;
    state.brokerWs.send(JSON.stringify({ type: "DISPLAY_UPDATE", mode: "paydesk", payload, activity }));
    return;
  }
  if (els.orderScreen && !els.orderScreen.classList.contains("hidden")) {
    const payload = buildDisplayOrder();
    if (!payload) return;
    if (payload.items.length === 0) {
      sendDisplayIdle();
    } else {
      state.brokerWs.send(JSON.stringify({ type: "DISPLAY_UPDATE", mode: "order", payload, activity }));
    }
  }
}

function buildDisplayOrder() {
  if (!state.selectedTable) return null;
  const cart = state.cartByTable[state.selectedTable.id] || [];
  const groups = groupCartItems(cart);
  const items = groups.map(g => {
    const base = Number(g.item.price || 0);
    const changed = Number(g.item.changedPrice || 0);
    const hasChangedPrice = g.item.changedPrice !== undefined && g.item.changedPrice !== null && g.item.changedPrice !== "NO";
    const extrasList = normalizeExtras(g.item);
    const extrasSum = extrasList.reduce((s, e) => s + (Number(e.price || 0) * Number(e.amount || 1)), 0);
    const price = (hasChangedPrice && Math.abs(changed - base) > 0.0001) ? changed : base;
    const unit = Number(price || 0) + extrasSum;
    return {
      name: g.item.name,
      qty: g.count,
      price: Number(unit || 0),
      extras: extrasList.map(e => `${e.amount || 1}x ${e.name}`)
    };
  });
  const sum = items.reduce((s, i) => s + (i.price * i.qty), 0);
  return { items, sum: sum.toFixed(2) };
}

function buildDisplayPaydesk() {
  const receiptItems = (state.paydeskReceipt || []).slice().sort((a, b) => {
    const sa = Number(a._seq || 0);
    const sb = Number(b._seq || 0);
    return sb - sa;
  });
  const receiptGroups = groupPaydeskItemsAdjacent(receiptItems);
  const openGroups = groupPaydeskItems(state.paydeskOpen || []);
  const bonItems = receiptGroups.map(g => ({
    name: g.item.longname,
    qty: g.count,
    price: Number(g.item.price || 0),
    extras: normalizeExtras(g.item).map(e => ({ name: e.name, amount: Number(e.amount || 1), price: Number(e.price || 0) })),
    extrasSum: normalizeExtras(g.item).reduce((s, e) => s + (Number(e.price || 0) * Number(e.amount || 1)), 0)
  }));
  const openItems = openGroups.map(g => ({
    name: g.item.longname,
    qty: g.count
  }));
  const sum = bonItems.reduce((s, i) => s + ((Number(i.price || 0) + Number(i.extrasSum || 0)) * i.qty), 0);
  return { bonItems, openItems, sum: sum.toFixed(2) };
}

function groupPaydeskItemsAdjacent(items) {
  const groups = [];
  let lastKey = null;
  let current = null;
  items.forEach((it) => {
    const key = paydeskKey(it);
    if (lastKey === key && current) {
      current.count += 1;
    } else {
      current = { key, item: it, count: 1 };
      groups.push(current);
      lastKey = key;
    }
  });
  return groups;
}

function sendDisplayIdle() {
  if (!state.brokerWs || state.brokerWs.readyState !== state.brokerWs.OPEN) return;
  state.brokerWs.send(JSON.stringify({ type: "DISPLAY_IDLE" }));
}

function sendDisplayEbon(ebonUrl, ebonRef) {
  if (!state.brokerWs || state.brokerWs.readyState !== state.brokerWs.OPEN) return;
  state.brokerWs.send(JSON.stringify({ type: "DISPLAY_EBON", ebonUrl, ebonRef }));
}

async function doLogout() {
  // Send logout message to broker to notify display
  if (state.brokerWs && state.brokerWs.readyState === state.brokerWs.OPEN) {
    state.brokerWs.send(JSON.stringify({ type: "POS_LOGOUT" }));
    // Close broker connection so we get a new ID on next login
    try { state.brokerWs.close(); } catch (_) {}
  }
  state.brokerWs = null;
  state.brokerId = null;
  state.brokerLabel = "OK";
  state.displayConnected = false;
  state.brokerRegisteredAsUnknown = false;
  state.brokerRegisteredAsPos = false;
  await api("logout", { device_id: ensureDeviceId() });
  resetClientState();
  show(els.loginScreen);
}

function showUnsavedDialog(onDone) {
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Offene Bestellung";
  els.confirmBody.innerHTML = "Was soll mit den offenen Produkten passieren?";
  els.confirmActions.innerHTML = `
    <button class="ghost" id="discard">Verwerfen</button>
    <button class="ghost" id="assign">Zu anderem Tisch</button>
    <button class="primary" id="send">Abschicken</button>
  `;
  els.confirmModal.classList.remove("hidden");
  els.confirmActions.querySelector("#discard").onclick = async () => {
    state.cartByTable[state.selectedTable.id] = [];
    saveCart(state.selectedTable.id);
    els.confirmModal.classList.add("hidden");
    if (onDone) {
      await onDone();
      return;
    }
    state.typeStack = [];
    state.selectedType = topLevelTypes()[0]?.id || null;
    renderCategories();
    show(els.startScreen);
  };
  els.confirmActions.querySelector("#send").onclick = async () => {
    await sendOrder(true, !onDone);
    els.confirmModal.classList.add("hidden");
    if (onDone) {
      await onDone();
    }
  };
  els.confirmActions.querySelector("#assign").onclick = () => {
    els.confirmBody.innerHTML = "Ziel‑Tisch wählen";
    const list = (state.rooms?.roomstables || []).flatMap(r => r.tables).map(t => `<button class="ghost" data-id="${t.id}">${t.name}</button>`).join("");
    els.confirmActions.innerHTML = list;
    els.confirmActions.querySelectorAll("button").forEach(b => {
      b.onclick = async () => {
        const to = Number(b.dataset.id);
        state.cartByTable[to] = (state.cartByTable[to] || []).concat(state.cartByTable[state.selectedTable.id]);
        saveCart(to);
        state.cartByTable[state.selectedTable.id] = [];
        saveCart(state.selectedTable.id);
        els.confirmModal.classList.add("hidden");
        if (onDone) {
          await onDone();
          return;
        }
        openOrderForTable({ id: to, name: b.textContent });
      };
    });
  };
}

async function openPaydesk(table) {
  show(els.paydeskScreen);
  state.paydeskReceipt = [];
  if (table) {
    state.paydeskMode = "table";
    await selectPaydeskTable(table.id, table.name);
  } else {
    state.paydeskMode = "list";
    await openPaydeskPicker();
  }
  await loadPayments();
}

async function loadPaydeskTables() {
  const rooms = state.rooms;
  if (!rooms) return;
  const tables = [];
  (rooms.roomstables || []).forEach(r => r.tables.forEach(t => { if (Number(t.unpaidprodcount || 0) > 0) tables.push(t); }));
  if (Number(rooms.takeawayunpaidprodcount || 0) > 0) tables.push({ id: 0, name: "To-Go" });
  if (els.paydeskTables) {
    els.paydeskTables.innerHTML = tables.map(t => `<div class="paydesk-table" data-id="${t.id}">${t.name}</div>`).join("");
    els.paydeskTables.querySelectorAll(".paydesk-table").forEach(el => {
      el.onclick = () => selectPaydeskTable(Number(el.dataset.id), el.textContent);
    });
  }
}

async function selectPaydeskTable(id, name) {
  state.paydeskTable = { id, name };
  els.paydeskTableLabel.textContent = name;
  if (els.paydeskTableName) els.paydeskTableName.textContent = name;
  if (els.paydeskOpenTitle) els.paydeskOpenTitle.textContent = name;
  const data = await api("paydesk_items", { tableid: id });
  if (data.status === "OK") {
    state.paydeskOpen = data.msg || [];
    state.paydeskReceipt = [];
    renderPaydeskItems();
  }
}

function renderPaydeskItems() {
  const open = state.paydeskOpen || [];
  const receipt = state.paydeskReceipt || [];
  const openGroups = groupPaydeskItems(open);
  const receiptGroups = groupPaydeskItems(receipt);
  let total = 0;
  const hasReceipt = receipt.length > 0;
  els.paydeskOpen.innerHTML = openGroups.map(g => {
    const qty = g.count;
    const line = Number(g.item.price || 0) * qty;
    const tags = [];
    if (isTogo(g.item)) tags.push("[ToGo]");
    normalizeExtras(g.item).forEach(e => tags.push(`+ ${e.amount || 1} ${e.name}`));
    const label = `${g.item.longname}${tags.length ? " " + tags.join(" ") : ""}`;
    return `<div class="paydesk-item open" data-key="${g.key}">${label} x${qty} - ${line.toFixed(2)}</div>`;
  }).join("");
  els.paydeskReceipt.innerHTML = receiptGroups.map(g => {
    const qty = g.count;
    const line = Number(g.item.price || 0) * qty;
    total += line;
    const tags = [];
    if (isTogo(g.item)) tags.push("[ToGo]");
    normalizeExtras(g.item).forEach(e => tags.push(`+ ${e.amount || 1} ${e.name}`));
    const label = `${g.item.longname}${tags.length ? " " + tags.join(" ") : ""}`;
    return `<div class="paydesk-item receipt" data-key="${g.key}">${label} x${qty} - ${line.toFixed(2)}</div>`;
  }).join("");
  els.paydeskTotal.textContent = total.toFixed(2);
  els.paydeskPayments.querySelectorAll("button").forEach(btn => {
    btn.disabled = !hasReceipt;
  });
  els.paydeskOpen.querySelectorAll(".paydesk-item.open").forEach(el => {
    el.onclick = () => movePaydeskItemByKey(el.dataset.key, "to-receipt");
  });
  els.paydeskReceipt.querySelectorAll(".paydesk-item.receipt").forEach(el => {
    el.onclick = () => movePaydeskItemByKey(el.dataset.key, "to-open");
  });
  scheduleDisplayUpdate();
}

function movePaydeskItemByKey(key, direction) {
  if (direction === "to-receipt") {
    const idx = state.paydeskOpen.findIndex(i => paydeskKey(i) === key);
    if (idx >= 0) {
      const moved = state.paydeskOpen[idx];
      moved._seq = ++state.displaySeq;
      state.paydeskReceipt.push(moved);
      state.paydeskOpen.splice(idx, 1);
      markDisplayActivity();
    }
  } else {
    const idx = state.paydeskReceipt.findIndex(i => paydeskKey(i) === key);
    if (idx >= 0) {
      const moved = state.paydeskReceipt[idx];
      delete moved._seq;
      state.paydeskOpen.push(moved);
      state.paydeskReceipt.splice(idx, 1);
      markDisplayActivity();
    }
  }
  renderPaydeskItems();
}

function paydeskKey(item) {
  const extras = normalizeExtras(item).map(e => `${e.id}:${e.amount || 1}`).sort().join("|");
  return [item.prodid, item.togo ? 1 : 0, item.price, item.pricelevelname || "", extras].join("#");
}

function groupPaydeskItems(items) {
  const groups = new Map();
  items.forEach((it, idx) => {
    const key = paydeskKey(it);
    if (!groups.has(key)) {
      groups.set(key, { key, item: it, count: 0, first: idx });
    }
    const g = groups.get(key);
    g.count += Number(it.unitamount || 1);
  });
  return Array.from(groups.values()).sort((a, b) => {
    const an = String(a.item.longname || a.item.name || "").toLowerCase();
    const bn = String(b.item.longname || b.item.name || "").toLowerCase();
    if (an < bn) return -1;
    if (an > bn) return 1;
    return a.first - b.first;
  });
}

els.paydeskAddAll?.addEventListener("click", () => {
  (state.paydeskOpen || []).forEach(it => {
    it._seq = ++state.displaySeq;
  });
  state.paydeskReceipt = state.paydeskReceipt.concat(state.paydeskOpen);
  state.paydeskOpen = [];
  renderPaydeskItems();
});

els.paydeskClear?.addEventListener("click", () => {
  (state.paydeskReceipt || []).forEach(it => { delete it._seq; });
  state.paydeskOpen = state.paydeskOpen.concat(state.paydeskReceipt);
  state.paydeskReceipt = [];
  renderPaydeskItems();
});

async function loadPayments() {
  // Every fresh entry into the cashier/paydesk form starts with Bewirtungsbeleg
  // OFF — a cancelled/abandoned payment must not leave it selected next time.
  state.paydeskHost = false;
  const data = await api("payments", {});
  const rawPayments = data.payments || [];
  const isAllowed = (id) => {
    if (!state.config) return true;
    if (Number(state.config.showpayments) === 0) return false;
    const key = `showpayment${id}`;
    if (Object.prototype.hasOwnProperty.call(state.config, key)) {
      return Number(state.config[key]) === 1;
    }
    return true;
  };
  state.payments = rawPayments.filter(p => isAllowed(Number(p.id)));
  els.paydeskPayments.innerHTML = state.payments.map(p => `
    <div class="paydesk-payment-block">
      <button class="menu-btn" data-pay="${p.id}" data-print="0">${p.name}</button>
      <button class="ghost" data-pay="${p.id}" data-print="1">Bondruck</button>
    </div>
  `).join("");
  els.paydeskPayments.querySelectorAll("button").forEach(btn => {
    btn.onclick = guardButton(btn, async () => {
      const paymentId = Number(btn.dataset.pay);
      const print = Number(btn.dataset.print || 0) === 1;
      // Check if ZVT terminal payment should be triggered
      // Card payments (paymentId 2 = EC, paymentId 3 = Kreditkarte typically)
      console.log("PAY CLICK", { paymentId, zvtEnabled: state.zvtEnabled, selectedTerminal: state.selectedTerminal, isCard: isCardPayment(paymentId) });
      if (state.zvtEnabled && state.selectedTerminal && isCardPayment(paymentId)) {
        try {
          const total = parseFloat(els.paydeskTotal.textContent.replace(",", ".")) || 0;
          const amountMinor = Math.round(total * 100);
          if (amountMinor > 0) {
            startTerminalPayment(amountMinor, paymentId, print);
            return;
          }
        } catch (e) {
          console.error("ZVT startTerminalPayment error:", e);
        }
      }
      // Card payment, ZVT active, NO terminal selected, but a terminal is
      // reachable (AVAILABLE or BUSY — a BUSY terminal just has an open session
      // and is still usable). Warn before paying without a terminal.
      if (state.zvtEnabled && isCardPayment(paymentId) && !state.selectedTerminal && hasReachableTerminal()) {
        showNoTerminalSelectedPopup(() => { paydeskPay(paymentId, print); });
        return;
      }
      await paydeskPay(paymentId, print);
    });
  });
  // Bewirtungsbeleg requires a printed receipt, so the non-printing payment
  // buttons must be unusable while it is active. Apply the current state now.
  applyBewirtungButtonLock();
}

/**
 * When Bewirtungsbeleg (paydesk-host) is active, disable every non-printing
 * payment button (data-print="0") across ALL payment methods; the "Bondruck"
 * (data-print="1") buttons stay enabled. Toggling Bewirtungsbeleg off restores
 * them. Works for any number of dynamically-rendered payment methods.
 *
 * Disabled buttons keep BLACK, readable text and get a leading lock icon (🔒)
 * instead of being faded out. The Bewirtungsbeleg toggle itself shows a green
 * check (✓) when active.
 */
function applyBewirtungButtonLock() {
  const lock = !!state.paydeskHost;
  if (els.paydeskPayments) {
    els.paydeskPayments.querySelectorAll('button[data-print="0"]').forEach(btn => {
      btn.disabled = lock;
      btn.classList.toggle("locked", lock);
      // Manage a leading lock icon without corrupting the payment name: keep a
      // dedicated span that we add/remove.
      let icon = btn.querySelector(".lock-icon");
      if (lock) {
        if (!icon) {
          icon = document.createElement("span");
          icon.className = "lock-icon";
          icon.textContent = "🔒 ";
          btn.insertBefore(icon, btn.firstChild);
        }
      } else if (icon) {
        icon.remove();
      }
    });
  }
  // Bewirtungsbeleg toggle: green ✓ prefix when active.
  if (els.paydeskHost) {
    els.paydeskHost.classList.toggle("active", lock);
    let chk = els.paydeskHost.querySelector(".bew-check");
    if (lock) {
      if (!chk) {
        chk = document.createElement("span");
        chk.className = "bew-check";
        chk.textContent = "✓ ";
        els.paydeskHost.insertBefore(chk, els.paydeskHost.firstChild);
      }
    } else if (chk) {
      chk.remove();
    }
  }
}

async function paydeskPay(paymentId, print) {
  if (!state.paydeskTable) return;
  const ids = state.paydeskReceipt.map(i => i.id).join(",");
  if (!ids) return;
  const hostFlag = !!(els.paydeskHost && els.paydeskHost.classList.contains("active")) || !!state.paydeskHost;
  const res = await api("paydesk_pay", {
    ids,
    tableid: state.paydeskTable.id,
    paymentid: paymentId,
    declareready: 0,
    host: hostFlag ? 1 : 0,
    reservationid: "",
    guestinfo: "",
    intguestid: "",
    tip: 0
  });
  if (res.status === "OK") {
    await selectPaydeskTable(state.paydeskTable.id, state.paydeskTable.name);
    state.paydeskHost = false;
    if (els.paydeskHost) els.paydeskHost.classList.remove("active");
    // Re-sync the payment buttons: after a Bewirtung sale, paydeskHost is
    // cleared above but the non-printing buttons stayed locked (🔒). If
    // products remain and we stay on the cashier form, unlock them and remove
    // the lock icons / green check to match the reset state.
    applyBewirtungButtonLock();
    if (res.msg && res.msg.ebonurl && res.msg.ebonref) {
      sendDisplayEbon(res.msg.ebonurl, res.msg.ebonref);
    } else {
      // No ebon — send idle so customer display clears the paid items
      sendDisplayIdle();
    }
    if (print && res.msg && res.msg.billid) {
      await fetch("../php/contenthandler.php?module=printqueue&command=queueReceiptPrintJob", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `billid=${encodeURIComponent(res.msg.billid)}&useaddrecprinter=1`
      });
    }
    if ((state.paydeskOpen || []).length === 0) {
      show(els.startScreen);
    }
  } else {
    alert(res.msg || "Zahlung fehlgeschlagen (evtl. bereits bezahlt). Bitte neu laden.");
    await selectPaydeskTable(state.paydeskTable.id, state.paydeskTable.name);
    await refreshTables();
  }
}

async function openPaydeskPicker(origin) {
  resetConfirmActionsLayout();
  const rooms = state.rooms;
  if (!rooms || !rooms.roomstables) return;
  const tables = [];
  (rooms.roomstables || []).forEach(r => r.tables.forEach(t => { if (Number(t.unpaidprodcount || 0) > 0) tables.push(t); }));
  if (Number(state.rooms.takeawayunpaidprodcount || 0) > 0) tables.push({ id: 0, name: "To-Go" });
  if (tables.length === 0) {
    alert("Keine offenen Tische");
    return;
  }
  els.confirmTitle.textContent = "Tisch wählen";
  els.confirmBody.innerHTML = "";
  els.confirmActions.innerHTML = `
    ${tables.map(t => `<button class="ghost" data-id="${t.id}" data-name="${t.name}">${t.name}</button>`).join("")}
    <button class="primary" id="paydesk-cancel">Abbrechen</button>
  `;
  els.confirmModal.classList.remove("hidden");
  els.confirmActions.querySelectorAll("button[data-id]").forEach(b => {
    b.onclick = async () => {
      const id = Number(b.dataset.id);
      const name = b.dataset.name;
      els.confirmModal.classList.add("hidden");
      await openPaydesk({ id, name });
    };
  });
  els.confirmActions.querySelector("#paydesk-cancel").onclick = () => {
    els.confirmModal.classList.add("hidden");
    if (origin !== "paydesk") {
      show(els.startScreen);
    }
  };
}

els.paydeskTableLabel?.addEventListener("click", async () => {
  await openPaydeskPicker("paydesk");
});
els.paydeskTableName?.addEventListener("click", async () => {
  await openPaydeskPicker("paydesk");
});

els.paydeskHost?.addEventListener("click", () => {
  state.paydeskHost = !state.paydeskHost;
  // Update active class, green check, lock icons, and button disabled state.
  applyBewirtungButtonLock();
});

async function changeTableFlow() {
  resetConfirmActionsLayout();
  const table = state.selectedTable;
  if (!table) return;
  // Table change is not available for ToGo in either direction (tax reasons -
  // requires a fiscally correct cancel+rebook flow, see TODO_TOGO_TABLECHANGE.md).
  // Block moving FROM ToGo entirely.
  if (table.id === 0) {
    alert("Tischwechsel ist für ToGo nicht möglich.");
    return;
  }
  const data = await api("table_open_items", { tableid: table.id });
  if (data.status !== "OK") return;
  const existing = data.msg || [];
  const cart = state.cartByTable[table.id] || [];
  // Do NOT offer ToGo as a target (no table -> ToGo moves either).
  const tables = (state.rooms?.roomstables || []).flatMap(r => r.tables).map(t => ({ id: t.id, name: t.name }));

  let selectedTableId = null;
  const items = [];
  existing.forEach((it, idx) => {
    items.push({ type: "existing", id: `e_${idx}`, queueid: it.queueid, label: it.productname, checked: true });
  });
  cart.forEach((it, idx) => {
    items.push({ type: "cart", id: `c_${idx}`, cartId: it._id, label: it.name, checked: true });
  });

  els.confirmTitle.textContent = "Tisch wechseln";
  els.confirmBody.innerHTML = `
    <div class="change-table-area">
      <div class="change-table-buttons">
        ${tables.map(t => `<button class="ghost change-table-btn" data-id="${t.id}">${t.name}</button>`).join("")}
      </div>
      <div class="change-table-actions">
        <button class="primary" id="change-table-do">Wechsel</button>
        <button class="ghost" id="change-table-cancel">Abbruch</button>
      </div>
      <div class="change-table-items">
        ${items.map(it => `<label class="change-item ${it.type}"><input type="checkbox" data-id="${it.id}" checked /> ${it.label}</label>`).join("")}
      </div>
    </div>
  `;
  els.confirmActions.innerHTML = "";
  els.confirmModal.classList.remove("hidden");

  els.confirmBody.querySelectorAll(".change-table-btn").forEach(b => {
    b.onclick = () => {
      selectedTableId = Number(b.dataset.id);
      els.confirmBody.querySelectorAll(".change-table-btn").forEach(x => x.classList.remove("active"));
      b.classList.add("active");
    };
  });

  els.confirmBody.querySelector("#change-table-cancel").onclick = () => {
    els.confirmModal.classList.add("hidden");
  };

  const changeTableDoBtn = els.confirmBody.querySelector("#change-table-do");
  changeTableDoBtn.onclick = guardButton(changeTableDoBtn, async () => {
    if (selectedTableId === null) {
      alert("Bitte Tisch auswählen");
      return;
    }
    const selectedIds = Array.from(els.confirmBody.querySelectorAll("input[type=checkbox]:checked")).map(i => i.dataset.id);
    if (selectedIds.length === 0) {
      alert("Bitte Produkte auswählen");
      return;
    }
    const queueids = [];
    selectedIds.forEach(id => {
      const it = items.find(x => x.id === id);
      if (!it) return;
      if (it.type === "existing") {
        queueids.push(it.queueid);
      }
        if (it.type === "cart") {
          const idx = cart.findIndex(c => c._id === it.cartId);
          if (idx >= 0) {
            const [moved] = cart.splice(idx, 1);
            moved.togo = selectedTableId === 0 ? 1 : 0;
            const target = state.cartByTable[selectedTableId] || [];
            target.push(moved);
            state.cartByTable[selectedTableId] = target;
          }
        }
      });
    saveCart(table.id);
    saveCart(selectedTableId);
    if (selectedTableId !== 0 && queueids.length > 0) {
      await api("change_table", { fromTableId: table.id, toTableId: selectedTableId, queueids: queueids.join(",") });
    }
    if (selectedTableId === 0 && queueids.length > 0) {
      await api("change_table", { fromTableId: table.id, toTableId: 0, queueids: queueids.join(",") });
    }
    els.confirmModal.classList.add("hidden");
    const found = tables.find(t => Number(t.id) === Number(selectedTableId));
    const targetName = found ? found.name : (selectedTableId === 0 ? "To-Go" : String(selectedTableId));
    openOrderForTable({ id: selectedTableId, name: targetName });
  });
}

async function openMenuModal() {
  const data = await api("menu_items", {});
  if (data.menu) {
    // Hidden vendor entries: logout/abmelden plus the in-app views that the
    // modern UI already covers natively. "Kasse" is matched as a whole word so
    // it does NOT also hide "Kassenbons".
    const HIDE_EXACT = ["bestellung", "kasse", "reservierung", "kundenansicht", "feedback"];
    const isHidden = (name) => {
      const n = (name || "").trim().toLowerCase();
      if (n.includes("logout") || n.includes("abmelden")) return true;
      return HIDE_EXACT.includes(n);
    };
    const allItems = (data.menu || []).filter(m => !isHidden(m.name));
    // "Kassenbons" comes from the vendor POS menu; pull it to the top group.
    const isKassenbons = (m) => (m.name || "").trim().toLowerCase().startsWith("kassenbon");
    const kassenbonsItems = allItems.filter(isKassenbons);
    const restItems = allItems.filter(m => !isKassenbons(m));

    const linkBtn = (m) => {
      const link = normalizeMenuLink(m.link || "");
      return `<button class="menu-link-btn" data-link="${link}">${m.name}</button>`;
    };
    const sep = `<div class="menu-separator"></div>`;

    const recordsBtn = `<button class="menu-link-btn" data-records="1">Tischprotokoll</button>`;
    const kassenbonsBtns = kassenbonsItems.map(linkBtn).join("");
    const cardReceiptsBtn = state.zvtEnabled ? `<button class="menu-link-btn" data-cardreceipts="1">Kartenbelege</button>` : "";
    const localBtn = `<button class="menu-link-btn" data-local="1">Lokale Konfiguration</button>`;
    const eodBtn = state.zvtEnabled ? `<button class="menu-link-btn" data-eod="1">Kartenterminals Tagesabschluss</button>` : "";
    const scanBtn = state.zvtEnabled ? `<button class="menu-link-btn" data-terminalscan="1">Terminal scannen</button>` : "";
    const brokerBtn = `<button class="menu-link-btn" data-broker="1">Broker Debug</button>`;

    // Group 1: Tischprotokoll · Kassenbons · Kartenbelege
    // Group 2: Lokale Konfiguration · Kartenterminals Tagesabschluss · Terminal scannen · Broker Debug
    // Group 3: remaining vendor menu items
    const pickupBtn = PICKUP_URL ? `<button class="menu-link-btn" data-pickup="1">Pickup (Warenausgabe)</button>` : "";
    const group1 = recordsBtn + kassenbonsBtns + cardReceiptsBtn + pickupBtn;
    const group2 = localBtn + eodBtn + scanBtn + brokerBtn;
    const group3 = restItems.map(linkBtn).join("");

    els.menuItems.innerHTML = group1 + sep + group2 + sep + group3;
    els.menuItems.querySelectorAll("button").forEach(b => {
      if (b.dataset.records) {
        b.onclick = () => {
          closeMenuModal();
          openTableRecords();
        };
      } else if (b.dataset.local) {
        b.onclick = () => {
          closeMenuModal();
          openLocalConfigModal();
        };
      } else if (b.dataset.broker) {
        b.onclick = () => {
          closeMenuModal();
          openBrokerDebugModal();
        };
      } else if (b.dataset.terminalscan) {
        b.onclick = () => {
          closeMenuModal();
          triggerTerminalScan();
        };
      } else if (b.dataset.pickup) {
        b.onclick = () => {
          closeMenuModal();
          window.open(PICKUP_URL, "_blank", "noopener");
        };
      } else if (b.dataset.cardreceipts) {
        b.onclick = () => {
          closeMenuModal();
          openCardReceiptsModal();
        };
      } else if (b.dataset.eod) {
        b.onclick = () => {
          closeMenuModal();
          openEodModal();
        };
      } else {
        b.onclick = () => {
          closeMenuModal();
          window.open(b.dataset.link, "_blank");
        };
      }
    });
  }
  els.menuModal.classList.remove("hidden");
}

function closeMenuModal() {
  if (els.menuModal) els.menuModal.classList.add("hidden");
}

function openBrokerDebugModal() {
  // Get broker status info
  const wsState = state.brokerWs ? {
    "CONNECTING": 0,
    "OPEN": 1,
    "CLOSING": 2,
    "CLOSED": 3
  }[["CONNECTING", "OPEN", "CLOSING", "CLOSED"][state.brokerWs.readyState]] : "N/A";
  
  const brokerInfo = `
    <div style="font-family: monospace; font-size: 12px; line-height: 1.6; padding: 10px; background: #f5f5f5; border-radius: 4px;">
      <div><b>Broker Status:</b></div>
      <div>URL: ${brokerUrl || "Not set"}</div>
      <div>WebSocket State: ${wsState}</div>
      <div>Broker Label: ${state.brokerLabel}</div>
      <div>Broker ID: ${state.brokerId || "Not set"}</div>
      <div>Client Name: ${state.clientName || "Not set"}</div>
      <div>Device ID: ${state.deviceId || "Not set"}</div>
      <div>Registered as Unknown: ${state.brokerRegisteredAsUnknown}</div>
      <div>Registered as POS: ${state.brokerRegisteredAsPos}</div>
      <div>Display Connected: ${state.displayConnected}</div>
      <div style="margin-top: 10px; border-top: 1px solid #ccc; padding-top: 10px;">
        <b>Debug Console:</b>
        <div>Check browser console (F12) for detailed broker logs</div>
        <div>Enable DEBUG_BROKER in code for verbose logging</div>
      </div>
    </div>
  `;
  
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Broker Debug";
  els.confirmBody.innerHTML = brokerInfo;
  els.confirmActions.innerHTML = `
    <button class="primary" id="broker-reconnect">Reconnect</button>
    <button class="ghost" id="broker-close">Close</button>
  `;
  els.confirmModal.classList.remove("hidden");
  
  document.getElementById("broker-reconnect").onclick = () => {
    // Force broker reconnection
    if (state.brokerWs) {
      try {
        state.brokerWs.close();
      } catch (_) {}
    }
    state.brokerWs = null;
    state.brokerRegisteredAsUnknown = false;
    state.brokerRegisteredAsPos = false;
    if (state.brokerReconnectTimer) clearTimeout(state.brokerReconnectTimer);
    if (state.brokerRegistrationRetryTimer) clearTimeout(state.brokerRegistrationRetryTimer);
    
    // Reinitialize broker
    initBroker();
    
    // Show status
    alert("Broker reconnection initiated. Check console for details.");
    openBrokerDebugModal(); // Refresh the modal
  };
  
  document.getElementById("broker-close").onclick = () => {
    els.confirmModal.classList.add("hidden");
  };
}

async function openTableRecords() {
  const table = state.selectedTable || state.paydeskTable;
  if (!table) {
    if (els.recordsTitle) els.recordsTitle.textContent = "Tischprotokoll";
    if (els.recordsBody) els.recordsBody.innerHTML = "<p>Kein Tisch ausgewählt.</p>";
    els.recordsModal.classList.remove("hidden");
    return;
  }
  if (els.recordsTitle) {
    els.recordsTitle.textContent = `Tischprotokoll: ${table.name || table.id}`;
  }
  if (els.recordsBody) {
    els.recordsBody.innerHTML = "<p>Lade...</p>";
  }
  els.recordsModal.classList.remove("hidden");
  try {
    const res = await api("table_records", { tableid: table.id });
    renderTableRecords(res);
  } catch (e) {
    if (els.recordsBody) els.recordsBody.innerHTML = "<p>Fehler beim Laden.</p>";
  }
}

function renderTableRecords(res) {
  if (!els.recordsBody) return;
  if (!res || res.status !== "OK") {
    const msg = res?.msg ? escapeHtml(res.msg) : "Fehler beim Laden.";
    els.recordsBody.innerHTML = `<p>${msg}</p>`;
    return;
  }
  const records = Array.isArray(res.msg) ? res.msg : [];
  if (records.length === 0) {
    els.recordsBody.innerHTML = "<p>Keine Einträge.</p>";
    return;
  }
  let html = "<ul>";
  records.forEach(rec => {
    const time = escapeHtml(rec.time || "");
    const user = escapeHtml(rec.username || "-");
    const actionIdx = Number(rec.action);
    const action = escapeHtml(RECORD_ACTIONS[actionIdx] || rec.action || "");
    html += `<li>${time} ${user} - <b>${action}</b>:<br>`;
    html += "<ul>";
    (rec.prods || []).forEach(p => {
      const name = escapeHtml(p.name || "");
      const comment = escapeHtml(p.comment || "");
      const extras = escapeHtml(p.extras || "");
      html += `<li>${name}`;
      if (comment) html += ` [${comment}]`;
      if (extras) html += ` (${extras})`;
      html += "</li>";
    });
    html += "</ul></li>";
  });
  html += "</ul>";
  els.recordsBody.innerHTML = html;
}

function openLocalConfigModal() {
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Lokale Konfiguration";
  // Preset the POS-Name field with the current effective client name:
  // the configured name if set, otherwise the stable random device id (POS-xxxx).
  const presetPosName = (state.localConfig?.posName || "").trim() || ensureDeviceId();
  els.confirmBody.innerHTML = `
    <label class="toggle">
      <input type="checkbox" id="local-single-extra" ${state.localConfig?.singleExtraImmediate ? "checked" : ""} />
      <span>Ein extra sofort bestellen</span>
    </label>
    <div class="edit-row" style="margin-top:12px"><b>POS-Name</b></div>
    <input type="text" id="local-pos-name" value="${escapeHtml(presetPosName)}" maxlength="32"
           placeholder="z.B. Bar, Kasse1" style="width:100%" />
    <div class="edit-row" style="opacity:0.7;font-size:0.85em;margin-top:4px">
      Identifiziert diese Kasse beim Broker/Kundendisplay. Eine Änderung wird
      beim nächsten Login wirksam.
    </div>
  `;
  els.confirmActions.innerHTML = `
    <button class="ghost confirm-action" id="local-close">Schließen</button>
  `;
  els.confirmModal.classList.remove("hidden");
  els.confirmBody.querySelector("#local-single-extra").onchange = (e) => {
    state.localConfig.singleExtraImmediate = !!e.target.checked;
    saveLocalConfig();
  };
  const posNameInput = els.confirmBody.querySelector("#local-pos-name");
  const commitPosName = () => {
    // Store only. The name is read and sent to the broker at the next login
    // (registerBrokerClient runs after bootstrap). A changed name therefore
    // takes effect on the next login — no live re-registration.
    state.localConfig.posName = (posNameInput.value || "").trim();
    saveLocalConfig();
  };
  posNameInput.onchange = commitPosName;
  els.confirmActions.querySelector("#local-close").onclick = () => {
    commitPosName();
    els.confirmModal.classList.add("hidden");
  };
}

function setStartMessage(title, cart) {
  if (!els.startMessageBody) return;
  const list = (cart || []).map(c => `${c.unitamount}x ${c.name}`).join(", ");
  els.startMessageBody.textContent = `${title}${list ? ": " + list : ""}`;
}

async function loadTableLayout() {
  try {
    const res = await fetch("./table-layout.json", { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return data;
  } catch (_) {
    return null;
  }
}

function getTableCode(table, mapping) {
  if (!mapping) return null;
  const code = String(table.code || "").trim();
  if (code && mapping[code]) return code;
  const name = String(table.name || "");
  if (mapping[name]) return name;
  const keys = Object.keys(mapping);
  for (const k of keys) {
    if (k && name.includes(k)) return k;
  }
  return null;
}

function loadLocalConfig() {
  try {
    const raw = localStorage.getItem("modern_local_config");
    if (!raw) return { singleExtraImmediate: true, tableLayout: null, posName: "" };
    const parsed = JSON.parse(raw);
    return {
      singleExtraImmediate: parsed.singleExtraImmediate !== false,
      tableLayout: parsed.tableLayout || null,
      posName: typeof parsed.posName === "string" ? parsed.posName.trim() : ""
    };
  } catch (_) {
    return { singleExtraImmediate: true, tableLayout: null, posName: "" };
  }
}

function saveLocalConfig() {
  try {
    localStorage.setItem("modern_local_config", JSON.stringify(state.localConfig || { singleExtraImmediate: true, tableLayout: null, posName: "" }));
  } catch (_) {}
}

function updateTableLabelWidth() {
  const names = [];
  (state.rooms?.roomstables || []).forEach(r => r.tables.forEach(t => names.push(t.name || "")));
  if (names.length === 0) return;
  const meas = document.createElement("span");
  meas.style.position = "absolute";
  meas.style.visibility = "hidden";
  meas.style.fontWeight = "800";
  meas.style.fontSize = "20px";
  document.body.appendChild(meas);
  let max = 0;
  names.forEach(n => {
    meas.textContent = n;
    max = Math.max(max, meas.getBoundingClientRect().width);
  });
  document.body.removeChild(meas);
  state.maxTableLabelWidth = Math.min(Math.ceil(max) + 20, 260);
}

function normalizeMenuLink(link) {
  if (!link) return "#";
  let out = link;
  out = out.replace("/modern/", "/");
  out = out.replace(/^modern\//, "");
  if (out.startsWith("./")) out = out.slice(2);
  if (!out.startsWith("/") && !out.startsWith("http")) out = "/" + out;
  return out;
}

function buildKeyboard() {
  renderKeyboard();
}

function renderKeyboard() {
  if (!els.keyboard) return;
  const mode = state.keyboardMode;
  const rows = [];
  const pushRow = (labels, rowMode) => {
    rows.push(labels.map(label => {
      let key = label;
      if (rowMode === "num") {
        if (label === "a") key = "SWITCH_ALPHA";
        if (label === "#") key = "SWITCH_SYM";
      }
      if (rowMode === "alpha") {
        if (label === "ABC") key = "SWITCH_ABC";
        if (label === "#") key = "SWITCH_SYM";
      }
      if (rowMode === "sym") {
        if (label === "a") key = "SWITCH_ALPHA";
      }
      return { label, key };
    }));
  };

  if (mode === "num") {
    pushRow(["1", "2", "3"], "num");
    pushRow(["4", "5", "6"], "num");
    pushRow(["7", "8", "9"], "num");
    pushRow(["0", "a", "#"], "num");
  } else if (mode === "sym") {
    pushRow(["§", "!", "$", "+"], "sym");
    pushRow(["%", "&", "/", "-"], "sym");
    pushRow(["(", ")", "=", "#"], "sym");
    pushRow(["?", "_", "1", "a"], "sym");
  } else {
    const upper = mode === "alpha-upper";
    const letters = "abcdefghijklmnopqrstuvwxyz".split("");
    const alpha = upper ? letters.map(l => l.toUpperCase()) : letters;
    const full = alpha.concat(["1", "#"]);
    for (let i = 0; i < full.length; i += 4) {
      pushRow(full.slice(i, i + 4), "alpha");
    }
    pushRow(["ABC"], "alpha");
  }

  els.keyboard.innerHTML = "";
  rows.forEach(row => {
    const rowEl = document.createElement("div");
    rowEl.className = "keyboard-row";
    row.forEach(k => {
      const btn = document.createElement("button");
      btn.dataset.k = k.key;
      btn.textContent = k.label;
      rowEl.appendChild(btn);
    });
    els.keyboard.appendChild(rowEl);
  });

  els.keyboard.querySelectorAll("button").forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.k;
      if (key === "SWITCH_ALPHA") {
        state.keyboardMode = "alpha-lower";
        renderKeyboard();
        return;
      }
      if (key === "SWITCH_SYM") {
        state.keyboardMode = "sym";
        renderKeyboard();
        return;
      }
      if (key === "SWITCH_ABC") {
        state.keyboardMode = state.keyboardMode === "alpha-upper" ? "alpha-lower" : "alpha-upper";
        renderKeyboard();
        return;
      }
      els.loginPass.value += key;
    };
  });
}

function startPolling() {
  const interval = Math.max(10000, Number(state.clientPollMs || 120000));
  setInterval(async () => {
    try {
      const stateRes = await api("state", {});
      if (stateRes && stateRes.status === "OK" && stateRes.version) {
        const now = Date.now();
        if (state.lastServerVersion && state.lastServerVersion !== stateRes.version) {
          // State hash changed (order/payment activity) — refresh tables as broker fallback
          await refreshTables();
          if (state.selectedTable) {
            await fetchExistingOrders();
            renderOrderItems();
          }
          state.lastServerVersionAt = now;
        }
        if (!state.lastServerVersion) {
          state.lastServerVersionAt = now;
        }
        state.lastServerVersion = stateRes.version;
      }
    } catch (_) {}
  }, interval);
}

async function refreshTablesIfVisible() {
  if (!els.startScreen || els.startScreen.classList.contains("hidden")) return;
  await refreshTables();
}

async function refreshTables() {
  const t0 = Date.now();
  const data = await api("refresh_tables", {});
  if (data.status === "OK") {
    state.rooms = data.rooms;
    renderTables();
    state.lastSync = new Date().toLocaleTimeString();
    updateStatus();
    // Summary for debugging: how many tables have unpaid products after refresh.
    let tblCount = 0, unpaid = 0;
    (data.rooms?.roomstables || []).forEach(r => (r.tables || []).forEach(t => {
      tblCount++; unpaid += Number(t.unpaidprodcount || 0);
    }));
    const togoUnpaid = Number(data.rooms?.takeawayunpaidprodcount || 0);
    dbgU("refreshTables done in", (Date.now() - t0) + "ms",
         "| tables=", tblCount, "unpaidProds=", unpaid, "togoUnpaid=", togoUnpaid);
    return true;
  }
  dbgU("refreshTables NON-OK status=", data.status, "code=", data.code);
  return false;
}

async function refreshOrderIfVisible() {
  if (!els.orderScreen || els.orderScreen.classList.contains("hidden")) return;
  if (!state.selectedTable) return;
  await fetchExistingOrders();
  renderOrderItems();
}

// ====================================================================
// VOUCHER SYSTEM INTEGRATION
// ====================================================================

function isVoucherRedeem(name) {
  return VOUCHER_REDEEM_PATTERNS.some(p => name.includes(p));
}

function isVoucherSell(name) {
  return VOUCHER_SELL_PATTERNS.some(p => name.includes(p));
}

function isVoucherVariable(name) {
  return name.startsWith(VOUCHER_VARIABLE_PATTERN);
}

async function voucherApiCall(endpoint, body) {
  try {
    const res = await fetch(`${VOUCHER_API_URL}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    return await res.json();
  } catch (e) {
    return { success: false, result_code: "network_error", message: "Verbindung zum Gutschein-System fehlgeschlagen." };
  }
}

// --- Voucher Scanner ---

let voucherScanner = null;
let voucherScanning = false;

function startVoucherScanner() {
  if (voucherScanning) return;
  if (typeof Html5Qrcode === "undefined") {
    alert("QR-Scanner-Bibliothek nicht geladen.");
    return;
  }
  els.voucherScannerContainer.classList.remove("hidden");
  voucherScanner = new Html5Qrcode("voucher-qr-reader");
  voucherScanner.start(
    { facingMode: "environment" },
    { fps: 30, qrbox: { width: 200, height: 200 }, formatsToSupport: [0], videoConstraints: { facingMode: "environment",  advanced: [{ zoom: 2.0 }], width: { ideal: 1280 }, height: { ideal: 720 } } },
    (text) => {
      els.voucherNumberInput.value = text;
      stopVoucherScanner();
      checkVoucher();
    },
    () => {}
  ).catch(err => {
    els.voucherScannerContainer.classList.add("hidden");
    alert("Kamera nicht verfügbar: " + err);
  });
  voucherScanning = true;
}

function stopVoucherScanner() {
  if (voucherScanner) { voucherScanner.stop().catch(() => {}); voucherScanner = null; }
  els.voucherScannerContainer.classList.add("hidden");
  voucherScanning = false;
}

// --- HID scanner detection (Bluetooth barcode scanner) ---

let voucherHidBuffer = "";
let voucherHidTimer = null;

function handleVoucherHidInput(e) {
  // Only active when voucher modal is open and input is not focused
  if (els.voucherModal.classList.contains("hidden")) return;
  if (document.activeElement === els.voucherNumberInput) return;
  if (e.key === "Enter" && voucherHidBuffer.length >= 8) {
    els.voucherNumberInput.value = voucherHidBuffer;
    voucherHidBuffer = "";
    checkVoucher();
  } else if (e.key.length === 1) {
    voucherHidBuffer += e.key;
    clearTimeout(voucherHidTimer);
    voucherHidTimer = setTimeout(() => { voucherHidBuffer = ""; }, 100);
  }
}
document.addEventListener("keydown", handleVoucherHidInput);

// --- Redeem Modal ---

function openVoucherRedeemModal(prod) {
  state.voucherProd = prod;
  state.voucherMode = "redeem";
  const price = Math.abs(Number(prod.price || 0));
  state.voucherExpectedCents = Math.round(price * 100);

  els.voucherModalTitle.textContent = "Gutschein einlösen";
  els.voucherNumberInput.value = "";
  els.voucherInputSection.classList.remove("hidden");
  els.voucherResultSection.classList.add("hidden");
  els.voucherResult.innerHTML = "";
  els.voucherActions.innerHTML = `
    <button class="ghost" id="voucher-cancel">Abbrechen</button>
    <button class="primary" id="voucher-check">Prüfen</button>
  `;
  els.voucherModal.classList.remove("hidden");

  setTimeout(() => els.voucherNumberInput.focus(), 100);

  document.getElementById("voucher-cancel").onclick = closeVoucherModal;
  const voucherCheckBtnMain = document.getElementById("voucher-check");
  voucherCheckBtnMain.onclick = guardButton(voucherCheckBtnMain, checkVoucher);
  // Camera only works on HTTPS — hide button on HTTP
  if (window.location.protocol === "https:" || window.location.hostname === "localhost") {
    els.voucherScanBtn.style.display = "";
    els.voucherScanBtn.onclick = startVoucherScanner;
    els.voucherScanStop.onclick = stopVoucherScanner;
  } else {
    els.voucherScanBtn.style.display = "none";
  }

  els.voucherNumberInput.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); checkVoucher(); }
  };
}

function closeVoucherModal() {
  stopVoucherScanner();
  els.voucherModal.classList.add("hidden");
  state.voucherProd = null;
}

async function checkVoucher() {
  const input = els.voucherNumberInput.value.trim();
  if (!input) { alert("Bitte Gutscheinnummer eingeben."); return; }

  const body = { input };
  // Only send expected_amount if product has a non-zero price
  if (state.voucherExpectedCents > 0) {
    body.expected_amount_cents = state.voucherExpectedCents;
  }
  body.device_id = state.deviceId || "pos";

  const checkBtn = document.getElementById("voucher-check");
  if (checkBtn) checkBtn.disabled = true;
  const result = await voucherApiCall("/voucher/check", body);
  if (checkBtn) checkBtn.disabled = false;

  // Store the voucher's actual value from API response
  state.voucherCheckedAmountCents = result.amount_cents || 0;

  showVoucherCheckResult(result);
}

function showVoucherCheckResult(result) {
  els.voucherInputSection.classList.add("hidden");
  els.voucherResultSection.classList.remove("hidden");

  let cssClass = "voucher-ok";
  if (result.severity === "error" || result.severity === "alarm") cssClass = "voucher-error";
  else if (result.severity === "warning") cssClass = "voucher-warning";

  // Check for value mismatch (only when product has a fixed price)
  let valueMismatch = false;
  if (state.voucherExpectedCents > 0 && result.amount_cents && result.amount_cents !== state.voucherExpectedCents) {
    valueMismatch = true;
    cssClass = "voucher-error";
  }

  let html = `<div class="voucher-status ${cssClass}">
    <div class="voucher-status-text">${escapeHtml(valueMismatch ? "Wert stimmt nicht überein!" : (result.message || "Unbekannter Fehler"))}</div>`;
  if (result.voucher_number) html += `<div class="voucher-detail">Nr: ${result.voucher_number}</div>`;
  if (result.amount_display) html += `<div class="voucher-detail">Wert: ${escapeHtml(result.amount_display)}</div>`;
  if (result.issue_date) html += `<div class="voucher-detail">Datum: ${escapeHtml(result.issue_date)}</div>`;
  if (valueMismatch) {
    html += `<div class="voucher-detail">Hinweis: Bitte Gutschein mit passendem Wert verwenden oder wertfreien Gutschein-Artikel nutzen.</div>`;
  }
  html += `</div>`;
  els.voucherResult.innerHTML = html;

  // Allow redeem only if: can_redeem AND no value mismatch
  if (result.can_redeem && !valueMismatch) {
    els.voucherActions.innerHTML = `
      <button class="ghost" id="voucher-cancel">Abbrechen</button>
      <button class="ghost" id="voucher-back">Zurück</button>
      <button class="primary" id="voucher-redeem">Einlösen</button>
    `;
    els.voucherActions.querySelector("#voucher-cancel").onclick = closeVoucherModal;
    els.voucherActions.querySelector("#voucher-back").onclick = voucherBackToInput;
    const voucherRedeemBtn = els.voucherActions.querySelector("#voucher-redeem");
    voucherRedeemBtn.onclick = guardButton(voucherRedeemBtn, () => redeemVoucher());
  } else {
    els.voucherActions.innerHTML = `
      <button class="ghost" id="voucher-cancel">Schließen</button>
      <button class="ghost" id="voucher-back">Nochmal</button>
    `;
    els.voucherActions.querySelector("#voucher-cancel").onclick = closeVoucherModal;
    els.voucherActions.querySelector("#voucher-back").onclick = voucherBackToInput;
  }
}

function voucherBackToInput() {
  els.voucherInputSection.classList.remove("hidden");
  els.voucherResultSection.classList.add("hidden");
  els.voucherNumberInput.value = "";
  els.voucherActions.innerHTML = `
    <button class="ghost" id="voucher-cancel">Abbrechen</button>
    <button class="primary" id="voucher-check">Prüfen</button>
  `;
  els.voucherActions.querySelector("#voucher-cancel").onclick = closeVoucherModal;
  const voucherCheckBtn = els.voucherActions.querySelector("#voucher-check");
  voucherCheckBtn.onclick = guardButton(voucherCheckBtn, checkVoucher);
  setTimeout(() => els.voucherNumberInput.focus(), 100);
}

async function redeemVoucher() {
  const input = els.voucherNumberInput.value.trim();
  const result = await voucherApiCall("/voucher/redeem", {
    input,
    confirmed_warnings: true,
    device_id: state.deviceId || "pos"
  });

  if (result.success) {
    // Add to cart immediately — voucher is redeemed
    const prod = state.voucherProd;
    const prodPrice = Math.abs(Number(prod.price || 0));
    if (prodPrice === 0 && state.voucherCheckedAmountCents > 0) {
      const voucherPrice = "-" + (state.voucherCheckedAmountCents / 100).toFixed(2);
      const togo = state.selectedTable?.id === 0 ? 1 : 0;
      addToCartCustom(prod, [], "", 1, togo, voucherPrice, true);
    } else {
      quickAddProduct(prod);
    }

    // Show confirmation then close
    els.voucherResult.innerHTML = `<div class="voucher-status voucher-ok">
      <div class="voucher-status-text">${escapeHtml(result.message)}</div>
    </div>`;
    els.voucherActions.innerHTML = `<button class="primary" id="voucher-done">OK</button>`;
    els.voucherActions.querySelector("#voucher-done").onclick = () => {
      closeVoucherModal();
    };
  } else {
    els.voucherResult.innerHTML = `<div class="voucher-status voucher-error">
      <div class="voucher-status-text">${escapeHtml(result.message)}</div>
    </div>`;
    els.voucherActions.innerHTML = `<button class="ghost" id="voucher-cancel">Schließen</button>`;
    els.voucherActions.querySelector("#voucher-cancel").onclick = closeVoucherModal;
  }
}

// --- Sell Modal ---

function openVoucherSellModal(prod) {
  state.voucherProd = prod;
  state.voucherMode = "sell";
  const price = Math.abs(Number(prod.price || 0));

  if (price === 0) {
    // Zero-price product — ask user to enter amount first
    openVoucherSellAmountEntry(prod);
    return;
  }

  state.voucherSellAmountCents = Math.round(price * 100);
  openVoucherSellScan();
}

function openVoucherSellAmountEntry(prod) {
  // Use the price modal to enter amount, then proceed to scan
  state.priceEntry = { prod, raw: "", mode: "voucher-sell-amount" };
  els.priceTitle.textContent = "Gutscheinwert eingeben";
  els.priceValue.textContent = "0,00";
  els.priceModal.classList.remove("hidden");

  const originalConfirm = els.priceConfirm.onclick;
  const originalCancel = els.priceCancel.onclick;

  els.priceConfirm.onclick = () => {
    const value = parsePriceEntry(state.priceEntry);
    if (value <= 0) { alert("Bitte Wert eingeben"); return; }
    state.voucherSellAmountCents = Math.round(Math.abs(value) * 100);
    els.priceModal.classList.add("hidden");
    state.priceEntry = null;
    els.priceConfirm.onclick = originalConfirm;
    els.priceCancel.onclick = originalCancel;
    openVoucherSellScan();
  };
  els.priceCancel.onclick = () => {
    els.priceModal.classList.add("hidden");
    state.priceEntry = null;
    els.priceConfirm.onclick = originalConfirm;
    els.priceCancel.onclick = originalCancel;
  };
}

function openVoucherSellScan() {
  const amountDisplay = (state.voucherSellAmountCents / 100).toFixed(2).replace(".", ",");

  // Show input for scanning/entering voucher code
  els.voucherSellInfo.innerHTML = `
    <div class="voucher-sell-details">
      <p><strong>Wert:</strong> ${amountDisplay} €</p>
      <p><strong>Gültig ab:</strong> ${new Date().toLocaleDateString("de-DE")}</p>
    </div>
    <div class="voucher-input-row">
      <input type="text" id="voucher-sell-input" placeholder="Gutschein-Code scannen oder eingeben" autocomplete="off" inputmode="text" />
      <button type="button" class="voucher-scan-btn" id="voucher-sell-scan-btn">📷</button>
    </div>
    <div id="voucher-sell-scanner-container" class="hidden">
      <div id="voucher-sell-qr-reader"></div>
      <button type="button" class="ghost" id="voucher-sell-scan-stop">Scanner schließen</button>
    </div>
  `;
  els.voucherSellResult.classList.add("hidden");
  els.voucherSellResult.innerHTML = "";
  els.voucherSellActions.innerHTML = `
    <button class="ghost" id="voucher-sell-cancel">Abbrechen</button>
    <button class="primary" id="voucher-sell-confirm">Aktivieren</button>
  `;
  els.voucherSellModal.classList.remove("hidden");

  const sellInput = document.getElementById("voucher-sell-input");
  setTimeout(() => sellInput.focus(), 100);

  document.getElementById("voucher-sell-cancel").onclick = closeVoucherSellModal;
  document.getElementById("voucher-sell-confirm").onclick = () => activateVoucherSell();
  document.getElementById("voucher-sell-scan-btn").onclick = startVoucherSellScanner;
  document.getElementById("voucher-sell-scan-stop").onclick = stopVoucherSellScanner;

  sellInput.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); activateVoucherSell(); }
  };
}

let voucherSellScanner = null;
let voucherSellScanning = false;

function startVoucherSellScanner() {
  if (voucherSellScanning) return;
  if (typeof Html5Qrcode === "undefined") { alert("QR-Scanner nicht geladen."); return; }
  const container = document.getElementById("voucher-sell-scanner-container");
  container.classList.remove("hidden");
  voucherSellScanner = new Html5Qrcode("voucher-sell-qr-reader");
  voucherSellScanner.start(
    { facingMode: "environment" },
    { fps: 30, qrbox: { width: 200, height: 200 }, formatsToSupport: [0], videoConstraints: { facingMode: "environment",  advanced: [{ zoom: 2.0 }], width: { ideal: 1280 }, height: { ideal: 720 } } },
    (text) => {
      document.getElementById("voucher-sell-input").value = text;
      stopVoucherSellScanner();
      activateVoucherSell();
    },
    () => {}
  ).catch(err => {
    container.classList.add("hidden");
    alert("Kamera nicht verfügbar: " + err);
  });
  voucherSellScanning = true;
}

function stopVoucherSellScanner() {
  if (voucherSellScanner) { voucherSellScanner.stop().catch(() => {}); voucherSellScanner = null; }
  const container = document.getElementById("voucher-sell-scanner-container");
  if (container) container.classList.add("hidden");
  voucherSellScanning = false;
}

function closeVoucherSellModal() {
  stopVoucherSellScanner();
  els.voucherSellModal.classList.add("hidden");
  state.voucherProd = null;
}

async function activateVoucherSell() {
  const input = document.getElementById("voucher-sell-input").value.trim();
  if (!input) { alert("Bitte Gutschein-Code scannen oder eingeben."); return; }

  const confirmBtn = document.getElementById("voucher-sell-confirm");
  if (confirmBtn) confirmBtn.disabled = true;

  const result = await voucherApiCall("/voucher/activate", {
    input,
    amount_cents: state.voucherSellAmountCents,
    valid_from: new Date().toISOString().slice(0, 10),
    source: "paper_code",
    device_id: state.deviceId || "pos"
  });

  if (confirmBtn) confirmBtn.disabled = false;

  if (result.success) {
    // Add to cart with the activation amount (not the product's zero price)
    const sellPrice = (state.voucherSellAmountCents / 100).toFixed(2);
    const togo = state.selectedTable?.id === 0 ? 1 : 0;
    addToCartCustom(state.voucherProd, [], "", 1, togo, sellPrice, true);

    // Show confirmation (user can note down the number, closing is safe)
    els.voucherSellResult.classList.remove("hidden");
    els.voucherSellResult.innerHTML = `<div class="voucher-status voucher-ok">
      <div class="voucher-status-text">${escapeHtml(result.message || "Gutschein aktiviert!")}</div>
      ${result.voucher_number ? `<div class="voucher-detail voucher-number-large">Nr: <strong>${result.voucher_number}</strong></div>` : ""}
      ${result.code ? `<div class="voucher-detail">Code: ${escapeHtml(result.code)}</div>` : ""}
    </div>`;
    els.voucherSellActions.innerHTML = `<button class="primary" id="voucher-sell-done">OK</button>`;
    document.getElementById("voucher-sell-done").onclick = () => {
      closeVoucherSellModal();
    };
  } else {
    els.voucherSellResult.classList.remove("hidden");
    els.voucherSellResult.innerHTML = `<div class="voucher-status voucher-error">
      <div class="voucher-status-text">${escapeHtml(result.message || "Aktivierung fehlgeschlagen")}</div>
    </div>`;
    // Allow retry
    if (confirmBtn) confirmBtn.disabled = false;
  }
}

// --- Variable price voucher (XXX Gutschein) ---

function openPriceModalVoucher(prod) {
  state.voucherVariableProd = prod;
  openPriceModal(prod);
  // Mark as voucher mode so default handler skips
  if (state.priceEntry) state.priceEntry.mode = "voucher-variable";

  // Override the confirm button to route to voucher flow
  const confirmBtn = document.getElementById("price-confirm");
  const originalHandler = confirmBtn.onclick;
  confirmBtn.onclick = () => {
    const price = parsePriceEntry(state.priceEntry);
    if (price === 0) { alert("Bitte einen Wert eingeben."); return; }

    els.priceModal.classList.add("hidden");

    // Create a temporary product with the entered price
    const tempProd = { ...prod, price: Math.abs(price) };

    if (price < 0) {
      // Negative = redeem
      openVoucherRedeemModal(tempProd);
    } else {
      // Positive = sell
      openVoucherSellModal(tempProd);
    }
    state.voucherVariableProd = null;

    // Restore original handler for next non-voucher use
    confirmBtn.onclick = originalHandler;
  };
}

// ====================================================================

// ====================================================================
// ZVT PAYMENT TERMINAL INTEGRATION (Client-side)
// ====================================================================

/**
 * Send a message to the broker WebSocket (helper).
 */
function sendBrokerMessage(msg) {
  if (state.brokerWs && state.brokerWs.readyState === WebSocket.OPEN) {
    state.brokerWs.send(JSON.stringify(msg));
  }
}

/**
 * Generate a UUID v4 (works on non-HTTPS origins where crypto.randomUUID is unavailable).
 */
function generateUUID() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  // Fallback for non-secure contexts
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/**
 * Determine if a payment method is a card payment (triggers ZVT if terminal selected).
 * Payment IDs 2+ are typically card-based (EC, Kreditkarte, etc).
 * Payment ID 1 is usually "Bar" (cash).
 */
function isCardPayment(paymentId) {
  return paymentId >= 2;
}

/**
 * A terminal counts as reachable/usable if it is AVAILABLE or BUSY. BUSY only
 * means an open session (locally occupied) — it is still a present, usable
 * terminal. OFFLINE/SUSPECT do not count.
 */
function hasReachableTerminal() {
  return (state.terminals || []).some(t => t.status === "AVAILABLE" || t.status === "BUSY");
}

/**
 * Warn when the user triggers a card payment (or its Bondruck) while no card
 * terminal is selected but at least one is reachable. "Weiter OHNE" proceeds
 * without a terminal (runs onProceed); "Terminal wählen" just closes the popup
 * and returns to the cashier so a terminal can be picked.
 */
function showNoTerminalSelectedPopup(onProceed) {
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Kein Kartenterminal ausgewählt";
  els.confirmBody.innerHTML = `<p>Kein Kartenterminal ausgewählt, Terminals sind verfügbar.</p>`;
  els.confirmActions.innerHTML = `
    <button class="ghost" id="nts-without">Weiter OHNE</button>
    <button class="primary" id="nts-select">Terminal wählen</button>
  `;
  els.confirmModal.classList.remove("hidden");
  document.getElementById("nts-without").onclick = () => {
    els.confirmModal.classList.add("hidden");
    if (typeof onProceed === "function") onProceed();
  };
  document.getElementById("nts-select").onclick = () => {
    // Just close and go back to the cashier form so a terminal can be picked.
    els.confirmModal.classList.add("hidden");
  };
}

/**
 * Trigger manual terminal discovery (full network scan) via broker,
 * after a confirmation dialog. The broker replies with DISCOVERY_COMPLETE.
 */
function triggerTerminalScan() {
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) {
    showWarnPopup("Broker nicht verbunden");
    return;
  }
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Terminals suchen";
  els.confirmBody.innerHTML = `<p>Vollständigen Netzwerk-Scan nach Kartenterminals jetzt starten?</p>`;
  els.confirmActions.innerHTML = `
    <button class="ghost" id="scan-cancel">Abbrechen</button>
    <button class="primary" id="scan-go">Jetzt suchen</button>
  `;
  els.confirmModal.classList.remove("hidden");
  document.getElementById("scan-cancel").onclick = () => els.confirmModal.classList.add("hidden");
  document.getElementById("scan-go").onclick = () => {
    state.brokerWs.send(JSON.stringify({ type: "TRIGGER_DISCOVERY" }));
    els.confirmTitle.textContent = "Terminals suchen";
    els.confirmBody.innerHTML = `<p>Suche läuft…</p>`;
    els.confirmActions.innerHTML = `<button class="ghost" id="scan-close">Schließen</button>`;
    document.getElementById("scan-close").onclick = () => els.confirmModal.classList.add("hidden");
  };
}

/**
 * Show the result of a completed terminal scan (DISCOVERY_COMPLETE).
 */
function showTerminalScanResult(terminals) {
  if (els.confirmModal.classList.contains("hidden")) return; // dialog already dismissed
  els.confirmTitle.textContent = "Terminals gefunden";
  const list = (terminals || []).map(t =>
    `<div>${escapeHtml(t.name || t.id)} — ${escapeHtml(t.status || "")}</div>`
  ).join("") || "<div>Keine Terminals gefunden.</div>";
  els.confirmBody.innerHTML = `<div class="scan-result">${list}</div>`;
  els.confirmActions.innerHTML = `<button class="primary" id="scan-done">OK</button>`;
  document.getElementById("scan-done").onclick = () => els.confirmModal.classList.add("hidden");
}

// --- Kartenterminals Tagesabschluss (End-of-Day / ZVT 06 50) ---

// Tracks the EOD progress dialog so broker events (EOD_PROGRESS / EOD_RESULT /
// EOD_ALL_DONE) can update it. mode: "single" | "all".
const eodState = { active: false, mode: null, progress: {} };

const EOD_STATUS_TEXT = {
  SUCCESS: "Erfolgreich",
  REJECTED: "Abgelehnt",
  FAILED: "Fehlgeschlagen",
  UNCERTAIN: "Unbestätigt — bitte Terminalstatus prüfen",
  OFFLINE: "Nicht erreichbar",
  BUSY: "Beschäftigt",
  BLOCKED: "Gesperrt — offene Kartenvorgänge zuerst klären"
};

/**
 * Open the EOD selection popup: [Alle] + one button per terminal + [Abbruch].
 * Abbruch only closes; no ZVT command is sent yet (spec §1, §22).
 */
function openEodModal() {
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) {
    showWarnPopup("Broker nicht verbunden");
    return;
  }
  const terminals = state.terminals || [];
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Kartenterminals Tagesabschluss";
  const termBtns = terminals.map(t =>
    `<button class="menu-btn eod-term-btn" data-eod-tid="${escapeHtml(t.id)}" style="display:block;width:100%;margin:4px 0;">${escapeHtml(t.name || t.id)}</button>`
  ).join("");
  els.confirmBody.innerHTML = `
    <p>Für welche Kartenterminals soll der Tagesabschluss durchgeführt werden?</p>
    <div class="eod-choice">
      <button class="primary eod-all-btn" data-eod-all="1" style="display:block;width:100%;margin:4px 0;">Alle</button>
      ${termBtns || "<p>Keine Terminals konfiguriert.</p>"}
    </div>
  `;
  els.confirmActions.innerHTML = `<button class="ghost" id="eod-cancel">Abbruch</button>`;
  els.confirmModal.classList.remove("hidden");
  document.getElementById("eod-cancel").onclick = () => els.confirmModal.classList.add("hidden");
  els.confirmBody.querySelectorAll("[data-eod-tid]").forEach(b => {
    b.onclick = () => startEod("single", b.dataset.eodTid, b.textContent);
  });
  const allBtn = els.confirmBody.querySelector("[data-eod-all]");
  if (allBtn) allBtn.onclick = () => startEod("all", null, null);
}

/**
 * Send the EOD command and switch to the progress dialog. Once sent, the UI
 * offers NO cancel (spec §22) — closing the page does not stop the backend.
 */
function startEod(mode, terminalId, terminalName) {
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) {
    showWarnPopup("Broker nicht verbunden");
    return;
  }
  eodState.active = true;
  eodState.mode = mode;
  eodState.progress = {};

  if (mode === "all") {
    (state.terminals || []).forEach(t => { eodState.progress[t.id] = { name: t.name, status: "wartet" }; });
    state.brokerWs.send(JSON.stringify({ type: "TERMINAL_EOD_ALL" }));
  } else {
    eodState.progress[terminalId] = { name: terminalName || terminalId, status: "läuft" };
    state.brokerWs.send(JSON.stringify({ type: "TERMINAL_EOD", terminalId }));
  }
  renderEodProgress(false);
}

/**
 * Render the EOD progress / result dialog from eodState.progress.
 */
function renderEodProgress(done) {
  els.confirmTitle.textContent = done ? "Kartenterminals Tagesabschluss beendet" : "Kartenterminals Tagesabschluss";
  const rows = Object.keys(eodState.progress).map(id => {
    const p = eodState.progress[id];
    const label = EOD_STATUS_TEXT[p.status] || p.status;
    return `<div class="eod-row"><b>${escapeHtml(p.name || id)}</b>: ${escapeHtml(label)}</div>`;
  }).join("") || "<div>—</div>";
  const note = done ? "" : `<p style="color:var(--muted);font-size:14px;">Der Tagesabschluss kann mehrere Minuten dauern. Terminal und Anwendung währenddessen nicht ausschalten.</p>`;
  els.confirmBody.innerHTML = `<div class="eod-progress">${rows}</div>${note}`;
  els.confirmActions.innerHTML = done ? `<button class="primary" id="eod-close">Schließen</button>` : "";
  els.confirmModal.classList.remove("hidden");
  if (done) {
    const btn = document.getElementById("eod-close");
    if (btn) btn.onclick = () => { eodState.active = false; els.confirmModal.classList.add("hidden"); };
  }
}

function handleEodProgress(payload) {
  if (!eodState.active) return;
  const id = payload.terminalId;
  if (!id) return;
  if (!eodState.progress[id]) eodState.progress[id] = { name: payload.terminalName || id };
  eodState.progress[id].name = payload.terminalName || eodState.progress[id].name;
  eodState.progress[id].status = payload.phase === "running" ? "läuft" : (payload.status || "fertig");
  renderEodProgress(false);
}

function handleEodResult(payload) {
  // Single-terminal result.
  if (!eodState.active) return;
  const id = payload.terminalId;
  if (id) eodState.progress[id] = { name: payload.terminalName || id, status: payload.status };
  renderEodProgress(true);
}

function handleEodAllDone(payload) {
  if (!eodState.active) return;
  (payload.results || []).forEach(r => {
    eodState.progress[r.terminalId] = { name: r.terminalName || r.terminalId, status: r.status };
  });
  renderEodProgress(true);
}

// --- Card receipts (Kartenbelege) reprint menu ---

const cardReceiptsState = { filter: "merchant", items: [] };

/**
 * Open the Kartenbelege popup and request the receipt list from the broker.
 */
function openCardReceiptsModal() {
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) {
    showWarnPopup("Broker nicht verbunden");
    return;
  }
  cardReceiptsState.filter = "merchant";
  cardReceiptsState.items = [];
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Kartenbelege";
  els.confirmBody.innerHTML = `<p>Belege werden geladen…</p>`;
  els.confirmActions.innerHTML = `<button class="ghost" id="cr-close">Schließen</button>`;
  els.confirmModal.classList.remove("hidden");
  document.getElementById("cr-close").onclick = () => els.confirmModal.classList.add("hidden");
  state.brokerWs.send(JSON.stringify({ type: "LIST_CARD_RECEIPTS" }));
}

/**
 * Render the card-receipts list (called on CARD_RECEIPT_LIST).
 */
function renderCardReceipts(items) {
  if (els.confirmModal.classList.contains("hidden")) return;
  if (Array.isArray(items)) cardReceiptsState.items = items;
  const filter = cardReceiptsState.filter;
  const fmtAmt = (m) => (m == null ? "" : (m / 100).toFixed(2).replace(".", ",") + " €");
  const fmtTime = (iso) => { try { const d = new Date(iso); return d.toLocaleString("de-DE"); } catch (_) { return iso || ""; } };
  const rows = cardReceiptsState.items
    .filter(e => filter === "merchant" ? e.hasMerchant : e.hasCustomer)
    .map(e => {
      const x = v2ReceiptRowExtras(e);   // v2 only: Storno button / state (empty for v1)
      return `
      <div class="cr-row">
        <div class="cr-info">${fmtTime(e.timestamp)} · ${fmtAmt(e.amountMinor)} · ${escapeHtml(e.cardName || "")}${x.label}</div>
        <div class="cr-actions">
          <button class="ghost cr-print" data-id="${escapeHtml(e.id)}">Drucken</button>
          ${x.button}
          ${filter === "merchant" ? `<button class="ghost cr-del" data-id="${escapeHtml(e.id)}">Löschen</button>` : ""}
        </div>
      </div>`;
    }).join("") || "<div>Keine Belege.</div>";

  const merchActive = filter === "merchant" ? "active" : "";
  const custActive = filter === "customer" ? "active" : "";
  els.confirmTitle.textContent = "Kartenbelege";
  els.confirmBody.innerHTML = `
    <div class="cr-filter">
      <button class="cr-tab ${merchActive}" data-filter="merchant">Händler</button>
      <button class="cr-tab ${custActive}" data-filter="customer">Kunde</button>
    </div>
    <div class="cr-list">${rows}</div>
  `;
  els.confirmActions.innerHTML = `
    ${filter === "merchant" ? `<button class="primary" id="cr-printall">Alle drucken</button>` : ""}
    ${state.payV2 ? `<button class="ghost" id="cr-open-items">Offene Vorgänge${v2OpenCount() ? " (" + v2OpenCount() + ")" : ""}</button>` : ""}
    <button class="ghost" id="cr-close">Schließen</button>
  `;
  els.confirmBody.querySelectorAll(".cr-storno").forEach(b => b.onclick = () => {
    const entry = cardReceiptsState.items.find(x => x.id === b.dataset.id);
    if (entry) v2ConfirmReversal(entry);
  });
  const openItems = document.getElementById("cr-open-items");
  if (openItems) openItems.onclick = () => v2OpenUnresolvedList();

  els.confirmBody.querySelectorAll(".cr-tab").forEach(b => b.onclick = () => {
    cardReceiptsState.filter = b.dataset.filter;
    renderCardReceipts();
  });
  els.confirmBody.querySelectorAll(".cr-print").forEach(b => b.onclick = () => {
    state.brokerWs.send(JSON.stringify({ type: "PRINT_CARD_RECEIPT", id: b.dataset.id, copyType: cardReceiptsState.filter }));
    showStatusMessage("Beleg wird gedruckt…");
  });
  els.confirmBody.querySelectorAll(".cr-del").forEach(b => b.onclick = () => {
    state.brokerWs.send(JSON.stringify({ type: "DELETE_MERCHANT_RECEIPT", id: b.dataset.id }));
  });
  const printAll = document.getElementById("cr-printall");
  if (printAll) printAll.onclick = () => {
    els.confirmBody.innerHTML = `<p>Alle Händlerbelege werden gedruckt…</p>`;
    els.confirmActions.innerHTML = `<button class="ghost" id="cr-close">Schließen</button>`;
    document.getElementById("cr-close").onclick = () => els.confirmModal.classList.add("hidden");
    state.brokerWs.send(JSON.stringify({ type: "PRINT_ALL_MERCHANT" }));
  };
  const close = document.getElementById("cr-close");
  if (close) close.onclick = () => els.confirmModal.classList.add("hidden");
}

/**
 * Execute the normal OrderSprinter paydesk_pay after terminal confirmation.
 */
async function executePaydeskPay(paymentId, printBon) {
  await paydeskPay(paymentId, printBon);
}

/**
 * Render terminal selector buttons in the paydesk payment area.
 * Shows toggle buttons for each terminal (max 1 selected, 0 = manual mode).
 */
function renderTerminalSelector() {
  if (!state.zvtEnabled || !els.paydeskPayments) return;

  // Find or create terminal selector container
  let container = document.getElementById("zvt-terminal-selector");
  if (!container) {
    container = document.createElement("div");
    container.id = "zvt-terminal-selector";
    container.className = "zvt-terminal-selector";
    // Insert before the payment buttons
    els.paydeskPayments.parentNode.insertBefore(container, els.paydeskPayments);
  }

  // If selected terminal went offline, clear selection
  if (state.selectedTerminal) {
    const t = state.terminals.find(t => t.id === state.selectedTerminal.id);
    if (!t || t.status === "OFFLINE") {
      state.selectedTerminal = null;
      clearTerminalSelection();
    }
  }

  // Render buttons
  if (state.terminals.length === 0) {
    container.innerHTML = "";
    return;
  }

  container.innerHTML = `<div class="zvt-terminal-label">Terminal:</div>` +
    state.terminals.map(t => {
      const isSelected = state.selectedTerminal && state.selectedTerminal.id === t.id;
      const isAvailable = t.status === "AVAILABLE";
      const isBusy = t.status === "BUSY";
      const statusClass = isAvailable ? "zvt-available" : (isBusy ? "zvt-busy" : "zvt-offline");
      const selectedClass = isSelected ? "zvt-selected" : "";
      const disabled = !isAvailable && !isSelected ? "disabled" : "";
      return `<button class="zvt-terminal-btn ${statusClass} ${selectedClass}" data-terminal-id="${t.id}" ${disabled}>${t.name}</button>`;
    }).join("");

  container.querySelectorAll(".zvt-terminal-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const tid = btn.dataset.terminalId;
      const terminal = state.terminals.find(t => t.id === tid);
      if (!terminal) return;

      if (state.selectedTerminal && state.selectedTerminal.id === tid) {
        // Deselect (back to manual)
        state.selectedTerminal = null;
        clearTerminalSelection();
      } else if (terminal.status === "AVAILABLE") {
        // Select this terminal
        state.selectedTerminal = { id: terminal.id, name: terminal.name };
        saveTerminalSelection(terminal.id);
      }
      renderTerminalSelector();
    });
  });
  if (state.payV2) v2RenderBadge();
}

function saveTerminalSelection(terminalId) {
  try { localStorage.setItem("zvt_selected_terminal", terminalId); } catch (_) {}
}

function loadTerminalSelection() {
  try {
    return localStorage.getItem("zvt_selected_terminal") || null;
  } catch (_) {}
  return null;
}

function restoreTerminalSelection() {
  if (state.selectedTerminal) return; // Already selected
  const savedId = loadTerminalSelection();
  if (!savedId) return;
  const t = state.terminals.find(t => t.id === savedId);
  if (t && t.status === "AVAILABLE") {
    state.selectedTerminal = { id: t.id, name: t.name };
  }
}

function clearTerminalSelection() {
  try { localStorage.removeItem("zvt_selected_terminal"); } catch (_) {}
}

/**
 * Initiate card payment via ZVT terminal.
 * Shows payment dialog with amount entry BEFORE sending to terminal.
 */
function startTerminalPayment(amountMinor, paymentId, printBon) {
  if (!state.selectedTerminal) {
    return false;
  }
  // broker runs payment engine v2: journal-backed flow (see "Payment engine v2" below)
  if (state.payV2) return startPaymentV2(amountMinor, paymentId, printBon);
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) {
    alert("Broker nicht verbunden");
    return false;
  }

  state.paymentInProgress = {
    requestId: null, // assigned when "Zahlen" is tapped
    amountMinor,
    terminalId: state.selectedTerminal.id,
    terminalName: state.selectedTerminal.name,
    paymentId,
    printBon,
    // Carry the cashier-form receipt selections so the post-payment Belege
    // popup can pre-select them: printBon = "Bondruck" (Kassenbon), host =
    // "Bewirtungsbeleg". Captured once at start; survives cancel/retry.
    host: !!state.paydeskHost,
    state: "AMOUNT_ENTRY",
    originalAmount: amountMinor,
    sentToTerminal: false
  };

  showPaymentAmountDialog();

  // Send customer display update
  sendBrokerMessage({ type: "DISPLAY_UPDATE", mode: "payment", payload: {
    state: "amount_entry",
    amount: (amountMinor / 100).toFixed(2)
  }});

  return true;
}

/**
 * Show payment dialog — Step 1: Amount entry with numpad.
 */
function showPaymentAmountDialog() {
  const p = state.paymentInProgress;
  if (!p) return;

  const billAmount = (p.originalAmount / 100).toFixed(2).replace(".", ",");
  els.confirmTitle.textContent = "Kartenzahlung";
  els.confirmBody.innerHTML = `
    <div class="zvt-payment-dialog">
      <div class="zvt-payment-label">Rechnungsbetrag: ${billAmount} €</div>
      <div class="zvt-payment-amount-input">
        <div class="zvt-amount-display" id="zvt-amount-display"></div>
      </div>
      <div class="zvt-amount-keypad">
        <div class="keyboard-row"><button type="button" data-k="1">1</button><button type="button" data-k="2">2</button><button type="button" data-k="3">3</button></div>
        <div class="keyboard-row"><button type="button" data-k="4">4</button><button type="button" data-k="5">5</button><button type="button" data-k="6">6</button></div>
        <div class="keyboard-row"><button type="button" data-k="7">7</button><button type="button" data-k="8">8</button><button type="button" data-k="9">9</button></div>
        <div class="keyboard-row"><button type="button" data-k="0">0</button><button type="button" data-k=",">,</button><button type="button" data-k="back">←</button></div>
      </div>
      <div class="zvt-payment-terminal">${escapeHtml(p.terminalName)}</div>
    </div>
  `;
  els.confirmActions.innerHTML = `
    <button class="ghost" id="zvt-pay-cancel">Abbrechen</button>
    <button class="primary" id="zvt-pay-send">Zahlen</button>
  `;
  els.confirmModal.classList.remove("hidden");

  // Amount input state
  let amountInput = "";
  const display = document.getElementById("zvt-amount-display");
  display.textContent = "Betrag eingeben oder leer = " + billAmount + " €";

  // Keypad handlers
  els.confirmBody.querySelectorAll("[data-k]").forEach(btn => {
    btn.onclick = () => {
      const k = btn.dataset.k;
      if (k === "back") {
        amountInput = amountInput.slice(0, -1);
      } else {
        amountInput += k;
      }
      display.textContent = amountInput ? amountInput + " €" : "Betrag eingeben oder leer = " + billAmount + " €";
      // Update customer display live
      const showAmount = amountInput ? amountInput : billAmount;
      sendBrokerMessage({ type: "DISPLAY_UPDATE", mode: "payment", payload: {
        state: "amount_entry",
        amount: showAmount
      }});
    };
  });

  document.getElementById("zvt-pay-cancel").onclick = () => {
    state.paymentInProgress = null;
    els.confirmModal.classList.add("hidden");
    sendBrokerMessage({ type: "DISPLAY_IDLE" });
  };

  document.getElementById("zvt-pay-send").onclick = (ev) => {
    const sendBtn = ev.currentTarget;
    // Ignore repeat taps once a payment has already been sent to the terminal
    if (sendBtn && sendBtn.dataset && sendBtn.dataset.busy === "1") return;
    // Determine final amount
    let finalAmountMinor;
    if (amountInput === "") {
      finalAmountMinor = p.originalAmount;
    } else {
      const parsed = parseFloat(amountInput.replace(",", "."));
      if (isNaN(parsed) || parsed <= 0) {
        alert("Ungültiger Betrag");
        return;
      }
      finalAmountMinor = Math.round(parsed * 100);
      if (finalAmountMinor < p.originalAmount) {
        alert("Betrag darf nicht kleiner als Rechnungsbetrag sein");
        return;
      }
    }

    // Validated — make the button untouchable so the payment can't be sent twice
    setButtonBusy(sendBtn, true);

    // Now send to terminal
    p.amountMinor = finalAmountMinor;
    p.requestId = generateUUID();
    p.sentToTerminal = true;
    p.state = "SENT";

    state.brokerWs.send(JSON.stringify({
      type: "PAYMENT_REQUEST",
      requestId: p.requestId,
      amountMinor: finalAmountMinor,
      currency: "EUR",
      terminalId: p.terminalId,
      orderId: null
    }));

    showPaymentProcessingDialog();
  };
}

/**
 * Show payment processing dialog — Step 2: Waiting for terminal.
 */
function showPaymentProcessingDialog() {
  const p = state.paymentInProgress;
  if (!p) return;

  const amountStr = (p.amountMinor / 100).toFixed(2).replace(".", ",");
  els.confirmTitle.textContent = "Kartenzahlung";
  els.confirmBody.innerHTML = `
    <div class="zvt-payment-dialog">
      <div class="zvt-payment-amount">${amountStr} €</div>
      <div class="zvt-payment-terminal">${escapeHtml(p.terminalName)}</div>
      <div class="zvt-payment-status" id="zvt-payment-status">Wird an Terminal gesendet...</div>
    </div>
  `;
  els.confirmActions.innerHTML = `
    <button class="ghost" id="zvt-pay-cancel">Abbrechen</button>
  `;
  els.confirmModal.classList.remove("hidden");

  document.getElementById("zvt-pay-cancel").onclick = cancelTerminalPayment;

  // Customer display
  sendBrokerMessage({ type: "DISPLAY_UPDATE", mode: "payment", payload: {
    state: "waiting_card",
    amount: amountStr
  }});
}

/**
 * Handle payment status updates from broker.
 */
function handlePaymentStatus(payload) {
  if (!state.paymentInProgress) return;
  if (payload.requestId !== state.paymentInProgress.requestId) return;

  state.paymentInProgress.state = payload.state;

  const statusEl = document.getElementById("zvt-payment-status");
  if (!statusEl) return;

  if (payload.state === "IN_PROGRESS" || payload.state === "VERIFYING_TERMINAL" || payload.state === "REGISTERING") {
    statusEl.textContent = "Bitte Karte am Terminal vorhalten...";
    // Disable cancel once terminal is actively processing
    const cancelBtn = document.getElementById("zvt-pay-cancel");
    if (cancelBtn) cancelBtn.textContent = "Abbrechen (Versuch)";
  } else if (payload.error === "TERMINAL_BUSY") {
    statusEl.textContent = "Terminal belegt — bitte warten";
    els.confirmActions.innerHTML = `
      <button class="ghost" id="zvt-pay-cancel">Abbrechen</button>
      <button class="primary" id="zvt-pay-retry">Nochmal</button>
      <button class="ghost" id="zvt-pay-change-terminal">Anderes Terminal</button>
    `;
    document.getElementById("zvt-pay-cancel").onclick = closePaymentDialog;
    document.getElementById("zvt-pay-retry").onclick = retryPayment;
    document.getElementById("zvt-pay-change-terminal").onclick = showTerminalPicker;
  } else if (payload.error === "TERMINAL_UNAVAILABLE" || payload.error === "TERMINAL_OFFLINE") {
    statusEl.textContent = "Terminal nicht erreichbar";
    els.confirmActions.innerHTML = `
      <button class="ghost" id="zvt-pay-cancel">Abbrechen</button>
      <button class="ghost" id="zvt-pay-change-terminal">Anderes Terminal</button>
    `;
    document.getElementById("zvt-pay-cancel").onclick = closePaymentDialog;
    document.getElementById("zvt-pay-change-terminal").onclick = showTerminalPicker;
  } else if (payload.state === "FAILED") {
    statusEl.textContent = `Fehler: ${payload.error || "Unbekannt"}`;
    els.confirmActions.innerHTML = `<button class="primary" id="zvt-pay-close">OK</button>`;
    document.getElementById("zvt-pay-close").onclick = closePaymentDialog;
  }
}

/**
 * Handle final payment result from broker.
 * Takes priority over any open dialog (including "change amount" numpad).
 */
function handlePaymentResult(payload) {
  if (!state.paymentInProgress) return;
  if (payload.requestId !== state.paymentInProgress.requestId) return;

  const p = state.paymentInProgress;

  // Close price modal if "change amount" was open — payment result takes priority
  if (els.priceModal && !els.priceModal.classList.contains("hidden")) {
    els.priceModal.classList.add("hidden");
    state.priceEntry = null;
  }

  if (payload.state === "SUCCESS") {
    // Payment successful — show success + customer receipt prompt
    const hasCustomerReceipt = payload.receipts?.customerReceiptAvailable;
    els.confirmBody.innerHTML = `
      <div class="zvt-payment-dialog">
        <div class="zvt-payment-success">✓ Zahlung erfolgreich</div>
        <div class="zvt-payment-amount">${(p.amountMinor / 100).toFixed(2).replace(".", ",")} €</div>
      </div>
    `;

    // Automation: if Bewirtungsbeleg was already selected on the cashier form,
    // there is nothing to ask — a Bewirtung sale always prints all papers.
    // Skip the popup and finalize directly with all three selected (a
    // successful card payment always has a card receipt to print).
    if (p.host) {
      finalizeWithReceipts(p, { karte: true, kassenbon: true, bewirtung: true });
      return;
    }

    // Otherwise show the receipt-selection popup: choose which papers to print.
    //  - Kartenbeleg  : the card customer receipt (pulled from the terminal)
    //  - Kassenbon     : the OrderSprinter bill receipt
    //  - Bewirtungsbeleg: hospitality receipt; forces Kassenbon on
    showReceiptChoicePopup(p, !!hasCustomerReceipt);
  } else if (payload.state === "DECLINED") {
    els.confirmBody.innerHTML = `
      <div class="zvt-payment-dialog">
        <div class="zvt-payment-declined">✗ Zahlung abgelehnt</div>
      </div>
    `;
    els.confirmActions.innerHTML = `<button class="primary" id="zvt-pay-close">OK</button>`;
    document.getElementById("zvt-pay-close").onclick = closePaymentDialog;
  } else if (payload.state === "CANCELLED") {
    // Cancelled at the terminal — go back to the amount numpad so the amount
    // can be changed (e.g. add tip) and re-sent, rather than dropping to the
    // cashier form. The numpad's Abbrechen still closes fully.
    returnToAmountEntry();
  } else if (payload.state === "UNKNOWN") {
    els.confirmBody.innerHTML = `
      <div class="zvt-payment-dialog">
        <div class="zvt-payment-unknown">⚠ Zahlungsstatus unklar</div>
        <p>Bitte am Terminal prüfen ob die Zahlung durchgeführt wurde.</p>
      </div>
    `;
    els.confirmActions.innerHTML = `
      <button class="ghost" id="zvt-pay-cancel-unknown">Nicht bezahlt</button>
      <button class="primary" id="zvt-pay-confirm-unknown">Zahlung bestätigen</button>
    `;
    document.getElementById("zvt-pay-cancel-unknown").onclick = closePaymentDialog;
    const zvtConfirmUnknown = document.getElementById("zvt-pay-confirm-unknown");
    zvtConfirmUnknown.onclick = guardButton(zvtConfirmUnknown, () => finalizePayment(state.paymentInProgress));
  }
}

/**
 * Post-payment receipt-selection popup.
 * Switches: Kartenbeleg (card customer receipt), Kassenbon (OrderSprinter bill),
 * Bewirtungsbeleg (hospitality; forces Kassenbon ON). OK prints the selected
 * papers. Kassenbon/Bewirtungsbeleg print via the normal OrderSprinter flow;
 * the Kartenbeleg is printed last (per requirement) via the broker.
 * @param {object} p - paymentInProgress
 * @param {boolean} hasCard - whether a card customer receipt is available
 */
function showReceiptChoicePopup(p, hasCard) {
  els.confirmTitle.textContent = "Belege";
  const amountStr = (p.amountMinor / 100).toFixed(2).replace(".", ",");
  const cardDisabled = hasCard ? "" : "disabled";
  // Pre-selection carried from the cashier form:
  //  - Bewirtungsbeleg selected there (p.host) -> Bewirtung + Kassenbon on.
  //  - "Bondruck" clicked there (p.printBon)   -> Kassenbon on.
  const preBew = !!(p && p.host);
  const preKasse = preBew || !!(p && p.printBon);
  const bewChecked = preBew ? "checked" : "";
  const kasseChecked = preKasse ? "checked" : "";
  // When Bewirtung is pre-on, Kassenbon is forced on and locked.
  const kasseDisabled = preBew ? "disabled" : "";
  els.confirmBody.innerHTML = `
    <div class="zvt-payment-dialog">
      <div class="zvt-payment-success">&#10003; Zahlung erfolgreich</div>
      <div class="zvt-payment-amount">${amountStr} &euro;</div>
      <div class="receipt-choice">
        <label class="receipt-switch"><input type="checkbox" id="rc-kartenbeleg" ${cardDisabled}> Kartenbeleg</label>
        <label class="receipt-switch"><input type="checkbox" id="rc-kassenbon" ${kasseChecked} ${kasseDisabled}> Kassenbon</label>
        <label class="receipt-switch"><input type="checkbox" id="rc-bewirtung" ${bewChecked}> Bewirtungsbeleg</label>
      </div>
    </div>
  `;
  els.confirmActions.innerHTML = `<button class="primary" id="rc-ok">OK</button>`;
  els.confirmModal.classList.remove("hidden");

  const cbKarte = document.getElementById("rc-kartenbeleg");
  const cbKasse = document.getElementById("rc-kassenbon");
  const cbBew = document.getElementById("rc-bewirtung");

  // Bewirtungsbeleg forces Kassenbon ON (and locks it while active).
  cbBew.addEventListener("change", () => {
    if (cbBew.checked) { cbKasse.checked = true; cbKasse.disabled = true; }
    else { cbKasse.disabled = false; }
  });

  // Single finalize path shared by the OK button AND a tap outside the dialog
  // (backdrop). The popup has only an OK action; closing it any other way must
  // still book the bill — a charged payment must never be lost by a stray tap.
  const okBtn = document.getElementById("rc-ok");
  let finalized = false;
  const doFinalize = () => {
    if (finalized) return;        // guard against OK + backdrop double-fire
    finalized = true;
    els.confirmModal.removeEventListener("click", backdropFinalize);
    finalizeWithReceipts(p, {
      karte: hasCard && cbKarte.checked,
      kassenbon: cbKasse.checked,
      bewirtung: cbBew.checked
    });
  };
  // Backdrop tap on THIS popup = same as OK (finalize), not a silent close.
  const backdropFinalize = (e) => { if (e.target === els.confirmModal) doFinalize(); };
  els.confirmModal.addEventListener("click", backdropFinalize);
  okBtn.onclick = guardButton(okBtn, doFinalize);
}

/**
 * Finalize the payment applying the chosen receipts.
 * Kassenbon => OrderSprinter print (printBon). Bewirtungsbeleg => host flag.
 * Kartenbeleg => broker prints the card customer receipt, LAST.
 */
async function finalizeWithReceipts(p, choices) {
  // Map Bewirtungsbeleg to the OrderSprinter "host" flag; Kassenbon to printBon.
  state.paydeskHost = !!choices.bewirtung;
  if (els.paydeskHost) els.paydeskHost.classList.toggle("active", !!choices.bewirtung);
  if (p) p.printBon = !!choices.kassenbon;

  // 1) Kassenbon / Bewirtungsbeleg via the normal OrderSprinter finalize.
  await finalizePayment(p);

  // 2) Kartenbeleg last (per requirement) — print the pulled card receipt.
  if (choices.karte && state.brokerWs && state.brokerWs.readyState === WebSocket.OPEN) {
    state.brokerWs.send(JSON.stringify({ type: "PRINT_CUSTOMER_RECEIPT", requestId: p.requestId }));
  }
}

/**
 * Print customer receipt and finalize. (Legacy direct path, still used elsewhere.)
 */
function printCustomerReceipt(requestId) {
  if (state.brokerWs && state.brokerWs.readyState === WebSocket.OPEN) {
    state.brokerWs.send(JSON.stringify({ type: "PRINT_CUSTOMER_RECEIPT", requestId }));
  }
  finalizePayment(state.paymentInProgress);
}

/**
 * Handle receipt printed confirmation.
 */
function handleReceiptPrinted(payload) {
  // Log for debugging; no UI action needed
  if (!payload.success) {
    console.warn("Receipt print failed:", payload.error);
  }
}

/**
 * Finalize payment — trigger the actual OrderSprinter paydesk_pay and refresh.
 */
async function finalizePayment(p) {
  els.confirmModal.classList.add("hidden");
  state.paymentInProgress = null;
  // Execute the normal payment flow in OrderSprinter
  if (p && p.paymentId) {
    await executePaydeskPay(p.paymentId, p.printBon);
  }
  // Refresh tables and navigate to start screen
  await refreshTables();
  renderTables();
}

/**
 * Cancel running terminal payment.
 * After cancelling at the PT we return to the AMOUNT-ENTRY numpad (not all the
 * way back to the cashier form) so the amount can be changed and re-sent — e.g.
 * the customer decides to add a tip on the card. The numpad's own "Abbrechen"
 * still closes fully back to the cashier form.
 */
function cancelTerminalPayment() {
  const p = state.paymentInProgress;
  if (p && state.brokerWs && state.brokerWs.readyState === WebSocket.OPEN) {
    state.brokerWs.send(JSON.stringify({ type: "PAYMENT_CANCEL", requestId: p.requestId }));
  }
  returnToAmountEntry();
}

/**
 * Reset the in-progress payment back to the amount-entry step and re-open the
 * numpad, keeping the same table/paymentId/flags. Used after a cancel so the
 * cashier can adjust the amount (tip) and send again.
 */
function returnToAmountEntry() {
  const p = state.paymentInProgress;
  if (!p) { closePaymentDialog(); return; }
  p.requestId = null;
  p.sentToTerminal = false;
  p.state = "AMOUNT_ENTRY";
  showPaymentAmountDialog();
}

/**
 * Close payment dialog without action.
 */
function closePaymentDialog() {
  els.confirmModal.classList.add("hidden");
  state.paymentInProgress = null;
}

/**
 * Retry payment (after TERMINAL_BUSY).
 */
function retryPayment() {
  const p = state.paymentInProgress;
  if (!p) return;
  closePaymentDialog();
  startTerminalPayment(p.amountMinor, p.paymentId, p.printBon);
}

/**
 * Show terminal picker to change terminal.
 */
function showTerminalPicker() {
  const available = state.terminals.filter(t => t.status === "AVAILABLE");
  if (available.length === 0) {
    alert("Keine Terminals verfügbar");
    return;
  }

  const p = state.paymentInProgress;
  els.confirmBody.innerHTML = `
    <div class="zvt-payment-dialog">
      <div class="zvt-payment-status">Terminal auswählen:</div>
      <div class="zvt-terminal-picker">
        ${available.map(t => `<button class="zvt-terminal-pick-btn" data-tid="${t.id}">${t.name}</button>`).join("")}
      </div>
    </div>
  `;
  els.confirmActions.innerHTML = `<button class="ghost" id="zvt-pick-cancel">Abbrechen</button>`;
  document.getElementById("zvt-pick-cancel").onclick = closePaymentDialog;

  els.confirmBody.querySelectorAll(".zvt-terminal-pick-btn").forEach(btn => {
    btn.onclick = () => {
      const tid = btn.dataset.tid;
      const terminal = state.terminals.find(t => t.id === tid);
      if (terminal) {
        state.selectedTerminal = { id: terminal.id, name: terminal.name };
        saveTerminalSelection(terminal.id);
        renderTerminalSelector();
        closePaymentDialog();
        if (p) startTerminalPayment(p.amountMinor, p.paymentId, p.printBon);
      }
    };
  });
}

// ====================================================================
// Payment engine v2 (broker config zvt.engine = "v2").
//
// The broker journal is the record; this UI only renders its snapshots (PAY_STATE) and sends commands with a
// client-generated commandId (a resend after a reconnect returns the stored result, nothing happens twice).
// Rules (newtransactionhandling.md + Addenda A/B):
//  - Send / Cancel controls are disabled until the broker answered; a cancel shows "Abbruch läuft" until the
//    terminal confirmed it (a cancel can still end in a successful payment).
//  - Closing / hiding the dialog never cancels anything. The dialog comes back on the next state change and after
//    a reload (PAY_ACTIVE).
//  - The broker books the bill (paydesk_pay with this POS's session). The POS only shows the result, runs the
//    side effects (e-bon, refresh, Bewirtung reset) and asks which papers to print.
//  - Unknown outcomes are resolved by a cashier in "Offene Kartenvorgänge" (any POS).
// The v1 code path above stays untouched for zvt.engine = "v1".
// ====================================================================

const V2_ACTIVE_ATTEMPT = ["ACCEPTED", "PREPARING", "AUTHORISATION_SENT", "IN_PROGRESS", "CANCELLING"];
const V2_REVERSAL_RUNNING = ["ACCEPTED", "PREPARING", "AUTHORISATION_SENT", "IN_PROGRESS", "CANCELLING"];
const V2_CTX_KEY = "v2_pay_ctx";
const V2_PENDING_TIMEOUT_MS = 15000;

state.payV2 = false;
const v2 = {
  ctx: null,            // the payment shown by the dialog (one at a time per POS)
  unresolved: [],       // central list (UNRESOLVED payments, open bookings)
  reversals: [],        // open Storno items
  reversal: null,       // Storno currently shown { reversalId, view, text, pending }
  countdownTimer: null
};

const v2Euro = (minor) => (minor == null ? "" : (minor / 100).toFixed(2).replace(".", ",") + " €");
const v2Time = (ms) => { try { return new Date(ms).toLocaleTimeString("de-DE"); } catch (_) { return ""; } };
const v2Id = () => generateUUID();

function v2Send(msg) {
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) return false;
  state.brokerWs.send(JSON.stringify(msg));
  return true;
}

// ---------------------------------------------------------------- local persistence (restore after reload)
function v2LoadStore() {
  try { return JSON.parse(localStorage.getItem(V2_CTX_KEY) || "{}") || {}; } catch (_) { return {}; }
}
function v2SaveCtx(ctx) {
  if (!ctx) return;
  try {
    const all = v2LoadStore();
    const { snapshot, text, pendingTimer, hidden, ...keep } = ctx;
    all[ctx.paymentId] = { ...keep, savedAt: Date.now() };
    // keep the store small: drop entries older than 12 h
    for (const [k, v] of Object.entries(all)) if (!v.savedAt || Date.now() - v.savedAt > 12 * 3600 * 1000) delete all[k];
    localStorage.setItem(V2_CTX_KEY, JSON.stringify(all));
  } catch (_) {}
}
function v2DropCtx(paymentId) {
  try { const all = v2LoadStore(); delete all[paymentId]; localStorage.setItem(V2_CTX_KEY, JSON.stringify(all)); } catch (_) {}
}

// ---------------------------------------------------------------- terminals
/** Broker TERMINALS / TERMINAL_LIST (v2 view) -> state.terminals in the format the selector understands. */
function v2ApplyTerminals(list) {
  state.terminals = (list || []).map(t => {
    const v = t.v2 || t;
    let status = "OFFLINE";
    if (v.available || v.reservedBySelf) status = "AVAILABLE";
    else if (v.state && v.state !== "OFFLINE") status = "BUSY";
    return { id: v.id, name: v.name, status, v2: v };
  });
  restoreTerminalSelection();
  renderTerminalSelector();
}

// ---------------------------------------------------------------- start
/**
 * v2 replacement for startTerminalPayment: create the dialog context for the current paydesk bill.
 * Nothing is sent yet; the payment is created by the first PAY_REQUEST ("Zahlen").
 */
function startPaymentV2(billTotalMinor, paymentMethod, printBon) {
  if (!state.brokerWs || state.brokerWs.readyState !== WebSocket.OPEN) { alert("Broker nicht verbunden"); return false; }
  // a payment of this POS is still open: show it instead of starting a second one
  if (v2.ctx && v2CtxOpen(v2.ctx)) { v2.ctx.hidden = false; v2Render(); return true; }
  if (!state.paydeskTable) return false;
  const queueIds = (state.paydeskReceipt || []).map(i => Number(i.id)).filter(n => Number.isFinite(n));
  if (!queueIds.length) return false;
  v2.ctx = {
    paymentId: v2Id(),
    tableId: state.paydeskTable.id,
    tableName: state.paydeskTable.name,
    queueIds,
    billTotalMinor,
    terminalId: state.selectedTerminal.id,
    terminalName: state.selectedTerminal.name,
    paymentMethod,
    printBon: !!printBon,
    host: !!state.paydeskHost,
    amountInput: "",
    pending: null,
    created: false,
    sideEffectsDone: false,
    receiptsDone: false,
    hidden: false,
    snapshot: null,
    text: ""
  };
  v2SaveCtx(v2.ctx);
  v2Render();
  sendBrokerMessage({ type: "DISPLAY_UPDATE", mode: "payment", payload: { state: "amount_entry", amount: (billTotalMinor / 100).toFixed(2) } });
  return true;
}

/** true while the dialog context still needs the cashier (not closed and receipts not chosen yet) */
function v2CtxOpen(ctx) {
  const s = ctx.snapshot;
  if (!s) return true;                                     // amount entry, nothing sent yet
  if (s.state === "CLOSED") return false;
  if (s.state === "REVERSED") return false;
  if (s.state === "PAID" && s.booking.state === "BOOKED" && ctx.receiptsDone) return false;
  return true;
}

function v2LastAttempt(s) {
  if (!s || !s.attempts || !s.attempts.length) return null;
  return s.attempts.reduce((a, b) => (b.seq > a.seq ? b : a));
}

/** current phase of the dialog, derived from the journal snapshot only */
function v2Phase(ctx) {
  const s = ctx.snapshot;
  if (!s) return ctx.pending && ctx.pending.type === "PAY_REQUEST" ? "SENDING" : "AMOUNT";
  const a = v2LastAttempt(s);
  switch (s.state) {
    case "OPEN":
      if (a && V2_ACTIVE_ATTEMPT.includes(a.state)) return (a.cancelRequested || a.state === "CANCELLING") ? "CANCELLING" : "RUNNING";
      return "RUNNING";
    case "RETRY": return ctx.pending && ctx.pending.type === "PAY_REQUEST" ? "SENDING" : "RETRY";
    case "UNRESOLVED": return "UNRESOLVED";
    case "PAID":
      if (s.booking.state === "BOOKED") return ctx.receiptsDone ? "DONE" : "RECEIPTS";
      if (s.booking.state === "BOOKING_FAILED" || s.booking.state === "BOOKING_UNKNOWN") return "BOOKING_PROBLEM";
      return "BOOKING";
    case "REVERSED": return "REVERSED";
    case "CLOSED": return "CLOSED";
    default: return "RUNNING";
  }
}

// ---------------------------------------------------------------- commands
function v2Command(type, fields) {
  const ctx = v2.ctx;
  const msg = { type, commandId: v2Id(), ...fields };
  if (ctx) {
    ctx.pending = { type, commandId: msg.commandId, msg };
    v2SaveCtx(ctx);
    clearTimeout(ctx.pendingTimer);
    // no answer (lost socket): ask for the journal state; the pending command is re-sent on reconnect
    ctx.pendingTimer = setTimeout(() => {
      if (v2.ctx === ctx && ctx.pending && ctx.pending.commandId === msg.commandId) {
        ctx.pendingStale = true;
        v2Send({ type: "PAY_STATUS_GET", paymentId: ctx.paymentId });
        v2Render();
      }
    }, V2_PENDING_TIMEOUT_MS);
  }
  if (!v2Send(msg)) { if (ctx) ctx.pendingStale = true; }
  v2Render();
  return msg.commandId;
}

function v2ClearPending(commandId) {
  const ctx = v2.ctx;
  if (!ctx || !ctx.pending) return;
  if (commandId && ctx.pending.commandId !== commandId) return;
  clearTimeout(ctx.pendingTimer);
  ctx.pending = null; ctx.pendingStale = false;
  v2SaveCtx(ctx);
}

function v2ParseAmount(ctx) {
  const base = ctx.snapshot ? ctx.snapshot.billTotalMinor : ctx.billTotalMinor;
  if (ctx.amountInput === "") return { ok: true, minor: base };
  const parsed = parseFloat(ctx.amountInput.replace(",", "."));
  if (isNaN(parsed) || parsed <= 0) return { ok: false, error: "Ungültiger Betrag" };
  const minor = Math.round(parsed * 100);
  if (minor < base) return { ok: false, error: "Betrag darf nicht kleiner als Rechnungsbetrag sein" };
  return { ok: true, minor };
}

function v2Pay() {
  const ctx = v2.ctx;
  if (!ctx || ctx.pending) return;
  const amt = v2ParseAmount(ctx);
  if (!amt.ok) { ctx.error = amt.error; v2Render(); return; }
  ctx.error = null;
  ctx.lastAmountMinor = amt.minor;
  v2Command("PAY_REQUEST", {
    paymentId: ctx.paymentId, terminalId: ctx.terminalId, queueIds: ctx.queueIds, tableId: ctx.tableId,
    billTotalMinor: ctx.billTotalMinor, amountMinor: amt.minor, paymentMethod: ctx.paymentMethod, host: ctx.host
  });
  sendBrokerMessage({ type: "DISPLAY_UPDATE", mode: "payment", payload: { state: "waiting_card", amount: (amt.minor / 100).toFixed(2).replace(".", ",") } });
}

function v2Cancel() {
  const ctx = v2.ctx;
  if (!ctx || ctx.pending) return;
  v2Command("PAY_CANCEL", { paymentId: ctx.paymentId });
}

/** end the payment without a charge. Before the first send there is nothing on the broker to close. */
function v2ClosePayment() {
  const ctx = v2.ctx;
  if (!ctx || ctx.pending) return;
  if (!ctx.snapshot && !ctx.created) { v2Finish(ctx, true); return; }
  v2Command("PAY_CLOSE", { paymentId: ctx.paymentId });
}

/** tap outside the payment dialog: while the terminal runs it is "Abbrechen" and the dialog stays open */
function v2Backdrop() {
  const ctx = v2.ctx;
  const phase = ctx ? v2Phase(ctx) : null;
  if (phase === "RUNNING" || phase === "CANCELLING") {
    els.confirmModal.classList.remove("hidden");
    if (phase === "RUNNING" && !ctx.pending) v2Cancel(); else v2Render();
    return;
  }
  v2Hide();
}

/** the dialog goes away, the payment stays as it is (never a cancel) */
function v2Hide() {
  // nothing sent yet: hiding the amount entry is the same as "Abbrechen"
  if (v2.ctx && !v2.ctx.created && !v2.ctx.pending) { v2Finish(v2.ctx, true); return; }
  if (v2.ctx) v2.ctx.hidden = true;
  els.confirmModal.classList.add("hidden");
  v2StopCountdown();
  if (v2.ctx && v2CtxOpen(v2.ctx) && v2.ctx.snapshot) showStatusMessage("Kartenzahlung läuft weiter (Tisch " + (v2.ctx.tableName || v2.ctx.tableId) + ")");
}

function v2Finish(ctx, idle) {
  clearTimeout(ctx.pendingTimer);
  v2DropCtx(ctx.paymentId);
  if (v2.ctx === ctx) v2.ctx = null;
  v2StopCountdown();
  if (els.confirmBody.querySelector(".v2pay")) els.confirmModal.classList.add("hidden");
  if (idle) sendBrokerMessage({ type: "DISPLAY_IDLE" });
}

// ---------------------------------------------------------------- rendering
function v2StopCountdown() { if (v2.countdownTimer) { clearInterval(v2.countdownTimer); v2.countdownTimer = null; } }
function v2StartCountdown(expiresAt) {
  v2StopCountdown();
  if (!expiresAt) return;
  const tick = () => {
    const el = document.getElementById("v2-countdown");
    if (!el) { v2StopCountdown(); return; }
    const left = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
    el.textContent = left > 0 ? `Terminal für diese Zahlung reserviert: noch ${left} s` : "Reservierung abgelaufen (Senden reserviert neu, falls frei)";
  };
  tick();
  v2.countdownTimer = setInterval(tick, 1000);
}

function v2Keypad() {
  return `
      <div class="zvt-amount-keypad">
        <div class="keyboard-row"><button type="button" data-k="1">1</button><button type="button" data-k="2">2</button><button type="button" data-k="3">3</button></div>
        <div class="keyboard-row"><button type="button" data-k="4">4</button><button type="button" data-k="5">5</button><button type="button" data-k="6">6</button></div>
        <div class="keyboard-row"><button type="button" data-k="7">7</button><button type="button" data-k="8">8</button><button type="button" data-k="9">9</button></div>
        <div class="keyboard-row"><button type="button" data-k="0">0</button><button type="button" data-k=",">,</button><button type="button" data-k="back">←</button></div>
      </div>`;
}

function v2AttemptResultText(a) {
  if (!a) return "";
  const reason = a.outcome && a.outcome.reason ? ` (${escapeHtml(String(a.outcome.reason))})` : "";
  if (a.state === "DECLINED") return `✗ Zahlung abgelehnt${reason}`;
  if (a.state === "CANCELLED") return "Zahlung abgebrochen — es wurde nichts abgebucht";
  if (a.state === "FAILED") return `Fehler — es wurde nichts abgebucht${reason}`;
  return "";
}

function v2Render() {
  const ctx = v2.ctx;
  if (!ctx || ctx.hidden) return;
  const phase = v2Phase(ctx);
  if (phase === "CLOSED" || phase === "DONE") { v2Finish(ctx, phase === "CLOSED"); return; }
  if (phase === "REVERSED") { v2Finish(ctx, false); return; }

  // payment dialog has priority over the "change amount" numpad (as in v1)
  if (els.priceModal && !els.priceModal.classList.contains("hidden")) { els.priceModal.classList.add("hidden"); state.priceEntry = null; }
  resetConfirmActionsLayout();
  v2StopCountdown();
  const s = ctx.snapshot;
  const a = v2LastAttempt(s);
  const busy = !!ctx.pending;
  const dis = busy ? "disabled" : "";
  const bill = v2Euro(s ? s.billTotalMinor : ctx.billTotalMinor);
  const head = `<div class="zvt-payment-label">Tisch ${escapeHtml(String(ctx.tableName ?? ctx.tableId ?? ""))} · Rechnung ${bill}</div>`;
  const term = `<div class="zvt-payment-terminal">${escapeHtml(ctx.terminalName || ctx.terminalId || "")}</div>`;
  const stale = ctx.pendingStale ? `<div class="v2-note">Keine Antwort vom Broker — Status wird abgefragt…</div>` : "";
  const err = ctx.error ? `<div class="zvt-payment-declined">${escapeHtml(ctx.error)}</div>` : "";
  let body = "", actions = "";

  if (phase === "AMOUNT" || phase === "RETRY" || phase === "SENDING") {
    const result = phase === "RETRY" ? `<div class="v2-result">${v2AttemptResultText(a)}</div>` : "";
    const shown = ctx.amountInput ? ctx.amountInput + " €" : `Betrag eingeben oder leer = ${bill}`;
    body = `${head}${result}
      <div class="zvt-payment-amount-input"><div class="zvt-amount-display" id="zvt-amount-display">${escapeHtml(shown)}</div></div>
      ${v2Keypad()}${term}
      ${phase === "RETRY" && s && s.holdsTerminal ? `<div class="v2-note" id="v2-countdown"></div>` : ""}
      ${phase === "SENDING" ? `<div class="zvt-payment-status">Wird an Terminal gesendet…</div>` : ""}${err}${stale}`;
    actions = `
      <button class="ghost" id="v2-close" ${dis}>${phase === "AMOUNT" ? "Abbrechen" : "Ohne Kartenzahlung schließen"}</button>
      <button class="primary" id="v2-send" ${dis}>${phase === "RETRY" ? "Erneut senden" : "Zahlen"}</button>`;
  } else if (phase === "RUNNING" || phase === "CANCELLING") {
    const amount = v2Euro(a ? a.amountMinor : ctx.lastAmountMinor);
    const status = phase === "CANCELLING"
      ? "Abbruch läuft — warte auf Bestätigung des Terminals. Die Zahlung kann trotzdem noch durchgehen."
      : (ctx.text || (a && a.sent ? "Bitte Karte am Terminal vorhalten…" : "Wird an Terminal gesendet…"));
    body = `${head}<div class="zvt-payment-amount">${amount}</div>${term}
      <div class="zvt-payment-status" id="zvt-payment-status">${escapeHtml(status)}</div>${stale}`;
    actions = `
      <button class="ghost" id="v2-cancel" ${busy || phase === "CANCELLING" ? "disabled" : ""}>${phase === "CANCELLING" ? "Abbruch läuft…" : "Abbrechen"}</button>`;
  } else if (phase === "UNRESOLVED") {
    body = `${head}<div class="zvt-payment-amount">${v2Euro(a ? a.amountMinor : null)}</div>${term}
      <div class="zvt-payment-unknown">⚠ Zahlungsstatus unklar</div>
      <p>Die Verbindung zum Terminal ist während der Zahlung abgerissen. Bitte am Terminal prüfen (letzter Beleg / Journal),
      ob die Zahlung durchgeführt wurde. Rechnung und Terminal bleiben gesperrt, bis das geklärt ist.</p>${stale}`;
    actions = `
      <button class="ghost" id="v2-hide">Später klären</button>
      <button class="ghost" id="v2-res-no" ${dis}>Nicht bezahlt</button>
      <button class="primary" id="v2-res-yes" ${dis}>Bezahlt</button>`;
    els.confirmActions.classList.add("actions-3");
  } else if (phase === "BOOKING") {
    body = `${head}<div class="zvt-payment-success">✓ Zahlung erfolgreich</div>
      <div class="zvt-payment-amount">${v2Euro(a ? (a.outcome && a.outcome.amountMinor) || a.amountMinor : null)}</div>
      <div class="zvt-payment-status">Rechnung wird gebucht…</div>
      ${s.booking.error ? `<div class="v2-note">${escapeHtml(s.booking.error)}</div>` : ""}`;
    actions = "";                                     // paid: nothing to cancel; a tap outside hides, the dialog returns at BOOKED
  } else if (phase === "BOOKING_PROBLEM") {
    const unknown = s.booking.state === "BOOKING_UNKNOWN";
    body = `${head}<div class="zvt-payment-success">✓ Zahlung erfolgreich</div>
      <div class="zvt-payment-unknown">⚠ ${unknown ? "Buchung unklar — wird geprüft" : "Buchung fehlgeschlagen"}</div>
      ${s.booking.error ? `<div class="v2-note">${escapeHtml(s.booking.error)}</div>` : ""}
      <p>Die Kartenzahlung ist durch. Die Rechnung darf nicht noch einmal kassiert werden.</p>${err}`;
    actions = `
      <button class="ghost" id="v2-hide">Später klären</button>
      <button class="primary" id="v2-book-retry" ${dis}>${unknown ? "Erneut prüfen" : "Erneut buchen"}</button>`;
  } else if (phase === "RECEIPTS") {
    v2SideEffects(ctx);
    v2ShowReceiptChoice(ctx);
    return;
  }

  els.confirmTitle.textContent = "Kartenzahlung";
  els.confirmBody.innerHTML = `<div class="zvt-payment-dialog v2pay">${body}</div>`;
  els.confirmActions.innerHTML = actions;
  els.confirmModal.classList.remove("hidden");

  // bindings
  els.confirmBody.querySelectorAll("[data-k]").forEach(btn => {
    btn.disabled = busy;
    btn.onclick = () => {
      if (ctx.pending) return;
      const k = btn.dataset.k;
      ctx.amountInput = k === "back" ? ctx.amountInput.slice(0, -1) : (ctx.amountInput + k).slice(0, 9);
      ctx.error = null;
      const d = document.getElementById("zvt-amount-display");
      if (d) d.textContent = ctx.amountInput ? ctx.amountInput + " €" : `Betrag eingeben oder leer = ${bill}`;
      sendBrokerMessage({ type: "DISPLAY_UPDATE", mode: "payment", payload: { state: "amount_entry", amount: ctx.amountInput || bill.replace(" €", "") } });
    };
  });
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on("v2-send", v2Pay);
  on("v2-close", v2ClosePayment);
  on("v2-cancel", v2Cancel);
  on("v2-hide", v2Hide);
  on("v2-res-yes", () => v2ConfirmResolve(ctx.snapshot, a, "PAID"));
  on("v2-res-no", () => v2ConfirmResolve(ctx.snapshot, a, "NOT_PERFORMED"));
  on("v2-book-retry", () => { if (!ctx.pending) v2Command("RESOLVE_BOOKING", { paymentId: ctx.paymentId, decision: "RETRY", evidence: { note: "Erneut buchen (Kasse)" } }); });
  if (phase === "RETRY" && s && s.holdsTerminal) v2StartCountdown(s.reservationExpiresAt);
}

/** BOOKED: once per payment, the same follow-up the v1 paydeskPay ran after a successful booking */
async function v2SideEffects(ctx) {
  if (ctx.sideEffectsDone) return;
  ctx.sideEffectsDone = true;
  v2SaveCtx(ctx);
  const b = ctx.snapshot.booking;
  if (b.ebonUrl && b.ebonRef) sendDisplayEbon(b.ebonUrl, b.ebonRef); else sendDisplayIdle();
  state.paydeskHost = false;
  if (els.paydeskHost) els.paydeskHost.classList.remove("active");
  applyBewirtungButtonLock();
  try {
    const onPaydesk = els.paydeskScreen && !els.paydeskScreen.classList.contains("hidden");
    if (onPaydesk && state.paydeskTable && String(state.paydeskTable.id) === String(ctx.tableId)) {
      await selectPaydeskTable(state.paydeskTable.id, state.paydeskTable.name);
      if ((state.paydeskOpen || []).length === 0) show(els.startScreen);
    }
    await refreshTables();
    renderTables();
  } catch (e) { console.warn("v2 refresh after booking failed", e); }
}

/**
 * Receipt choice after BOOKED. Kassenbon = PAY_PRINT_BILL, Bewirtungsbeleg = PAY_CONVERT_HOST (prints the new bill),
 * Kartenbeleg = customer copy, printed last. Any way of closing this popup counts as OK (the payment is booked).
 */
function v2ShowReceiptChoice(ctx) {
  const s = ctx.snapshot;
  const a = s.attempts.find(x => x.attemptId === s.paidAttemptId) || v2LastAttempt(s);
  const amount = v2Euro(a ? (a.outcome && a.outcome.amountMinor) || a.amountMinor : null);
  // booked with Bewirtung already: nothing to ask, print everything (as v1)
  if (s.host) { v2FinalizeReceipts(ctx, { karte: true, kassenbon: true, bewirtung: false }); return; }
  const preKasse = !!ctx.printBon;
  resetConfirmActionsLayout();
  els.confirmTitle.textContent = "Belege";
  els.confirmBody.innerHTML = `
    <div class="zvt-payment-dialog v2pay">
      <div class="zvt-payment-success">&#10003; Zahlung erfolgreich, Rechnung gebucht</div>
      <div class="zvt-payment-amount">${amount}</div>
      <div class="receipt-choice">
        <label class="receipt-switch"><input type="checkbox" id="rc-kartenbeleg"> Kartenbeleg</label>
        <label class="receipt-switch"><input type="checkbox" id="rc-kassenbon" ${preKasse ? "checked" : ""}> Kassenbon</label>
        <label class="receipt-switch"><input type="checkbox" id="rc-bewirtung"> Bewirtungsbeleg</label>
      </div>
    </div>`;
  els.confirmActions.innerHTML = `<button class="primary" id="rc-ok">OK</button>`;
  els.confirmModal.classList.remove("hidden");
  const cbKarte = document.getElementById("rc-kartenbeleg");
  const cbKasse = document.getElementById("rc-kassenbon");
  const cbBew = document.getElementById("rc-bewirtung");
  cbBew.addEventListener("change", () => {
    if (cbBew.checked) { cbKasse.checked = true; cbKasse.disabled = true; } else cbKasse.disabled = false;
  });
  let done = false;
  const finalize = () => {
    if (done) return;
    done = true;
    els.confirmModal.removeEventListener("click", backdrop);
    v2FinalizeReceipts(ctx, { karte: cbKarte.checked, kassenbon: cbKasse.checked, bewirtung: cbBew.checked });
  };
  const backdrop = (e) => { if (e.target === els.confirmModal) finalize(); };
  els.confirmModal.addEventListener("click", backdrop);
  document.getElementById("rc-ok").onclick = finalize;
}

function v2FinalizeReceipts(ctx, choices) {
  ctx.receiptsDone = true;
  v2SaveCtx(ctx);
  els.confirmModal.classList.add("hidden");
  const paymentId = ctx.paymentId;
  // bill first, card receipt last (requirement from v1); the card copy is sent when the bill answer came back
  ctx.afterBill = choices.karte ? () => v2Send({ type: "PAY_PRINT_CARD_RECEIPT", paymentId }) : null;
  v2.lastFinalized = ctx;
  if (choices.bewirtung) v2Send({ type: "PAY_CONVERT_HOST", commandId: v2Id(), paymentId, print: true });
  else if (choices.kassenbon) v2Send({ type: "PAY_PRINT_BILL", commandId: v2Id(), paymentId, useaddrecprinter: 1 });
  else if (ctx.afterBill) { ctx.afterBill(); ctx.afterBill = null; }
  v2Finish(ctx, false);
}

// ---------------------------------------------------------------- resolution (UNKNOWN attempt)
function v2ConfirmResolve(snapshotOrItem, attempt, decision) {
  const paymentId = snapshotOrItem.paymentId || snapshotOrItem.payment_id;
  const attemptId = attempt ? attempt.attemptId : snapshotOrItem.unknown_attempt_id;
  const amount = attempt ? attempt.amountMinor : snapshotOrItem.unknown_amount_minor;
  if (!attemptId) { showWarnPopup("Kein offener Zahlungsversuch gefunden."); return; }
  resetConfirmActionsLayout();
  const paid = decision === "PAID";
  els.confirmTitle.textContent = paid ? "Als bezahlt bestätigen" : "Als nicht bezahlt bestätigen";
  els.confirmBody.innerHTML = `<div class="zvt-payment-dialog v2pay-resolve">
      <p>${paid
        ? `Die Zahlung über <b>${v2Euro(amount)}</b> ist laut Terminal (Beleg / Journal) <b>durchgeführt</b>. Die Rechnung wird danach automatisch gebucht.`
        : `Laut Terminal wurde <b>nichts abgebucht</b> (${v2Euro(amount)}). Die Rechnung bleibt offen und kann neu kassiert werden.`}</p>
      <label>Notiz (z. B. Beleg-Nr.): <input type="text" id="v2-res-note" maxlength="200" style="width:100%"></label>
    </div>`;
  els.confirmActions.innerHTML = `<button class="ghost" id="v2-res-back">Zurück</button><button class="primary" id="v2-res-ok">Bestätigen</button>`;
  els.confirmModal.classList.remove("hidden");
  document.getElementById("v2-res-back").onclick = () => {
    if (v2.ctx && v2.ctx.paymentId === paymentId) { v2.ctx.hidden = false; v2Render(); } else v2OpenUnresolvedList();
  };
  const ok = document.getElementById("v2-res-ok");
  ok.onclick = () => {
    setButtonBusy(ok, true);
    const note = document.getElementById("v2-res-note").value.trim();
    const evidence = { note: note || (paid ? "am Terminal geprüft: bezahlt" : "am Terminal geprüft: nicht bezahlt"), checkedAtTerminal: true };
    const fields = { attemptId, decision, evidence };
    if (v2.ctx && v2.ctx.paymentId === paymentId) { v2.ctx.hidden = false; v2Command("RESOLVE_ATTEMPT", fields); }
    else { v2Send({ type: "RESOLVE_ATTEMPT", commandId: v2Id(), ...fields }); els.confirmBody.innerHTML = "<p>Wird gespeichert…</p>"; els.confirmActions.innerHTML = ""; }
  };
}

// ---------------------------------------------------------------- central list (S7)
function v2OpenCount() { return (v2.unresolved || []).length + (v2.reversals || []).length; }

function v2OpenUnresolvedList() {
  v2.listOpen = true;
  v2RenderUnresolvedList();
  v2Send({ type: "UNRESOLVED_LIST" });
}

function v2RenderUnresolvedList() {
  if (!v2.listOpen) return;
  resetConfirmActionsLayout();
  const termName = (id) => (state.terminals.find(t => t.id === id) || {}).name || id;
  const payRows = (v2.unresolved || []).map(u => {
    let label, buttons = "";
    if (u.state === "UNRESOLVED") {
      label = `⚠ Zahlung unklar · ${v2Euro(u.unknown_amount_minor)}`;
      buttons = `<button class="ghost" data-act="res-no" data-id="${escapeHtml(u.payment_id)}">Nicht bezahlt</button>
                 <button class="primary" data-act="res-yes" data-id="${escapeHtml(u.payment_id)}">Bezahlt</button>`;
    } else if (u.booking_state === "BOOKING_FAILED" || u.booking_state === "BOOKING_UNKNOWN") {
      label = `Bezahlt, ${u.booking_state === "BOOKING_FAILED" ? "Buchung fehlgeschlagen" : "Buchung unklar"}${u.booking_error ? " (" + escapeHtml(u.booking_error) + ")" : ""}`;
      buttons = `<button class="ghost" data-act="book-retry" data-id="${escapeHtml(u.payment_id)}">Erneut buchen</button>
                 <button class="ghost" data-act="book-manual" data-id="${escapeHtml(u.payment_id)}">Manuell gebucht</button>`;
    } else {
      label = "Bezahlt, Buchung ausstehend (wartet auf Anmeldung der Kasse)";
      buttons = `<button class="ghost" data-act="book-retry" data-id="${escapeHtml(u.payment_id)}">Buchung anstoßen</button>`;
    }
    return `<div class="cr-row"><div class="cr-info">${label}<br><small>${escapeHtml(termName(u.terminal_id))} · Tisch ${escapeHtml(String(u.table_id ?? "-"))} · Rechnung ${v2Euro(u.bill_total_minor)} · ${escapeHtml(u.pos_id || "")} · ${v2Time(u.updated_at)}</small></div>
      <div class="cr-actions">${buttons}</div></div>`;
  });
  const revRows = (v2.reversals || []).map(r => {
    let label, buttons = "";
    if (r.state === "UNKNOWN") {
      label = `⚠ Storno unklar · ${v2Euro(r.amount_minor)} · Beleg ${escapeHtml(String(r.receipt_number || ""))}`;
      buttons = `<button class="ghost" data-act="rev-no" data-id="${escapeHtml(r.reversal_id)}">Nicht durchgeführt</button>
                 <button class="primary" data-act="rev-yes" data-id="${escapeHtml(r.reversal_id)}">Durchgeführt</button>`;
    } else if (r.state === "SUCCESS") {
      label = `Storno ${v2Euro(r.amount_minor)} (Beleg ${escapeHtml(String(r.receipt_number || ""))}) — Rechnung in OrderSprinter manuell korrigieren`;
      buttons = `<button class="primary" data-act="rev-ack" data-id="${escapeHtml(r.reversal_id)}">Erledigt</button>`;
    } else {
      label = `Storno läuft · ${v2Euro(r.amount_minor)} · Beleg ${escapeHtml(String(r.receipt_number || ""))}`;
      buttons = `<button class="ghost" data-act="rev-show" data-id="${escapeHtml(r.reversal_id)}">Anzeigen</button>`;
    }
    return `<div class="cr-row"><div class="cr-info">${label}<br><small>${escapeHtml(termName(r.terminal_id))} · ${v2Time(r.updated_at)}</small></div>
      <div class="cr-actions">${buttons}</div></div>`;
  });
  els.confirmTitle.textContent = "Offene Kartenvorgänge";
  els.confirmBody.innerHTML = `<div class="cr-list v2-list">${[...payRows, ...revRows].join("") || "<div>Keine offenen Vorgänge.</div>"}</div>
    <p class="v2-note">Solange hier etwas offen ist, ist der Kartenterminal-Tagesabschluss gesperrt (außer bei „Erledigt“-Hinweisen).</p>`;
  els.confirmActions.innerHTML = `<button class="ghost" id="v2-list-close">Schließen</button>`;
  els.confirmModal.classList.remove("hidden");
  document.getElementById("v2-list-close").onclick = () => { v2.listOpen = false; els.confirmModal.classList.add("hidden"); };
  els.confirmBody.querySelectorAll("button[data-act]").forEach(btn => {
    btn.onclick = () => {
      const id = btn.dataset.id, act = btn.dataset.act;
      const u = (v2.unresolved || []).find(x => x.payment_id === id);
      const r = (v2.reversals || []).find(x => x.reversal_id === id);
      if (act === "res-yes" || act === "res-no") { v2.listOpen = false; v2ConfirmResolve(u, null, act === "res-yes" ? "PAID" : "NOT_PERFORMED"); }
      else if (act === "book-retry") { setButtonBusy(btn, true); v2Send({ type: "RESOLVE_BOOKING", commandId: v2Id(), paymentId: id, decision: "RETRY", evidence: { note: "Erneut buchen (Liste)" } }); }
      else if (act === "book-manual") {
        const note = window.prompt("Wie wurde die Rechnung gebucht? (Pflichtfeld)", "");
        if (!note || !note.trim()) return;
        const billId = window.prompt("Rechnungs-ID in OrderSprinter (optional)", "") || "";
        setButtonBusy(btn, true);
        v2Send({ type: "RESOLVE_BOOKING", commandId: v2Id(), paymentId: id, decision: "BOOKED", billId: billId.trim(), evidence: { note: note.trim() } });
      }
      else if (act === "rev-yes" || act === "rev-no") {
        const note = window.prompt(act === "rev-yes" ? "Storno laut Terminal durchgeführt. Notiz (z. B. Beleg-Nr.):" : "Storno laut Terminal NICHT durchgeführt. Notiz:", "");
        if (note === null) return;
        setButtonBusy(btn, true);
        v2Send({ type: "RESOLVE_REVERSAL", commandId: v2Id(), reversalId: id, decision: act === "rev-yes" ? "DONE" : "NOT_PERFORMED", evidence: { note: note.trim() || "am Terminal geprüft" } });
      }
      else if (act === "rev-ack") { setButtonBusy(btn, true); v2Send({ type: "REVERSAL_ACK", commandId: v2Id(), reversalId: id }); }
      else if (act === "rev-show" && r) { v2.listOpen = false; v2ShowReversal(r.reversal_id); }
    };
  });
}

/** warning button in the paydesk terminal bar while something is open */
function v2RenderBadge() {
  const container = document.getElementById("zvt-terminal-selector");
  if (!container || !state.payV2) return;
  let badge = document.getElementById("v2-open-badge");
  const n = v2OpenCount();
  if (!n) { if (badge) badge.remove(); return; }
  if (!badge) {
    badge = document.createElement("button");
    badge.id = "v2-open-badge";
    badge.className = "zvt-terminal-btn zvt-busy";
    badge.onclick = () => v2OpenUnresolvedList();
    container.appendChild(badge);
  }
  badge.textContent = `⚠ ${n} offen`;
}

// ---------------------------------------------------------------- Storno (Addendum B)
function v2ConfirmReversal(entry) {
  resetConfirmActionsLayout();
  const termName = (state.terminals.find(t => t.id === entry.terminalId) || {}).name || entry.terminalId;
  els.confirmTitle.textContent = "Storno";
  els.confirmBody.innerHTML = `<div class="zvt-payment-dialog">
      <p>Kartenzahlung <b>${v2Euro(entry.amountMinor)}</b> (${escapeHtml(entry.cardName || "")}, Beleg ${escapeHtml(String(entry.receiptNumber || ""))})
      am Terminal <b>${escapeHtml(termName)}</b> stornieren?</p>
      <p>Die Rechnung in OrderSprinter wird dabei <b>nicht</b> geändert — das bitte danach manuell erledigen.</p>
    </div>`;
  els.confirmActions.innerHTML = `<button class="ghost" id="v2-rev-back">Zurück</button><button class="primary" id="v2-rev-go">Stornieren</button>`;
  els.confirmModal.classList.remove("hidden");
  document.getElementById("v2-rev-back").onclick = () => openCardReceiptsModal();
  const go = document.getElementById("v2-rev-go");
  go.onclick = () => {
    setButtonBusy(go, true);
    const commandId = v2Id();
    v2.reversal = { reversalId: null, commandId, receiptEntryId: entry.id, view: null, text: "", pending: true };
    v2Send({ type: "PAY_REVERSE", commandId, receiptEntryId: entry.id });
    v2RenderReversal();
  };
}

function v2ShowReversal(reversalId) {
  const known = (v2.reversals || []).find(x => x.reversal_id === reversalId);
  v2.reversal = { reversalId, view: known ? { reversalId, state: known.state, amountMinor: known.amount_minor, receiptNumber: known.receipt_number, terminalId: known.terminal_id } : null, text: "", pending: false };
  v2RenderReversal();
}

function v2RenderReversal() {
  const r = v2.reversal;
  if (!r || r.hidden) return;
  resetConfirmActionsLayout();
  const v = r.view;
  let body, actions;
  if (r.error) {
    body = `<div class="zvt-payment-declined">${escapeHtml(r.error)}</div>`;
    actions = `<button class="primary" id="v2-rev-ok">OK</button>`;
  } else if (!v) {
    body = `<div class="zvt-payment-status">Storno wird gestartet…</div>`;
    actions = "";
  } else if (V2_REVERSAL_RUNNING.includes(v.state)) {
    const cancelling = v.cancelRequested || v.state === "CANCELLING";
    body = `<div class="zvt-payment-amount">Storno ${v2Euro(v.amountMinor)}</div>
      <div class="zvt-payment-status">${escapeHtml(cancelling ? "Abbruch läuft — warte auf Bestätigung des Terminals" : (r.text || "Storno läuft — ggf. Karte am Terminal vorhalten"))}</div>`;
    actions = `<button class="ghost" id="v2-rev-hide">Ausblenden</button>
      <button class="ghost" id="v2-rev-cancel" ${cancelling || r.pending ? "disabled" : ""}>${cancelling ? "Abbruch läuft…" : "Abbrechen"}</button>`;
  } else if (v.state === "SUCCESS") {
    body = `<div class="zvt-payment-success">✓ Storno erfolgreich (${v2Euro(v.amountMinor)})</div>
      <p>Bitte jetzt die Rechnung in OrderSprinter manuell korrigieren. Bis dahin bleibt der Hinweis in „Offene Kartenvorgänge“.</p>`;
    actions = v.acknowledged ? `<button class="primary" id="v2-rev-ok">OK</button>`
      : `<button class="ghost" id="v2-rev-ok">Später</button><button class="primary" id="v2-rev-ack">Erledigt</button>`;
  } else if (v.state === "UNKNOWN") {
    body = `<div class="zvt-payment-unknown">⚠ Storno-Status unklar</div>
      <p>Bitte am Terminal prüfen, ob der Storno durchgeführt wurde, und in „Offene Kartenvorgänge“ klären. Das Terminal bleibt bis dahin gesperrt.</p>`;
    actions = `<button class="ghost" id="v2-rev-ok">Später</button><button class="primary" id="v2-rev-list">Jetzt klären</button>`;
  } else {
    const txt = v.state === "DECLINED" ? "Storno abgelehnt" : v.state === "CANCELLED" ? "Storno abgebrochen" : "Storno fehlgeschlagen";
    body = `<div class="zvt-payment-declined">✗ ${txt}${v.reason ? " (" + escapeHtml(String(v.reason)) + ")" : ""}</div><p>Es wurde nichts zurückgebucht.</p>`;
    actions = `<button class="primary" id="v2-rev-ok">OK</button>`;
  }
  els.confirmTitle.textContent = "Storno";
  els.confirmBody.innerHTML = `<div class="zvt-payment-dialog v2rev">${body}</div>`;
  els.confirmActions.innerHTML = actions;
  els.confirmModal.classList.remove("hidden");
  const on = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
  on("v2-rev-ok", () => { v2.reversal = null; openCardReceiptsModal(); });
  on("v2-rev-hide", () => { r.hidden = true; els.confirmModal.classList.add("hidden"); });
  on("v2-rev-cancel", () => { r.pending = true; v2Send({ type: "PAY_REVERSE_CANCEL", commandId: v2Id(), reversalId: r.reversalId }); v2RenderReversal(); });
  on("v2-rev-ack", () => v2Send({ type: "REVERSAL_ACK", commandId: v2Id(), reversalId: r.reversalId }));
  on("v2-rev-list", () => { v2.reversal = null; v2OpenUnresolvedList(); });
}

// ---------------------------------------------------------------- incoming messages
/** returns true when the message was a v2 payment message */
function handlePayV2Message(m) {
  switch (m.type) {
    case "PAY_ACTIVE": {
      state.payV2 = true;
      if (Array.isArray(m.terminals)) v2ApplyTerminals(m.terminals);
      v2.unresolved = m.unresolved || []; v2.reversals = m.reversals || [];
      v2RenderBadge();
      const store = v2LoadStore();
      const payments = m.payments || [];
      // restore the dialog: the payment the dialog showed, else the first open one of this POS
      const current = v2.ctx && payments.find(p => p.paymentId === v2.ctx.paymentId);
      const pick = current || payments[0];
      if (pick) {
        const restored = !v2.ctx || v2.ctx.paymentId !== pick.paymentId;
        if (restored) v2.ctx = v2CtxFromSnapshot(pick, store[pick.paymentId]);
        v2.ctx.snapshot = pick;
        v2.ctx.created = true;
        v2ResendPending();
        if (restored) v2RestoreToPaydesk(v2.ctx); else v2Render();
      } else if (v2.ctx && v2.ctx.created) {
        // not active any more (booked / closed meanwhile): fetch its final state
        v2ResendPending();
        v2Send({ type: "PAY_STATUS_GET", paymentId: v2.ctx.paymentId });
      } else {
        // booked payments whose receipts were never chosen (reload right after BOOKED)
        for (const [pid, c] of Object.entries(store)) {
          if (c.created && !c.receiptsDone && Date.now() - (c.savedAt || 0) < 30 * 60 * 1000) {
            v2.ctx = { ...c, snapshot: null, hidden: false };
            v2Send({ type: "PAY_STATUS_GET", paymentId: pid });
            break;
          }
        }
      }
      return true;
    }
    case "PAY_STATE":
    case "PAY_STATUS": {
      const s = m.payment;
      // restored context the broker does not know (any more): forget it
      if (!s && m.type === "PAY_STATUS" && v2.ctx && v2.ctx.created && !v2.ctx.snapshot) { v2Finish(v2.ctx, false); return true; }
      if (!s || s.foreign) return true;
      v2OnSnapshot(s);
      return true;
    }
    case "PAY_TEXT":
      if (v2.ctx && v2.ctx.paymentId === m.paymentId) {
        v2.ctx.text = m.text || "";
        const el = document.getElementById("zvt-payment-status");
        if (el && v2Phase(v2.ctx) === "RUNNING") el.textContent = v2.ctx.text;
      }
      return true;
    case "TERMINALS":
      state.payV2 = true;
      v2ApplyTerminals(m.terminals);
      v2RenderBadge();
      return true;
    case "UNRESOLVED":
      v2.unresolved = m.items || []; v2.reversals = m.reversals || [];
      v2RenderBadge();
      if (v2.listOpen && !els.confirmModal.classList.contains("hidden") && els.confirmBody.querySelector(".v2-list")) v2RenderUnresolvedList();
      return true;
    case "PAY_ACCEPTED":
      if (v2.ctx && v2.ctx.paymentId === m.paymentId) {
        v2ClearPending(m.commandId);
        v2.ctx.created = true;
        v2.ctx.text = "";
        if (m.payment) v2.ctx.snapshot = m.payment;
        v2SaveCtx(v2.ctx);
        v2Render();
      }
      return true;
    case "PAY_CANCEL_RESULT":
    case "PAY_CLOSED":
    case "RESOLVED":
    case "BOOKING_RESOLVED":
      if (v2.ctx && v2.ctx.pending && v2.ctx.pending.commandId === m.commandId) {
        v2ClearPending(m.commandId);
        if (m.payment) v2OnSnapshot(m.payment); else v2Render();
      } else if (m.type === "RESOLVED" || m.type === "BOOKING_RESOLVED") {
        if (m.payment) v2OnSnapshot(m.payment);
        if (!v2.ctx || v2.ctx.hidden || !m.payment || v2.ctx.paymentId !== m.payment.paymentId) v2OpenUnresolvedList();
      }
      if (m.type === "PAY_CLOSED" && v2.ctx && v2.ctx.paymentId === m.paymentId) v2Finish(v2.ctx, true);
      return true;
    case "PAY_REJECTED":
    case "PAY_ERROR": {
      if (v2.reversal && v2.reversal.commandId && v2.reversal.commandId === m.commandId) {
        v2.reversal.error = m.message || m.code; v2.reversal.pending = false; v2RenderReversal(); return true;
      }
      const ctx = v2.ctx;
      if (ctx && ctx.pending && ctx.pending.commandId === m.commandId) {
        v2ClearPending(m.commandId);
        const texts = {
          TERMINAL_BUSY: m.details && m.details.byOtherPos ? "Terminal wird gerade von einer anderen Kasse benutzt" : "Terminal ist belegt",
          TERMINAL_RECOVERING: "Terminal hat einen ungeklärten Vorgang — bitte zuerst in „Offene Kartenvorgänge“ klären",
          TERMINAL_UNAVAILABLE: "Terminal nicht bekannt / nicht erreichbar",
          BILL_BUSY: "Diese Rechnung hat bereits eine laufende oder bezahlte Kartenzahlung",
          AMOUNT_BELOW_BILL: "Betrag darf nicht kleiner als Rechnungsbetrag sein",
          ATTEMPT_ACTIVE: "Es läuft noch ein Zahlungsversuch",
          NOT_OWNER: "Diese Zahlung gehört zu einer anderen Kasse",
          WRONG_TERMINAL: "Eine Zahlung bleibt auf ihrem Terminal"
        };
        ctx.error = texts[m.code] || m.message || m.code || "Fehler";
        // the first request was refused: the broker closed (or never created) that payment id -> next try uses a new one
        if (!ctx.created && m.command === "PAY_REQUEST") { v2DropCtx(ctx.paymentId); ctx.paymentId = v2Id(); v2SaveCtx(ctx); }
        v2Render();
      } else if (m.command === "RESOLVE_BOOKING" || m.command === "RESOLVE_REVERSAL" || m.command === "REVERSAL_ACK" || m.command === "RESOLVE_ATTEMPT") {
        showWarnPopup(m.message || m.code || "Fehler");
      }
      return true;
    }
    case "PAY_BILL_PRINTED":
    case "PAY_HOST_CONVERTED": {
      const c = v2.lastFinalized && v2.lastFinalized.paymentId === m.paymentId ? v2.lastFinalized : null;
      if (!m.ok) {
        const what = m.type === "PAY_HOST_CONVERTED" ? "Bewirtungsbeleg konnte nicht erstellt werden" : "Kassenbon konnte nicht gedruckt werden";
        showWarnPopup(`${what}: ${m.message || m.code || "Fehler"}. Die Zahlung ist gebucht; bitte den Beleg in OrderSprinter nachdrucken.`);
      }
      if (c && c.afterBill) { c.afterBill(); c.afterBill = null; }
      return true;
    }
    case "PAY_REVERSE_ACCEPTED":
      if (v2.reversal && v2.reversal.commandId === m.commandId) {
        v2.reversal.reversalId = m.reversal.reversalId; v2.reversal.view = m.reversal; v2.reversal.pending = false;
        v2RenderReversal();
      }
      return true;
    case "REVERSAL_STATE":
      if (v2.reversal && v2.reversal.reversalId && m.reversal && m.reversal.reversalId === v2.reversal.reversalId) {
        const before = v2.reversal.view && v2.reversal.view.state;
        v2.reversal.view = m.reversal; v2.reversal.pending = false;
        if (before !== m.reversal.state) v2.reversal.hidden = false;
        v2RenderReversal();
      }
      return true;
    case "REVERSAL_TEXT":
      if (v2.reversal && v2.reversal.reversalId === m.reversalId) { v2.reversal.text = m.text || ""; v2RenderReversal(); }
      return true;
    case "PAY_REVERSE_CANCEL_RESULT":
      if (v2.reversal && v2.reversal.reversalId === m.reversalId) { v2.reversal.pending = false; v2RenderReversal(); }
      return true;
    case "REVERSAL_ACKED":
    case "REVERSAL_RESOLVED":
      if (v2.reversal && v2.reversal.reversalId === m.reversalId) { v2.reversal = null; openCardReceiptsModal(); }
      else if (v2.listOpen) v2Send({ type: "UNRESOLVED_LIST" });
      return true;
    default:
      return false;
  }
}

function v2CtxFromSnapshot(s, stored) {
  const term = state.terminals.find(t => t.id === s.terminalId);
  return {
    paymentId: s.paymentId, tableId: s.tableId, tableName: (stored && stored.tableName) || s.tableId, queueIds: (stored && stored.queueIds) || [],
    billTotalMinor: s.billTotalMinor, terminalId: s.terminalId, terminalName: (term && term.name) || (stored && stored.terminalName) || s.terminalId,
    paymentMethod: stored ? stored.paymentMethod : null, printBon: stored ? !!stored.printBon : false, host: !!s.host,
    amountInput: (stored && stored.amountInput) || "", pending: (stored && stored.pending) || null, created: true,
    sideEffectsDone: !!(stored && stored.sideEffectsDone), receiptsDone: !!(stored && stored.receiptsDone),
    hidden: false, snapshot: s, text: ""
  };
}

/** table name for a table id from the room list (0 = To-Go) */
function v2TableName(tableId) {
  if (Number(tableId) === 0) return "To-Go";
  for (const r of (state.rooms?.roomstables || [])) for (const t of (r.tables || [])) if (String(t.id) === String(tableId)) return t.name;
  return null;
}

/**
 * After a reload: open the cashier screen of the payment's table, then show the payment dialog on top
 * (owner request 2026-12-22). Only from the start screen, so an order screen in use is never left; otherwise
 * only the dialog is shown. Opening the cashier screen only reads the open items; it never pays anything.
 */
async function v2RestoreToPaydesk(ctx) {
  const onStart = els.startScreen && !els.startScreen.classList.contains("hidden");
  const name = v2TableName(ctx.tableId) || (ctx.tableName != null ? String(ctx.tableName) : null);
  if (onStart && ctx.tableId != null && name && state.user) {
    ctx.tableName = name;
    try { await openPaydesk({ id: Number(ctx.tableId), name }); }
    catch (e) { console.warn("v2 restore: opening the cashier screen failed", e); }
  }
  if (v2.ctx === ctx) { ctx.hidden = false; v2Render(); }
}

/** after a reconnect: resend the command that got no answer (same commandId -> stored result, no duplicate) */
function v2ResendPending() {
  const ctx = v2.ctx;
  if (ctx && ctx.pending && ctx.pending.msg) { ctx.pendingStale = false; v2Send(ctx.pending.msg); }
}

function v2OnSnapshot(s) {
  if (s.posId && s.posId !== ensureDeviceId()) return;     // another POS's payment (resolved from the list): not ours to show
  if (!v2.ctx || v2.ctx.paymentId !== s.paymentId) {
    // a payment of this POS the dialog does not show (e.g. resolved from the list): open it if it needs the cashier
    if (v2.ctx && v2CtxOpen(v2.ctx)) return;
    const stored = v2LoadStore()[s.paymentId];
    if (s.state === "CLOSED" || s.state === "REVERSED" || (s.booking.state === "BOOKED" && (!stored || stored.receiptsDone))) return;
    v2.ctx = v2CtxFromSnapshot(s, stored);
  }
  const ctx = v2.ctx;
  if (ctx.snapshot && s.revision != null && ctx.snapshot.revision != null && s.revision < ctx.snapshot.revision) return;  // stale
  const before = v2Phase(ctx);
  ctx.snapshot = s;
  ctx.created = true;
  // an answer for the pending command may have been lost: the snapshot shows it took effect
  if (ctx.pending && ctx.pendingStale) {
    const a = v2LastAttempt(s);
    if ((ctx.pending.type === "PAY_REQUEST" && a && V2_ACTIVE_ATTEMPT.includes(a.state)) || ctx.pending.type !== "PAY_REQUEST") v2ClearPending();
  }
  // booked by hand without a bill id: there is no bill the broker could print -> no receipt choice
  if (s.state === "PAID" && s.booking.state === "BOOKED" && !s.booking.billId) { ctx.receiptsDone = true; ctx.sideEffectsDone = true; }
  const after = v2Phase(ctx);
  if (before !== after) { ctx.hidden = false; ctx.text = after === "RUNNING" ? ctx.text : ""; }
  if (after === "RETRY" && before !== "RETRY") {
    const a = v2LastAttempt(s);
    // keep the amount that was sent (tip included) for the next try
    if (a && a.amountMinor !== s.billTotalMinor && !ctx.amountInput) ctx.amountInput = (a.amountMinor / 100).toFixed(2).replace(".", ",");
    sendBrokerMessage({ type: "DISPLAY_UPDATE", mode: "payment", payload: { state: "amount_entry", amount: (s.billTotalMinor / 100).toFixed(2) } });
  }
  v2SaveCtx(ctx);
  v2Render();
}

/** Kartenbelege: Storno button / Storno state for one receipt row (v2 lists only) */
function v2ReceiptRowExtras(e) {
  if (!state.payV2) return { label: "", button: "" };
  let label = "";
  if (e.type === "REVERSAL") label = " · <b>Storno-Beleg</b>";
  if (e.reversal) {
    const st = e.reversal.state;
    if (st === "SUCCESS") label += " · <b>storniert</b>";
    else if (st === "UNKNOWN") label += " · <b>Storno unklar</b>";
    else if (V2_REVERSAL_RUNNING.includes(st)) label += " · Storno läuft";
    else label += ` · Storno ${st === "DECLINED" ? "abgelehnt" : st === "CANCELLED" ? "abgebrochen" : "fehlgeschlagen"}`;
  }
  const button = e.reversible ? `<button class="ghost cr-storno" data-id="${escapeHtml(e.id)}">Storno</button>` : "";
  return { label, button };
}

// ====================================================================

init();
