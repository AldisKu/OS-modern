# Implementation and test plan: payment redesign

Status: plan, 2026-12-13. Nothing in this plan has been implemented or deployed yet.
Inputs: `newtransactionhandling.md` (spec + Addendum A booking by session capture + Addendum B Storno),
`ZVT_PAYMENT_FLOW_ANALYSIS.md` (incident 13.12.2026), `SESSION_BRIEFING.md`, and the read-only legacy reference
`../ordersprinter-2.9.12-reference/`. Scope limits from the spec stay: no change to the legacy POS, its DB or its
functions; changes only in Modern POS (`modern/app.js`), Modern POS API (`php/modernapi.php`) and the ZVT broker.

## 1. Risk principles (how this stays low-risk and easy to debug)

1. **Engine switch, old engine stays.** The new code lives in a new folder `broker/zvt2/`. `initZvt()` picks the
   engine from `config.json` `zvt.engine` (`"v1"` default, `"v2"`). Rollback = set `"v1"`, restart broker, reload the POS.
   The old engine is removed only in a later release after weeks of stable operation.
2. **Additive only.** New SQLite journal file next to the broker. No legacy table, column or function is touched.
   New messages are added; nothing is renamed. The legacy `afterPayment` hook stays as it is.
3. **Small stages with exit criteria.** Every stage has its own tests, can be deployed or not deployed on its own,
   and has a rollback. Nothing starts before the previous exit criteria are met.
4. **Pure logic separated from I/O.** State machine and journal are pure modules with exhaustive unit tests;
   the terminal controller is the only component that talks to a ZVT session. This is what makes bugs easy to catch.
5. **Reproduce first.** Before changing anything, the incident is reproduced against the CURRENT code with a mock
   terminal (S0). The same test later proves the fix and stays as a regression guard.
6. **Everything observable.** Structured, correlated logging (payment id, attempt id, command id, terminal, pos)
   from the first stage on, so every later test failure and every café incident can be read from the log.
7. **Nothing on production without approval.** Tests run on `.117` (test) or locally. `.33` is read-only until the
   rollout stage, and the production broker is never restarted during an active or unresolved terminal operation.
8. **No real card money in automated tests.** Real-terminal tests are manual, supervised, own card, small amount.

## 2. Environments and tools

| Machine | Role | State today |
|---|---|---|
| Mac (workspace) | Editing, git, documents. No Node/PHP installed. | `orders-v35` on branch `v35-work`, uncommitted "alle drucken" change in `broker/zvt/index.js` |
| `.117` (`aldis@192.168.0.117`) | **Test environment** | Ubuntu 24.04, PHP 8.3, MariaDB 10.11, Apache, Node 18 (system) and **Node 22.24 installed at `~/tools/node22`** (checksum verified), internet access, gcc/make/python3/jq/socat/tcpdump, passwordless sudo. Legacy **2.9.12 restored on :80** (DB `ordersprinter`, with the old broker on :3077) = stable fallback. DB `ordersprinterv3` and the 3.0.10 tree are kept untouched. |
| Windows PC (user) | Terminal emulator host, browsers, packet capture | Available, all rights |
| `.33` production | Rollout target | Read-only until S9. Checks still open: Node version, `dblog`, diff local vs live |
| `.10` kasse2 | Printing | Not touched |

**Verified on `.117`:** `better-sqlite3` 13.2.0 builds and loads on Node 22.24; built-in `node:sqlite` also works
(prints an "experimental" warning). Decision (pinned, one dependency): use **`better-sqlite3`, exact version**
unless `.33` has Node 22 or newer, in which case `node:sqlite` is an option. Needs the `.33` Node check.

**Tools (suggested):**
- Test runner: Node's built-in `node:test` (no new dependency). Production broker dependencies stay `ws` + `better-sqlite3`.
- WebSocket scripting for protocol tests: a small Node test client (written in S0); `websocat` optional.
- UI end-to-end: **Playwright** (dev-only), run on the Windows PC or Mac. WebKit project approximates iPad Safari;
  Chromium for desktop; touch emulation for the double-tap tests.
- `sqlite3` CLI on `.117` (`apt install sqlite3`, sudo) to inspect the journal during tests.
- `tcpdump` on `.117` and Wireshark on Windows to capture ZVT traffic (port 20011) between broker and emulator or terminal.
- **Windows PC:** run the user's terminal emulator there (reachable as `<ip>:20011`), run Playwright, keep captures.
- Dev-only helper scripts in `orders-v35/tools/` (new folder), never deployed to production.

**Test instance on `.117` (S0, needs your go because it changes Apache):** a second legacy site that does not
disturb the restored fallback: tree copy `/var/www/webapp-test` (2.9.12 + Modern), DB clone `ordersprinter_test`
(from the Sept dump), Apache vhost on `:8080`, its own broker on `:3078`, Modern `plugins/config.json` pointing to
that broker, and **no Javaprinter polling it** (so no physical printing; print tests check the `printjobs` table).
Open: TSE handling of the legacy pay in the test instance (`signOrdersBill`), see S0 tasks.

Differences test vs production to keep in mind: PHP 8.3 vs 8.1, Node 22 vs unknown, legacy 2.9.12 snapshot vs the
live 2.9.x, no real terminal, TSE emulated or off.

## 3. Impact summary

| Component | Size | Change | Risk |
|---|---|---|---|
| `broker/zvt2/` (new): journal, state machine, terminal controller, payment manager, booking worker, session registry, reversal | large, new | New code, behind engine flag | Medium (isolated) |
| `broker/zvt/zvt-session.js`, `zvt-codec.js` | 721 / 876 lines | Reuse; add TA number in results, `buildReversal`, cancel signal | Low |
| `broker/zvt/index.js`, `server.js` | 574 / 397 | Engine switch, new endpoint `POST /session`, v2 messages, restore on reconnect | Medium |
| `broker/zvt/terminal-manager.js` | 853 | Health/EOD/discovery stay; lock replaced by controller in v2 | Medium |
| `broker/zvt/receipt-store.js` | 413 | Link receipts to payment/attempt ids, entry types `REVERSAL` | Low |
| `modern/app.js` | 4,595 | Payment dialogs (about 600 lines), event handling, receipt choice, Storno, unresolved list, login `device_id` | High (UI, many touch points) |
| `php/modernapi.php` | 769 | Login hook to broker, `bill_make_host`, bill lookup | Medium |
| Legacy POS | | none | none |

Cutover affects every POS device (PWA cache): all devices must load the new `app.js` when `engine` becomes `v2`.

## 4. Stages

Conventions: **Test layers** U = unit (pure), C = component with mock terminal and stub API, I = integration with the
legacy test instance, E = UI end-to-end, M = manual with emulator or real terminal, P = production acceptance.
**Agent** = can be given to a separate agent as a task card (section 6).

### S0 Preparation, mock terminal, baseline (no product code changes)

Work:
- Set up the test instance on `.117` (section 2); decide TSE handling; verify `paydesk_pay` works there.
- Build the **mock ZVT terminal** (`tools/zvt-mock/`, Node, TCP server) with a control API (HTTP) to script behaviour:
  registration answer with the real supported-command list; `05 01`; `06 01` with intermediate texts, delays,
  success, decline, timeout; abort `06 B0` (clean abort, **success after abort**, abort ignored); `06 D3` receipts
  (merchant + customer) with TA/Beleg numbers; `06 20` repeat receipt by TA; `06 50` EOD; `06 30` reversal; fault
  injection (drop connection mid-authorisation, withhold completion, duplicate or split frames, slow ACK like the
  observed 0.86 s); records every frame it receives and exposes them.
