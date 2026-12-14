/**
 * Test harness: starts the REAL broker (any copy of orders-v35/broker) in an isolated run directory,
 * with mock terminals pre-registered, and gives tests a scriptable POS client.
 * Test-only. The run directory is a copy: receipts, registry and config never touch real data.
 *
 * Needs `ws` resolvable from the run directory (install it in the parent of runRoot, e.g. ~/pos-dev).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function startBroker({
  srcBroker,                        // path of the broker directory to run (a copy is made)
  runRoot = path.join(os.homedir(), "pos-dev", "run"),
  name = "run-" + Date.now(),
  port = 0,                         // broker websocket port (0 = pick a free one)
  terminals = [],                   // [{ id, name, mockPort, tid }]
  zvt = {},                         // overrides for config.json zvt
  env = {},
  reuseRunDir = null                // restart a broker in an existing run directory (journal, receipts and registry kept)
}) {
  if (!port) port = 20000 + Math.floor(Math.random() * 20000);
  const runDir = reuseRunDir || path.join(runRoot, name);
  const brokerDir = path.join(runDir, "broker");
  if (!reuseRunDir) {
  fs.rmSync(runDir, { recursive: true, force: true });
  fs.mkdirSync(runDir, { recursive: true });
  fs.cpSync(srcBroker, brokerDir, {
    recursive: true,
    filter: (p) => {
      const b = path.basename(p);
      return !(b === "node_modules" || b === "receipts" || b === "receipts-archive" || b.startsWith("payment-terminals.json") || b.includes(".bak"));
    }
  });
  const cfg = {
    zvt_enabled: true,
    zvt: {
      password: "000000", configByte: 154, registrationTlvPermitPrint: true, registrationIncludeCurrency: true,
      receiptMode: "broker", receiptParam1F04: 3,
      // discoveryIntervalHours must stay below ~596 h: Node timers above 2^31-1 ms fire after 1 ms (tight loop)
      pollIntervalSeconds: 3600, discoveryIntervalHours: 24, recoveryScanCooldownSeconds: 9999,
      connectTimeoutMs: 1000, responseTimeoutMs: 2000, transactionTimeoutSeconds: 30,
      scanPorts: terminals.map((t) => t.mockPort), cidrs: ["127.0.0.1/32"], maxConcurrency: 4, currency: "EUR",
      registerBackoffSeconds: 1,
      receiptHeaderLines: ["MOCK CAFE"],                       // avoids the PHP/DB lookup of the company header
      print: { mode: "lan", lanHost: "127.0.0.1", lanPort: 9 }, // printing goes nowhere in tests
      ...zvt
    }
  };
  fs.writeFileSync(path.join(runDir, "config.json"), JSON.stringify(cfg, null, 2));
  const now = new Date().toISOString();
  const registry = {
    schemaVersion: 1, nextTerminalNumber: terminals.length + 1,
    terminals: terminals.map((t, i) => ({
      id: t.id, name: t.name || `Terminal ${i + 1}`, sequence: i + 1,
      identity: { serialNumber: `SN${i + 1}`, terminalIdentifier: t.tid },
      device: { deviceName: "A960", softwareVersion: "p03.0073.13.01" },
      network: { ip: "127.0.0.1", port: t.mockPort }, createdAt: now, lastSeenAt: now, lastVerifiedAt: now, runtimeStatus: "OFFLINE"
    }))
  };
  fs.writeFileSync(path.join(brokerDir, "payment-terminals.json"), JSON.stringify(registry, null, 2));
  }

  const t0 = Date.now();
  const log = [];
  const child = spawn(process.execPath, ["server.js"], {
    cwd: brokerDir,
    env: {
      ...process.env, PORT: String(port), BROKER_TOKEN: "test", POLL_INTERVAL_MS: "3600000", DEBUG_UPDATES: "0",
      POLL_URL: "http://127.0.0.1:9/x", CHANGES_URL: "http://127.0.0.1:9/x", PRICELEVEL_URL: "http://127.0.0.1:9/x", PRINTER_URL: "http://127.0.0.1:9/x",
      ...env
    }
  });
  const onData = (d) => d.toString().split("\n").filter(Boolean).forEach((line) => log.push({ t: Date.now() - t0, line }));
  child.stdout.on("data", onData); child.stderr.on("data", onData);
  let exited = null; child.on("exit", (c) => { exited = c; });
  for (let i = 0; i < 100 && !log.some((l) => /listening on/.test(l.line)); i++) {
    if (exited !== null) throw new Error("broker exited early:\n" + log.map((l) => l.line).join("\n"));
    await sleep(100);
  }
  if (!log.some((l) => /listening on/.test(l.line))) throw new Error("broker did not start:\n" + log.map((l) => l.line).join("\n"));

  const require = createRequire(path.join(brokerDir, "server.js"));
  const { WebSocket } = require("ws");

  /** scriptable POS client */
  async function connectPos({ clientName = "POS-TEST", deviceId = "POS-TEST-DEV", userId = "1", userName = "tester", protocol = 2 } = {}) {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const msgs = []; const waiters = [];
    const t1 = Date.now();
    ws.on("message", (d) => {
      let m; try { m = JSON.parse(d.toString()); } catch { return; }
      const e = { t: Date.now() - t1, abs: Date.now() - t0, msg: m }; msgs.push(e);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(e); }
    });
    await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
    const api = {
      ws, msgs,
      send: (obj) => ws.send(JSON.stringify(obj)),
      waitFor: (pred, ms = 5000) => {
        const hit = msgs.find((e) => pred(e.msg)); if (hit) return Promise.resolve(hit);
        return new Promise((resolve, reject) => {
          const w = { pred, resolve };
          waiters.push(w);
          setTimeout(() => {
            const i = waiters.indexOf(w);
            if (i >= 0) {
              waiters.splice(i, 1);
              reject(new Error(`waitFor timeout (${deviceId}) waiting for ${pred.toString().slice(0, 140)}; last: ${msgs.slice(-6).map((e) => e.msg.type + (e.msg.code ? ":" + e.msg.code : "")).join(", ")}`));
            }
          }, ms);
        });
      },
      close: () => ws.close()
    };
    api.send({ type: "REGISTER", role: "pos", clientName, deviceId, userId, userName, protocol });
    return api;
  }

  return {
    port, runDir, brokerDir, log, t0, connectPos,
    logLines: () => log.map((l) => `${String(l.t).padStart(6)} ${l.line}`),
    stop: async ({ keep = false, signal = "SIGTERM" } = {}) => {
      child.kill(signal);
      for (let i = 0; i < 30 && exited === null; i++) await sleep(100);
      if (exited === null) child.kill("SIGKILL");
      for (let i = 0; i < 30 && exited === null; i++) await sleep(100);
      if (!keep && !process.env.KEEP_RUN) fs.rmSync(runDir, { recursive: true, force: true });   // KEEP_RUN=1 keeps it for inspection
    }
  };
}
