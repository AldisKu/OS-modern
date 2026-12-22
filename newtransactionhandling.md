# ZVT Payment Architecture Redesign

## 1. Objective

Redesign payment processing to eliminate overlapping terminal operations, race conditions, lost payment results, unintended authorisations and duplicate bookings.

Payment processing must be independent of browser state, WebSocket connectivity and receipt printing.

Use the existing `ZVT_PAYMENT_FLOW_ANALYSIS.md` as the starting point for investigating the current implementation.

## 2. Mandatory constraints

- Do not modify the legacy POS, its database structure or any of its functions.
- Use existing legacy functions through the Modern POS API.
- Modifications are permitted only within Modern POS, Modern POS API and ZVT broker.
- Investigate the actual source code before implementation.
- Do not assume existing function signatures, interfaces, identifiers, database structures, authentication mechanisms or protocol behaviour.
- Preserve existing functionality unless explicitly superseded by this specification.
- Report contradictions, missing capabilities and unresolved technical questions before implementing affected functionality.
- Do not modify production without explicit approval.

## 3. Target architecture

Implement the following architecture within the existing infrastructure:

- Independent controller per payment terminal (Actor Pattern).
- One authoritative controller for each terminal and its ZVT session.
- Internal command and event coordination.
- Persistent transaction journal using SQLite.
- Server-side fiscal booking through Modern POS API.
- Event-driven communication with POS clients using the existing WebSocket infrastructure.

Do not introduce external queue services such as Redis or RabbitMQ.

### Terminal controller

Each controller exclusively manages:

- Terminal connection and registration.
- Terminal readiness and availability.
- Authorisation.
- Cancellation.
- Recovery.
- Health checks.
- Terminal-related receipt operations.
- End-of-day operations.

No other component may independently execute commands against the controller's ZVT session.

Different terminals operate independently and may process payments simultaneously.

## 4. Queue and concurrency management

Do not implement automatic queuing of customer payments.

If a terminal is occupied or reserved by another payment, reject unrelated payment requests immediately and inform the requesting POS.

Internally, serialize state transitions and coordinate terminal operations.

Cancellation must be handled as a control event of the active payment, not as a command waiting behind a long-running authorisation.

Ensure that:

- Readiness checks cannot interfere with authorisation.
- Health checks cannot interfere with active operations.
- An outdated asynchronous operation cannot modify a newer payment or release its reservation.
- Cancellation during preparation prevents subsequent authorisation.
- Transactions are registered before asynchronous preparation begins.
- Terminal ownership is retained until the operation has safely finished.
- Timeouts trigger recovery rather than unconditional release.

If locks remain necessary, they must be ownership-aware.

## 5. Payment identity

Separate the following identifiers conceptually:

| Identifier | Purpose |
|---|---|
| Payment ID | Logical payment associated with a bill |
| Attempt ID | Individual card authorisation attempt |
| Command ID | Idempotency and duplicate-command detection |
| POS ID | Originating POS client |
| Bill reference | Identification of the bill being paid |
| Fiscal receipt ID | Identification of the completed legacy POS transaction |

Investigate and reuse existing identifiers wherever appropriate.

A logical payment may contain multiple authorisation attempts but must not initiate another charge after a successful or unresolved authorisation.

Prevent multiple simultaneous payments against the same bill, including requests originating from different POS clients.

Verify that the available bill identification mechanism supports this requirement. Do not invent a legacy identifier.

## 6. Payment ownership

An active logical payment belongs to its originating POS client.

- Other POS clients can see terminal availability.
- Other POS clients cannot cancel, modify or take over active payments.
- Reconnection of the originating POS must restore access to its payment.
- No dedicated payment takeover functionality is required.
- Manual resolution of unknown outcomes is an exception and is available to any cashier.

## 7. State management

Maintain independent state models for:

### Terminal state

- OFFLINE
- INITIALIZING
- READY
- RESERVED
- BUSY
- RECOVERING
- ERROR

