/**
 * Payment engine v2: wiring into the existing broker (selected with config.json zvt.engine = "v2").
 *
 * - Opens the journal (broker/payments-v2.sqlite by default) and runs restart recovery BEFORE accepting commands.
 * - One TerminalController per registered terminal (payment-terminals.json). The v1 TerminalManager is constructed
 *   but never started in v2 mode, so it opens no second connection to a terminal (a terminal allows one ECR session).
 * - Card receipts, "alle drucken", archive and delete keep using the v1 receipt store and printer (handled by v1).
 * - v1 payment messages (PAYMENT_REQUEST ...) get UPGRADE_REQUIRED: an old cached POS page must reload.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Journal } from "./journal.js";
import { TerminalController } from "./terminal-controller.js";
import { PaymentManager } from "./payment-manager.js";
import { BookingWorker, SessionRegistry } from "./booking.js";
import { TERMINAL as T, PAYMENT as P } from "./states.js";

export const V2_TYPES = new Set(["PAY_REQUEST", "PAY_CANCEL", "PAY_CLOSE", "PAY_STATUS_GET", "PAY_LIST_ACTIVE", "UNRESOLVED_LIST", "RESOLVE_ATTEMPT"]);
const V1_PAYMENT_TYPES = new Set(["PAYMENT_REQUEST", "PAYMENT_CANCEL", "PAYMENT_CHANGE_AMOUNT", "PAYMENT_STATUS_REQUEST", "PRINT_CUSTOMER_RECEIPT", "PRINT_MERCHANT_RECEIPT"]);

export function posIdOf(ws) { return (ws.meta && (ws.meta.deviceId || ws.meta.clientName)) || `ws-${ws.meta?.id ?? "?"}`; }

export function createEngineV2({ config, clients, brokerDir, tm, receiptStore, printReceipt, v1, log }) {
  const retryTtlMs = (config.retryReservationSeconds ?? 30) * 1000;
  const file = config.journalFile || path.join(brokerDir, "payments-v2.sqlite");
  const journal = new Journal(file);
  const recovery = journal.recoverAfterRestart({ retryTtlMs });
  log(`V2: journal ${file}; recovery ${JSON.stringify(recovery)}; invariants ${JSON.stringify(journal.checkInvariants())}`);

  const zvt = {
    password: config.password || "000000", configByte: config.configByte || 0x9a, currencyCode: 978,
    receiptParam1F04: config.receiptParam1F04 ?? null, connectTimeoutMs: config.connectTimeoutMs || 3000,
    registrationOpts: { includeCurrency: config.registrationIncludeCurrency !== false, serviceByte: config.registrationServiceByte ?? 0x01,
      tlvPermitPrint: config.registrationTlvPermitPrint !== false }
  };
  const controllers = new Map();
  const unresolvedTerminals = new Set(journal.unresolved().filter((u) => u.state === P.UNRESOLVED).map((u) => u.terminal_id));
  function buildControllers() {
    for (const t of tm.registry.terminals) {
      const c = new TerminalController({
        terminal: { id: t.id, name: t.name, ip: t.network.ip, port: t.network.port, tid: t.identity?.terminalIdentifier?.startsWith("sim-") ? null : t.identity?.terminalIdentifier },
        journal, zvt, transactionTimeoutMs: (config.transactionTimeoutSeconds || 120) * 1000, retryTtlMs,
        healthIntervalMs: (config.pollIntervalSeconds || 60) * 1000,
        log: (...a) => { if (!/ (RX|TX)$/.test(String(a[1])) || config.debug) log("V2", ...a); }
      });
      if (unresolvedTerminals.has(t.id)) c.state = T.RECOVERING;          // blocked until the outcome is resolved
      controllers.set(t.id, c);
    }
  }
  buildControllers();
  const manager = new PaymentManager({ journal, controllers, retryTtlMs, log: (...a) => log("V2", ...a) });
  for (const c of controllers.values()) c.start();

  const send = (ws, m) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const posClients = () => [...clients].filter((c) => c.meta && c.meta.role === "pos" && c.readyState === c.OPEN);
  manager.on("publish", ({ to, posId, msg }) => {
    for (const c of posClients()) {
      if (to === "owner" && posIdOf(c) !== posId) continue;
      if (msg.type === "TERMINALS") send(c, { type: "TERMINALS", terminals: manager.terminalsView(posIdOf(c)), ts: msg.ts });
      else send(c, msg);
    }
  });
  const sessions = new SessionRegistry();
  const booking = new BookingWorker({
    journal, sessions, apiUrl: config.legacyApiUrl || "http://127.0.0.1/modern/modernapi.php",
    timeoutMs: (config.bookingTimeoutSeconds || 30) * 1000,
    inflightMs: config.bookingInflightSeconds != null ? config.bookingInflightSeconds * 1000 : null,
    onChange: (paymentId) => { manager.publishPayment(paymentId); manager.publishUnresolved(); },
    log: (...a) => log("V2", ...a)
  });

  manager.on("paid", ({ paymentId, attemptId }) => {
    const p = journal.getPayment(paymentId);
    const a = p?.attempts.find((x) => x.attempt_id === attemptId);
    const o = a?.outcome || {};
    // receipt failures never touch the financial outcome or the booking (spec 8)
    if (o.receipts) {
      try {
        receiptStore.save({ requestId: attemptId, terminalId: p.terminal_id, amountMinor: o.amountMinor ?? a.amount_minor, currency: "EUR",
          cardName: o.cardName, traceNumber: o.ta, receiptNumber: o.beleg, resultCode: 0 },
        { merchantLines: o.receipts.merchant || [], customerLines: o.receipts.customer || [] });
      } catch (e) { log(`V2: receipt store failed for ${attemptId}: ${e.message}`); }
    }
    booking.enqueue(paymentId);
  });

  const legacyTerminalList = (posId) => manager.terminalsView(posId).map((t) => ({
    id: t.id, name: t.name, status: t.available ? "AVAILABLE" : t.state === T.OFFLINE ? "OFFLINE" : "BUSY", v2: t
  }));

  async function eodOne(terminalId) {
    const c = controllers.get(terminalId);
    const name = c?.t.name || terminalId;
    const r = await manager.endOfDay(terminalId);
    const out = { terminalId, terminalName: name };
    if (r.blocked) return { ...out, status: "BLOCKED", error: r.reason || "offene Kartenzahlung ohne geklärten Ausgang oder Buchung", unresolved: r.unresolved || [] };
    if (r.offline) return { ...out, status: "OFFLINE", error: r.error };
    if (r.uncertain) return { ...out, status: "UNCERTAIN", error: r.error };
    if (!r.ok) return { ...out, status: r.resultCode != null ? "REJECTED" : "FAILED", resultCode: r.resultCode, error: r.error || null };
    out.status = "SUCCESS";
    try { const e = receiptStore.saveEod({ terminalId, zvtTid: r.terminalIdentifier, resultCode: r.resultCode, lines: r.lines }); out.receiptId = e ? e.id : null; }
    catch (e) { log(`V2 EOD: saveEod failed ${terminalId}: ${e.message}`); }
    out.printed = false;
    if (r.lines?.length) { try { await printReceipt(r.lines, "merchant"); out.printed = true; } catch (e) { out.printError = e.message; } }
    return out;
  }

  return {
    engine: "v2", journal, manager, controllers, sessions, booking,
    /** session handed over by modernapi.php (login / session_announce / logout). The id itself is never logged. */
    onSession(p) {
      const deviceId = typeof p.deviceId === "string" ? p.deviceId : "";
      if (!deviceId) return;
      if (p.event === "SESSION_END") { sessions.delete(deviceId); log(`V2: session end for ${deviceId}`); return; }
      if (p.event !== "SESSION" || !p.sessionId || !p.sessionName || !/^[A-Za-z0-9_-]{1,64}$/.test(p.sessionName) || !/^[A-Za-z0-9,-]{1,256}$/.test(p.sessionId)) return;
      sessions.set(deviceId, { sessionName: p.sessionName, sessionId: p.sessionId, userId: p.userId ?? null, userName: p.userName ?? null });
      log(`V2: session for ${deviceId} (user ${p.userId ?? "?"})`);
      booking.resumeFor(deviceId);
    },
    onRegister(ws) {
      if (ws.meta?.role !== "pos") return;
      send(ws, manager.listActive({ posId: posIdOf(ws) }));
    },
    async handleMessage(ws, msg) {
      const ctx = { posId: posIdOf(ws), userId: ws.meta?.userId || null };
      if (V2_TYPES.has(msg.type)) { send(ws, { ...manager.handle(ctx, msg), ts: Date.now() }); return; }
      if (V1_PAYMENT_TYPES.has(msg.type)) {
        send(ws, { type: "PAYMENT_STATUS", requestId: msg.requestId, state: "FAILED", error: "UPGRADE_REQUIRED", message: "Kasse bitte neu laden (neue Version)", ts: Date.now() });
        return;
      }
      switch (msg.type) {
        case "REQUEST_TERMINALS":
          send(ws, { type: "TERMINAL_LIST", terminals: legacyTerminalList(ctx.posId), manualAvailable: true, ts: Date.now() });
          return;
        case "TRIGGER_DISCOVERY": {
          const busy = [...controllers.values()].some((c) => !c.idle || journal.reservation(c.t.id));
          if (busy) { send(ws, { type: "DISCOVERY_COMPLETE", terminals: legacyTerminalList(ctx.posId), refused: "terminal in use", ts: Date.now() }); return; }
          for (const c of controllers.values()) await c.stop();
          await tm.discover();
          controllers.clear(); buildControllers();
          for (const c of controllers.values()) { manager.attach(c); c.start(); }
          send(ws, { type: "DISCOVERY_COMPLETE", terminals: legacyTerminalList(ctx.posId), ts: Date.now() });
          manager.publishTerminals();
          return;
        }
        case "TERMINAL_EOD": {
          const r = await eodOne(msg.terminalId);
          send(ws, { type: "EOD_RESULT", ...r, ts: Date.now() });
          manager.publishTerminals();
          return;
        }
        case "TERMINAL_EOD_ALL": {
          const results = [];
          for (const c of controllers.values()) {                          // strictly sequential, like v1
            send(ws, { type: "EOD_PROGRESS", terminalId: c.t.id, terminalName: c.t.name || c.t.id, phase: "running", ts: Date.now() });
            let r;
            try { r = await eodOne(c.t.id); } catch (e) { r = { terminalId: c.t.id, terminalName: c.t.name, status: "UNCERTAIN", error: e.message }; }
            results.push(r);
            send(ws, { type: "EOD_PROGRESS", phase: "done", ...r, ts: Date.now() });
            manager.publishTerminals();
          }
          send(ws, { type: "EOD_ALL_DONE", results, ts: Date.now() });
          return;
        }
        case "LIST_CARD_RECEIPTS": {
          // v1 list + Storno state per receipt (v2 only)
          const rev = journal.reversalsByReceipt();
          const items = receiptStore.list().map((e) => {
            const r = rev.get(e.id);
            const type = e.type || "MERCHANT_PAYMENT";
            return { id: e.id, type, timestamp: e.timestamp, terminalId: e.terminalId, amountMinor: e.amountMinor, currency: e.currency,
              cardName: e.cardName, hasMerchant: !!e.merchantFile, hasCustomer: !!e.customerFile, reversalOf: e.reversalOf || null,
              receiptNumber: e.receiptNumber || null,
              reversal: r ? manager.reversalView(r) : null,
              reversible: type === "MERCHANT_PAYMENT" && !!e.receiptNumber && !!e.terminalId && controllers.has(e.terminalId) &&
                (!r || ["DECLINED", "CANCELLED", "FAILED"].includes(r.state)) };
          });
          send(ws, { type: "CARD_RECEIPT_LIST", receipts: items, ts: Date.now() });
          return;
        }
        case "PAY_REVERSE": {
          const reject = (code, message) => send(ws, { type: "PAY_REJECTED", command: msg.type, commandId: msg.commandId, receiptEntryId: msg.receiptEntryId, code, message, ts: Date.now() });
          const e = receiptStore.list().find((x) => x.id === msg.receiptEntryId);
          if (!e) return reject("NOT_FOUND", "Beleg nicht gefunden");
          if ((e.type || "MERCHANT_PAYMENT") !== "MERCHANT_PAYMENT" || !e.receiptNumber) return reject("NOT_REVERSIBLE", "Dieser Beleg kann nicht storniert werden");
          const c = controllers.get(e.terminalId);
          if (!c) return reject("TERMINAL_UNAVAILABLE", "Terminal dieses Belegs ist nicht bekannt");
          if (c.state === T.RECOVERING) return reject("TERMINAL_RECOVERING", "Terminal hat einen ungeklärten Vorgang");
          const res = journal.reservation(e.terminalId);
          if (res && (res.expires_at == null || res.expires_at > Date.now())) return reject("TERMINAL_BUSY", "Terminal ist gerade belegt");
          const att = e.requestId ? journal.q.attempt.get(e.requestId) : null;
          const pay = att ? journal.q.payment.get(att.payment_id) : null;
          let r;
          try {
            r = journal.createReversal({ commandId: msg.commandId, reversalId: randomUUID(), receiptEntryId: e.id,
              paymentId: pay && pay.state === P.PAID ? pay.payment_id : null, attemptId: att ? att.attempt_id : null,
              terminalId: e.terminalId, receiptNumber: e.receiptNumber, amountMinor: e.amountMinor, posId: ctx.posId, userId: ctx.userId });
          } catch (err) { return reject(err.code || "ERROR", err.message); }
          send(ws, { type: "PAY_REVERSE_ACCEPTED", commandId: msg.commandId, duplicate: !!r.duplicate, reversal: manager.reversalView(journal.reversal(r.reversalId)), ts: Date.now() });
          if (r.duplicate) return;
          manager.publishReversal(r.reversalId);
          c.reverse(r.reversalId).then((out) => {
            if (out.state === "SUCCESS" && out.outcome?.receipts) {
              try {
                receiptStore.save({ type: "REVERSAL", reversalOf: e.id, requestId: r.reversalId, terminalId: e.terminalId, amountMinor: e.amountMinor,
                  currency: "EUR", cardName: out.outcome.cardName || e.cardName, traceNumber: out.outcome.ta, receiptNumber: out.outcome.beleg, resultCode: 0 },
                { merchantLines: out.outcome.receipts.merchant || [], customerLines: out.outcome.receipts.customer || [] });
              } catch (err) { log(`V2: reversal receipt store failed: ${err.message}`); }
            }
            if (r.paymentId) manager.publishPayment(r.paymentId);
            manager.publishReversal(r.reversalId); manager.publishUnresolved(); manager.publishTerminals();
          }).catch((err) => log("V2 reversal failed", err.stack));
          return;
        }
        case "PAY_REVERSE_CANCEL": {
          const rv = journal.reversal(msg.reversalId);
          if (!rv) { send(ws, { type: "PAY_REJECTED", command: msg.type, commandId: msg.commandId, code: "NOT_FOUND" }); return; }
          const st = journal.requestReversalCancel(msg.reversalId);
          const how = controllers.get(rv.terminal_id)?.cancel(msg.reversalId) ?? "flagged";
          manager.publishReversal(msg.reversalId);
          send(ws, { type: "PAY_REVERSE_CANCEL_RESULT", commandId: msg.commandId, reversalId: msg.reversalId, state: st.state, how, ts: Date.now() });
          return;
        }
        case "REVERSAL_ACK":
        case "RESOLVE_REVERSAL": {
          let r;
          try {
            if (msg.type === "REVERSAL_ACK") r = journal.acknowledgeReversal(msg.reversalId, ctx.userId);
            else {
              const to = msg.decision === "DONE" ? "SUCCESS" : msg.decision === "NOT_PERFORMED" ? "CANCELLED" : null;
              if (!to) throw Object.assign(new Error("decision must be DONE or NOT_PERFORMED"), { code: "INVALID" });
              r = journal.resolveReversal(msg.reversalId, to, { byUser: ctx.userId, byPos: ctx.posId, evidence: msg.evidence });
              controllers.get(journal.reversal(msg.reversalId).terminal_id)?.markRecovered();
            }
          } catch (err) { send(ws, { type: "PAY_REJECTED", command: msg.type, commandId: msg.commandId, code: err.code || "ERROR", message: err.message }); return; }
          manager.publishReversal(msg.reversalId); manager.publishUnresolved(); manager.publishTerminals();
          send(ws, { type: msg.type === "REVERSAL_ACK" ? "REVERSAL_ACKED" : "REVERSAL_RESOLVED", commandId: msg.commandId, ...r, ts: Date.now() });
          return;
        }
        case "PAY_PRINT_CARD_RECEIPT": {
          // customer copy of the card receipt of a paid payment (the v1 PRINT_CUSTOMER_RECEIPT works on v1 request ids)
          const p = journal.getPayment(msg.paymentId);
          const e = p?.paid_attempt_id ? receiptStore.list().find((x) => x.requestId === p.paid_attempt_id) : null;
          if (!e || !e.customerFile) {
            send(ws, { type: "CARD_RECEIPT_PRINTED", paymentId: msg.paymentId, copyType: "customer", success: false, error: "NOT_FOUND", ts: Date.now() });
            return;
          }
          return v1.handleMessage(ws, { type: "PRINT_CARD_RECEIPT", id: e.id, copyType: "customer" });
        }
        case "RESOLVE_BOOKING": {
          // cashier decision for a paid payment whose booking failed or is unclear (any cashier, spec 16)
          //   RETRY  : FAILED -> PENDING and book again; UNKNOWN/PENDING -> check / book again
          //   BOOKED : the bill was booked by hand in the legacy POS (evidence required, optional billId)
          const reject = (code, message) => send(ws, { type: "PAY_REJECTED", command: msg.type, commandId: msg.commandId, paymentId: msg.paymentId, code, message, ts: Date.now() });
          const p = journal.getPayment(msg.paymentId);
          if (!p) return reject("NOT_FOUND", "Zahlung nicht gefunden");
          const b = p.booking.state;
          const evidence = { note: String(msg.evidence?.note || "").slice(0, 300), byPos: ctx.posId };
          try {
            if (msg.decision === "RETRY") {
              if (b === "BOOKING_FAILED") journal.transitionBooking(p.payment_id, "BOOKING_PENDING", { resolution: true, byUser: ctx.userId, byPos: ctx.posId, evidence });
              else if (!["BOOKING_UNKNOWN", "BOOKING_PENDING"].includes(b)) return reject("STALE", `Buchung ist ${b}`);
              booking.enqueue(p.payment_id);
            } else if (msg.decision === "BOOKED") {
              if (!["BOOKING_FAILED", "BOOKING_UNKNOWN"].includes(b)) return reject("STALE", `Buchung ist ${b}`);
              if (!evidence.note) return reject("INVALID", "Bitte kurz notieren, wie gebucht wurde");
              const billId = /^\d{1,12}$/.test(String(msg.billId ?? "")) ? String(msg.billId) : null;
              journal.transitionBooking(p.payment_id, "BOOKED", { resolution: true, byUser: ctx.userId, byPos: ctx.posId, evidence, data: { billId, byParty: "manual" } });
            } else return reject("INVALID", "decision must be RETRY or BOOKED");
          } catch (err) { return reject(err.code || "ERROR", err.message); }
          manager.publishPayment(p.payment_id); manager.publishUnresolved();
          send(ws, { type: "BOOKING_RESOLVED", commandId: msg.commandId, paymentId: p.payment_id, payment: manager.snapshot(p.payment_id), ts: Date.now() });
          return;
        }
        case "PAY_PRINT_BILL":
        case "PAY_CONVERT_HOST": {
          const p = journal.getPayment(msg.paymentId);
          if (!p || p.pos_id !== ctx.posId) { send(ws, { type: "PAY_REJECTED", command: msg.type, commandId: msg.commandId, code: p ? "NOT_OWNER" : "NOT_FOUND" }); return; }
          const r = msg.type === "PAY_PRINT_BILL"
            ? await booking.printBill(msg.paymentId, { useaddrecprinter: msg.useaddrecprinter ?? 1 })
            : await booking.convertHost(msg.paymentId, { print: msg.print !== false });
          send(ws, { type: msg.type === "PAY_PRINT_BILL" ? "PAY_BILL_PRINTED" : "PAY_HOST_CONVERTED", commandId: msg.commandId, paymentId: msg.paymentId, ...r, payment: manager.snapshot(msg.paymentId), ts: Date.now() });
          return;
        }
        default:
          return v1.handleMessage(ws, msg);                                 // card receipts: list, print, print all, archive, delete
      }
    },
    async stop() { for (const c of controllers.values()) await c.stop(); journal.close(); }
  };
}
