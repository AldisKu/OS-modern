/** Review helper (TEST TOOL): prints the newest stored card receipt (customer copy) via the review broker on :3078. */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { WebSocket } = require("ws");
const ws = new WebSocket("ws://127.0.0.1:3078");
const done = (s) => { console.log(s); ws.close(); process.exit(0); };
setTimeout(() => done("timeout"), 15000);
ws.on("open", () => {
  ws.send(JSON.stringify({ type: "REGISTER", role: "pos", clientName: "PRINT-TEST", deviceId: "PRINT-TEST", userId: "8", userName: "test" }));
  ws.send(JSON.stringify({ type: "LIST_CARD_RECEIPTS" }));
});
ws.on("message", (d) => {
  const m = JSON.parse(d.toString());
  if (m.type === "CARD_RECEIPT_LIST") {
    const e = m.receipts.find((x) => x.hasCustomer);
    if (!e) return done("no receipt with a customer copy stored yet");
    ws.send(JSON.stringify({ type: "PRINT_CARD_RECEIPT", id: e.id, copyType: "customer" }));
  }
  if (m.type === "CARD_RECEIPT_PRINTED") done(JSON.stringify(m));
});