- Build the **stub modernapi** (`tools/api-stub/`): login with PHPSESSID cookie, `paydesk_pay` with configurable
  latency/failure/lost response, "not logged in" code 2, session expiry.
- Build the **test client** for the broker WebSocket protocol (scriptable, used by all later stages).
- **Characterization and incident reproduction:** against the current engine with the mock, replay 13.12. 16:20
  (request 50.70, cancel, request 55.00, cancel after 2.5 s, request 50.70). Expected today: terminal receives
  `06 01` for 55.00 after the cancel; POS side never gets the result. Also probe the open question of the 2.4 s gap and
  the missing outcome for request C by varying timings. Keep the test as `known-bad` until S2.
- Add structured, correlated logging helper (no behaviour change) so later stages log uniformly.
- Housekeeping: decide the branch (`feature/payment-v2` off `v35-work`) and what to do with the uncommitted
  "alle drucken" change (commit it first, separately, if you agree).

Tests: C-001 mock self-test (all scenarios answer as specified, frames recorded); C-002 stub self-test;
C-003 incident replay reproduces the bug (expected failure of the "no unintended authorisation" assertion);
E-000 `.117` test instance serves the POS and a login works.
Agent: mock terminal, stub API, test client, incident replay. Not agent: Apache/DB setup on `.117` (I do it, with your go).
Exit: mock + stub + replay committed, the bug reproduced deterministically, test instance running.
Rollback: delete the test instance and `tools/`. No effect on production.
Deploy to production: no.

### S1 Journal and state machine (pure, no ZVT, no network)

Work: `broker/zvt2/states.js` (terminal, attempt, booking, reversal states, legal transitions, revision counter),
`journal.js` (SQLite, WAL, `synchronous=FULL` for financial writes, schema versioning, append-only event log,
idempotent commands by command id, recovery query "all interrupted work"). Tables: `payments`, `attempts`,
`commands`, `events`, `bookings`, `reversals`, `resolutions`, `meta`. Stores no card data beyond masked last digits
and terminal references. Backup/rotation of the file. No session ids are ever stored.
Tests: U-100 table-driven legal and illegal transitions; U-101 invariants checked after random event sequences
(model test: never two active attempts per terminal, no authorisation after confirmed cancellation, SUCCESS cannot
revert, UNKNOWN only leaves through resolution, one booking per payment, one reversal per payment); U-102 idempotent
commands; U-103 crash consistency (kill -9 during a write, reopen, state is the last committed one); U-104 recovery
query lists exactly the unresolved items; U-105 migration/schema version.
Agent: yes (all of it, from the spec text). Exit: all green, invariants documented in the file header.
Rollback: delete the module (not wired in yet). Deploy to production: no.

### S2 Terminal controller (actor per terminal)

