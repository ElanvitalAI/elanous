// APP-TEMPLATE-FORK-UPDATE (0.4.19 · 내부 문서 `app-dev-observe-heal` §4 ③④):
// Fork a verified shared template into a user's own app (with provenance tracking,
// zero source secrets/data carried over, and immediate initial simulation) and propose
// upstream template updates as an explicit "try-change" (바꿔 보기) 3-way smart merge
// with conflict choice, simulation gate, and explicit apply/discard (never auto-applied).

import { createHash } from 'node:crypto';
import { redactSecretText } from '../../debug/secret-redaction.js';

export interface TemplateSimulationReceipt {
  readonly passed: boolean;
  readonly receiptDigest: string;
  readonly simEngineVersion: string;
  readonly summary: string;
}

export interface SharedTemplateSnapshot {
  readonly templateId: string;
  readonly version: string;
  readonly sourceAuthor: string;
  readonly files: Readonly<Record<string, string>>;
  readonly simulationReceipt: TemplateSimulationReceipt;
}

export interface TemplateForkOrigin {
  readonly templateId: string;
  readonly originVersion: string;
  readonly sourceAuthor: string;
  readonly forkedAt: string;
  readonly baseFilesDigest: string;
  readonly baseFiles: Readonly<Record<string, string>>;
}

export interface ForkedAppRevisionEntry {
  readonly revision: number;
  readonly kind: 'fork' | 'template-update';
  readonly fromVersion: string | null;
  readonly toVersion: string;
  readonly actor: string;
  readonly at: string;
  readonly simulationReceiptDigest: string;
}

export interface ForkedAppRecord {
  readonly appSlug: string;
  readonly ownerId: string;
  readonly revision: number;
  readonly files: Readonly<Record<string, string>>;
  readonly origin: TemplateForkOrigin;
  readonly initialSimulationReceipt: TemplateSimulationReceipt;
  readonly history: readonly ForkedAppRevisionEntry[];
}

export interface TemplateSecretViolation {
  readonly path: string;
  readonly reason: 'secret-content' | 'canary-hit';
}

export type TemplateSimulationRunner = (files: Readonly<Record<string, string>>) => TemplateSimulationReceipt;

export interface ForkTemplateResult {
  readonly ok: boolean;
  readonly reason?: 'source-receipt-not-passed' | 'secret-leak-blocked' | 'initial-simulation-failed';
  readonly app?: ForkedAppRecord;
  readonly strippedSourceDataPaths: readonly string[];
  readonly secretViolations: readonly TemplateSecretViolation[];
  readonly initialSimulationReceipt?: TemplateSimulationReceipt;
}

export interface TemplateUpdateConflict {
  readonly path: string;
  readonly base: string | null;
  readonly local: string | null;
  readonly upstream: string | null;
}

export type ConflictResolutionChoice = 'keep_local' | 'take_upstream';

export type TemplateUpdateProposalStatus =
  | 'up_to_date'
  | 'secret_blocked'
  | 'needs_conflict_choice'
  | 'simulation_failed'
  | 'ready_for_review'
  | 'applied'
  | 'discarded';

export interface TemplateUpdateProposal {
  readonly proposalId: string;
  readonly appSlug: string;
  readonly templateId: string;
  readonly fromVersion: string;
  readonly targetVersion: string;
  readonly autoApplied: false;
  readonly status: TemplateUpdateProposalStatus;
  readonly canApply: boolean;
  readonly expectedLocalDigest: string;
  readonly candidateFiles: Readonly<Record<string, string>>;
  readonly upstreamFiles: Readonly<Record<string, string>>;
  readonly autoMergedPaths: readonly string[];
  readonly preservedLocalPaths: readonly string[];
  readonly conflicts: readonly TemplateUpdateConflict[];
  readonly secretViolations: readonly TemplateSecretViolation[];
  readonly simulationReceipt: TemplateSimulationReceipt | null;
  readonly createdAt: string;
}

