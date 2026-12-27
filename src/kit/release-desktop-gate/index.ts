// KIT release-desktop-gate · DESKTOP-GATE-RESPECT-VERIFY-SOFTFAIL (P0 · 0.4.19 Windows feed never published · 12-18):
// `verify` is an advisory release step (a non-zero exit is waived as `graph(soft-fail)`), but the desktop tail
// (desktop-build → desktop-win-sign → desktop-win-feed-stage → desktop-feed-publish) used to require verify exit 0, so a
// verify flake (nexus SIGINT cleanup > 8 s) silently skipped every Windows/Mac installer and the signed feed, and an OP
// `release graph mark … verify` could not lift it (the mark kept exit 1).
//
// The gate now accepts three verify states, each with a recorded basis:
//   ok        — verify exited 0
//   soft-fail — verify was waived as advisory (`graph(soft-fail)`)
//   mark      — an OP/REL hand mark with a ref (`release graph mark`)
// and still blocks when the verify receipt names a cause the desktop tail depends on (policy `desktop_hard_causes`: the
// public release serves another build than this cut). An install that failed in the graph's environment is not one: the
// installers are built from the cut and the prepared CLI package, and the 0.4.19 graph rerun failed install (rc 1) while a
// hand rerun of the same public release passed — evidence/20261219/verify-0419.
// The decision is written next to the verify rc (`verify.desktop-gate.json`) so the separate daily desktop process honours
// the same verdict instead of re-reading `verify.rc`.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type DesktopVerifyBasis = 'ok' | 'soft-fail' | 'mark' | 'blocked' | 'held';

export interface DesktopVerifyGatePolicy {
  /** Non-clean verify states the desktop tail accepts (`soft-fail` · `mark`). Empty = the old exit-0-only rule. */
  readonly accept: readonly ('soft-fail' | 'mark')[];
  /** Verify receipt causes that still block the desktop tail. */
  readonly desktop_hard_causes: readonly string[];
}

export interface VerifyStepView {
  readonly status: string;
  readonly exit?: number | null;
  readonly by?: string;
  readonly ref?: string;
  readonly held?: { readonly by: string; readonly reason: string };
}

export interface VerifyReceiptView {
  readonly ok?: boolean;
  readonly causes?: readonly string[];
}

export interface DesktopVerifyVerdict {
  readonly pass: boolean;
  readonly basis: DesktopVerifyBasis;
  readonly reason: string;
}

export const DESKTOP_GATE_FILE = 'verify.desktop-gate.json';
export const VERIFY_RECEIPT_FILE = 'verify.receipt.json';

/** The graph's soft-fail waiver writes `graph(soft-fail)`; every other `graph…` author is the executor itself. */
export function isHandMark(step: VerifyStepView): boolean {
  return !!step.by && !step.by.startsWith('graph') && !step.by.endsWith('(resume)') && !!step.ref?.trim();
}

export function desktopVerifyGate(step: VerifyStepView | undefined, receipt: VerifyReceiptView | null, policy: DesktopVerifyGatePolicy): DesktopVerifyVerdict {
  if (!step || step.status !== 'done') return { pass: false, basis: 'blocked', reason: `verify is ${step?.status ?? 'missing'}` };
  const hard = (receipt?.causes ?? []).filter(cause => policy.desktop_hard_causes.includes(cause));
  if (hard.length) return { pass: false, basis: 'blocked', reason: `verify reported a desktop hard failure: ${hard.join(', ')}` };
  if (step.exit == null || step.exit === 0) return { pass: true, basis: 'ok', reason: 'verify exited 0' };
  if (isHandMark(step)) {
    return policy.accept.includes('mark')
      ? { pass: true, basis: 'mark', reason: `verify exit ${step.exit} marked by ${step.by}: ${step.ref}` }
      : { pass: false, basis: 'blocked', reason: `verify exit ${step.exit} (mark not accepted by policy)` };
  }
  if (step.by === 'graph(soft-fail)') {
    const causes = receipt?.causes?.length ? ` (${receipt.causes.join(', ')})` : '';
    return policy.accept.includes('soft-fail')
      ? { pass: true, basis: 'soft-fail', reason: `verify exit ${step.exit} waived as advisory${causes}` }
      : { pass: false, basis: 'blocked', reason: `verify exit ${step.exit} waived as advisory${causes} (soft-fail not accepted by policy)` };
  }
  return { pass: false, basis: 'blocked', reason: `verify exit ${step.exit} (by ${step.by ?? 'unknown'})` };
}