Work: `terminal-controller.js`: one serial command loop per terminal, exclusive reservation with owner, cancellation
as a control event of the active attempt, authorisation intent persisted before `06 01`, "cancel before send"
prevents `06 01`, outdated async work cannot touch a newer attempt or release its reservation, readiness check and
health poll and EOD routed through the controller, timeouts lead to recovery instead of release, 30 s reservation
after confirmed cancellation. Reuses `ZvtSession`; adds the TA number to results. Wired into `initZvt` only with
`engine: "v2"`.
Tests (C, mock terminal): C-200 normal success; C-201 decline; C-202 simultaneous requests same terminal (second
rejected immediately); C-203 two terminals in parallel; C-204 cancel during preparation (no `06 01` ever received by
the mock); C-205 cancel before authorisation; C-206 cancel during authorisation (abort sent, outcome awaited);
C-207 **success after abort** recorded as SUCCESS with the real amount; C-208 repeated cancel and amount replacement;
C-209 reservation expiry after confirmed cancel; C-210 health poll and readiness never run during an attempt (frame
log shows no `05 01` between `06 01` and completion); C-211 stale operation cannot release a newer reservation; KB-1, KB-2 and KB-3 (known-bugs, section 9) pass without `todo`;
C-212 disconnect during authorisation gives UNKNOWN and blocks the terminal; C-213 timeouts give recovery, not release;
C-214 the S0 incident replay now passes; C-215 randomized stress (random timings, 500 sequences, invariants from U-101
checked on the mock's frame log).
Agent: yes for tests and for building against the written interface; I review the controller itself.
Exit: C-2xx green, incident replay green, stress run clean. Rollback: engine flag stays `v1`. Deploy to production: no.

### S3 Payment manager, protocol v2, events, restore

Work: logical payment and attempt creation, duplicate and bill-conflict detection (key = sorted queue ids of the
bill, which is what legacy identifies items by), POS ownership (`deviceId`), v2 messages: `PAY_REQUEST`, `PAY_CANCEL`,
`PAY_STATUS_GET`, `PAY_CLOSE`, events `PAY_STATE` with payment id, attempt id and revision, `PAY_LIST_ACTIVE` for
restore after reload; events published after the journal write; other POS devices see terminal availability only;
cancel only by the owner. REGISTER carries `protocol: 2`; with `engine v2` a v1 client gets `UPGRADE_REQUIRED`.
Replaces polling a transaction on one websocket.
Tests (C, scripted WebSocket client): C-300 request/event sequence and revisions; C-301 duplicate command ignored;
C-302 same bill from two POS rejected; C-303 non-owner cannot cancel/modify; C-304 reload: reconnect restores the
active payment and last state; C-305 outdated or duplicate events do not move state backwards; C-306 disconnected POS
does not stop the payment; C-307 v1 client gets `UPGRADE_REQUIRED`; C-308 broker restart mid-payment: after restart
the journal shows the unresolved attempt and the terminal stays blocked (no auto-resend); C-309 success while POS
shows another dialog is still delivered on reconnect.
Agent: yes. Exit: green, plus a documented message catalogue (`contracts/` already exists in the repo).
Rollback: flag. Deploy to production: no.

### S4 Server-side fiscal booking (Addendum A)

Work: `php/modernapi.php`: `cmd=login` posts `SESSION` to the broker after success (new `device_id` parameter),
`cmd=logout` posts `SESSION_END`; broker: new token-protected localhost endpoint `POST /session` (**not** `/event`),
in-memory registry `deviceId -> {userId, sessionId}`; booking worker (serialised per payment) calls
`paydesk_pay` with the session cookie (name and id sent by the login hook, not assumed to be `PHPSESSID`), tip = charged minus bill total; states `BOOKING_PENDING`,
`BOOKING_IN_PROGRESS`, `BOOKED`, `BOOKING_FAILED`, `BOOKING_UNKNOWN`; read-only "was it booked" lookup (queue.billid,
legacy `log` line, bill list); POS fallback booking; session id masked in all logs including `logApi`.
Tests: C-400 stub: success path; C-401 expired session gives BOOKING_PENDING; C-402 no registry entry (restart) gives
PENDING; C-403 definite legacy error gives FAILED and blocks the bill; C-404 response lost gives UNKNOWN and no
automatic retry; C-405 lookup proves "booked" and "not booked" correctly; C-406 broker booking and POS fallback race:
exactly one books; C-407 session id never in logs, journal or WebSocket messages (scan). **I-4xx against the real
legacy on the test instance:** I-400 booking with the captured session creates one bill with the cashier as user;
I-401 tip is stored as legacy expects; I-402 duplicate call on already paid items is refused by legacy; I-403
session expiry (set a short `gc_maxlifetime` in the test instance); I-404 PHP session locking: measure pay duration
while the POS polls; I-405 `afterPayment` hook still fires and the POS refreshes; I-406 concurrent bookings of
different bills.
Agent: stub tests yes; I-tests as scripts yes (they run on `.117` only); I review the PHP login hook.
Exit: all green, measured booking latency noted. Rollback: flag (booking by POS as today). Deploy to production: no.

### S5 POS UI rework

Work in `modern/app.js`: payment dialog states from `PAY_STATE` events, Cancel shows "Abbruch läuft" and disables
Send/Cancel until confirmed, no `requestId=null` on cancel, entered amount preserved, reservation countdown,
terminal availability and reservation display, double-tap and carried-over-touch protection, restore of an
interrupted dialog after reload, closing a dialog never cancels a payment, after-booking side effects driven by the
BOOKED event (customer-display e-bon, table refresh, Bewirtung lock reset, navigation), login sends `device_id`.
Bump `APP_VERSION`. Old payment code stays for engine `v1`.
Tests (E, Playwright against the real broker + mock terminal + test instance): E-500 happy path to BOOKED;
E-501 cancel with tip (50.70 then 55.00) with the cancel button hammered; E-502 double tap on Send; E-503 tap carried
over from Cancel to the new numpad Send (the observed 0.69 s case); E-504 reload during payment restores the dialog;
E-505 success during cancel shows the receipt choice with the charged amount; E-506 second POS sees the terminal as
reserved and cannot cancel; E-507 closing the dialog does not cancel; E-508 offline POS: payment completes, reconnect
shows BOOKED; E-509 iPad-like touch (WebKit) smoke test; E-510 regression: `engine v1` UI path still works.
Agent: yes for Playwright suites; M-5xx manual check on a real iPad and with the user's emulator.
Exit: E-5xx green on WebKit and Chromium, M-5xx done. Rollback: flag + old `app.js` (git). Deploy to production: no.

### S6 Receipts after booking and Bewirtungsbeleg

Work: receipt choice only after BOOKED; print with `queueReceiptPrintJob(billid)`; `bill_make_host` in modernapi
(convert via `changeBillHost`, find the new bill, optional print, persist original to new bill id), conversion button
locked after use; card receipt printing unchanged.
Tests: I-600 print job row created for the right bill (no physical print); I-601 card + `doublereceipt` creates two
rows; I-602 conversion creates the cancellation bill and the new `host=1` bill (verified in the test DB:
status `x`, `s`, new bill) and `bill_make_host` returns the right id; I-603 second conversion refused; I-604 conversion
failure never repeats pay; E-60x UI flows; U-6xx find-new-bill logic against recorded list outputs.
Agent: yes (scripts and UI tests). Exit: green. Rollback: flag. Deploy to production: no.

### S7 Unresolved list, manual resolution, end-of-day protection

Work: central list of unresolved financial and fiscal items for all POS devices with visible indicator; actions
"check again / confirm paid / confirm not performed" with explicit verification text, cashier and time recorded,
concurrent resolution prevented; card EOD blocked while a payment is UNKNOWN or a booking outstanding or a Storno is
in progress, with the blocking items listed; printing failures never block.
Tests: C-700 UNKNOWN resolution both ways; C-701 two cashiers resolving at once; C-702 EOD refused with the list;
C-703 EOD allowed after resolution; C-704 recovery by repeat receipt `06 20` on the mock; E-70x UI.
Agent: yes. Exit: green. Rollback: flag. Deploy to production: no.

### S8 Storno (Addendum B)

Work: step 1 is a **protocol probe** against the emulator and later the real A960 (`06 30` with receipt number
BMP `87`): result codes, receipts, behaviour after card EOD, card-not-presented. Then reversal in the controller
(`buildReversal`, `reversal()`, REVERSAL record, receipts type `REVERSAL`), button on both Kartenbelege tabs with
confirmation, follow-up marker, UNKNOWN blocks terminal and EOD.
Tests: C-800 success; C-801 refused ("not reversible") shown as DECLINED; C-802 abort; C-803 unknown outcome;
C-804 one reversal per payment; C-805 bill and booking state untouched; E-80x UI; M-8xx probe and supervised test on
the real terminal with an own card.
Agent: C and E tests yes. The probe interpretation and the real-terminal tests are not delegated.
Exit: green + probe documented. Rollback: flag. Deploy to production: no (rides with S9).

### S9 Hardening and production rollout

Work: restart-recovery matrix (broker killed in every state of every flow), soak run (thousands of randomized
payments on the mock with fault injection, invariants checked), log review for diagnosability, documentation, update
`SESSION_BRIEFING.md` and the contracts. Production checks first (read-only): `.33` Node version, journal file
location and permissions, diff local against live, `dblog`. Rollout in a closed-café window with the old engine as
rollback (section 7).
Tests: C-900 kill/restart in each state; C-901 soak; P-9xx acceptance in the café with the real terminals (list in
section 7). Agent: C-900/C-901 yes. Exit: go/no-go checklist (section 7).

## 5. Test catalogue (mapping to spec section 20)

| Spec requirement | Tests |
|---|---|
| Normal success, declined | C-200, C-201, E-500 |
| Simultaneous requests, two terminals | C-202, C-203 |
| Duplicate commands, double taps | C-301, E-502, E-503 |
| Cancel during preparation / before authorisation / during authorisation | C-204, C-205, C-206 |
| Success during cancel | C-207, E-505 |
| Repeated cancel and amount replacement | C-208, E-501 |
| Reservation expiry | C-209 |
| Outdated async operations, concurrent health and payment | C-210, C-211 |
| Reload, WebSocket disconnect | C-304, C-306, E-504, E-508 |
| Terminal disconnect during payment | C-212 |
| Broker restart in each phase | C-308, C-900 |
| Card success with failed booking; booking with lost response; duplicate booking | C-403, C-404, C-406, I-402 |
| Receipt print and reprint; Bewirtungsbeleg conversion | I-600 to I-604 |
| Concurrent manual recovery; EOD blocking | C-701, C-702 |
| Storno | C-800 to C-805, M-8xx |

Pass rule for every stage: no scenario may cause an unintended authorisation, a lost financial result, a duplicate
booking or a premature terminal release. These four are asserted in every C and E test through the mock's frame log
and the journal.

## 6. What to give to a separate agent (task cards)

Rules for every agent task: work only in `orders-v35/tools/` and `broker/zvt2/` on a feature branch, run tests only on
`.117` or locally, never touch `.33`, `.10`, production data or the legacy PHP, no new runtime dependency without my
review, deliver code + tests + a short report with the run output.

| Card | Task | Inputs | Acceptance |
|---|---|---|---|
| A1 | Mock ZVT terminal with control API | S0 spec, `zvt-codec.js`, the real traffic samples in `ZVT_PAYMENT_FLOW_ANALYSIS.md` | C-001; frames recorded; all scenarios scriptable |
| A2 | Stub modernapi | S0 spec, `php/modernapi.php`, legacy reference | C-002 |
| A3 | WebSocket test client + incident replay | spec section 9, analysis doc | C-003 reproduces the bug deterministically |
| A4 | Journal + state machine with all U tests | spec sections 7, 12 | U-100 to U-105 green |
| A5 | C-2xx controller tests and the stress runner | S2 list | all green, randomized runs reproducible by seed |
| A6 | C-3xx protocol tests | S3 list + message catalogue | green |
| A7 | I-4xx and I-6xx scripts against the test instance | S4/S6 lists | run on `.117`, report with DB evidence |
| A8 | Playwright suites E-5xx, E-60x, E-70x, E-80x | S5 to S8 lists | green on WebKit and Chromium, videos on failure |
| A9 | Chaos and soak runner, restart matrix | S9 | C-900, C-901 with seeds and logs |
| A10 | Log scanner (secrets, session ids, PAN) and consistency checker for journal vs mock frame log | spec sections 12, 19 | C-407 and the invariant check run after every test |

Not delegated: Apache/DB setup, the PHP login hook review, the controller review, the Storno probe and any real-card
test, all production steps, the final go/no-go.

## 7. Production rollout and rollback

Preconditions: all stage exit criteria met; `.33` checks done; backup of `/var/www/html/modern` and the broker on `.33`;
git tag; journal location writable by `www-data`; a closed-café window; the old `app.js` available.

Cutover (about one session): 1) no payment active or unresolved on either terminal; 2) deploy by rsync (fix
ownership); 3) set `zvt.engine` to `v2`, restart the broker; 4) reload all POS devices (new `APP_VERSION`);
5) supervised acceptance with the real terminals (own card): P-901 payment with tip entered by cancel and resend,
P-902 cancel with no card, P-903 booking appears in legacy with the right cashier and tip, P-904 receipt choices
including Bewirtungsbeleg, P-905 reload during payment, P-906 second POS sees the reservation, P-907 Storno of a small
test payment, P-908 card EOD blocked by an unresolved item and allowed after resolution; 6) only then open.