export interface ApplyTemplateUpdateResult {
  readonly ok: boolean;
  readonly reason?:
    | 'not-ready-for-review'
    | 'unresolved-conflicts'
    | 'simulation-not-passed'
    | 'missing-approval'
    | 'local-drift-detected'
    | 'secret-leak-blocked';
  readonly app: ForkedAppRecord;
  readonly proposal: TemplateUpdateProposal;
}

export interface TemplateFreshnessReport {
  readonly templateId: string;
  readonly version: string;
  readonly status: 'fresh' | 'needs_recheck';
  readonly badgeLabel: '확인됨' | '다시 확인 필요';
  readonly notifyAuthor: string | null;
  readonly reason: string;
}

const SOURCE_DATA_OR_ENV_PATH_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]+)?|secrets?(?:\/|$)|credentials?(?:\/|$)|data\/|db\/|[^/]+\.(?:sqlite|sqlite3|db|pem|key)$)/i;

const CANARY_TOKEN_RE = /\bELN-CANARY-[A-Z0-9_-]{6,}\b/g;

export function isSecretOrSourceDataPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return SOURCE_DATA_OR_ENV_PATH_RE.test(normalized);
}

export function scanFilesForSecrets(files: Readonly<Record<string, string>>): TemplateSecretViolation[] {
  const violations: TemplateSecretViolation[] = [];
  for (const filePath of Object.keys(files).sort()) {
    const content = files[filePath] ?? '';
    CANARY_TOKEN_RE.lastIndex = 0;
    if (CANARY_TOKEN_RE.test(content)) {
      violations.push({ path: filePath, reason: 'canary-hit' });
      continue;
    }
    if (redactSecretText(content) !== content) {
      violations.push({ path: filePath, reason: 'secret-content' });
    }
  }
  return violations;
}

export function computeFilesDigest(files: Readonly<Record<string, string>>): string {
  const hash = createHash('sha256');
  for (const key of Object.keys(files).sort()) {
    hash.update(key);
    hash.update('\0');
    hash.update(files[key] ?? '');
    hash.update('\0');
  }
  return hash.digest('hex');
}

function stripSourceDataFiles(files: Readonly<Record<string, string>>): {
  sanitized: Record<string, string>;
  stripped: string[];
} {
  const sanitized: Record<string, string> = {};
  const stripped: string[] = [];
  for (const key of Object.keys(files).sort()) {
    if (isSecretOrSourceDataPath(key)) {
      stripped.push(key);
      continue;
    }
    sanitized[key] = files[key] ?? '';
  }
  return { sanitized, stripped };
}

export function forkTemplateToApp(opts: {
  readonly template: SharedTemplateSnapshot;
  readonly appSlug: string;
  readonly ownerId: string;
  readonly runSimulation: TemplateSimulationRunner;
  readonly now?: string;
}): ForkTemplateResult {
  if (!opts.template.simulationReceipt.passed) {
    return {
      ok: false,
      reason: 'source-receipt-not-passed',
      strippedSourceDataPaths: [],
      secretViolations: [],
    };
  }

  const { sanitized, stripped } = stripSourceDataFiles(opts.template.files);
  const secretViolations = scanFilesForSecrets(sanitized);
  if (secretViolations.length > 0) {
    return {
      ok: false,
      reason: 'secret-leak-blocked',
      strippedSourceDataPaths: stripped,
      secretViolations,
    };
  }

  // Run initial simulation immediately on fork (내부 문서 `app-dev-observe-heal` §4 ③)
  const initialSimulationReceipt = opts.runSimulation(sanitized);
  if (!initialSimulationReceipt.passed) {
    return {
      ok: false,
      reason: 'initial-simulation-failed',
      strippedSourceDataPaths: stripped,
      secretViolations: [],
      initialSimulationReceipt,
    };
  }

  const now = opts.now ?? new Date().toISOString();
  const baseFilesDigest = computeFilesDigest(sanitized);
  const app: ForkedAppRecord = {
    appSlug: opts.appSlug,
    ownerId: opts.ownerId,
    revision: 1,
    files: { ...sanitized },
    origin: {
      templateId: opts.template.templateId,
      originVersion: opts.template.version,
      sourceAuthor: opts.template.sourceAuthor,
      forkedAt: now,
      baseFilesDigest,
      baseFiles: { ...sanitized },
    },
    initialSimulationReceipt,
    history: [
      {
        revision: 1,
        kind: 'fork',
        fromVersion: null,
        toVersion: opts.template.version,
        actor: opts.ownerId,
        at: now,
        simulationReceiptDigest: initialSimulationReceipt.receiptDigest,
      },
    ],
  };

  return {
    ok: true,
    app,
    strippedSourceDataPaths: stripped,
    secretViolations: [],
    initialSimulationReceipt,
  };
}