### Authorisation attempt state

- ACCEPTED
- PREPARING
- AUTHORISATION_SENT
- IN_PROGRESS
- CANCELLING
- SUCCESS
- DECLINED
- CANCELLED
- FAILED
- UNKNOWN

### Fiscal booking state

- NOT_BOOKED
- BOOKING_PENDING
- BOOKING_IN_PROGRESS
- BOOKED
- BOOKING_FAILED
- BOOKING_UNKNOWN

These names describe required semantic states. Adapt naming to the existing implementation where appropriate.

Financial outcome, protocol completion, terminal availability and fiscal booking status must be tracked separately.

`UNKNOWN` must be recoverable.

`FAILED` and `CANCELLED` must only be used when it is established that no successful charge occurred.

A cancellation in progress may result in `SUCCESS`.

## 8. Normal payment processing

1. POS submits payment request with the relevant bill, amount, tip and selected terminal.
2. Validate the request and detect duplicates.
3. Verify that the bill has no successful or unresolved payment.
4. Reserve the terminal exclusively.
5. Persist the logical payment and authorisation attempt.
6. Perform terminal preparation and readiness verification.
7. Persist authorisation intent before sending the financial command.
8. Execute ZVT authorisation.
9. Process intermediate terminal status messages.
10. Determine and persist the actual financial outcome.
11. Complete the ZVT protocol sequence.
12. Release terminal ownership when financially and technically safe.
13. If successful, initiate automatic fiscal booking.
14. Notify the POS of all relevant state changes.

Once successful, a card payment must remain discoverable regardless of subsequent errors, browser closure or broker restart.

Receipt retrieval, receipt storage or printing failures must not overwrite an established successful financial outcome.

## 9. Cancellation and amount changes

Preserve the existing cashier workflow with a single Cancel button.

### Cancel button

When Cancel is pressed:

- Disable repeated cancellation and payment controls.
- Display cancellation in progress.
- Cancel the active authorisation attempt.
- Retain ownership of the terminal.
- Wait for a definitive financial outcome and protocol completion.

### Cancellation before authorisation

Prevent authorisation from being sent.

Any asynchronous preparation already running must stop or finish safely without initiating a payment.

### Cancellation after authorisation

Execute the appropriate ZVT cancellation procedure.

Do not report `CANCELLED` merely because an abort command was sent or acknowledged.

### Confirmed cancellation

Return the POS to amount entry:

- Preserve the previously entered amount.
- Retain the logical payment ID.
- Retain the terminal reservation.
- Allow the cashier to enter a different amount.
- Send creates a new authorisation attempt within the same logical payment.
- Close terminates the logical payment and releases the reservation.

The reservation expires after a configurable timeout, initially 30 seconds.

After expiration, a new Send must reacquire the terminal and revalidate the payment.

This timeout applies exclusively after confirmed cancellation and safe protocol completion.

### Successful payment during cancellation

If the card payment succeeds despite the cancellation request:

- Record the actual amount charged.
- Do not initiate another authorisation.
- Automatically perform fiscal booking.
- Display receipt selection.

### Unknown outcome during cancellation

Enter recovery. Do not allow another authorisation or release the terminal for another payment.

## 10. Automatic fiscal booking

After successful card authorisation, perform fiscal booking automatically on the server side through the Modern POS API.

Fiscal booking must not depend on the originating browser remaining connected.

Use the existing legacy `pay` functionality with printing disabled (`print=no` or the verified equivalent).

Pass the correct bill, payment method, actual amount and tip according to the existing legacy interface.

Retrieve and persist the returned fiscal receipt ID.

The card payment and fiscal booking must be linked permanently.

### Duplicate booking protection

Serialize fiscal booking attempts for the same payment.

Use available legacy transaction lookup and duplicate protection capabilities where supported.

If fiscal booking fails:

- Preserve the successful card payment.
- Prevent another payment against the same bill.
- Allow the terminal to process unrelated payments once its protocol operation is finished.

