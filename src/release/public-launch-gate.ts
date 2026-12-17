import { type InstallationTarget, validateRealRunReceipt } from '../self-implement/zero-base-codex-real-test.js';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coerce, gte } from 'semver';
import { debug } from '../debug/log.js';

export const PUBLIC_LAUNCH_PREREQUISITE_IDS = [
  'ZERO-BASE-CODEX-REAL-TEST',
  'DESKTOP-WIN-BUILD',
  'DESKTOP-MAC-RELEASE',
  'GENERAL-SIGNUP',
  'ENTERPRISE-SIGNUP',
  'MEMBER-JOIN-ENTERPRISE-WORKSPACE',
  'MK-LAUNCH-KIT',
] as const;

export type PrerequisiteId = (typeof PUBLIC_LAUNCH_PREREQUISITE_IDS)[number];

export const REQUIRED_ZERO_BASE_STEPS = [
  'install',
  'codex-login',
  'first-task',
  'elan-operation',
] as const;

export type ZeroBaseStep = (typeof REQUIRED_ZERO_BASE_STEPS)[number];

export const REQUIRED_MK_INFOGRAPHIC_PATH = 'seat-state/OP/evidence/20261202/elan-infographic-v1.png';

const elanDelayRange = { minDays: 3, maxDays: 5 } as const;
const englishNextDayOffset = 1;

export interface ReceiptBase {
  readonly id: PrerequisiteId;
  readonly releaseId: string;
  readonly status: 'green' | 'yellow' | 'red';
  readonly receiptId: string;
  readonly verifiedAt: string;
}

export interface ZeroBaseMachineRun {
  readonly os: 'mac' | 'windows';
  readonly cleanMachine: boolean;
  readonly freshAccount: boolean;
  readonly steps: readonly ZeroBaseStep[];
  readonly blockers: number;
  readonly recordingRef: string;
}

export interface ZeroBaseCodexRealTestReceipt extends ReceiptBase {
  readonly id: 'ZERO-BASE-CODEX-REAL-TEST';
  readonly machines: readonly ZeroBaseMachineRun[];
  readonly realRunEvidence?: unknown;
}

export interface DesktopReleaseArtifact {
  readonly platform: 'windows' | 'mac';
  readonly version: string;
  readonly sha: string;
  readonly artifactUrl: string;
  readonly urlLive?: boolean;
}

export interface DesktopWinBuildReceipt extends ReceiptBase {
  readonly id: 'DESKTOP-WIN-BUILD';
  readonly artifact: DesktopReleaseArtifact & { readonly platform: 'windows' };
}

export interface DesktopMacReleaseReceipt extends ReceiptBase {
  readonly id: 'DESKTOP-MAC-RELEASE';
  readonly artifact: DesktopReleaseArtifact & { readonly platform: 'mac'; readonly sha256?: string };
  readonly runtime?: CleanMacRuntimeReceipt;
}

export interface CleanMacRuntimeReceipt {
  readonly kind: 'clean-mac-launch';
  readonly platform: 'darwin';
  readonly cleanMachine: boolean;
  readonly head: string;
  readonly artifactSha256: string;
  readonly launchedAt: string;
  readonly launched: boolean;
  readonly windowCount: number;
  readonly recordingRef: string;
  /** Per-check results from the launch's Doctor run, with green statuses normalized to "ok". */
  readonly doctor: {
    readonly exitCode: number;
    readonly checks: readonly { readonly id: string; readonly status: string }[];
  };
}

/** Release cut and artifact metadata supplied independently of the runtime receipt. */
export interface CleanMacReleaseCandidate {
  readonly head: string;
  readonly artifactSha256: string;
  readonly builtAt: string;
  readonly requiredDoctorChecks: readonly string[];
}

export interface GeneralSignupReceipt extends ReceiptBase {
  readonly id: 'GENERAL-SIGNUP';
  readonly open: boolean;
  readonly emailSupported: boolean;
  readonly termsSupported: boolean;
}

export interface EnterpriseSignupReceipt extends ReceiptBase {
  readonly id: 'ENTERPRISE-SIGNUP';
  readonly entOrgLedgerIntegrated: boolean;
  readonly signupCodeEqualsEnterpriseCode: boolean;
  readonly adminSupported: boolean;
}