/** From 0.4.27 on: may a step that writes a public address start? `publish` is done (or marked by hand with a ref), and no verify result so
 *  far names another version than this cut. It does not wait for docs, notes or verify. */
export function desktopPublishGate(publish: VerifyStepView | undefined, receipt: VerifyReceiptView | null, policy: DesktopVerifyGatePolicy): DesktopVerifyVerdict {
  if (publish?.status !== 'done') return { pass: false, basis: 'blocked', reason: `publish is ${publish?.status ?? 'missing'}` };
  const hard = (receipt?.causes ?? []).filter(cause => policy.desktop_hard_causes.includes(cause));
  if (hard.length) return { pass: false, basis: 'blocked', reason: `verify reported a desktop hard failure: ${hard.join(', ')}` };
  // PUBLIC-COPY-CAN-WAIT: the update feed is our own address. The verdict says that the public copy did not go out.
  if (publish.held) return { pass: true, basis: 'held', reason: `nothing went to the public repository or npm (held by ${publish.held.by}: ${publish.held.reason}); the update feed goes on` };
  if (publish.exit == null || publish.exit === 0) return { pass: true, basis: 'ok', reason: 'publish exited 0' };
  return isHandMark(publish) ? { pass: true, basis: 'mark', reason: `publish exit ${publish.exit} marked by ${publish.by}: ${publish.ref}` }
    : { pass: false, basis: 'blocked', reason: `publish exit ${publish.exit} (by ${publish.by ?? 'unknown'})` };
}

export function readVerifyReceipt(logs: string): VerifyReceiptView | null {
  const path = join(logs, VERIFY_RECEIPT_FILE);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const causes = (parsed as { causes?: unknown }).causes;
    return { ok: (parsed as { ok?: unknown }).ok === true, causes: Array.isArray(causes) ? causes.filter((c): c is string => typeof c === 'string') : [] };
  } catch { return null; }
}

export function writeDesktopGate(logs: string, version: string, verdict: DesktopVerifyVerdict): void {
  writeFileSync(join(logs, DESKTOP_GATE_FILE), `${JSON.stringify({ version, ...verdict })}\n`);
}

/** The daily desktop process: verify passed for this version = rc 0, or the graph's recorded gate verdict says pass. */
export function verifyPassedForDesktop(logs: string, version: string): boolean {
  try { if (readFileSync(join(logs, 'verify.rc'), 'utf8').trim() === '0') return true; } catch { /* no rc → read the gate */ }
  return desktopVerdictRecorded(logs, version);
}

/** The graph wrote down for this version that its public steps may start. */
export function desktopVerdictRecorded(logs: string, version: string): boolean {
  try {
    const gate = JSON.parse(readFileSync(join(logs, DESKTOP_GATE_FILE), 'utf8')) as { version?: unknown; pass?: unknown };
    return gate.pass === true && gate.version === version;
  } catch { return false; }
}

/** Verify result → receipt causes (the release graph reads them; `desktop_hard_causes` picks the blocking ones). */
export function verifyFailureCauses(r: {
  ok: boolean; error?: string; versionLine?: string; expectedVersion?: string; installedVersion?: string | null;
  steps?: { install: number | null; selfUpdate: number | null }; state?: { memory: boolean; logs: string };
  notesPage?: string; daemonStopped?: boolean; nexusFirstRun?: { ok: boolean };
}): string[] {
  const causes: string[] = [];
  if (r.steps && r.steps.install !== 0) causes.push('cli-install');
  // Only a parsed, different version is an identity failure; an empty --version after a failed install is `cli-install`.
  if (r.expectedVersion && r.installedVersion && r.installedVersion !== r.expectedVersion) causes.push('cli-version');
  if (r.nexusFirstRun && !r.nexusFirstRun.ok) causes.push('nexus-first-run');
  if (r.daemonStopped === false) causes.push('nexus-stop');
  if (r.steps && r.steps.selfUpdate !== 0) causes.push('self-update');
  if (r.state && (!r.state.memory || r.state.logs === 'fail')) causes.push('state-roundtrip');
  if (r.notesPage === 'missing') causes.push('notes-page');
  if (!r.ok && !causes.length) causes.push('verify-error');
  return causes;
}