If the fiscal booking outcome is uncertain, do not automatically repeat it.

Retry only when it is reliably established that the previous booking did not occur.

Do not assume the legacy payment function is idempotent.

## 11. Receipt handling

Display receipt selection only after successful fiscal booking.

Provide the existing receipt options:

- No receipt.
- Standard receipt.
- Bewirtungsbeleg.

Use the existing legacy functions:

**No receipt:** Close the dialog. Fiscal booking is already complete.

**Standard receipt:** Print the existing receipt using its receipt ID.

**Bewirtungsbeleg:** Execute the existing conversion and printing functionality using the receipt ID.

If conversion generates a new receipt ID, persist it and retain the reference to the original receipt.

Prevent accidental duplicate conversion requests.

Preserve existing card receipt functionality.

Printing or receipt conversion failures must not initiate another card payment or repeat the original fiscal booking.

The feasibility of subsequent printing and Bewirtungsbeleg conversion has already been confirmed. Investigate the exact existing function calls and parameters before implementation.

## 12. Persistent transaction journal

Use SQLite as the authoritative source for payment coordination and recovery. The legacy POS remains authoritative for fiscal accounting.

Persist at least:

- Logical payments and bill references.
- Original bill amounts, requested amounts and tips.
- Authorisation attempts.
- Terminal and POS identifiers.
- Terminal reservation ownership.
- Financial outcomes.
- Available terminal transaction references.
- Fiscal booking requests and outcomes.
- Original and replacement fiscal receipt IDs.
- Command IDs for duplicate detection.
- State transitions and timestamps.
- Recovery actions.
- Manual resolutions.

Persist critical state changes before initiating external financial operations and before publishing confirmed outcomes.

Do not store sensitive card data beyond what is necessary and permitted.

Database transactions cannot guarantee exactly-once execution of external ZVT or legacy operations. Handle uncertain external outcomes explicitly.

## 13. POS communication

Use WebSocket messages as notifications, not as the authoritative transaction record.

Replace the dependency on polling a transaction attached to a particular WebSocket connection.

Requirements:

- Publish payment state changes after persistence.
- Include payment ID, attempt ID and state revision where applicable.
- Support explicit payment status retrieval.
- Ignore outdated or duplicate commands.
- Prevent outdated messages from changing newer UI states.
- Restore active and unresolved payments after reconnection or page reload.
- Do not discard successful payment results because the POS is displaying another dialog.

A disconnected POS must not interrupt payment execution or fiscal booking.

## 14. Failure recovery

A communication failure must never automatically be interpreted as a failed financial transaction.

| Failure | Required behaviour |
|---|---|
| POS disconnects | Continue server-side processing |
| POS reloads | Restore payment state |
| Terminal disconnects before authorisation | Fail safely if authorisation could not have been sent |
| Terminal disconnects during authorisation | UNKNOWN; block terminal and bill |
| Authorisation timeout | Investigate financial outcome |
| Broker restart | Restore persistent state and recover interrupted operations |
| Fiscal booking fails | Preserve payment; block bill |
| Fiscal booking response is lost | BOOKING_UNKNOWN; investigate before retrying |
| Printing fails | Allow subsequent printing |

On startup, recover all interrupted transactions before accepting potentially conflicting operations.

Never automatically resend an authorisation whose outcome is uncertain.

Investigate the actual recovery and transaction lookup capabilities supported by the installed terminals, ZVT implementation and legacy POS.

Terminal readiness alone does not establish whether a previous payment succeeded.

## 15. Manual resolution

If automatic recovery cannot establish the outcome, require manual resolution.

Any cashier may resolve an unknown outcome.

For an unknown card payment, provide:

- Check status again.
- Confirm payment successful.
- Confirm payment not performed.

Require explicit verification against available terminal records or receipts before manual confirmation.

For confirmed successful payments, continue fiscal booking without initiating another authorisation.

For uncertain fiscal bookings, provide a recovery workflow using existing legacy records and functions.