Rollback triggers: any unintended authorisation, any lost result, any wrong or duplicate booking, journal errors.
Rollback: set `engine` to `v1`, restart the broker (only if no terminal operation is active), reload the POS devices,
restore the previous `app.js` if needed. The journal file stays for analysis. Items already booked stay valid.

After cutover: daily log scan for the first two weeks (unresolved items, UNKNOWN states, booking pending), then decide
on removing the old engine.

## 8. Open points and decisions needed

1. **Your terminal emulator:** where it runs (Windows PC address and port), which commands it supports
   (`06 01`, `06 B0`, `06 30`, `06 20`, `06 50`), whether it can delay or drop connections. It complements our mock
   (the mock is for fault injection and automated tests; the emulator is for realism).
2. **Test instance on `.117`** (Apache vhost `:8080`, DB clone, own broker on `:3078`): your go. The restored 2.9.12 on
   :80 stays untouched.
3. **Branch and the uncommitted "alle drucken" change:** commit it separately first, then branch
   `feature/payment-v2`? (I only commit when you say so.)
4. **TSE in the test instance:** how the legacy pay signs there (to be checked in S0); needed for I-tests.
5. **Production checks on `.33`** (Node version, `dblog`, diff local vs live): next time you are on the café network.
6. **Javaprinter on `.117`:** still unknown whether `javaprinter2` prints on real printers; irrelevant for the test
   instance (nothing polls it), relevant if we use :80.
7. **Node/SQLite choice** depends on item 5.
8. Rough effort: S0 small to medium, S1 small, S2 medium, S3 medium, S4 medium, S5 large, S6 small to medium,
   S7 medium, S8 medium (protocol unknowns), S9 medium. The UI stage is the largest risk.

## 9. Progress log

### 2026-12-13: S0 started (mock terminal, harness, incident reproduction)

Done (all new files under `orders-v35/tools/`, untracked in git, nothing deployed, production untouched):
- **Node 22.24 LTS** installed for user `aldis` on `.117` at `~/tools/node22` (checksum verified). `better-sqlite3` 13.2.0 and
  built-in `node:sqlite` both work there. Dev folder `~/pos-dev` (with `ws@8.18.3`); the working tree is synced to
  `~/pos-dev/orders-v35` by rsync from the Mac. Run tests there with `export PATH=$HOME/tools/node22/bin:$PATH`.
- **A1 mock ZVT terminal** `tools/zvt-mock/` (`server.mjs`, `golden.mjs`, `README` pending): payloads templated from real
  A960 frames (registration answer with the real 53-command list, status completion, successful `04 0F`, `06 D3` receipt
  blocks). Scenarios: success, decline, silent, manual card tap (`POST /card/present`), abort clean / ignored / "success after
  abort", slow ACKs, split frames, duplicate completion, connection drop at three points; reversal `06 30` by receipt number
  (refused after a second try and after card EOD), repeat receipt `06 20`, EOD `06 50`; full frame log and protocol-violation
  recording (a command during an active operation). Control API on its own HTTP port.
- **C-001 self-test** `tools/zvt-mock/selftest.test.mjs`: 12 tests against the broker's real `ZvtSession`, **12/12 green, three
  runs in a row**. Run: `node --test --test-reporter=spec tools/zvt-mock/selftest.test.mjs`.
- **Broker harness** `tools/harness/broker-runner.mjs`: starts the real broker from an isolated copy with mock terminals
  pre-registered and a scriptable POS WebSocket client; run directories are removed after each run (`KEEP_RUN=1` keeps them).
- **Incident replay** `tools/incident/replay.mjs` (merged timeline of POS messages, mock frames and broker log) and
  **known-bug tests** `tools/incident/known-bugs.test.mjs` (marked `todo`: they fail today and must pass after the redesign).

### Findings from the reproduction (current engine "v1")

- **F1 (KB-1) late cancel loses the financial result.** `ZvtSession.abort()` waits for a frame; the authorisation loop is also
  waiting, so the frames are split between the two readers. The `04 0F` that carries the result code goes to `abort()`, which ACKs
  and discards it. At `06 0F` the loop has no result code and reports `success=false`. Reproduced at session level.
- **F2 (KB-2) the POS is told DECLINED for a charged payment.** With the card tapped before the cancel arrives (the spec's
  "successful payment during cancellation"), the terminal charges 55.00, the broker answers `PAYMENT_STATUS CANCELLED` and later
  `PAYMENT_RESULT DECLINED`. The cashier is invited to charge again. This is the most dangerous defect found so far, independent of the incident.
- **F3 (KB-3) a cancel during the readiness probe does not stop the authorisation.** `processPayment` registers the payment only after
  the probe, so `cancelPayment` finds nothing; the authorisation is still sent when the probe ends (reproduced: cancelled 55.00
  request reached the terminal 3 s later). This is the zombie mechanism of 13.12. The incident's own delay source is still unknown.
- **F4 the exact incident timing did not reproduce.** With the normal 0.86 s probe, B's `06 01` went out right after the probe (no
  2.4 s stall) and B's cancel produced a proper abort. So the 2.4 s gap in the journal has another cause. New requirement for the
  logging helper (S0/S2): **event-loop lag monitor** (log when a timer is late by more than 200 ms) and timestamps at every await
  boundary of `processPayment`/`executePayment`, to rule a blocked event loop in or out.
