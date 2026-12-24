/**
 * Ops tool: send ZVT "Reset Terminal" (06 18, no password) to ONE terminal and watch it come back.
 * Run on the POS server (.33) with Node 22:   node reset-terminal.mjs <terminal-id> [--yes]
 *
 * Safety:
 *  - refuses when the journal shows a running payment/Storno or a reservation on that terminal, or one that ended < 20 s ago
 *  - a terminal accepts ONE ECR connection: this opens a second one, so the broker's own link to that terminal is dropped
 *    and the broker reconnects by itself (health check, within about a minute)
 *  - without --yes it only prints what it would do
 */
import fs from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
const BROKER = process.env.BROKER_DIR || "/var/www/html/modern/broker";
const require = createRequire(BROKER + "/server.js");
const { ZvtLink } = await import(BROKER + "/zvt2/link.js");
const { buildFrame } = await import(BROKER + "/zvt/zvt-codec.js");
const Database = require("better-sqlite3");

const id = process.argv[2];
const yes = process.argv.includes("--yes");
if (!id) { console.error("usage: reset-terminal.mjs <terminal-id> [--yes]"); process.exit(2); }
const reg = JSON.parse(fs.readFileSync(BROKER + "/payment-terminals.json", "utf8"));
const t = reg.terminals.find((x) => x.id === id);
if (!t) { console.error("unknown terminal", id, "known:", reg.terminals.map((x) => x.id).join(", ")); process.exit(2); }
const ip = t.network.ip, port = t.network.port;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ts = () => new Date().toTimeString().slice(0, 8);
const say = (...a) => console.log(ts(), ...a);

// ---- idle check (read-only)
const db = new Database(BROKER + "/payments-v2.sqlite", { readonly: true });
const running = db.prepare(`SELECT COUNT(*) n FROM attempts a JOIN payments p USING(payment_id) WHERE p.terminal_id=? AND a.state NOT IN ('SUCCESS','DECLINED','CANCELLED','FAILED')`).get(id).n
  + db.prepare(`SELECT COUNT(*) n FROM reversals WHERE terminal_id=? AND state NOT IN ('SUCCESS','DECLINED','CANCELLED','FAILED')`).get(id).n;
const reserved = db.prepare(`SELECT COUNT(*) n FROM reservations WHERE terminal_id=?`).get(id).n;
const last = db.prepare(`SELECT MAX(a.updated_at) t FROM attempts a JOIN payments p USING(payment_id) WHERE p.terminal_id=?`).get(id).t || 0;
db.close();
const ago = Math.round((Date.now() - last) / 1000);
say(`${id} ${t.name} ${ip}:${port}  running=${running} reserved=${reserved} last payment activity ${last ? ago + " s ago" : "never"}`);
if (running || reserved || ago < 20) { say("NOT IDLE - refusing to reset"); process.exit(1); }
if (!yes) { say("dry run (no --yes): would send 06 18 now"); process.exit(0); }

// ---- send 06 18 on a fresh connection
const link = new ZvtLink(ip, port, { connectTimeoutMs: 4000, ackTimeoutMs: 5000, log: (dir, ...a) => { if (!/^TX 06 00/.test(dir + " " + a.join(" "))) say("  ", dir, ...a.map(String)); } });
let result = null;
try {
  await link.connect();
  say("connected, sending 06 18 (Reset Terminal)");
  result = await link.run(buildFrame(0x06, 0x18, Buffer.alloc(0)), { name: "reset", ackTimeoutMs: 5000, idleTimeoutMs: 20000, postStatusMs: 3000, totalTimeoutMs: 30000 });
  say("result:", JSON.stringify({ acked: result.acked, nak: result.nak, completion: result.completion, protocolComplete: result.protocolComplete, stray: result.stray }));
} catch (e) {
  say("link ended:", e.message, e.phase ? `(phase ${e.phase})` : "", e.partial ? `acked=${e.partial.acked}` : "");
  result = { error: e.message, acked: !!e.partial?.acked, phase: e.phase };
} finally { link.close(); }

if (result.nak != null) { say(`terminal answered NAK 0x${result.nak.toString(16)}: command not accepted (not restarted)`); process.exit(3); }
if (!result.acked) { say("no ACK: the terminal did not take the command"); process.exit(4); }
say("command acknowledged. Watching the terminal (TCP", `${ip}:${port})...`);

// ---- watch: down, then up again
const probe = () => new Promise((res) => {
  const s = net.createConnection({ host: ip, port }); const to = setTimeout(() => { s.destroy(); res(false); }, 1500);
  s.once("connect", () => { clearTimeout(to); s.destroy(); res(true); }); s.once("error", () => { clearTimeout(to); res(false); });
});
const t0 = Date.now(); let wentDown = null, cameBack = null, lastUp = null;
while (Date.now() - t0 < 4 * 60 * 1000) {
  const up = await probe();
  if (!up && !wentDown) { wentDown = Date.now(); say(`terminal DOWN after ${Math.round((wentDown - t0) / 1000)} s`); }
  if (up && wentDown && !cameBack) { cameBack = Date.now(); say(`terminal reachable again after ${Math.round((cameBack - wentDown) / 1000)} s down`); break; }
  if (up) lastUp = Date.now();
  await sleep(1500);
}
// exit codes: 0 restarted and back | 1 not idle, nothing sent | 2 usage | 3 NAK | 4 no ACK / unreachable | 5 never went down | 6 did not come back
if (!wentDown) { say("terminal never went unreachable within 4 min: it probably restarted only the payment app, or did nothing"); process.exit(5); }
if (!cameBack) { say("terminal did NOT come back within 4 min (check it physically)"); process.exit(6); }
say("done: terminal restarted and reachable");
process.exit(0);