Record the cashier identity where available, timestamp, decision and supporting transaction references.

Prevent concurrent or conflicting manual resolution of the same transaction.

## 16. Unresolved transactions

Provide a central list of unresolved financial and fiscal transactions visible from all POS clients.

Include:

- Payment amount.
- Bill reference.
- Terminal.
- Time.
- Current status.
- Available recovery actions.

Display a visible indicator whenever unresolved transactions exist.

A successful card payment awaiting fiscal booking must block further payment of the affected bill but must not unnecessarily block the terminal.

An unknown financial outcome must block both the affected bill and terminal.

## 17. End-of-day

Block end-of-day processing while any payment has an unresolved financial outcome or outstanding fiscal booking.

Also prevent end-of-day commands from interfering with active terminal operations.

Display the transactions preventing end-of-day completion.

Printing failures alone must not block end-of-day.

## 18. UI safeguards

Preserve the existing cashier workflow wherever possible.

Implement:

- Disabled controls after Send or Cancel.
- Cancellation-in-progress state.
- Protection against double taps.
- Protection against touch events carried over between dialogs.
- Preservation of the entered amount.
- Clear terminal availability and reservation status.
- Recovery of interrupted payment dialogs.
- Explicit warnings against repeating payments with uncertain outcomes.

Closing a browser dialog must not implicitly cancel an active financial operation.

## 19. Logging and diagnostics

Implement structured, correlated logging of:

- Incoming POS commands and originating client.
- Payment, attempt and command IDs.
- State transitions.
- Terminal ownership acquisition and release.
- ZVT command execution and relevant responses.
- Cancellation requests and outcomes.
- Financial outcomes.
- Fiscal booking calls and outcomes.
- WebSocket notifications.
- Timeouts, recovery and manual resolution.

Investigate the unexplained authorisation delay, overlapping execution, missing outcome for transaction C and missing customer receipt identified in the incident analysis.

Do not assume their root causes.

## 20. Mandatory testing

Test using mocks, simulated terminal responses or an explicitly approved non-production environment.

Cover at least:

- Normal successful payment.
- Declined payment.
- Simultaneous requests to the same terminal.
- Simultaneous payments on different terminals.
- Duplicate commands and double taps.
- Cancellation during terminal preparation.
- Cancellation before authorisation.
- Cancellation during authorisation.
- Successful authorisation during cancellation.
- Repeated cancellation and amount replacement.
- Terminal reservation expiration.
- Outdated asynchronous operations.
- Concurrent health checks and payment requests.
- Browser reload and WebSocket disconnection.
- Terminal disconnection during payment.
- Broker restart during each critical processing phase.
- Successful card payment with failed fiscal booking.
- Successful fiscal booking with lost response.
- Duplicate fiscal booking requests.
- Standard receipt printing and reprinting.
- Bewirtungsbeleg conversion.
- Concurrent manual recovery requests.
- End-of-day blocking.

Verify that no scenario causes an unintended authorisation, lost financial result, duplicate booking or premature terminal release.

## 21. Implementation procedure

Before modifying code:

1. Inspect the complete relevant implementation.
2. Establish actual component responsibilities and interfaces.
3. Verify existing legacy function signatures.
4. Investigate current ZVT session and concurrency behaviour.
5. Verify the available bill identification and recovery mechanisms.
6. Identify the authoritative source-code repository and differences from production.
7. Produce a concrete implementation plan, affected files, database schema, API changes and migration strategy.
8. Identify unresolved requirements requiring clarification.

Implement in controlled stages with regression testing, backups and a rollback procedure.

Follow existing deployment and versioning requirements.

Never restart the production broker during an active or unresolved terminal operation.

Do not modify production until explicitly authorised.

## 22. Acceptance criteria