- **F5 (to verify on the real terminal) repeat receipt addresses TA numbers with one byte.** `buildRepeatReceipt` sends
  `1F02/1F03` with `fromTA & 0xFF`. A TA above 255 (e.g. 000285 on 21.11.) would address a different transaction. The pushed
  `06 D3` receipts are the primary source, so this only matters for the pull fallback and for recovery by repeat receipt (S7).

Consequences for the plan:
- S2 must handle abort inside the single frame loop of the active attempt (control event), never with a second reader: this fixes F1/F2.
- S2/S3 must register the payment and take the reservation BEFORE the readiness probe, and check the cancel flag before `06 01`: this fixes F3.
- KB-1 to KB-3 lose `todo` when S2 is done; they run in every later stage as regression guards.
- C-003 "incident replay reproduces the bug" is satisfied by KB-1 to KB-3 (three deterministic reproductions).

### Remaining S0 work
- A2 stub modernapi (login cookie, `paydesk_pay`, lost response, session expiry) and the shared test client helpers.
- Structured/correlated logging helper including the event-loop lag monitor.
- Test instance on `.117` (Apache vhost `:8080`, DB clone `ordersprinter_test`, own broker `:3078`): waiting for your go; check TSE handling.
- Connect your terminal emulator (address, port, supported commands) and run C-001-style checks against it.
- Mock `README` with the scenario list; decide branch and commit of `tools/` (not committed; I only commit when you say so).

### 2026-12-13 (later): legacy test instance on `.117` is up

Created with `/tmp/setup-test-instance.sh` (log: `~/pos-dev/setup-test-instance.log` on `.117`; Apache backup `ports.conf.bak-pretest`):
- **Tree** `/var/www/webapp-test` (copy of the restored 2.9.12 incl. the Sept Modern files; old broker folders, receipts and logs excluded),
  `php/config.php` points to the clone. **DB clone** `ordersprinter_test` (117 tables, 48,514 bills, 13 change triggers, same as source).
- **Apache site** `002-pos-test` on **:8080**, restricted to `127.0.0.1`, `::1` and `192.168.0.0/24`, with its **own session cookie
  name `POSTESTSESS`**, so it cannot collide with the fallback on :80 (a browser shares cookies across ports of one host).
- **Neutralised in the clone only:** `ebonurl`, `eboncode` (no uploads to `ebon.cafekomine.de`), `ftphost/ftpuser/ftppass`,
  `remoteaccesscode`. Known **test password `test1234`** for users `admin` (id 1) and `kasse` (id 8), valid only in the clone.
- **Verified:** login as `kasse` returns `YES`, session shows `right_paydesk`; fallback on :80 still 200 and independent; broker
  `ordersprinter-broker`, `javaprinter2` and Apache active. Nothing polls :8080, so no physical printing; print tests read the `printjobs` table.
- **Difference to production:** the clone has `usetse = 0` (no TSE signing in `paydesk_pay`), `dblog = 0` (the "Created bill with id=N"
  log line used by the BOOKING_UNKNOWN lookup is therefore not written here; set `dblog=1` in the clone for those tests),
  `doublereceipt = 0`, `austria = 0`. Production's values must be read on `.33` (open check). A small **TSE stub** (HTTP on :8000,
  `tseurl` in the clone, `usetse=1`) is planned for S4 to test slow and failed signing.
- **Design consequence:** the session capture must send the session cookie NAME as well as the id (Addendum A and S4 updated).
- Test broker for this instance will run on `:3078`; `plugins/config.json` (afterPayment hook) pointing to it is created in S4.
- URL from the LAN: `http://192.168.0.117:8080/` (Modern POS under `/modern/`, legacy under `/`).

### 2026-12-13 (night): DB pairing corrected, PDF printers, commit

**Database finding (important):** the v3 update attempt had MIGRATED the original database `ordersprinter` in place to
schema 3.0.1 (new DSFinV-K tables `bonkopf*`, `operations.logtime` split into `logtimestart/logtimefinish`, tables
created 2026-09-28 11:10). The restore of the files alone therefore left 2.9.12 code on a 3.0.1 database; the first
symptom was `SQLSTATE 42S22 Unknown column 'O.logtime'` when printing a receipt. The DB `ordersprinterv3` is NOT the v3
database as `RESTORE.md` says: it is the unmigrated clone with version 2.8.9 and the 2.9 layout. Corrected
(script log `~/pos-dev/fix-db-schema.log`):
- fallback site `:80` (`/var/www/webapp`, 2.9.12) now uses `ordersprinterv3` (config backup `config.php.bak-dbfix-20261213-230300`);
- test clone `ordersprinter_test` rebuilt from `ordersprinterv3` (2.8.9, 48,514 bills, 13 triggers), same safeguards as before;
- `ordersprinter` (migrated to 3.0.1) is left untouched; it belongs to the 3.0.10 tree `/var/www/webapp-v3-3.0.10-20261213-220346`.
- Note for production: the same v3 updater migrates the database in place. Any future update needs a DB dump AND a file
  backup, and a rollback must restore both.