export function proposeTemplateUpdate(opts: {
  readonly app: ForkedAppRecord;
  readonly upstream: SharedTemplateSnapshot;
  readonly runSimulation: TemplateSimulationRunner;
  readonly now?: string;
}): TemplateUpdateProposal {
  const now = opts.now ?? new Date().toISOString();
  const expectedLocalDigest = computeFilesDigest(opts.app.files);
  const proposalId = createHash('sha256')
    .update(`${opts.app.appSlug}:${opts.app.origin.originVersion}:${opts.upstream.version}:${expectedLocalDigest}`)
    .digest('hex')
    .slice(0, 16);

  if (opts.upstream.templateId !== opts.app.origin.templateId || opts.upstream.version === opts.app.origin.originVersion) {
    return {
      proposalId,
      appSlug: opts.app.appSlug,
      templateId: opts.app.origin.templateId,
      fromVersion: opts.app.origin.originVersion,
      targetVersion: opts.upstream.version,
      autoApplied: false,
      status: 'up_to_date',
      canApply: false,
      expectedLocalDigest,
      candidateFiles: { ...opts.app.files },
      upstreamFiles: { ...opts.app.origin.baseFiles },
      autoMergedPaths: [],
      preservedLocalPaths: [],
      conflicts: [],
      secretViolations: [],
      simulationReceipt: null,
      createdAt: now,
    };
  }

  const { sanitized: cleanUpstream } = stripSourceDataFiles(opts.upstream.files);
  const upstreamViolations = scanFilesForSecrets(cleanUpstream);
  if (upstreamViolations.length > 0) {
    return {
      proposalId,
      appSlug: opts.app.appSlug,
      templateId: opts.app.origin.templateId,
      fromVersion: opts.app.origin.originVersion,
      targetVersion: opts.upstream.version,
      autoApplied: false,
      status: 'secret_blocked',
      canApply: false,
      expectedLocalDigest,
      candidateFiles: { ...opts.app.files },
      upstreamFiles: cleanUpstream,
      autoMergedPaths: [],
      preservedLocalPaths: [],
      conflicts: [],
      secretViolations: upstreamViolations,
      simulationReceipt: null,
      createdAt: now,
    };
  }

  // Deterministic 3-way merge across base (origin) / local (user app) / upstream (new template version)
  const allPaths = Array.from(
    new Set([
      ...Object.keys(opts.app.origin.baseFiles),
      ...Object.keys(opts.app.files),
      ...Object.keys(cleanUpstream),
    ]),
  ).sort();

  const candidateFiles: Record<string, string> = {};
  const autoMergedPaths: string[] = [];
  const preservedLocalPaths: string[] = [];
  const conflicts: TemplateUpdateConflict[] = [];

  for (const filePath of allPaths) {
    const base = Object.prototype.hasOwnProperty.call(opts.app.origin.baseFiles, filePath)
      ? opts.app.origin.baseFiles[filePath]!
      : null;
    const local = Object.prototype.hasOwnProperty.call(opts.app.files, filePath)
      ? opts.app.files[filePath]!
      : null;
    const upstream = Object.prototype.hasOwnProperty.call(cleanUpstream, filePath)
      ? cleanUpstream[filePath]!
      : null;

    if (local === upstream) {
      if (local !== null) candidateFiles[filePath] = local;
      continue;
    }
    if (local === base) {
      // Unmodified locally -> cleanly adopt upstream addition/modification/deletion
      if (upstream !== null) candidateFiles[filePath] = upstream;
      autoMergedPaths.push(filePath);
      continue;
    }
    if (upstream === base) {
      // Unmodified upstream -> preserve user's local customization
      if (local !== null) candidateFiles[filePath] = local;
      preservedLocalPaths.push(filePath);
      continue;
    }
    // Divergent edits on both sides -> require explicit "두 판 중 고르기" choice
    if (local !== null) candidateFiles[filePath] = local;
    conflicts.push({ path: filePath, base, local, upstream });
  }

  if (conflicts.length > 0) {
    return {
      proposalId,
      appSlug: opts.app.appSlug,
      templateId: opts.app.origin.templateId,
      fromVersion: opts.app.origin.originVersion,
      targetVersion: opts.upstream.version,
      autoApplied: false,
      status: 'needs_conflict_choice',
      canApply: false,
      expectedLocalDigest,
      candidateFiles,
      upstreamFiles: cleanUpstream,
      autoMergedPaths,
      preservedLocalPaths,
      conflicts,
      secretViolations: [],
      simulationReceipt: null,
      createdAt: now,
    };
  }

  const mergedViolations = scanFilesForSecrets(candidateFiles);
  if (mergedViolations.length > 0) {
    return {
      proposalId,
      appSlug: opts.app.appSlug,
      templateId: opts.app.origin.templateId,
      fromVersion: opts.app.origin.originVersion,
      targetVersion: opts.upstream.version,
      autoApplied: false,
      status: 'secret_blocked',
      canApply: false,
      expectedLocalDigest,
      candidateFiles,
      upstreamFiles: cleanUpstream,
      autoMergedPaths,
      preservedLocalPaths,
      conflicts: [],
      secretViolations: mergedViolations,
      simulationReceipt: null,
      createdAt: now,
    };
  }

  const simulationReceipt = opts.runSimulation(candidateFiles);
  return {
    proposalId,
    appSlug: opts.app.appSlug,
    templateId: opts.app.origin.templateId,
    fromVersion: opts.app.origin.originVersion,
    targetVersion: opts.upstream.version,
    autoApplied: false,
    status: simulationReceipt.passed ? 'ready_for_review' : 'simulation_failed',
    canApply: simulationReceipt.passed,
    expectedLocalDigest,
    candidateFiles,
    upstreamFiles: cleanUpstream,
    autoMergedPaths,
    preservedLocalPaths,
    conflicts: [],
    secretViolations: [],
    simulationReceipt,
    createdAt: now,
  };
}