- One exclusive financial operation per terminal.
- Independent operation of different terminals.
- No automatic execution of queued customer payments.
- No authorisation after confirmed cancellation.
- No premature terminal release.
- No lost successful payment results.
- No automatic repeat of uncertain financial operations.
- Automatic server-side fiscal booking.
- Receipt selection independent of fiscal booking.
- Recoverable transaction history.
- Central visibility of unresolved transactions.
- End-of-day protection.
- Existing legacy POS completely unchanged.

---

# Addendum A: Server-side fiscal booking by session capture (2026-12-13)

Extends sections 10, 11, 14 and 21. Decided after reading the legacy 2.9.12 sources (read-only reference copy:
`/Users/AldisKundrats/Documents/Projects/KIRO/ordersprinter-2.9.12-reference/`, see its `REFERENCE_README.md`).
The original text above is unchanged. This addendum states how "automatic server-side fiscal booking" is realised.

## A.1 Why this mechanism

- The legacy table pay (`QueueContent::declarePaidCreateBillReturnBillId`, reached through
  `modernapi.php?cmd=paydesk_pay`) requires a logged-in session with `right_paydesk`.
- No legacy token path can run it. The remote access code (`remoteaccesscode`) is accepted only by backups,
  `setconfigitemrest`, `autoBackupPdfSummary`, `remotecreateclosing`, the customers module (which settles existing
  guest bills only) and `addAndCashProdByRestCall` (sells ONE new product, cash). None creates the bill of a table.
- Therefore the broker books with the PHP session of the cashier who started the payment. No service account,
  no new credentials, and the bill is attributed to that cashier automatically.

## A.2 Session capture

1. POS login: `app.js` sends `device_id` (already stored as `modern_device_id`) with `api("login", ...)`.
2. `modernapi.php` `cmd=login`: after a successful `tryAuthenticate` it posts
   `{event:"SESSION", userId, userName, deviceId, sessionId}` to the broker, server to server on localhost,
   with the existing `X-Broker-Token` mechanism. The cookie never has to be readable by JavaScript.
3. The broker needs a NEW endpoint (for example `POST /session`) with the same token check. The existing
   `POST /event` must NOT be reused: it broadcasts `UPDATE_REQUIRED` to all POS clients for every event.
4. `cmd=logout` posts `SESSION_END` for that device. A new login on the same device replaces the entry.
5. Broker keeps a registry `deviceId -> {userId, sessionId, capturedAt, lastOk}` in MEMORY ONLY. The session id
   is never written to the SQLite journal, never logged (mask in logs and in `logApi`), and the endpoint accepts
   localhost only.
6. The registry is keyed by the POS identity of section 6 (`deviceId`). The payment request records which
   `deviceId`/`userId` owns the payment; booking uses exactly that entry.

## A.3 Booking call

After a card `SUCCESS` is persisted (section 8, step 10 to 13) the terminal controller emits `PAYMENT_SUCCEEDED`
and a separate booking worker (serialised per payment, section 10) does:

- `POST http://localhost/modern/modernapi.php?cmd=paydesk_pay` (path to be verified) with header
  `Cookie: <session name>=<id>` (the session name is whatever `session_name()` is for that instance: `PHPSESSID` by default,
  `POSTESTSESS` on the test instance; the login hook sends name and id, the broker never assumes `PHPSESSID`) and the fields
  `ids` (queue ids), `tableid`, `paymentid`, `declareready=0`,
  `host`, `tip`, `camefromordering`. These come from the payment request (persisted in the journal first).
- `tip` = **always 0** (owner decision 2026-12-22, same as v1). The bill is booked for the bill amount only; a card
  amount above the bill is accounted for separately by the owner. No legacy parameter carries the card amount, so the
  card amount is never written to the bill (existing behaviour).
- Success (`status OK`): persist `billid`, `ebonurl`, `ebonref`; state `BOOKED`; emit BOOKED to all POS clients
  (the originating POS updates the display e-bon, refreshes tables and opens the receipt choice).
- No new legacy function is called for printing: `queueReceiptPrintJob(billid)` stays a separate step.

## A.4 States and fallback

