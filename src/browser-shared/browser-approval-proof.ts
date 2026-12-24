// Transport attestation for the EXISTING chat permission reply, not another approval decision.
// Private key lives only in the daemon process. A model's shell/MCP process gets a different key.
import { generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';

export interface BrowserApprovalReply { ticket: string; digest: string; decision: string; expiresAt: string }
let authority: { publicKey: KeyObject; privateKey: KeyObject } | undefined;
const keys = () => authority ??= generateKeyPairSync('ed25519');
const bytes = (reply: BrowserApprovalReply) => Buffer.from(JSON.stringify([reply.ticket, reply.digest, reply.decision, reply.expiresAt]));
export function browserApprovalPublicKey(): string {
  return keys().publicKey.export({ type: 'spki', format: 'pem' }).toString();
}
export function sealBrowserApprovalReply(reply: BrowserApprovalReply): string {
  return sign(null, bytes(reply), keys().privateKey).toString('base64');
}
export function verifyBrowserApprovalReply(key: string, reply: BrowserApprovalReply, proof: string): boolean {
  try { return verify(null, bytes(reply), key, Buffer.from(proof, 'base64')); } catch { return false; }
}
