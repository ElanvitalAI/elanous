import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';

// HQ mover receipt contract. The parent supplies the bundle from accepted work units; the signing organ supplies only a signature.
export interface StepReceiptBundle {
  /** A fresh challenge for this activation, including when a warm Elan reuses its ID. */
  readonly nonce: string;
  readonly steps: readonly { readonly unit: string; readonly summary: string }[];
}

export function guardianSigningPayload(bundle: StepReceiptBundle): string {
  const canonical = ['hq-mover-step-receipts/v1', bundle.nonce, bundle.steps.map(({ unit, summary }) => [unit, summary])];
  const digest = createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  return `hq-mover-guardian-signature/v1:${digest}`;
}

/** The public key is a trusted world fact. A key advertised in an organ reply has no authority. */
export function guardianReceiptKey(pem: string | undefined): KeyObject | null {
  if (!pem?.trim().startsWith('-----BEGIN PUBLIC KEY-----')) return null;
  try {
    const key = createPublicKey(pem);
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}

export function judgeStepReceipt(unit: string, result: { ok: boolean; summary: string }, publicKey: string | undefined, bundle?: StepReceiptBundle): { ok: boolean; evidence: string } {
  if (!result.ok) return { ok: false, evidence: 'step-receipt: organ failed' };
  if (unit !== 'guardian-sign') {
    const match = /^receipt:[ \t]*([^\r\n]+?)[ \t]*·[ \t]*undo:[ \t]*([^\r\n]+)$/u.exec(result.summary.trim());
    const ok = Boolean(match?.[1]?.trim() && match[2]?.trim());
    return { ok, evidence: ok ? result.summary.trim() : 'step-receipt: expected a check and an undo line' };
  }
  const key = guardianReceiptKey(publicKey);
  if (!key) return { ok: false, evidence: 'step-receipt: trusted guardian Ed25519 public key unavailable' };
  if (!bundle?.steps.length) return { ok: false, evidence: 'step-receipt: no accepted steps to sign' };
  const match = /^signature:[ \t]*([A-Za-z0-9+/]{86}==)$/u.exec(result.summary.trim());
  if (!match) return { ok: false, evidence: 'step-receipt: missing Ed25519 signature' };
  const payload = guardianSigningPayload(bundle);
  const signature = Buffer.from(match[1]!, 'base64');
  const ok = verify(null, Buffer.from(payload), key, signature);
  return { ok, evidence: ok ? `step-receipt: verified ${payload}` : 'step-receipt: invalid guardian signature for current bundle' };
}