export interface MemberJoinEnterpriseWorkspaceReceipt extends ReceiptBase {
  readonly id: 'MEMBER-JOIN-ENTERPRISE-WORKSPACE';
  readonly generalMemberCanJoin: boolean;
}

export interface LinkedInScheduleSlot {
  readonly brand: 'elanus' | 'elan';
  readonly lang: 'ko' | 'en';
  readonly dayOffset: number;
}

export interface MkLaunchKitReceipt extends ReceiptBase {
  readonly id: 'MK-LAUNCH-KIT';
  readonly infographicPath: string;
  readonly linkedInSchedule: readonly LinkedInScheduleSlot[];
}

export type PublicLaunchReceipt =
  | ZeroBaseCodexRealTestReceipt
  | DesktopWinBuildReceipt
  | DesktopMacReleaseReceipt
  | GeneralSignupReceipt
  | EnterpriseSignupReceipt
  | MemberJoinEnterpriseWorkspaceReceipt
  | MkLaunchKitReceipt;

export interface PublicPostRecord {
  readonly id: string;
  readonly channel: 'linkedin' | string;
  readonly brand: 'elanus' | 'elan';
  readonly lang: 'ko' | 'en';
  readonly publishedAt: string;
  readonly releaseId: string;
}

export interface PublicLaunchGateInput {
  readonly releaseId: string;
  readonly receipts: readonly PublicLaunchReceipt[];
  readonly approved?: boolean;
  readonly approvedAt?: string;
  readonly publicPosts?: readonly PublicPostRecord[];
  readonly publicPostCount?: number;
}

export interface PublicLaunchGateDeps {
  readonly cleanMacCandidate?: CleanMacReleaseCandidate;
  readonly now?: () => Date;
  readonly checkArtifactUrlLive?: (url: string, platform: 'windows' | 'mac') => boolean;
  readonly checkInfographicExists?: (relPath: string) => boolean;
}

export interface PrerequisiteCheckResult {
  readonly id: PrerequisiteId;
  readonly ok: boolean;
  readonly status: 'green' | 'blocked';
  readonly releaseId: string | null;
  readonly receiptId: string | null;
  readonly problems: readonly string[];
}

export interface DesktopCoherenceResult {
  readonly ok: boolean;
  readonly winVersion: string | null;
  readonly macVersion: string | null;
  readonly winSha: string | null;
  readonly macSha: string | null;
  readonly winUrl: string | null;
  readonly macUrl: string | null;
  readonly problems: readonly string[];
}

export interface PublicLaunchGateVerdict {
  readonly releaseId: string;
  readonly status: 'green' | 'blocked';
  readonly approved: boolean;
  readonly prerequisitesGreen: boolean;
  readonly canApprove: boolean;
  readonly canPublishPublicPosts: boolean;
  readonly preApprovalPublicPostCount: number;
  readonly preApprovalViolation: boolean;
  readonly desktopCoherence: DesktopCoherenceResult;
  readonly prerequisites: Record<PrerequisiteId, PrerequisiteCheckResult>;
  readonly blockers: readonly string[];
}

function isValidIsoTimestamp(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0 && Number.isFinite(Date.parse(value));
}

