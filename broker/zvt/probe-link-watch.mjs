// probe-link-watch.mjs — standalone LINK watcher for a ZVT terminal.
//
// PURPOSE
//   Diagnose the periodic ~1 min "terminal goes OFFLINE then comes back"
//   pattern seen on battery terminals (suspected WLAN power-save / PSM).
//   Runs OUTSIDE the broker. Does NOT touch the broker or its sessions.
//
// WHAT IT DOES
//   Mode A (default, SAFE): pure TCP connect test every 5s. connect -> close.
//     No ZVT bytes are sent, so it cannot disturb a running payment. Shows
//     exactly when the TCP link is down (power-save window) and when it
//     recovers, with latency per attempt.
//   Mode B (--zvt): opens its OWN second ZVT session and sends a real 05 01
//     Status-Enquiry every 5s, logging what comes back (80 00 / 04 ff / 06 0f
//     / nothing). MORE telling but opens a PARALLEL ZVT session to a LIVE
//     terminal -> can interfere with the broker during a payment. Only run B
//     when you are sure no payment is in progress, and keep it short.
//
// HOW TO RUN (production rule: ask before running on the live system)
//   Copy to the server and run in the foreground, Ctrl-C to stop:
//     scp broker/zvt/probe-link-watch.mjs ubuntu@192.168.0.33:/tmp/
//     ssh ubuntu@192.168.0.33 'node /tmp/probe-link-watch.mjs'            # Mode A, TCP only
//     ssh ubuntu@192.168.0.33 'node /tmp/probe-link-watch.mjs --zvt'      # Mode B, real 05 01
//   Target defaults to terminal-2 (192.168.0.115:20011). Override:
//     node /tmp/probe-link-watch.mjs --host 192.168.0.115 --port 20011
//
// EXPECTED SIGNAL
//   Regular, roughly periodic TIMEOUT windows (then CONNECT_OK again) ->
//   points to power-save / AP idle-timeout. Random/rare -> more like signal
//   strength. Terminal-1 (on charging dock, mains power) is the control: it
//   should show NO such windows.

import net from "net";

const args = process.argv.slice(2);
const getArg = (name, def) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : def;
};
const HOST = getArg("--host", "192.168.0.115");          // terminal-2
const PORT = parseInt(getArg("--port", "20011"), 10);
const INTERVAL = parseInt(getArg("--interval", "5000"), 10);
const CONNECT_TIMEOUT = parseInt(getArg("--ctimeout", "4000"), 10);
const ZVT = args.includes("--zvt");
const PASSWORD = getArg("--password", "000000");          // ZVT config password (mode B)

const ts = () => new Date().toISOString().slice(11, 23);
const hex = (b) => Buffer.from(b).toString("hex").replace(/(..)/g, "$1 ").trim();

// ---- Mode A: pure TCP connect test (safe, no ZVT) ----
function tcpProbe(i) {
  const t0 = Date.now();
  const s = net.createConnection({ host: HOST, port: PORT });
  let done = false;
  const finish = (res) => {
    if (done) return; done = true;
    console.log(`${ts()} #${i} ${res} (${Date.now() - t0}ms)`);
    try { s.destroy(); } catch {}
  };
  s.setTimeout(CONNECT_TIMEOUT);
  s.on("connect", () => finish("CONNECT_OK"));
  s.on("timeout", () => finish("TIMEOUT"));
  s.on("error", (e) => finish("ERROR " + e.code));
}

// ---- Mode B: real ZVT 05 01 on an own session (interferes -> use with care) ----
// Minimal 05 01 Status-Enquiry builder: 05 01 <len> <TLV password 06 00 ...>.
// We keep it dependency-free so the script is portable to /tmp.
function buildStatusEnquiry(pw) {
  // password as 3 BCD bytes
  const p = pw.padStart(6, "0");
  const bcd = Buffer.from([
    parseInt(p.slice(0, 2), 16) & 0xff,  // note: ZVT password is BCD; adjust if your config differs
    parseInt(p.slice(2, 4), 16) & 0xff,
    parseInt(p.slice(4, 6), 16) & 0xff,
  ]);
  // 05 01 <L> 06 00 ... (service byte config) — mirror the broker's known-good frame:
  // observed good frame: 05 01 05 00 00 00 03 06
  return Buffer.from([0x05, 0x01, 0x05, 0x00, 0x00, 0x00, 0x03, 0x06]);
}

function zvtProbe(i) {
  const t0 = Date.now();
  const s = net.createConnection({ host: HOST, port: PORT });
  let done = false;
  let gotAny = false;
  const finish = (res) => {
    if (done) return; done = true;
    console.log(`${ts()} #${i} ${res} (${Date.now() - t0}ms)`);
    try { s.destroy(); } catch {}
  };
  s.setTimeout(CONNECT_TIMEOUT + 4000); // allow time for ACK + completion
  s.on("connect", () => {
    const cmd = buildStatusEnquiry(PASSWORD);
    s.write(cmd);
    console.log(`${ts()} #${i} TX ${hex(cmd)}`);
  });
  s.on("data", (d) => {
    gotAny = true;
    console.log(`${ts()} #${i} RX ${hex(d)}`);
    // ACK the terminal's frames so the sequence can proceed (80 00 00)
    try { s.write(Buffer.from([0x80, 0x00, 0x00])); } catch {}
  });
  s.on("timeout", () => finish(gotAny ? "DONE(after RX)" : "NO_RX_TIMEOUT"));
  s.on("error", (e) => finish("ERROR " + e.code));
  s.on("close", () => finish(gotAny ? "CLOSED(after RX)" : "CLOSED(no RX)"));
}

let n = 0;
const run = () => { n += 1; (ZVT ? zvtProbe : tcpProbe)(n); };
console.log(`[probe-link-watch] ${ZVT ? "ZVT 05 01" : "TCP-only"} -> ${HOST}:${PORT} every ${INTERVAL / 1000}s. Ctrl-C to stop.`);
run();
setInterval(run, INTERVAL);
