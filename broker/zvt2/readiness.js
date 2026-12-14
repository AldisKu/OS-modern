/**
 * Terminal readiness from a ZvtSession.statusEnquiry() result (owner decision 2026-12-14, v2 engine only).
 *
 * Ready = the terminal reported a real status with result 00, and a device state (if it sent one) of 00.
 * - The A960 always sends a device state; terminals and emulators that omit it (ZVT allows that) count as ready on result 00.
 * - `ackOnly` results are synthetic (statusEnquiry() returns them on a completion timeout) and NEVER count as ready.
 * - A busy terminal is still rejected: non-zero result code, negative reply (84 xx, the session throws) or non-zero device state.
 */
export function isTerminalReady(status) {
  return !!status &&
    status.ackOnly !== true &&
    status.resultCode === 0x00 &&
    (status.deviceState == null || status.deviceState === 0x00);
}

/** Short reason text for logs and the POS when not ready. */
export function notReadyReason(status) {
  if (!status) return "no-status";
  if (status.ackOnly === true) return "no-completion";
  if (status.resultCode !== 0x00) return `result=0x${Number(status.resultCode).toString(16)}`;
  if (!(status.deviceState == null || status.deviceState === 0x00)) return `deviceState=0x${Number(status.deviceState).toString(16)}`;
  return "ready";
}