| Situation | Booking state | Action |
|---|---|---|
| Session valid, call succeeds | BOOKED | Notify POS |
| No registry entry (broker restart, never logged in, logged out) | BOOKING_PENDING | Originating POS books when it reconnects (current `paydeskPay` path), then reports `billid` to the broker |
| Call returns "not logged in" (code `2`, session expired) | BOOKING_PENDING | Drop the registry entry; POS fallback as above |
| Call fails with a definite legacy error (for example "Keine Artikel zum Abrechnen", TSE error) | BOOKING_FAILED | Preserve the card payment, block the bill, show in unresolved list |
| Call sent, response lost or timeout | BOOKING_UNKNOWN | Never repeat automatically. Check by read-only lookup (A.5) |

The POS fallback uses the same server-side booking data, so only one party ever books a given payment:
the broker marks the payment `BOOKING_IN_PROGRESS` with an owner before any call, and a POS book request for
a payment that is already `BOOKING_IN_PROGRESS` or `BOOKED` is refused.

## A.5 Was it booked? (BOOKING_UNKNOWN recovery)

Legacy pay is not idempotent. Read-only evidence, in this order:
1. `SELECT DISTINCT billid FROM %queue% WHERE id IN (<queue ids>)`: not null means the items were booked and
   gives the bill id.
2. Legacy `log` table (when config `dblog=1`): line `Created bill with id=<N> from user <U>` near the time.
3. Bill list of the day (`getLastBillsWithoutContent`) filtered by table, amount and time.
If (1) shows the items unpaid after the lookup window, the booking did not happen and may be retried once.
The legacy `afterPayment` plugin hook only sends `{"event":"PAYMENT","scope":"TABLES"}`, without a bill id, and
cannot be used for this.

## A.6 Receipt selection and Bewirtungsbeleg (extends section 11)

- Standard receipt: `queueReceiptPrintJob(billid, useaddrecprinter)`.
- Bewirtungsbeleg chosen BEFORE the payment (cashier toggle): `host=1` is passed to pay, no conversion.
- Bewirtungsbeleg chosen AFTER booking: `Bill::changeBillHost(billid, isNowHost=0)` cancels the bill and
  recreates it (2 new bill ids, 2 TSE documents, new bill without tip link). It returns no id. A new Modern API
  command `bill_make_host` converts, finds the new bill (id greater than the original, same amount, payment and
  table, not cancelled, highest id; confirm `host` through `getBillContentForBillsView`, because the list's `host`
  field is always 0), persists `original billid -> new billid` and prints it if requested. The conversion must run
  with the SAME cashier session (broker registry or the POS session). Never retry a conversion.

## A.7 Verification before implementation (nothing assumed)

- Cookie and session settings on .33: `contenthandler.php` sets `gc_maxlifetime`/cookie lifetime to 65535 s,
  but `modernapi.php` does not. Check the effective `session.gc_maxlifetime` and the Debian/Ubuntu session cleanup
  for the `modernapi` path, and whether the POS API polling keeps the session alive.
- Whether legacy calls `session_regenerate_id` anywhere on the paths used (none found in the 2.9.12 snapshot).
- PHP session file locking: a broker booking call and POS calls with the same session id are serialised by
  `session_start()`. Measure the pay duration (TSE) to be sure POS polling is not blocked noticeably.
- Whether `modernapi.php` login can reach the broker from PHP (`broker_url`/`broker_token` already exist in
  `plugins/config.json` for `OSEventBroker`; the same values can be reused).
- Cashier switching users on one device, two devices with one cashier, and a POS reload during booking.
- Effective legacy version on .33 (`remoteaccess.php` command `getVersion` needs the remote code; or the admin
  page) and the diff between the live files and the 2.9.12 snapshot (for example `declarePaid` is at line 2638
  live, 2641 in the snapshot).

## A.8 Test cases added to section 20

- Booking with a valid session; with an expired session; after broker restart; after logout; after a new login
  on the same device.
