/**
 * Review setup (TEST TOOL, .117 only): keeps a v2 broker (port 3078) + ZVT mock running for the test instance
 * http://192.168.0.117:8080/modern/ so the screens can be tried by hand (e.g. on the iPad).
 *
 *   start: setsid nohup node tools/review/start-review.mjs > ~/pos-dev/review.log 2>&1 &
 *   stop:  kill $(cat ~/pos-dev/review.pid)
 *
 * Mock control API on :4011 (from any LAN machine), examples:
 *   curl -X POST 192.168.0.117:4011/scenario -d '{"outcome":"decline"}'            next payment declined
 *   curl -X POST 192.168.0.117:4011/scenario -d '{"dropAt":"processing"}'          next payment: outcome unknown
 *   curl -X POST 192.168.0.117:4011/scenario -d '{"cardMode":"manual"}'            next payment waits for:
 *   curl -X POST 192.168.0.117:4011/card/present -d '{}'                            ... the card
 *   curl -X POST 192.168.0.117:4011/scenario -d '{"cardMode":"manual","onAbort":"ignore"}'   cancel is ignored
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMock } from "../zvt-mock/server.mjs";
import { startBroker } from "../harness/broker-runner.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const runDir = path.join(os.homedir(), "pos-dev", "run", "review");
const mock = await startMock({ port: 4010, ctl: 4011, tid: "69118151" });
Object.assign(mock.state.defaults, { cardDelayMs: 4000, processMs: 1500 });
const reuse = fs.existsSync(path.join(runDir, "broker", "payments-v2.sqlite"));
// card receipts, "alle drucken" and EOD receipts go to the PDF capture queue (viewer http://192.168.0.117:8080/printed/)
const PRINT = { mode: "cups", cupsPrinter: "PDFKASSE", cupsHost: null };
if (reuse) {
  const f = path.join(runDir, "config.json");
  const cfg = JSON.parse(fs.readFileSync(f, "utf8"));
  cfg.zvt.print = PRINT;
  fs.writeFileSync(f, JSON.stringify(cfg, null, 2));
}
const broker = await startBroker({ srcBroker: path.resolve(here, "../../broker"), port: 3078,
  ...(reuse ? { reuseRunDir: runDir } : { name: "review" }),
  terminals: [{ id: "terminal-1", name: "Terminal 1 (Mock)", mockPort: 4010, tid: "69118151" }],
  zvt: { engine: "v2", legacyApiUrl: "http://127.0.0.1:8080/modern/modernapi.php", pollIntervalSeconds: 60, transactionTimeoutSeconds: 60, print: PRINT },
  env: { BROKER_TOKEN: "" } });
fs.writeFileSync(path.join(os.homedir(), "pos-dev", "review.pid"), String(process.pid));
console.log(`review running: broker :3078 (run dir ${broker.runDir}${reuse ? ", journal kept" : ""}), mock :4010, control :4011`);
let shown = 0;
const flush = setInterval(() => { const l = broker.logLines(); for (; shown < l.length; shown++) if (!/ (RX|TX) /.test(l[shown])) console.log(l[shown]); }, 1000);
const stop = async () => { clearInterval(flush); await broker.stop({ keep: true }); await mock.close(); process.exit(0); };
process.on("SIGTERM", stop); process.on("SIGINT", stop);
