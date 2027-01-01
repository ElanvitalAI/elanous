// DESKTOP-ZERO-SETUP-DAEMON — one log sanitizer for the sign-in protocol (CLI side) and the desktop setup log.
// No imports on purpose: the desktop app bundles this file, and anything it imported would be bundled with it.

/** Strip what must never reach a log: URL query strings (OAuth codes/state), long token-looking runs. */
export function sanitizeLine(line: string): string {
  return line
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, '$1?…')
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|xai-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|AQ\.[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g, '[redacted]')
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, '[redacted]');
}
