/**
 * Run the REAL broker's terminal discovery in an isolated test broker against given hosts only.
 *   node tools/harness/discover-emulator.mjs [host=192.168.0.106] [ports=20011,20012] [seconds=40]
 * Prints the discovery log lines and the resulting terminal registry. The run directory is removed afterwards
 * (KEEP_RUN=1 keeps it). Never scans a subnet: the CIDR is the single host given.
 */
import fs from "node:fs";
import path from "node:path";
import { startBroker } from "./broker-runner.mjs";

const host = process.argv[2] || "192.168.0.106";
const ports = (process.argv[3] || "20011,20012").split(",").map(Number);
const seconds = Number(process.argv[4] || 40);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cidr30 = (ip) => { const p = ip.split(".").map(Number); p[3] = p[3] & 0xfc; return `${p.join(".")}/30`; };
console.log(`discovery range: ${cidr30(host)} ports ${ports.join(",")}`);

const broker = await startBroker({
  srcBroker: path.resolve(new URL("../../broker", import.meta.url).pathname),
  name: "discover-" + Date.now(),
  terminals: [],                                   // empty registry -> discovery runs at startup
  // the broker's expandCidr() accepts /16../30 only; a /30 around the host is the smallest range (probes 2 hosts)
  zvt: { scanPorts: ports, cidrs: [cidr30(host)], pollIntervalSeconds: 3600, discoveryIntervalHours: 24, connectTimeoutMs: 3000 },
  env: { ZVT_DEBUG: "true" }
});
const t0 = Date.now();
let reg = null;
while (Date.now() - t0 < seconds * 1000) {
  await sleep(1000);
  if (broker.log.some((l) => /DISCOVERY: (Found|finished|done)/i.test(l.line)) && Date.now() - t0 > 8000) break;
}
try { reg = JSON.parse(fs.readFileSync(path.join(broker.brokerDir, "payment-terminals.json"), "utf8")); } catch (_) {}
console.log(broker.logLines().filter((l) => /DISCOVERY|REGISTRY|registered|HEALTH|ZVT .* (TX|RX)|error|Error/i.test(l)).slice(0, 80).join("\n"));
console.log("\nREGISTRY:", JSON.stringify(reg && reg.terminals.map((t) => ({ id: t.id, tid: t.identity?.terminalIdentifier, ip: t.network?.ip, port: t.network?.port, device: t.device, status: t.runtimeStatus })), null, 2));
await broker.stop();