function isValidHttpUrl(value: string | undefined): boolean {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

function validateReceiptCommon(receipt: PublicLaunchReceipt, targetReleaseId: string): string[] {
  const problems: string[] = [];
  if (receipt.releaseId.trim() !== targetReleaseId) {
    problems.push(
      `cross-release receipt for ${receipt.id}: expected ${targetReleaseId}, got ${receipt.releaseId || '<empty>'}`,
    );
  }
  if (typeof receipt.receiptId !== 'string' || !receipt.receiptId.trim()) {
    problems.push(`${receipt.id} receipt is missing receiptId`);
  }
  if (!isValidIsoTimestamp(receipt.verifiedAt)) {
    problems.push(`${receipt.id} receipt has invalid verifiedAt timestamp`);
  }
  if (receipt.status !== 'green') {
    problems.push(`${receipt.id} status is ${receipt.status} (must be green)`);
  }
  return problems;
}

function validateZeroBaseReceipt(receipt: ZeroBaseCodexRealTestReceipt, target: InstallationTarget): string[] {
  const problems: string[] = validateRealRunReceipt(receipt.realRunEvidence, target).map(problem => `ZERO-BASE-CODEX-REAL-TEST ${problem}`);
  if (!Array.isArray(receipt.machines) || receipt.machines.length === 0) {
    problems.push('ZERO-BASE-CODEX-REAL-TEST has no machine test runs');
    return problems;
  }

  for (const os of ['mac', 'windows'] as const) {
    const runs = receipt.machines.filter((m) => m.os === os);
    if (runs.length === 0) {
      problems.push(`ZERO-BASE-CODEX-REAL-TEST is missing clean ${os} machine run`);
      continue;
    }
    for (const run of runs) {
      if (!run.cleanMachine) {
        problems.push(`ZERO-BASE-CODEX-REAL-TEST ${os} run did not use a clean machine`);
      }
      if (!run.freshAccount) {
        problems.push(`ZERO-BASE-CODEX-REAL-TEST ${os} run did not use a fresh account`);
      }
      if (!Number.isInteger(run.blockers) || run.blockers !== 0) {
        problems.push(`ZERO-BASE-CODEX-REAL-TEST ${os} run recorded ${run.blockers} blocker(s)`);
      }
      if (!run.recordingRef.trim()) {
        problems.push(`ZERO-BASE-CODEX-REAL-TEST ${os} run is missing recording reference`);
      }
      const stepSet = new Set(run.steps);
      for (const requiredStep of REQUIRED_ZERO_BASE_STEPS) {
        if (!stepSet.has(requiredStep)) {
          problems.push(`ZERO-BASE-CODEX-REAL-TEST ${os} run is missing step: ${requiredStep}`);
        }
      }
    }
  }
  return problems;
}

function validateDesktopArtifact(
  id: 'DESKTOP-WIN-BUILD' | 'DESKTOP-MAC-RELEASE',
  expectedPlatform: 'windows' | 'mac',
  artifact: DesktopReleaseArtifact | undefined,
  releaseId: string,
  deps: PublicLaunchGateDeps,
): string[] {
  const problems: string[] = [];
  if (!artifact) {
    problems.push(`${id} is missing artifact metadata`);
    return problems;
  }
  if (artifact.platform !== expectedPlatform) {
    problems.push(`${id} artifact platform is ${artifact.platform} (expected ${expectedPlatform})`);
  }
  if (typeof artifact.version !== 'string' || artifact.version.trim() !== releaseId) {
    problems.push(`${id} version ${artifact.version || '<empty>'} does not match release ${releaseId}`);
  }
  if (typeof artifact.sha !== 'string' || !artifact.sha.trim()) {
    problems.push(`${id} artifact is missing SHA`);
  }
  if (!isValidHttpUrl(artifact.artifactUrl)) {
    problems.push(`${id} artifact URL is missing or invalid`);
  } else {
    if (artifact.urlLive === false) {
      problems.push(`${id} artifact URL is not live: ${artifact.artifactUrl}`);
    }
    if (deps.checkArtifactUrlLive && !deps.checkArtifactUrlLive(artifact.artifactUrl, expectedPlatform)) {
      problems.push(`${id} live artifact probe failed for ${artifact.artifactUrl}`);
    }
  }
  return problems;
}

function validateCleanMacRuntime(
  receipt: DesktopMacReleaseReceipt,
  candidate: CleanMacReleaseCandidate | undefined,
  cutoff: number,
): string[] {
  const id = 'DESKTOP-SELF-DOCTOR-ON-LAUNCH-7';
  const runtime = receipt.runtime;
  if (runtime?.kind !== 'clean-mac-launch') return [`${id}: clean-Mac runtime receipt required`];
  if (!candidate || typeof candidate.head !== 'string' || !/^[a-f0-9]{40}$/.test(candidate.head) ||
      typeof candidate.artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(candidate.artifactSha256)) {
    return [`${id}: release candidate HEAD and artifact SHA-256 required`];
  }

  const problems: string[] = [];
  if (runtime.head !== candidate.head || receipt.artifact?.sha !== candidate.head) {
    problems.push(`${id}: runtime and Mac artifact must match release HEAD`);
  }
  if (runtime.artifactSha256 !== candidate.artifactSha256 ||
      receipt.artifact?.sha256 !== candidate.artifactSha256) {
    problems.push(`${id}: runtime and Mac artifact must match the candidate SHA-256`);
  }

  const builtAt = isValidIsoTimestamp(candidate.builtAt) ? Date.parse(candidate.builtAt) : NaN;
  const launchedAt = isValidIsoTimestamp(runtime.launchedAt) ? Date.parse(runtime.launchedAt) : NaN;
  const verifiedAt = isValidIsoTimestamp(receipt.verifiedAt) ? Date.parse(receipt.verifiedAt) : NaN;
  if (!(builtAt <= launchedAt && launchedAt <= verifiedAt && verifiedAt <= cutoff)) {
    problems.push(`${id}: runtime evidence must fall between artifact build and approval`);
  }
  if (runtime.platform !== 'darwin' || runtime.cleanMachine !== true || runtime.launched !== true ||
      typeof runtime.recordingRef !== 'string' || !runtime.recordingRef.trim()) {
    problems.push(`${id}: successful launch on a clean Mac and a recording reference required`);
  }
  if (runtime.windowCount !== 1) problems.push(`${id}: launch must open exactly one window`);

  const checks = runtime.doctor?.checks;
  const required = candidate.requiredDoctorChecks;
  if (runtime.doctor?.exitCode !== 0 || !Array.isArray(checks) ||
      !Array.isArray(required) || required.length === 0 ||
      !required.every(check => typeof check === 'string' && check.trim() &&
        checks.some(result => result?.id === check)) ||
      !checks.every(result => typeof result?.id === 'string' && result.id.trim() && result.status === 'ok') ||
      new Set(checks.map(result => result.id)).size !== checks.length) {
    problems.push(`${id}: complete, all-green Doctor results required`);
  }
  return problems;
}

export function validateLinkedInSchedule(schedule: readonly LinkedInScheduleSlot[]): string[] {
  const problems: string[] = [];
  if (!Array.isArray(schedule) || schedule.length === 0) {
    problems.push('MK-LAUNCH-KIT LinkedIn schedule is missing');
    return problems;
  }

  const slotMap = new Map<string, LinkedInScheduleSlot>();
  for (const slot of schedule) {
    if (slot.brand !== 'elanus' && slot.brand !== 'elan') {
      problems.push(`MK-LAUNCH-KIT contains unknown brand: ${String(slot.brand)}`);
      continue;
    }
    if (slot.lang !== 'ko' && slot.lang !== 'en') {
      problems.push(`MK-LAUNCH-KIT contains unsupported language: ${String(slot.lang)}`);
      continue;
    }
    if (!Number.isInteger(slot.dayOffset) || slot.dayOffset < 0) {
      problems.push(`MK-LAUNCH-KIT ${slot.brand}/${slot.lang} dayOffset must be a non-negative integer`);
      continue;
    }
    const key = `${slot.brand}:${slot.lang}`;
    if (slotMap.has(key)) {
      problems.push(`MK-LAUNCH-KIT has duplicate LinkedIn slot for ${key}`);
      continue;
    }
    slotMap.set(key, slot);
  }

  const requiredKeys: readonly [`elanus` | `elan`, `ko` | `en`][] = [
    ['elanus', 'ko'],
    ['elanus', 'en'],
    ['elan', 'ko'],
    ['elan', 'en'],
  ];
  for (const [brand, lang] of requiredKeys) {
    if (!slotMap.has(`${brand}:${lang}`)) {
      problems.push(`MK-LAUNCH-KIT is missing LinkedIn slot ${brand}/${lang}`);
    }
  }
  if (problems.length > 0) return problems;

  const elanusKo = slotMap.get('elanus:ko')!;
  const elanusEn = slotMap.get('elanus:en')!;
  const elanKo = slotMap.get('elan:ko')!;
  const elanEn = slotMap.get('elan:en')!;

  if (elanusEn.dayOffset - elanusKo.dayOffset !== englishNextDayOffset) {
    problems.push(
      `MK-LAUNCH-KIT Elanus English post must follow Korean the next day (ko=${elanusKo.dayOffset}, en=${elanusEn.dayOffset})`,
    );
  }
  if (elanEn.dayOffset - elanKo.dayOffset !== englishNextDayOffset) {
    problems.push(
      `MK-LAUNCH-KIT Elan English post must follow Korean the next day (ko=${elanKo.dayOffset}, en=${elanEn.dayOffset})`,
    );
  }
  const elanLag = elanKo.dayOffset - elanusKo.dayOffset;
  if (elanLag < elanDelayRange.minDays || elanLag > elanDelayRange.maxDays) {
    problems.push(
      `MK-LAUNCH-KIT Elan launch must follow Elanus by 3-5 days (got ${elanLag} day(s))`,
    );
  }
  return problems;
}

function validateMkLaunchKitReceipt(receipt: MkLaunchKitReceipt, deps: PublicLaunchGateDeps): string[] {
  const problems: string[] = [];
  if (receipt.infographicPath.trim() !== REQUIRED_MK_INFOGRAPHIC_PATH) {
    problems.push(
      `MK-LAUNCH-KIT infographic must be ${REQUIRED_MK_INFOGRAPHIC_PATH} (got ${receipt.infographicPath || '<empty>'})`,
    );
  } else if (deps.checkInfographicExists && !deps.checkInfographicExists(receipt.infographicPath)) {
    problems.push(`MK-LAUNCH-KIT infographic artifact missing on disk: ${receipt.infographicPath}`);
  }
  problems.push(...validateLinkedInSchedule(receipt.linkedInSchedule));
  return problems;
}

function pickReceiptForPrerequisite(
  id: PrerequisiteId,
  receipts: readonly PublicLaunchReceipt[],
  releaseId: string,
): { receipt: PublicLaunchReceipt | null; selectionProblems: string[] } {
  const forId = receipts.filter((r) => r?.id === id);
  if (forId.length === 0) {
    return { receipt: null, selectionProblems: [`missing verification receipt for ${id}`] };
  }
  const sameRelease = forId.filter((r) => typeof r.releaseId === 'string' && r.releaseId.trim() === releaseId);
  if (sameRelease.length === 0) {
    const foundReleases = [...new Set(forId.map((r) => r.releaseId || '<empty>'))].join(', ');
    return {
      receipt: forId[0]!,
      selectionProblems: [`cross-release receipt for ${id}: expected ${releaseId}, found ${foundReleases}`],
    };
  }
  if (sameRelease.length > 1) {
    return {
      receipt: sameRelease[0]!,
      selectionProblems: [`duplicate receipts for ${id} on release ${releaseId}`],
    };
  }
  return { receipt: sameRelease[0]!, selectionProblems: [] };
}

function countPreApprovalPosts(input: PublicLaunchGateInput): number {
  const explicitCount = input.publicPostCount ?? 0;
  if (!Number.isInteger(explicitCount) || explicitCount < 0) return Number.MAX_SAFE_INTEGER;
  const posts = input.publicPosts;
  if (!posts) return explicitCount;

  if (input.approved !== true) {
    return Math.max(explicitCount, posts.length);
  }
  if (isValidIsoTimestamp(input.approvedAt)) {
    const approvedMs = Date.parse(input.approvedAt!);
    const earlyCount = posts.filter((p) => {
      const postMs = Date.parse(p.publishedAt);
      return !Number.isFinite(postMs) || postMs < approvedMs || p.releaseId.trim() !== input.releaseId.trim();
    }).length;
    return Math.max(explicitCount, earlyCount);
  }
  const mismatchedReleasePosts = posts.filter((p) => p.releaseId.trim() !== input.releaseId.trim()).length;
  return Math.max(explicitCount, mismatchedReleasePosts);
}

export function evaluatePublicLaunchGate(
  input: PublicLaunchGateInput,
  deps: PublicLaunchGateDeps = {},
): PublicLaunchGateVerdict {
  const releaseId = input.releaseId.trim();
  const releaseVersion = coerce(releaseId);
  const requiresCleanMac = releaseVersion !== null && gte(releaseVersion, '0.4.7');
  const approved = input.approved === true;
  const blockers: string[] = [];

  if (!releaseId) {
    blockers.push('releaseId must be non-empty');
  }

  const prerequisites = {} as Record<PrerequisiteId, PrerequisiteCheckResult>;
  // Select both artifacts before checking evidence, regardless of prerequisite order.
  const selections = new Map(PUBLIC_LAUNCH_PREREQUISITE_IDS.map(id =>
    [id, pickReceiptForPrerequisite(id, input.receipts, releaseId)] as const));
  const win = selections.get('DESKTOP-WIN-BUILD')!;
  const mac = selections.get('DESKTOP-MAC-RELEASE')!;
  const winArtifact = !win.selectionProblems.length && win.receipt?.id === 'DESKTOP-WIN-BUILD' ? win.receipt.artifact : undefined;
  const macArtifact = !mac.selectionProblems.length && mac.receipt?.id === 'DESKTOP-MAC-RELEASE' ? mac.receipt.artifact : undefined;

  for (const id of PUBLIC_LAUNCH_PREREQUISITE_IDS) {
    const { receipt, selectionProblems } = selections.get(id)!;
    const problems: string[] = [...selectionProblems];

    if (receipt && selectionProblems.length === 0) {
      problems.push(...validateReceiptCommon(receipt, releaseId));
      switch (receipt.id) {
        case 'ZERO-BASE-CODEX-REAL-TEST':
          problems.push(...validateZeroBaseReceipt(receipt, { releaseId, mac: macArtifact, windows: winArtifact }));
          break;
        case 'DESKTOP-WIN-BUILD':
          problems.push(...validateDesktopArtifact('DESKTOP-WIN-BUILD', 'windows', receipt.artifact, releaseId, deps));
          break;
        case 'DESKTOP-MAC-RELEASE':
          problems.push(...validateDesktopArtifact('DESKTOP-MAC-RELEASE', 'mac', receipt.artifact, releaseId, deps));
          if (requiresCleanMac) {
            const now = (deps.now?.() ?? new Date()).getTime();
            const cutoff = input.approvedAt === undefined ? now : Math.min(now, Date.parse(input.approvedAt));
            problems.push(...validateCleanMacRuntime(receipt, deps.cleanMacCandidate, cutoff));
          }
          break;
        case 'GENERAL-SIGNUP':
          if (!receipt.open) problems.push('GENERAL-SIGNUP must be open');
          if (!receipt.emailSupported) problems.push('GENERAL-SIGNUP must support email');
          if (!receipt.termsSupported) problems.push('GENERAL-SIGNUP must support terms acceptance');
          break;
        case 'ENTERPRISE-SIGNUP':
          if (!receipt.entOrgLedgerIntegrated) {
            problems.push('ENTERPRISE-SIGNUP must integrate ENT-ORG-LEDGER');
          }
          if (!receipt.signupCodeEqualsEnterpriseCode) {
            problems.push('ENTERPRISE-SIGNUP must use the enterprise code as the signup code');
          }
          if (!receipt.adminSupported) {
            problems.push('ENTERPRISE-SIGNUP must support ADMIN');
          }
          break;
        case 'MEMBER-JOIN-ENTERPRISE-WORKSPACE':
          if (!receipt.generalMemberCanJoin) {
            problems.push('MEMBER-JOIN-ENTERPRISE-WORKSPACE must allow general members to join');
          }
          break;
        case 'MK-LAUNCH-KIT':
          problems.push(...validateMkLaunchKitReceipt(receipt, deps));
          break;
      }
    }

    const ok = Boolean(releaseId) && problems.length === 0;
    if (!ok) blockers.push(...problems);
    prerequisites[id] = {
      id,
      ok,
      status: ok ? 'green' : 'blocked',
      releaseId: receipt?.releaseId ?? null,
      receiptId: receipt?.receiptId ?? null,
      problems,
    };
  }

  const coherenceProblems: string[] = [];
  if (!winArtifact || !macArtifact) {
    coherenceProblems.push('Windows and macOS desktop releases must both be present to launch together');
  } else {
    if (winArtifact.version?.trim?.() !== macArtifact.version?.trim?.()) {
      coherenceProblems.push(
        `desktop version mismatch: windows=${winArtifact.version} vs mac=${macArtifact.version}`,
      );
    }
    const winSha = winArtifact.sha?.trim?.();
    const macSha = macArtifact.sha?.trim?.();
    if (!winSha || !macSha || winSha !== macSha) {
      coherenceProblems.push(
        `desktop SHA mismatch: windows=${winArtifact.sha || '<empty>'} vs mac=${macArtifact.sha || '<empty>'}`,
      );
    }
  }
  for (const p of coherenceProblems) {
    if (!blockers.includes(p)) blockers.push(p);
  }

  const desktopCoherence: DesktopCoherenceResult = {
    ok:
      coherenceProblems.length === 0 &&
      prerequisites['DESKTOP-WIN-BUILD'].ok &&
      prerequisites['DESKTOP-MAC-RELEASE'].ok,
    winVersion: winArtifact?.version ?? null,
    macVersion: macArtifact?.version ?? null,
    winSha: winArtifact?.sha ?? null,
    macSha: macArtifact?.sha ?? null,
    winUrl: winArtifact?.artifactUrl ?? null,
    macUrl: macArtifact?.artifactUrl ?? null,
    problems: coherenceProblems,
  };

  const prerequisitesGreen =
    Boolean(releaseId) &&
    PUBLIC_LAUNCH_PREREQUISITE_IDS.every((id) => prerequisites[id].ok) &&
    desktopCoherence.ok;

  const preApprovalPublicPostCount = countPreApprovalPosts(input);
  const preApprovalViolation = preApprovalPublicPostCount > 0;
  if (preApprovalViolation) {
    blockers.push(
      `pre-approval invariant violated: ${preApprovalPublicPostCount} public post(s) detected before launch approval`,
    );
  }

  if (approved && !isValidIsoTimestamp(input.approvedAt) && input.approvedAt !== undefined) {
    blockers.push('approvedAt must be a valid ISO timestamp');
  }

  const canApprove = prerequisitesGreen && !preApprovalViolation;
  if (!approved && canApprove) {
    blockers.push('public launch is awaiting explicit approval');
  }

  const status: 'green' | 'blocked' =
    approved && prerequisitesGreen && !preApprovalViolation && blockers.length === 0
      ? 'green'
      : 'blocked';
  const canPublishPublicPosts = status === 'green';

  debug.log('release.public-launch-gate', 'evaluated', {
    releaseId,
    status,
    approved,
    prerequisitesGreen,
    preApprovalPublicPostCount,
    blockerCount: blockers.length,
  });

  return {
    releaseId,
    status,
    approved,
    prerequisitesGreen,
    canApprove,
    canPublishPublicPosts,
    preApprovalPublicPostCount,
    preApprovalViolation,
    desktopCoherence,
    prerequisites,
    blockers,
  };
}

export function approvePublicLaunchGate(
  input: PublicLaunchGateInput,
  approvedAt: string,
  deps: PublicLaunchGateDeps = {},
): { ok: true; state: PublicLaunchGateInput; verdict: PublicLaunchGateVerdict } | { ok: false; reason: string; verdict: PublicLaunchGateVerdict } {
  const preVerdict = evaluatePublicLaunchGate({ ...input, approved: false, approvedAt }, deps);
  if (!isValidIsoTimestamp(approvedAt)) {
    const verdict = { ...preVerdict, blockers: [...preVerdict.blockers, 'approvedAt must be a valid ISO timestamp'] };
    debug.log('release.public-launch-gate', 'approve-rejected', { releaseId: input.releaseId, reason: 'invalid-approvedAt' });
    return { ok: false, reason: 'invalid approval timestamp', verdict };
  }
  if (!preVerdict.canApprove) {
    debug.log('release.public-launch-gate', 'approve-rejected', {
      releaseId: input.releaseId,
      blockers: preVerdict.blockers.length,
      preApprovalViolation: preVerdict.preApprovalViolation,
    });
    return {
      ok: false,
      reason: preVerdict.blockers[0] ?? 'prerequisites are not green',
      verdict: preVerdict,
    };
  }
  const nextState: PublicLaunchGateInput = {
    ...input,
    approved: true,
    approvedAt,
  };
  const nextVerdict = evaluatePublicLaunchGate(nextState, deps);
  if (nextVerdict.status !== 'green') {
    return {
      ok: false,
      reason: nextVerdict.blockers[0] ?? 'gate did not transition to green',
      verdict: nextVerdict,
    };
  }
  debug.log('release.public-launch-gate', 'approved', { releaseId: input.releaseId, approvedAt });
  return { ok: true, state: nextState, verdict: nextVerdict };
}

export function publishPublicPost(
  input: PublicLaunchGateInput,
  post: PublicPostRecord,
  deps: PublicLaunchGateDeps = {},
): { ok: true; state: PublicLaunchGateInput; verdict: PublicLaunchGateVerdict } | { ok: false; reason: string; verdict: PublicLaunchGateVerdict } {
  const current = evaluatePublicLaunchGate(input, deps);
  if (!current.canPublishPublicPosts) {
    debug.log('release.public-launch-gate', 'post-blocked', {
      releaseId: input.releaseId,
      postId: post.id,
      reason: 'launch-gate-blocked',
    });
    return {
      ok: false,
      reason: current.blockers[0] ?? 'public launch gate is blocked',
      verdict: current,
    };
  }
  if (post.releaseId.trim() !== current.releaseId) {
    return {
      ok: false,
      reason: `post releaseId ${post.releaseId} does not match approved release ${current.releaseId}`,
      verdict: current,
    };
  }
  if (!isValidIsoTimestamp(post.publishedAt)) {
    return {
      ok: false,
      reason: 'post publishedAt must be a valid ISO timestamp',
      verdict: current,
    };
  }
  if (isValidIsoTimestamp(input.approvedAt) && Date.parse(post.publishedAt) < Date.parse(input.approvedAt!)) {
    return {
      ok: false,
      reason: 'post publishedAt cannot precede gate approval timestamp',
      verdict: current,
    };
  }

  const nextPosts = [...(input.publicPosts ?? []), post];
  const nextState: PublicLaunchGateInput = {
    ...input,
    publicPosts: nextPosts,
  };
  const nextVerdict = evaluatePublicLaunchGate(nextState, deps);
  debug.log('release.public-launch-gate', 'post-published', {
    releaseId: input.releaseId,
    postId: post.id,
    brand: post.brand,
    lang: post.lang,
  });
  return { ok: true, state: nextState, verdict: nextVerdict };
}

export function loadPublicLaunchGateInputFromDir(dir: string, releaseId: string): PublicLaunchGateInput {
  const receipts: PublicLaunchReceipt[] = [];
  const receiptsJson = join(dir, 'receipts.json');
  const receiptsDir = join(dir, 'receipts');
  if (existsSync(receiptsJson)) {
    const parsed = JSON.parse(readFileSync(receiptsJson, 'utf8')) as unknown;
    if (Array.isArray(parsed)) receipts.push(...(parsed as PublicLaunchReceipt[]));
  }
  if (existsSync(receiptsDir)) {
    for (const file of readdirSync(receiptsDir).filter((name) => name.endsWith('.json')).sort()) {
      const parsed = JSON.parse(readFileSync(join(receiptsDir, file), 'utf8')) as unknown;
      if (Array.isArray(parsed)) receipts.push(...(parsed as PublicLaunchReceipt[]));
      else if (parsed && typeof parsed === 'object') receipts.push(parsed as PublicLaunchReceipt);
    }
  }

  let approved = false;
  let approvedAt: string | undefined;
  const approvalFile = join(dir, 'approval.json');
  if (existsSync(approvalFile)) {
    const parsed = JSON.parse(readFileSync(approvalFile, 'utf8')) as { approved?: unknown; approvedAt?: unknown };
    approved = parsed.approved === true;
    if (typeof parsed.approvedAt === 'string') approvedAt = parsed.approvedAt;
  }

  let publicPosts: PublicPostRecord[] = [];
  const postsFile = join(dir, 'public-posts.json');
  if (existsSync(postsFile)) {
    const parsed = JSON.parse(readFileSync(postsFile, 'utf8')) as unknown;
    if (Array.isArray(parsed)) publicPosts = parsed as PublicPostRecord[];
  }

  return {
    releaseId,
    receipts,
    approved,
    ...(approvedAt !== undefined ? { approvedAt } : {}),
    publicPosts,
  };
}

export function evaluatePublicLaunchGateDir(
  dir: string,
  releaseId: string,
  deps: PublicLaunchGateDeps = {},
): PublicLaunchGateVerdict {
  const input = loadPublicLaunchGateInputFromDir(dir, releaseId);
  return evaluatePublicLaunchGate(input, {
    checkInfographicExists: (relPath) => existsSync(join(dir, relPath)),
    ...deps,
  });
}
