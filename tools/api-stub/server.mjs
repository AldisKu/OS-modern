/**
 * Stub of modernapi.php for broker booking tests (TEST TOOL). Implements only what the v2 booking worker uses:
 *   cmd=session            -> { loggedIn } for the session cookie
 *   cmd=paydesk_pay        -> books the queue ids (modes below), returns legacy-shaped JSON
 *   cmd=queue_bill_lookup  -> [{ queueid, billid }]
 * Control: stub.state.sessions (Set "name=id"), stub.state.payMode ("ok"|"error"|"notlogged"|"lostBooked"|"lostNotBooked"|"slow"),
 *          stub.state.calls (every request: cmd, cookie, body), stub.state.bills (queue id -> bill id).
 */
import http from "node:http";

export function startApiStub({ port = 0 } = {}) {
  const S = { sessions: new Set(), payMode: "ok", calls: [], bills: new Map(), nextBill: 50001, slowMs: 3000 };
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      const url = new URL(req.url, "http://x");
      let b = {}; try { b = body ? JSON.parse(body) : {}; } catch (_) {}
      const cmd = url.searchParams.get("cmd") || b.cmd;
      const cookie = req.headers.cookie || "";
      S.calls.push({ cmd, cookie, body: b, t: Date.now() });
      const logged = [...S.sessions].some((s) => cookie.split(/;\s*/).includes(s));
      const json = (o) => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
      if (cmd === "session") return json({ status: "OK", loggedIn: logged, user: logged ? { id: "8" } : null });
      if (!logged) return json({ status: "ERROR", code: "2", msg: "Nicht eingeloggt" });
      if (cmd === "queue_bill_lookup") {
        const ids = String(b.ids || "").split(",").filter(Boolean);
        return json({ status: "OK", msg: ids.map((q) => ({ queueid: q, billid: S.bills.get(q) ?? null })) });
      }
      if (cmd === "paydesk_pay") {
        const ids = String(b.ids || "").split(",").filter(Boolean);
        const mode = S.payMode;
        if (mode === "error") return json({ status: "ERROR", msg: "Keine Artikel zum Abrechnen" });
        if (mode === "notlogged") return json({ status: "ERROR", code: "2", msg: "Nicht eingeloggt" });
        if (ids.some((q) => S.bills.has(q))) return json({ status: "ERROR", code: "UNCLEAR", msg: "already paid" });
        const book = () => { const id = S.nextBill++; for (const q of ids) S.bills.set(q, id); return id; };
        if (mode === "lostBooked") { book(); req.socket.destroy(); return; }
        if (mode === "lostNotBooked") { req.socket.destroy(); return; }
        if (mode === "slow") await new Promise((r) => setTimeout(r, S.slowMs));
        const billid = book();
        return json({ status: "OK", msg: { billid, date: "2026-12-14 12:00:00", brutto: "50.70", total: "55.00", ebonurl: "https://ebon.invalid/x", ebonref: `ref-${billid}` } });
      }
      json({ status: "ERROR", msg: "unknown cmd" });
    });
  });
  return new Promise((resolve) => srv.listen(port, "127.0.0.1", () => resolve({
    port: srv.address().port, state: S,
    url: `http://127.0.0.1:${srv.address().port}/modern/modernapi.php`,
    close: () => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); })
  })));
}
