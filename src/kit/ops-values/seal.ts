// Ops snapshots and rows use the world ledger HMAC contract.
import { signDesiredWrite, verifyDesiredWriter } from '../../nexus/world/guard.js';

// HMAC uses the world-ledger writer key on both signing and verifying hosts.
// Possession of this key confers write authority: never provision it to an untrusted reader.
export function signOpsSeal(root: string, by: string, payload: Record<string, unknown>): string {
  return signDesiredWrite(root, by, payload);
}
export function verifyOpsSeal(root: string, by: string, signature: string, payload: Record<string, unknown>): void {
  verifyDesiredWriter(root, { by, signature }, payload);
}
