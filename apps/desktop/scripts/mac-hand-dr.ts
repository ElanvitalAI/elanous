// RTCU-NATIVE-MAC-HELPER-SIGN — designated requirement (DR) build gate for the app and its Swift hand helper.
//
// TCC grants (Screen Recording · Accessibility) follow the responsible process's DR: Team ID ⊕ identifier ⊕ certificate
// chain. A release whose app or helper DR differs from the previous release's loses those grants on update, so the release
// notice must say «grant again». An ad-hoc signature has a cdhash DR that changes every build (test build · re-request).
// A helper signed by a different team than the app is refused (the engine's identityVerdict = mismatch).
//
// 세 얼굴:
// - 관측: `codesign -d -r-` text for the app and the helper → parsed DR rows ⊕ the gate verdict, written next to the release
//   assets (mac-designated-requirements.json) and to the release ledger history for the next release to read.
// - 판단 근거: the previous release's record (same file) · graphs/policies/desktop-release-assets.yaml `mac_helper`.
// - 수복과 인계: changed → notice line «권한 재승인 필요» (the onboarding sheet re-asks only that item · §8.1a) ·
//   identity-mismatch / unsigned / ad-hoc in a release → the release build fails (fail-closed) for OP to fix the signing.

// Shared with release verification; bound codesign so a broken tool cannot block the caller forever.
export const CODESIGN_TIMEOUT_MS = 30_000;

export type DrComparison = 'same' | 'changed' | 'adhoc';
export type MacHandDrVerdict = DrComparison | 'identity-mismatch' | 'unsigned';

export interface ParsedDr {
  /** The requirement expression after `designated =>`. */
  readonly requirement: string;
  readonly identifier: string | null;
  /** Leaf certificate OU (Team ID) · null for ad-hoc. */
  readonly teamId: string | null;
  readonly adhoc: boolean;
}

/** Parses `codesign -d -r- <path>` output (stdout and stderr together). null = no designated requirement (unsigned). */
export function parseDesignatedRequirement(text: string): ParsedDr | null {
  // An implicit DR (e.g. a linker-signed ad-hoc binary) is printed commented: `# designated => cdhash H"…"` (실측 12-18).
  const match = /(?:^|\n)\s*(?:#\s*)?designated\s*=>\s*([^\n]+)/.exec(text);
  if (!match) return null;
  const requirement = match[1]!.trim();
  const adhoc = /^cdhash\s+H"[0-9a-fA-F]+"/.test(requirement) || !/\banchor\b/.test(requirement);
  const identifier = /\bidentifier\s+"([^"]+)"/.exec(requirement)?.[1] ?? /\bidentifier\s+([^\s"]+)/.exec(requirement)?.[1] ?? null;
  const teamId = adhoc ? null : /certificate\s+leaf\[subject\.OU\]\s*=\s*"?([A-Z0-9]{10})"?/.exec(requirement)?.[1] ?? null;
  return { requirement, identifier, teamId, adhoc };
}

/**
 * The pure comparison: previous release's `codesign -d -r-` text against this build's.
 * ad-hoc now → 'adhoc' (always re-request) · no previous record or a different requirement → 'changed' · else 'same'.
 */
export function compareDesignatedRequirements(previous: string | null | undefined, current: string): DrComparison {
  const now = parseDesignatedRequirement(current);
  if (!now || now.adhoc) return 'adhoc';
  const before = previous ? parseDesignatedRequirement(previous) : null;
  if (!before || before.adhoc) return 'changed';
  return normalize(before.requirement) === normalize(now.requirement) ? 'same' : 'changed';
}

const normalize = (requirement: string) => requirement.replace(/\/\*.*?\*\//g, '').replace(/\s+/g, ' ').trim();

export interface MacHandDrInput {
  /** Previous release's raw `codesign -d -r-` texts (record file) · null when none exists. */
  readonly previous: { readonly app?: string; readonly helper?: string } | null;
  readonly current: { readonly app: string; readonly helper: string };
}

export interface MacHandDrGate {
  readonly verdict: MacHandDrVerdict;
  readonly app: DrComparison;
  readonly helper: DrComparison;
  /** Team IDs for the engine's identityVerdict (null = ad-hoc / unsigned). */
  readonly teamIds: { readonly app: string | null; readonly helper: string | null };
  /** Release-note line for operators (Korean, per the design table) · null when nothing changes for the user. */
  readonly note: string | null;
  readonly reasons: readonly string[];
}

export const REAPPROVAL_NOTE = '권한 재승인 필요';
export const ADHOC_NOTE = '시험판 · 권한 재요청';

/** App ⊕ helper DR gate. Order: unsigned → team mismatch → ad-hoc → changed → same. */
export function macHandDrGate(input: MacHandDrInput): MacHandDrGate {
  const app = parseDesignatedRequirement(input.current.app);
  const helper = parseDesignatedRequirement(input.current.helper);
  const appCmp = compareDesignatedRequirements(input.previous?.app, input.current.app);
  const helperCmp = compareDesignatedRequirements(input.previous?.helper, input.current.helper);
  const teamIds = { app: app?.teamId ?? null, helper: helper?.teamId ?? null };
  const base = { app: appCmp, helper: helperCmp, teamIds };
  if (!app || !helper) {
    return { ...base, verdict: 'unsigned', note: ADHOC_NOTE, reasons: [!app ? 'app has no designated requirement' : 'helper has no designated requirement'] };
  }
  // A non-ad-hoc DR whose Team ID cannot be read is not «the same team»: null === null must not pass (fail-closed).
  if (!app.adhoc && !helper.adhoc && (app.teamId === null || helper.teamId === null)) {
    return { ...base, verdict: 'identity-mismatch', note: null, reasons: ['team id unreadable in the app or helper designated requirement'] };
  }
  if (app.adhoc !== helper.adhoc || (!app.adhoc && app.teamId !== helper.teamId)) {
    return { ...base, verdict: 'identity-mismatch', note: null, reasons: ['helper is not signed by the app\'s team'] };
  }
  if (app.adhoc) return { ...base, verdict: 'adhoc', note: ADHOC_NOTE, reasons: ['ad-hoc signature: the DR changes every build'] };
  const reasons: string[] = [];
  if (!input.previous) reasons.push('no previous release record');
  if (appCmp === 'changed') reasons.push('app DR differs from the previous release');
  if (helperCmp === 'changed') reasons.push('helper DR differs from the previous release');
  if (reasons.length) return { ...base, verdict: 'changed', note: REAPPROVAL_NOTE, reasons };
  return { ...base, verdict: 'same', note: null, reasons: [] };
}

/** The record a release writes (and the next release reads). Raw codesign text only — no key or certificate material. */
export interface MacHandDrRecord {
  readonly schema: 1;
  readonly version: string;
  readonly app: string;
  readonly helper: string;
  readonly verdict: MacHandDrVerdict;
}

export function parseDrRecord(text: string): { app?: string; helper?: string } | null {
  try {
    const value = JSON.parse(text) as Partial<MacHandDrRecord>;
    if (value.schema !== 1 || typeof value.app !== 'string' || typeof value.helper !== 'string') return null;
    return { app: value.app, helper: value.helper };
  } catch { return null; }
}