**PDF printers** (`tools/pos-capture/`, see its README): CUPS queues `PDFKASSE` and `PDFBAR` with the backend
`pos-capture` render each job to PDF/PNG/text at 80 mm. Javaprinter instance 2 -> `PDFKASSE`, instance 3 -> `PDFBAR`;
both now poll the TEST instance `:8080` (before: `:80`, printing to `EpsonRaw` = `socket://192.168.0.32:9100`, the
cafe's real printer). Backup `~/pos-dev/javaprinter-backup-20261213-225840`, undo `unwire-javaprinter.sh`.
Verified: a real legacy receipt (bill 48514) through instance 2 and 9 test tickets through instance 3, 0 exceptions;
viewer `http://192.168.0.117:8080/printed/` (JSON at `?json=1`). Print tests in S4/S6 can read the viewer's JSON.

**Commit:** `c849267` on `v35-work` (not pushed): only `broker/zvt/index.js`, the "alle drucken" POS58MM change,
titled `[UNVERIFIED - TEST FIRST IN PRODUCTION]`. FIRST task in the cafe: diff it against the live file on `.33`, check
`config.json` `zvt.print.printAll`, test "alle drucken" end to end. Everything under `tools/` and the plan documents are
NOT in git: the repo `.gitignore` is a whitelist (`*`), they need `!tools/`, `!tools/**` and the document names added.

### 2026-12-14: first contact with the user's terminal emulator (Windows PC `192.168.0.106`)

Two emulated terminals: `:20011` TID `99000001`, `:20012` TID `99000002` (Windows Firewall rule needed for inbound TCP).
Tools: `tools/harness/discover-emulator.mjs` (the broker's real discovery in an isolated broker, single /30 range) and
`tools/harness/probe-status.mjs` (read-only status enquiry, optional registration). No payment was sent.

Findings (current broker code, "v1"):
- **E1 discovery registers only one of the two emulators.** `reconcile()` keeps one terminal per IP on purpose (the real A960
  answers on 20011 and 40007). Correct for production; for tests the emulators are pre-registered in the test registry instead
  (the harness already supports that), or run on different IPs.
- **E2 the emulator's status answer has no device state.** It replies to `05 01` with `04 0F` (result `00`, TID only), not with
  `04 FF` + `06 0F` + TLV like the A960. The broker parses `deviceState = null`; `probeReadyForPayment()` requires `0x00`, so with
  the current engine EVERY payment to the emulator would be rejected as `TERMINAL_BUSY` before reaching it (safe, but untestable).
  Discovery therefore registered it as `NOT_READY`. Options: an emulator setting that reports the device state, or a per-terminal
  test option in the v2 controller ("result 00 without device state = ready"), never the default for real terminals.
- **E3 registration returns too early.** The emulator answers `06 00` with `04 0F` and then a separate `06 0F` (spec-conform).
  `registration()` returns at `04 0F`; the late `06 0F` then arrives in front of the next command's ACK. The session copes (ACKs it),
  but it is exactly the kind of leftover frame that confuses the next operation. The v2 controller must consume each operation
  through its final `06 0F` (or a defined timeout) before the next command. Added to S2 (test with the mock option
  `sendFinalCompletion` and a new mock option "registration with trailing 06 0F").
- **Harness fixes:** `expandCidr()` accepts only /16 to /30 (a /32 gives no hosts); a discovery interval above about 596 hours overflows
  Node's timer (fires every 1 ms, tight discovery loop). Harness defaults corrected; production uses 24 h and is not affected.

### 2026-12-14: S1 journal and state machine done (not wired in, not deployed)

New files in `broker/zvt2/` (tracked path of the repo, not yet committed):
- `states.js`: terminal, attempt, booking and payment models with legal transitions. Encoded rules: no-charge endings only
  before the authorisation is sent; CANCELLING may end in SUCCESS; UNKNOWN, BOOKING_UNKNOWN and BOOKING_FAILED leave only with a
  resolution; PAID never goes back.
- `readiness.js`: `isTerminalReady()` = result 00, not ACK-only, device state 00 or absent (owner decision, v2 only).
- `journal.js`: SQLite journal (better-sqlite3 13.2.0, WAL, `synchronous=FULL`). Every method is one transaction (state + event +
  revision). Enforced: one non-closed payment per bill (unique index on the sorted queue ids), one running attempt per payment,
  exclusive and ownership-aware terminal reservation, 30 s retry reservation with expiry, AUTHORISATION_SENT refused after a cancel
  request, owner-only cancel/close, idempotent commands, manual resolution with evidence (single), one booking per payment,
  replacement bill id for the Bewirtungsbeleg, restart recovery (never-sent -> FAILED, sent -> UNKNOWN, booking in progress ->
  BOOKING_UNKNOWN), unresolved list, end-of-day block, `checkInvariants()`.
- Tests `broker/zvt2/test/` (24, all green on `.117`, Node 22.24): U-100 transitions + readiness, U-102 idempotency, journal
  rules, U-104 recovery, U-105 schema version, U-101 model test (40 seeds x 1500 random legal/illegal operations, invariants after
  every step, 0 authorisations accepted after a cancel), U-103 crash test (5 x SIGKILL during writes: integrity ok, invariants ok,
  no torn payment). Run: `node --test --test-reporter=spec broker/zvt2/test/*.test.mjs`.
- Measured: with `synchronous=FULL` a full payment cycle (about 10 transactions) takes tens of ms on `.117`; fine for the cafe,
  re-measure on `.33`.
- Dependency: `better-sqlite3` is a native module; production install on `.33` needs a prebuilt binary for its Node version or
  build tools. Decide with the `.33` Node check (alternative: built-in `node:sqlite` on Node 22+).

Next: S2 terminal controller (actor per terminal) against the mock and the emulator, making KB-1..KB-3 pass.

### 2026-12-14: S2, S3, S4 done (working tree only, nothing committed, nothing on production)

**S2 terminal controller** (`broker/zvt2/link.js`, `terminal-controller.js`, `readiness.js`):
- `ZvtLink`: one TCP connection, ONE frame reader; `abort()` only writes `06 B0` into the running operation (fixes F1/KB-1);
  every operation is consumed through its final `06 0F`/`06 1E` (fixes E3); frames between operations are ACKed and logged as stray.
  Results separate "before ACK" (nothing happened), "after ACK, no result" (uncertain -> UNKNOWN) and "04 0F received" (result known
  even if `06 0F` is missing -> SUCCESS + terminal RECOVERING). Registration: the A960's `06 0F` starts with BMP 19, which is NOT a
  result code (bug found and fixed while testing).
- `TerminalController`: mailbox (strictly serial operations), cancel as control event, journal written before every external step
  (PREPARING, AUTHORISATION_SENT), readiness probe on the same link right before `06 01`, cancel flag checked after the probe (fixes
  KB-3), health checks only when idle, UNKNOWN -> RECOVERING (terminal blocked), end of day blocked by the journal and re-registering
  with config byte 0x9E for the receipt like v1.
- Tests `controller.test.mjs` 17/17 (twice): C-200..C-216 incl. KB-1/2/3 fixed (C-207b, C-207, C-204), success after abort, tip flow
  with one charge, disconnect -> UNKNOWN, silent terminal -> UNKNOWN, emulator-style answers, randomized 60 payments with
  "journal == terminal". Mock bugs found and fixed on the way (abort before card prompt lost; operation marked done too late).
- Read-only check against the user's emulator (`.106:20011/20012`): both READY, no stray frames.

**S3 payment manager + protocol v2** (`payment-manager.js`, `engine.js`; wiring in `broker/zvt/index.js` and `broker/server.js`):
- Engine switch `config.json zvt.engine` (`"v1"` default, env `ZVT_ENGINE`). v1 path unchanged (known-bug replay still shows the v1
  defects, log says `Payment engine: v1`). v2 is loaded by dynamic import, so a missing native module can never break v1. In v2 the v1
  TerminalManager is built but not started (no second connection to a terminal); receipts/print all/archive/delete stay on v1 code.
- Messages: `PAY_REQUEST`, `PAY_CANCEL`, `PAY_CLOSE`, `PAY_STATUS_GET`, `PAY_LIST_ACTIVE`, `UNRESOLVED_LIST`, `RESOLVE_ATTEMPT`; events
  `PAY_STATE` (owner only), `PAY_TEXT`, `TERMINALS` (per POS view), `UNRESOLVED`; restore on REGISTER (`PAY_ACTIVE`); old v1 payment
  messages answered with `UPGRADE_REQUIRED`. POS id = `deviceId`.
- Tests `protocol.test.mjs` 9/9 (twice) against the real broker process: events/revisions, double tap, bill lock across POS,
  owner-only cancel/close, no queuing, reload restore, v1 page rejected, 13.12. tip flow, retry window expiry, broker SIGKILL during
  authorisation -> UNKNOWN after restart, terminal blocked, any cashier resolves (idempotent).

**S4 booking by session capture** (`booking.js`, `php/modernapi.php`, `/session` endpoint in `server.js`):
- `modernapi.php`: login hook and logout hook (`brokerSessionNotify`, 1 s timeout, never blocks), new commands `session_announce`
  (POS re-announces after a broker restart) and read-only `queue_bill_lookup`. Broker URL from `modern/config.json`
  `broker_internal_url` (default `http://127.0.0.1:3077`), token from env `BROKER_TOKEN` or `plugins/config.json`.
- Broker: `POST /session` loopback only (+ token), sessions in memory only. Booking worker per payment: session pre-check, persist
  IN_PROGRESS, `paydesk_pay` with the session cookie (name + id), tip = charged - bill total; provable "not booked" -> pending again;
  lost reply -> BOOKING_UNKNOWN -> `queue_bill_lookup` -> BOOKED or one retry or cashier.
- Tests `booking.test.mjs` 7/7 (twice) with an API stub (`tools/api-stub/`): success, no/expired session, legacy error, lost reply
  with and without booking, session id never in log/journal/WebSocket, token + logout.
- **Integration against the real legacy 2.9.12 test instance** (`tools/integration/i400.mjs`): 15/15. Real login hands the
  session to the broker; order 2 x Cappuccino on table D1; card payment 9.00 on the mock; the broker books through the real
  `paydesk_pay`: bill 8.00, Kreditkarte, user kasse, tip bill 1.00 (`billidoftip`), queue items -> bill; legacy refuses paying the
  same items twice ("Bezahlstatus einzelner Artikel unklar"); lookup, announce and logout work.
- Bug found: payment method stored as "3.0" (JS number into a TEXT column) -> fixed.
- Test instance changes (only `/var/www/webapp-test`): `modern/modernapi.php` replaced (backup `.bak-v2-*`), `modern/config.json`
  `broker_internal_url = http://127.0.0.1:3078` (backup `.bak-v2-*`). Test orders/bills 48515/48516 exist in `ordersprinter_test`.

Full v2 test command on `.117`: `node --test --test-reporter=spec broker/zvt2/test/*.test.mjs` (74 tests).
Next: S6 receipts after booking + `bill_make_host`, S8 Storno (broker side), then S5/S7 POS screens (need your review).

### 2026-12-14: S6 and S8 (broker side) done

**S6 receipts after booking + Bewirtungsbeleg** (`php/modernapi.php`, `booking.js`, `engine.js`):
- New Modern API commands (legacy functions only wrapped): `bill_print` (queueReceiptPrintJob by bill id) and `bill_make_host`
  (changeBillHost; the new bill is found EXACTLY: queue ids of the original read before the conversion, recreateBill re-points
  them; checked host=1, same amount, not cancelled; refuses already converted / cancelled / closed bills; optional print).
- Broker commands `PAY_PRINT_BILL` (prints the replacement bill after a conversion) and `PAY_CONVERT_HOST` (journal guard first:
  a second request returns the stored replacement id; a failed/uncertain conversion is never repeated automatically).
- Integration against the real legacy test instance (`tools/integration/i600.mjs`): 14/14. Real print through Javaprinter into
  PDFKASSE ("Summe: 13,80" in the capture); conversion: original status x, cancellation bill s -13.80, new Bewirtungsbeleg host 1,
  printed and captured; journal keeps original + replacement; second conversion refused twice (journal and API); reprint uses
  the replacement bill.

**S8 Storno, broker side** (`journal.js` table `reversals`, generalised `TerminalController._flow`, `engine.js`):
- The payment flow and the reversal share ONE guarded flow (PREPARING, readiness, cancel flag, AUTHORISATION_SENT persisted, command,
  outcome); only the journal table and the ZVT command differ (`06 30` + BMP 87 receipt number). 40 earlier tests unchanged green.
- Messages: `PAY_REVERSE` (any cashier, per card receipt), `PAY_REVERSE_CANCEL`, `REVERSAL_ACK` (manual follow-up done),
  `RESOLVE_REVERSAL` (UNKNOWN -> DONE / NOT_PERFORMED with evidence); events `REVERSAL_STATE`, `REVERSAL_TEXT`; `LIST_CARD_RECEIPTS`
  in v2 adds `reversal` and `reversible` per receipt; the Storno receipt is stored as type `REVERSAL` with `reversalOf`
  (one backward-compatible line in `receipt-store.js`).
- Rules: one running/successful reversal per receipt; the terminal must be free; payment PAID -> REVERSED; bill and booking untouched,
  no legacy call; running or UNKNOWN reversal blocks the terminal and the card end-of-day; a successful one is a follow-up in the
  unresolved list until acknowledged (does not block); restart recovery as for payments.
- Tests `reversal.test.mjs` 6/6: success with receipt number, once only, refused after terminal EOD (DECLINED, retry possible),
  cancel during card prompt, UNKNOWN blocks EOD and payments until resolved then EOD works, follow-up + acknowledge.
- Still to verify on the REAL A960: parameters, result codes and behaviour of `06 30` (mock behaviour is modelled, not proven).

**Regression:** whole v2 suite 63/63 twice with files running in parallel; mock self-test 12/12; I-400 15/15; I-600 14/14.
Fixed while hardening: replies without timestamp; a late abort that crosses the final frame is legal (counted, not a violation).

### 2026-12-14: S5 + S7 (POS screens) and S8 UI done, E-tests green on Chromium

**POS (`modern/app.js`, APP_VERSION 76; v1 path unchanged).** The page detects v2 by `TERMINAL_LIST[].v2` / `PAY_ACTIVE` /
`TERMINALS`; `startTerminalPayment` branches to `startPaymentV2`. The dialog renders ONLY from the journal snapshot (`PAY_STATE`):
- amount entry -> send (controls disabled until the broker answers; `commandId` per command, re-sent unchanged after a reconnect)
- running: terminal text (`PAY_TEXT`), "Ausblenden" (never cancels), "Abbrechen" -> "Abbruch läuft" until the terminal confirms
- RETRY: result text, sent amount kept, reservation countdown, "Erneut senden" / "Ohne Kartenzahlung schließen" (`PAY_CLOSE`)
- UNRESOLVED: "Bezahlt" / "Nicht bezahlt" with a confirm step and a note (evidence) -> `RESOLVE_ATTEMPT`
- PAID: "wird gebucht" -> BOOKED: side effects once (e-bon or idle display, paydesk refresh, Bewirtung reset), then receipt choice
  (Kassenbon `PAY_PRINT_BILL`, Bewirtungsbeleg `PAY_CONVERT_HOST`, Kartenbeleg `PAY_PRINT_CARD_RECEIPT` last; backdrop = OK)
- booking FAILED/UNKNOWN: "Erneut buchen / prüfen" (`RESOLVE_BOOKING RETRY`)
- restore after reload from `PAY_ACTIVE` + localStorage `v2_pay_ctx` (also a booked payment whose receipts were not chosen yet)
- login / logout send `device_id`; every REGISTERED triggers `session_announce` (broker restart -> booking continues)
- S7 "Offene Kartenvorgänge": badge "⚠ N offen" in the paydesk terminal bar and a button in Kartenbelege; unknown payments,
  open/failed bookings ("Erneut buchen", "Manuell gebucht" with note + optional bill id), Storno items (resolve, "Erledigt")
- S8: "Storno" button per receipt on both Kartenbelege tabs (`reversible`), state labels, Storno dialog (cancel, success with
  manual follow-up hint + acknowledge, unknown -> list), EOD status `BLOCKED`.

**Broker additions:** `RESOLVE_BOOKING` (RETRY / BOOKED with mandatory note, any cashier), `PAY_PRINT_CARD_RECEIPT {paymentId}`
(customer copy of the paid attempt via the v1 receipt store), snapshot `paidAttemptId`, unresolved list carries table, booking
error and the UNKNOWN attempt id/amount (the list can resolve without fetching). Both new types routed in `server.js`.
**modernapi.php:** optional `broker_port` in `modern/config.json` for the `config` command (test instance uses 3078; default 3077).

**Tests:**
- `booking.test.mjs` C-410 (RESOLVE_BOOKING paths) and C-411 (card receipt lookup) added; whole v2 suite + mock self-test 77/77.
- `tools/e2e/pay-v2.e2e.mjs` 40/40, real page on the test instance + real broker + mock + legacy TEST DB: happy path, double tap
  = one attempt, bill then card receipt order, cancel ("Abbruch läuft", amount kept, countdown, reservation), decline, close,
  hide never aborts, reload restores the running dialog, socket drop -> UNRESOLVED -> resolved paid with evidence, Bewirtung
  conversion + print, Storno on both tabs + acknowledge, badge + resolve NOT_PERFORMED from the list, bill paid elsewhere ->
  BOOKING_FAILED -> "Manuell gebucht", no page errors.
- `tools/e2e/pay-v1-smoke.e2e.mjs` 5/5: same app.js against a v1 broker keeps the old flow.
- I-400 15/15, I-600 14/14 unchanged.
- Setup on `.117`: Playwright 1.49.1 + Chromium in `~/pos-dev`; test DB got the missing `articletag` column (upd_2810_2811,
  test DB only; the users list of the test page failed without it). WebKit (iPad engine) not run yet.

Observed: a socket drop right after the result (`after-status-info`) is recovered as SUCCESS by the controller, but the receipts
of that payment are then missing (store entry with no merchant/customer copy). Follow-up for S9: fetch them with `06 20`.

Next: S9 (restart matrix, soak), WebKit run, review of the screens by the owner, then rollout plan.

### 2026-12-14: S9 agent part: C-900 restart matrix and C-901 soak green; two real bugs fixed

**C-900 `broker/zvt2/test/restart.test.mjs` 9/9** (broker SIGKILLed, restarted on the same run directory): killed while
PREPARING (FAILED never sent, no `06 01` on the wire, RETRY, second send books), waiting for the card (UNKNOWN; bill,
terminal and EOD blocked; resolve NOT_PERFORMED frees them), CANCELLING with an ignored abort (UNKNOWN, never CANCELLED),
paid + waiting for a session (booking resumes, once), during the legacy call (BOOKING_UNKNOWN, lookup, once), legacy call still
running when the lookup comes (see bug 2), in RETRY (reservation gets an expiry, PAY_CLOSE), during a Storno (reversal UNKNOWN,
EOD blocked until resolved, then EOD works), idle (clean). Journal integrity + invariants checked after every case.

**Bug 1 (controller, would have hit production):** after a broker restart with an UNKNOWN payment the terminal came back READY
(start/registration overwrote RECOVERING), so another bill could be charged on it before the unknown one was clarified. And a
definite result with a missing protocol end left the terminal in RECOVERING with no way out except a restart. Fix: a sticky
`blocked` flag (set from the journal at start and on every uncertain outcome; every state maps to RECOVERING while set; only
`markRecovered()` clears it, and only when the journal has no UNKNOWN left for that terminal). A definite result without protocol
end, and an unclear end-of-day, now re-synchronise (drop link, register again) instead of blocking. C-212b extended: after the
re-sync the next payment succeeds.

**Bug 2 (booking, double booking):** a lookup that shows "not booked" while the previous `paydesk_pay` may still be running in
PHP (broker restart or our timeout) triggered a second `paydesk_pay` -> the bill would be booked twice. Proven with C-900i
(fails with 2 pay calls when the window is 0). Fix: "not booked" counts only after `bookingInflightSeconds` (default
max(timeout, 60 s)) since the last BOOKING_IN_PROGRESS; before that the booking stays BOOKING_UNKNOWN and is checked again.

**C-901 `tools/soak/c901.mjs`:** 2 x 300 randomized cases (seeds 42 and 1213): declines, cancels, cancel racing a success,
ignored aborts, drops at card prompt / processing / after the result, duplicate commands, retry with a new amount, refused,
lost and slow bookings, 28 broker SIGKILLs. 71 unknown outcomes resolved by the terminal's truth. Result: terminal charges
217/194 = journal SUCCESS attempts 217/194, every paid bill booked exactly once in the legacy stub with the journal's bill id,
no UNKNOWN left, integrity ok, 0 invariant violations.

Regression after the fixes: v2 suite + mock self-test 86/86, I-400 15/15, I-600 14/14, E-tests 40/40, v1 smoke 5/5.
Mock: close-listener leak per operation fixed (test tool only).

Left for S9 (needs the café / the owner): production read-only checks on `.33`, WebKit/iPad run of the E-tests, P-9xx
acceptance with the real A960s (incl. `06 30`, `06 20` receipt fetch after a drop), rollout plan with v1 as rollback.

### 2026-12-22: v2 deployed to PRODUCTION (.33) by owner's order, tested only against mock terminals so far

- Backup before: `/home/ubuntu/backups/modern-before-v2-20261222-105353.tar.gz` (+ `.sha256`; copy on the Mac in `KIRO/prod-backups/`),
  holds `/var/www/html/modern` incl. broker, receipts, config and the service file. Rollback in one command:
  `sudo /home/ubuntu/backups/rollback-v2.sh` (stops broker, removes the Node 22 drop-in, restores files from the archive, starts Node 20 + v1).
- Node 22.24.0 in `/opt/node-v22.24.0` (link `/opt/node22`), checksum verified. System Node 20.20.2 untouched. Only
  `ordersprinter-broker.service` uses Node 22, through the drop-in `/etc/systemd/system/ordersprinter-broker.service.d/node22.conf`.
- Deployed from branch `feature/payment-v2` (head after this entry): `modern/app.js` (APP_VERSION 76), `styles.css`, `modernapi.php`,
  `broker/server.js`, `broker/zvt/{index,receipt-store}.js`, `broker/zvt2/*` (no tests), `broker/package.json` (+ better-sqlite3 13.2.0, installed with Node 22).
- `modern/config.json`: `zvt.engine = "v2"` (previous file kept as `config.json.bak-pre-v2-*`). Print targets unchanged (LAN .32, print-all POS58MM@.10).
- Log after restart: engine v2, journal `broker/payments-v2.sqlite` created (recovery clean), terminal-1 and terminal-2 READY,
  terminal-3 (`192.168.0.106`, the Windows emulator) OFFLINE as before.
- Not yet done in production: first real card payment, cancel, Storno (`06 30`) on a real A960, EOD with v2, `usetse=1` booking (TSE) check.
  Old POS pages must reload to get app.js v76 (v1 pages get UPGRADE_REQUIRED on payment).

### 2026-12-22: owner decisions after the first production tests

- Tip in the booking is always 0 (fixed and deployed, `c860615`).
- Amount on the terminal may not be lower than the bill (no partial card payments): confirmed.
- "Bezahlt" on an unclear payment books the bill automatically: confirmed (same as paying by hand without terminal).
- No extra lock in `modernapi.php` against paying the same items in cash / without terminal while a card payment runs:
  owner decision, the card queue is enough. If it happens, the payment appears as BOOKING_FAILED in "Offene Kartenvorgänge".
- "Manuell gebucht": every cashier may use it (current behaviour, no decision yet).
- Terminal 3 (Windows emulator `192.168.0.106`) removed from the production registry; it comes back only if it is on during a scan.
- Production tests done: normal payment, abort at terminal + retry, Storno on a real card. Open: abort from the iPad,
  reload during payment, two POS / two terminals, end-of-day with v2.