export function resolveTemplateUpdateConflicts(opts: {
  readonly proposal: TemplateUpdateProposal;
  readonly choices: Readonly<Record<string, ConflictResolutionChoice>>;
  readonly runSimulation: TemplateSimulationRunner;
}): TemplateUpdateProposal {
  const nextCandidate: Record<string, string> = { ...opts.proposal.candidateFiles };
  const remainingConflicts: TemplateUpdateConflict[] = [];

  for (const conflict of opts.proposal.conflicts) {
    const choice = opts.choices[conflict.path];
    if (!choice) {
      remainingConflicts.push(conflict);
      continue;
    }
    const chosen = choice === 'take_upstream' ? conflict.upstream : conflict.local;
    if (chosen === null) {
      delete nextCandidate[conflict.path];
    } else {
      nextCandidate[conflict.path] = chosen;
    }
  }

  if (remainingConflicts.length > 0) {
    return {
      ...opts.proposal,
      status: 'needs_conflict_choice',
      canApply: false,
      candidateFiles: nextCandidate,
      conflicts: remainingConflicts,
      simulationReceipt: null,
    };
  }

  const secretViolations = scanFilesForSecrets(nextCandidate);
  if (secretViolations.length > 0) {
    return {
      ...opts.proposal,
      status: 'secret_blocked',
      canApply: false,
      candidateFiles: nextCandidate,
      conflicts: [],
      secretViolations,
      simulationReceipt: null,
    };
  }

  const simulationReceipt = opts.runSimulation(nextCandidate);
  return {
    ...opts.proposal,
    status: simulationReceipt.passed ? 'ready_for_review' : 'simulation_failed',
    canApply: simulationReceipt.passed,
    candidateFiles: nextCandidate,
    conflicts: [],
    secretViolations: [],
    simulationReceipt,
  };
}