- Booking response lost (mock a timeout) and recovery by A.5, with and without a booking behind it.
- Concurrent broker booking and POS fallback for the same payment (exactly one books).
- POS offline during the payment, then back: BOOKED already, receipt choice restored.
- Session id never appears in logs, the journal, WebSocket messages or `modernapi.log`.

---

# Addendum B: Card payment reversal (Storno) from the card receipts view (2026-12-13)

New requirement from the owner. Not part of version 1 of the Nexi spec (`ordersprinter_nexi_a920_zvt_implementation_spec.md`,
section 62 lists "manuelles Reversal UI" as excluded, and section 36 says reversal functions must not be improvised).
It is now explicitly requested and must be built as a controlled terminal operation on top of the controller and
journal of the main spec. It cannot be built before them.

## B.1 Requirement

- In the card receipts view (`Kartenbelege`, customer receipts tab) every payment receipt gets a **Cancel (Storno)** button.
- Pressing it (after a confirmation) sends a reversal to the SAME terminal that took the payment (`terminalId` of the
  receipt). The customer has to present the card at the terminal.
- It does **not** touch the legacy bill. No legacy call, no booking change. The rest is handled manually.

## B.2 What the existing code gives us (verified in `orders-v35`)

- Each stored card receipt entry has `terminalId`, `traceNumber` (TA-Nr), `receiptNumber` (Beleg-Nr), `amountMinor`,
  `cardName`, `requestId`, `type` (`MERCHANT_PAYMENT` or `TERMINAL_EOD`) (`broker/zvt/receipt-store.js`).
- `renderCardReceipts()` in `modern/app.js` (~line 3953) builds the list. Today it has Drucken (and Löschen on the merchant tab).
- There is NO reversal support: no builder in `zvt-codec.js`, no method in `zvt-session.js`, no message in `zvt/index.js`.
- The terminal's registration answer lists its supported ZVT commands. In the traffic of 13.12.2026 that list contains
  `06 30` and `06 31` (decoded from the hex; to be re-checked against the ZVT specification and the real A960).

## B.3 Behaviour

