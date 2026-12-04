// Leaf constant module (no imports) — the proxy principal id, re-exported by proxy-identity.ts.
// msg/op-proxy-lesson.ts (imported by msg-store) reads it here, not through proxy-identity → msg-store (CHAIN-CUT-7).

export const PROXY_PRINCIPAL = 'CLAUDE-OP';