export function applyTemplateUpdateProposal(opts: {
  readonly app: ForkedAppRecord;
  readonly proposal: TemplateUpdateProposal;
  readonly approvedBy: string;
  readonly now?: string;
}): ApplyTemplateUpdateResult {
  if (!opts.approvedBy.trim()) {
    return { ok: false, reason: 'missing-approval', app: opts.app, proposal: opts.proposal };
  }
  if (opts.proposal.conflicts.length > 0) {
    return { ok: false, reason: 'unresolved-conflicts', app: opts.app, proposal: opts.proposal };
  }
  if (!opts.proposal.simulationReceipt?.passed) {
    return { ok: false, reason: 'simulation-not-passed', app: opts.app, proposal: opts.proposal };
  }
  if (opts.proposal.status !== 'ready_for_review' || !opts.proposal.canApply) {
    return { ok: false, reason: 'not-ready-for-review', app: opts.app, proposal: opts.proposal };
  }
  const currentDigest = computeFilesDigest(opts.app.files);
  if (currentDigest !== opts.proposal.expectedLocalDigest) {
    return { ok: false, reason: 'local-drift-detected', app: opts.app, proposal: opts.proposal };
  }
  if (scanFilesForSecrets(opts.proposal.candidateFiles).length > 0) {
    return { ok: false, reason: 'secret-leak-blocked', app: opts.app, proposal: opts.proposal };
  }

  const now = opts.now ?? new Date().toISOString();
  const nextRevision = opts.app.revision + 1;
  const updatedApp: ForkedAppRecord = {
    ...opts.app,
    revision: nextRevision,
    files: { ...opts.proposal.candidateFiles },
    origin: {
      ...opts.app.origin,
      originVersion: opts.proposal.targetVersion,
      baseFilesDigest: computeFilesDigest(opts.proposal.upstreamFiles),
      baseFiles: { ...opts.proposal.upstreamFiles },
    },
    history: [
      ...opts.app.history,
      {
        revision: nextRevision,
        kind: 'template-update',
        fromVersion: opts.proposal.fromVersion,
        toVersion: opts.proposal.targetVersion,
        actor: opts.approvedBy,
        at: now,
        simulationReceiptDigest: opts.proposal.simulationReceipt.receiptDigest,
      },
    ],
  };

  return {
    ok: true,
    app: updatedApp,
    proposal: { ...opts.proposal, status: 'applied', canApply: false },
  };
}

export function discardTemplateUpdateProposal(opts: {
  readonly app: ForkedAppRecord;
  readonly proposal: TemplateUpdateProposal;
}): { readonly app: ForkedAppRecord; readonly proposal: TemplateUpdateProposal } {
  return {
    app: opts.app,
    proposal: { ...opts.proposal, status: 'discarded', canApply: false },
  };
}

export function evaluateTemplateFreshness(
  template: SharedTemplateSnapshot,
  currentSimEngineVersion: string,
): TemplateFreshnessReport {
  if (!template.simulationReceipt.passed) {
    return {
      templateId: template.templateId,
      version: template.version,
      status: 'needs_recheck',
      badgeLabel: '다시 확인 필요',
      notifyAuthor: template.sourceAuthor,
      reason: 'simulation-receipt-failed',
    };
  }
  if (template.simulationReceipt.simEngineVersion !== currentSimEngineVersion) {
    return {
      templateId: template.templateId,
      version: template.version,
      status: 'needs_recheck',
      badgeLabel: '다시 확인 필요',
      notifyAuthor: template.sourceAuthor,
      reason: `sim-engine-upgraded:${template.simulationReceipt.simEngineVersion}->${currentSimEngineVersion}`,
    };
  }
  return {
    templateId: template.templateId,
    version: template.version,
    status: 'fresh',
    badgeLabel: '확인됨',
    notifyAuthor: null,
    reason: 'receipt-current',
  };
}
