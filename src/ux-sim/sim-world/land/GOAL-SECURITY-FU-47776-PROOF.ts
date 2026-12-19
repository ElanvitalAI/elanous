// SECURITY-FU-47776 — post-land security follow-up for #47776 (WIN-DOTNET-INSTALL-VERIFY · check score 1 · class auth ·
// apps/desktop/native/windows/Elanous.Win.Verify/Authenticode.cs). Review result: closed with a reason, no code change.
//  · The verdict is the TypeScript judge's alone (src/platform/win-install-verify.ts judgeInstallVerify): the C# module only reports.
//    It accepts an installer only when WinVerifyTrust said «valid» (whole-chain revocation · cached CRLs only, so an offline host is
//    «revocation-offline», never valid) ⊕ the leaf signer equals the expected publisher exactly ⊕ a timestamp ⊕ the script's
//    legacy summary agrees with the module line (a forged «valid» summary is refused) ⊕ exactly one JSON line.
//  · Identity is by name, not thumbprint: the Windows build is signed by Azure Trusted Signing, whose short-lived certificates
//    rotate — a pinned thumbprint would refuse every genuine release after rotation.
//  · Residual (low · recorded, not fixed here): Authenticode.cs and the module load gate (Elanous.Win.Verify.psm1) read the signer
//    with GetNameInfo(SimpleName), which falls back to another subject field when a certificate has no CN. Exploiting it needs a
//    code-signing certificate from a CA the machine trusts, issued with no CN and that field equal to our publisher. Hardening to a
//    strict-CN read changes a pinned C# source: the fixture must be regenerated where dotnet runs (none of msb1 · minim5 · aws1).
// This scene replays the scored path with synthetic module lines through the real judge: only the exact genuine line passes.
import { judgeInstallVerify } from '../../../platform/win-install-verify.js';
import type { SimWorldScenario } from '../types.js';

const PUBLISHER = 'ElanvitalAI';
const SHA = 'a'.repeat(64);
type Auth = { status: string; signer: string | null; timestamped: boolean };
const line = (a: Auth, summary?: string): string => JSON.stringify({
  engine: 'Elanous.Win.Verify', sha256: SHA, timestamped: a.timestamped,
  signature: summary ?? (a.status !== 'valid' ? a.status : a.signer !== PUBLISHER ? 'publisher-mismatch' : 'valid'),
  authenticode: { kind: 'authenticode', file: 'Elanous-setup.exe', status: a.status, hresult: '0x00000000', signer: a.signer, thumbprint: 'AB'.repeat(20), timestamped: a.timestamped },
}) + '\r\n';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SECURITY-FU-47776-PROOF',
  title: '#47776 Authenticode judge accepts only valid ⊕ exact publisher ⊕ timestamp ⊕ consistent summary',
  async run(ctx) {
    const genuine: Auth = { status: 'valid', signer: PUBLISHER, timestamped: true };
    const cases: Array<{ name: string; raw: string; ok: boolean; reason?: string }> = [
      { name: 'genuine signed installer', raw: line(genuine), ok: true },
      { name: 'other signer', raw: line({ ...genuine, signer: 'Elanvital Labs' }), ok: false, reason: 'publisher-mismatch' },
      { name: 'case-folded signer', raw: line({ ...genuine, signer: 'elanvitalai' }), ok: false, reason: 'publisher-mismatch' },
      { name: 'padded signer', raw: line({ ...genuine, signer: `${PUBLISHER} ` }), ok: false, reason: 'publisher-mismatch' },
      { name: 'no signer name read', raw: line({ ...genuine, signer: null }), ok: false, reason: 'publisher-mismatch' },
      { name: 'not timestamped', raw: line({ ...genuine, timestamped: false }), ok: false, reason: 'not-timestamped' },
      { name: 'forged valid summary over not-signed', raw: line({ status: 'not-signed', signer: PUBLISHER, timestamped: true }, 'valid'), ok: false, reason: 'summary-inconsistent' },
      { name: 'unknown status word', raw: line({ ...genuine, status: 'trusted' }), ok: false, reason: 'authenticode-malformed' },
      { name: 'second line appended', raw: line(genuine) + line(genuine), ok: false, reason: 'not-one-line' },
      ...['not-signed', 'hash-mismatch', 'untrusted', 'distrusted', 'expired', 'revoked', 'revocation-offline', 'error', 'missing']
        .map(status => ({ name: `status ${status}`, raw: line({ ...genuine, status }), ok: false, reason: `signature:${status}` })),
    ];
    for (const c of cases) {
      const v = judgeInstallVerify(c.raw, PUBLISHER, {}, { uninstall: false, manifest: false });
      ctx.recorder.event('security-fu-47776.judge', { case: c.name, ok: v.ok, reasons: v.reasons });
      if (v.ok !== c.ok || (c.reason && !v.reasons.includes(c.reason))) {
        const why = `${c.name}: ok=${v.ok} reasons=${v.reasons.join(',')} (want ${c.ok}${c.reason ? ` · ${c.reason}` : ''})`;
        return { ok: false, reason: why, diff: why };
      }
    }
    return { ok: true };
  },
}];