- **Where:** customer receipts tab (the owner's request). Only entries of type `MERCHANT_PAYMENT` with a known terminal,
  receipt number and amount. Not for EOD entries and not for reversal receipts themselves. Both tabs (customer and merchant) show the button (owner decision 2026-12-13).
- **Confirmation dialog:** shows time, amount, card name, TA-Nr and Beleg-Nr, and the text that the card must be
  presented at terminal X and that the bill is NOT changed. Disabled controls after confirm (double-tap protection).
- **Terminal:** reserved exactly like a payment (main spec section 4): exclusive, no queue, no fallback to another
  terminal. If the terminal is busy, reserved, recovering or offline the request is rejected immediately with a clear message.
- **Progress:** "Storno läuft, Karte am Terminal vorhalten", with Cancel (abort `06 B0`) as for a payment, using the same
  cancellation rules (main spec section 9). The result is shown in the view and stored.
- **Result states** (same model as an authorisation attempt, main spec section 7): SUCCESS, DECLINED (terminal refused,
  for example not reversible any more), CANCELLED (only when established that no reversal happened), FAILED, UNKNOWN.
  `UNKNOWN` blocks the terminal and further reversal of the same payment until resolved manually
  (main spec section 15). Never repeat a reversal automatically.
- **One reversal per original payment.** Command-id idempotency, plus a persistent `reversed` marker. After SUCCESS the
  row shows "storniert" and the button is gone.
- **Receipts:** the terminal pushes receipt blocks for the reversal (`06 D3`). Store them as a new entry type `REVERSAL`
  (merchant and customer copy), linked to the original entry; printable; no Cancel button on them.
- **Journal:** the reversal is a separate record linked to the logical payment and the original attempt, with user,
  device, timestamps, terminal references (TA, Beleg-Nr), amount and outcome. The payment's financial state gets
  `REVERSED`. The fiscal booking state stays as it was (usually BOOKED): the legacy bill is unaffected by design.
- **Manual follow-up marker:** after a successful reversal the payment appears in the unresolved/attention list
  (main spec section 16) as "Kartenzahlung storniert, Kassenbuchung manuell prüfen", until a cashier acknowledges it
  (user and time recorded). Proposed rule: an unacknowledged follow-up does NOT block the terminal or end-of-day;
  an UNKNOWN or in-progress reversal DOES block both. Owner to confirm.
- **Reversed amount** is the full card amount of that payment (bill plus tip), so the manual handling covers both.
- **Permission:** any cashier, as for manual resolution (main spec section 6). Confirmation dialog is the only gate.
- **Restore:** a reload or reconnect during a reversal restores the in-progress state, as for payments.

## B.4 Protocol work (must be investigated, nothing assumed)

- Reversal command `06 30`: parameters (password, receipt number BMP `87`, optionally trace number or amount),
  the exact sequence (ACK, `04 FF` intermediates, `04 0F` status information, `06 D3` receipts, `06 0F`), result codes
  for success, "not reversible" and "card not presented", and how the A960 behaves when the card is not presented.
- Rules of the terminal and acquirer: typically reversal is possible only for recent transactions and before the
  terminal's end of day. Establish which restrictions the A960 applies, and whether the receipt list must hide the
  button after a card EOD (receipts are also archived by `ARCHIVE_MERCHANT_RECEIPTS`).
- Whether the terminal needs the receipt number only, or also the card, and what it prints.
- Verify on the real terminal with a small own transaction under supervision, never with a guest's payment.
  Build the mock terminal (main spec section 20) to support `06 30` first.

## B.5 Implementation notes

- Terminal controller: new operation `REVERSAL` using the same exclusive reservation, abort handling and recovery as
  authorisation. `zvt-codec.js`: `buildReversal`, parser for its completion. `zvt-session.js`: `reversal()` modelled on
  `authorisation()`. Broker messages: `REVERSAL_REQUEST {entryId, commandId}`, `REVERSAL_CANCEL`, state events with
  revision. Receipt store: entry type `REVERSAL`, `reversedBy`/`reversalOf` links.
- POS (`app.js`): Cancel button and dialog in `renderCardReceipts`, "storniert" badge, in-progress and result
  handling through the same state-event mechanism as payments. Bump `APP_VERSION`.
- No change to `modernapi.php` and none to the legacy POS.
- Sequence: after the controller and journal (stage 1) and after the payment UI rework (stage 3). Own stage 5.

## B.6 Tests added to section 20

- Reversal success, declined (not reversible), terminal busy/offline/reserved, card not presented (abort), timeout and
  UNKNOWN, double tap, reload during reversal, broker restart during reversal, second reversal of the same payment,
  reversal receipts stored and printable, button hidden for EOD entries, reversal after archiving, bill and
  booking state unchanged after reversal, unresolved list shows the follow-up marker until acknowledged.

## B.7 Open questions for the owner

Decided by the owner on 2026-12-13:
1. The button is shown on the merchant tab as well as on the customer tab.
2. An unacknowledged follow-up does not block the card end-of-day. A reversal with an UNKNOWN outcome, or one in progress, blocks the terminal and the end-of-day.
3. Any cashier may reverse, with the confirmation dialog only.


## B.8 Out of scope: Gutschrift (refund)

Decided by the owner on 2026-12-13: a Gutschrift (ZVT refund `06 31`) is NOT part of this work. After the card
end-of-day the original receipts are archived and the customer copies are deleted, so there is no source to refund
from. A Gutschrift is handled completely manually, on the terminal and in the bookkeeping. Nothing in the broker,
the journal or the POS is built for it.

Consequence for the Storno of this addendum: the button is only offered for receipts that are still in the card
receipts list. If the terminal refuses a Storno (for example because the card end-of-day has already happened), the
result is shown as DECLINED with the terminal's text, and the cashier handles the rest manually. No refund is
offered or started from the POS.
