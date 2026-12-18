// DESKTOP-MAIN-BUNDLE-BUN-IMPORT — leaf framing helpers split out of dispatch-detached.ts so that control-inbox.ts (imported by
// the desktop browser actor) does not pull the detached-dispatch → harness-worker → land-graph chain (`import 'bun'`) into the
// desktop main bundle (target node). dispatch-detached.ts re-exports these; behaviour is unchanged.

const STRICT_BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Shared complete-line framing: a dedicated prefix followed by canonical base64 JSON. */
export function encodeDetachedFrame<T>(prefix: string, value: T): string {
  return `${prefix}${Buffer.from(JSON.stringify(value), 'utf-8').toString('base64')}`;
}

/** Decode a complete prefixed base64 JSON line and normalize it without throwing. */
export function decodeDetachedFrame<T>(line: string, prefix: string, normalize: (value: unknown) => T | null): T | null {
  if (!line.startsWith(prefix)) return null;
  const payload = line.slice(prefix.length);
  if (!payload || !STRICT_BASE64_PATTERN.test(payload)) return null;
  try {
    const decoded = Buffer.from(payload, 'base64');
    if (decoded.toString('base64') !== payload) return null;
    return normalize(JSON.parse(decoded.toString('utf-8')));
  } catch {
    return null;
  }
}
