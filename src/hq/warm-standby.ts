// HQ-STANDBY-MSB1 — Warm Standby & Tier-2 Cloud VM HQ Failover + Failback Orchestrator.
// Implements the five pillars with pure policy validation and injected ports:
//   1. Continuous canonical HQ state replication (mail WAL · cells · land · stage · nexus · memory · seat-state · federation.yaml)
//      with same-build verification, keykeeper host-to-host secret mirroring, and standby service readiness.
//   2. Guardian heartbeat silence detection -> OP/CROWN approval card (or YAML-enabled auto-promote) -> unified `federation up --host` promotion.
//   3. Tier-2 emergency cloud VM failover from a pinned golden image through the exact same promotion procedure.
//   4. Failback to original primary (reverse replication -> fence temporary HQ -> federation up -> zero-loss verification).
//   5. Remote-hand auto-reconnection by reading the authoritative HQ address from `federation.yaml`.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseWorkspaceConfig, type WorkspaceConfig } from '../els/workspace-config.js';
import type { UpResult } from '../federation/up.js';
import {
  resolveHqAddressFromFederation,
  retargetFederationForHost,
  updateFederationHqDeclaration,
  type ResolvedHqEndpoint,
} from '../federation/hq-retarget.js';
import type { HqFailoverTier, HqStandbyPolicy } from './standby-policy.js';

export interface LedgerMailRecord {
  readonly id: number;
  readonly from: string;
  readonly to: string;
  readonly body: string;
  readonly atMs: number;
}

export interface LedgerCellRecord {
  readonly id: string;
  readonly status: string;
  readonly owner: string;
  readonly writer?: string;
  readonly updatedAtMs: number;
}

export interface LedgerEntryRecord {
  readonly id: string;
  readonly kind: string;
  readonly payload: string;
  readonly atMs: number;
}

export interface StandbyStateBundle {
  readonly mail: readonly LedgerMailRecord[];
  readonly cells: readonly LedgerCellRecord[];
  readonly landLedger: readonly LedgerEntryRecord[];
  readonly stageLedger: readonly LedgerEntryRecord[];
  readonly nexusLedger: readonly LedgerEntryRecord[];
  readonly memory: readonly LedgerEntryRecord[];
  readonly seatState: Readonly<Record<string, string>>;
  readonly federationYaml: string;
}

export interface StandbyGeneration {
  readonly generationId: string;
  readonly seq: number;
  readonly sourceHost: string;
  readonly targetHost: string;
  readonly buildSha: string;
  readonly capturedAtMs: number;
  readonly checksum: string;
  readonly bundle: StandbyStateBundle;
}

export interface PromotionApprovalCard {
  readonly id: string;
  readonly approver: string;
  readonly targetHost: string;
  readonly tier: HqFailoverTier;
  readonly issuedAtMs: number;
  readonly reason: string;
}

export interface GoldenImagePin {
  readonly imageId: string;
  readonly buildSha: string;
  readonly pinnedAtMs: number;
  readonly verified: boolean;
}

/** First-principle three-faces audit record (observation · rationale · recovery/handoff). */
export interface StandbyAuditEvent {
  readonly atMs: number;
  readonly phase: 'replicate' | 'detect' | 'authorize' | 'fence' | 'provision' | 'restore' | 'federation-up' | 'reconnect' | 'failback';
  readonly outcome: 'ok' | 'refused' | 'failed';
  readonly observation: string;
  readonly rationale: string;
  readonly recovery: string;
}

export interface FailoverMetrics {
  readonly rpoMs: number;
  readonly rtoMs: number;
  readonly lastReplicatedAtMs: number;
  readonly outageAtMs: number;
  readonly recoveredAtMs: number;
  readonly unreplicatedWriteCount: number;
  readonly zeroDataLossAtSnapshot: boolean;
  readonly restoredMailCount: number;
  readonly restoredCellCount: number;
  readonly restoredServices: number;
  readonly restoredLoops: number;
  readonly restoredSeats: number;
  readonly reconnectedHands: readonly string[];
  readonly hqEndpoint: ResolvedHqEndpoint;
}

export interface WarmStandbyPorts {
  readonly nowMs: () => number;
  readonly readHostBuildSha: (host: string) => Promise<string | null>;
  readonly readHostSnapshot: (host: string) => Promise<{ readonly seq: number; readonly bundle: StandbyStateBundle }>;
  readonly writeHostSnapshot: (targetHost: string, generation: StandbyGeneration) => Promise<void>;
  readonly mirrorSecretsViaKeykeeper: (sourceHost: string, targetHost: string) => Promise<{ readonly ok: boolean; readonly detail?: string }>;
  readonly checkStandbyServices: (host: string, required: readonly string[]) => Promise<{ readonly ok: boolean; readonly missing: readonly string[] }>;
  readonly fenceHost: (host: string, generationSeq: number) => Promise<{ readonly ok: boolean; readonly detail?: string }>;
  readonly provisionCloudVm?: (host: string, pin: GoldenImagePin) => Promise<{ readonly ok: boolean; readonly address?: string; readonly detail?: string }>;
  readonly restoreStateBundle: (targetHost: string, bundle: StandbyStateBundle) => Promise<StandbyStateBundle>;
  readonly applyFederationUp: (targetHost: string, config: WorkspaceConfig, opts: { readonly dryRunFirst: boolean }) => Promise<UpResult>;
  readonly publishFederationDeclaration: (yamlText: string) => Promise<void>;
  readonly reconnectRemoteHand: (handSeatId: string, endpoint: ResolvedHqEndpoint) => Promise<{ readonly ok: boolean; readonly detail?: string }>;
}

export interface SilenceDetectionResult {
  readonly silent: boolean;
  readonly elapsedMs: number;
  readonly thresholdMs: number;
  readonly detectionLatencyMs: number;
  readonly action: 'healthy' | 'request-approval' | 'auto-promote';
  readonly event: StandbyAuditEvent;
}

export interface ReplicationResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly generation?: StandbyGeneration;
  readonly events: readonly StandbyAuditEvent[];
}

export interface PromotionResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly tier: HqFailoverTier;
  readonly targetHost: string;
  readonly authorizedBy?: string;
  readonly metrics?: FailoverMetrics;
  readonly updatedFederationYaml?: string;
  readonly events: readonly StandbyAuditEvent[];
}

export interface FailbackResult {
  readonly ok: boolean;
  readonly reason?: string;
  readonly primaryHost: string;
  readonly demotedHost: string;
  readonly reverseGeneration?: StandbyGeneration;
  readonly zeroDataLoss: boolean;
  readonly totalMailRestored: number;
  readonly totalCellsRestored: number;
  readonly reconnectedHands: readonly string[];
  readonly rtoMs: number;
  readonly updatedFederationYaml?: string;
  readonly events: readonly StandbyAuditEvent[];
}

const SECRET_KEY_RE = /(?:^|\/)(?:secrets?|auth\.json|backup-key|acp-token)|\.(?:p8|pem|key|env)$|(?:token|credential|password|session)[^/]*$/i;

/** Secrets never leave the host pair through a replicated state bundle or survival copy. */
export function isSecretPath(rel: string): boolean {
  return SECRET_KEY_RE.test(rel.toLowerCase());
}

export interface MirrorPlanItem {
  readonly rel: string;
  readonly kind: 'sqlite' | 'file';
  readonly survival: boolean;
}

const MIRROR_CORE_FILES: readonly (readonly [string, boolean])[] = [
  ['release/features.sqlite', true],
  ['schedules.db', true],
  ['tasks/tasks.db', false],
  ['directives/directives.db', true],
  ['msg/messages.db', false],
  ['scheduler/scheduler.db', false],
  ['task-cards/index.db', false],
  ['knowledge.db', false],
  ['memory/knowledge.db', false],
  ['federation.yaml', true],
  ['hold-ledger/events.jsonl', true],
  ['config.json', false],
];

const MIRROR_CORE_DIRS: readonly (readonly [string, boolean])[] = [
  ['decisions', true],
  ['budget', false],
  ['seat-loop', false],
  ['seat-requests', false],
  ['test-diet', false],
  ['consult-requests', false],
  ['outputs', false],
  ['nexus', false],
  ['land', false],
  ['stage', false],
  ['seat-state', false],
  ['hq-drill', false],
];

function walkMirrorFiles(root: string, dir: string): string[] {
  if (!existsSync(join(root, dir))) return [];
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name);
    const st = lstatSync(join(root, rel));
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) out.push(...walkMirrorFiles(root, rel));
    else if (st.isFile() && !/\.(tmp|lock)$|-wal$|-shm$|-journal$/.test(name)) out.push(rel);
  }
  return out;
}

/** Plan canonical HQ files to replicate into the single standby mirror (`~/.elanous-hqstate-mirror`). */
export function planStandbyMirrorEntries(root: string): MirrorPlanItem[] {
  const isSqlite = (rel: string) => /\.(db|sqlite|sqlite3)$/.test(rel);
  const items: MirrorPlanItem[] = [];
  const add = (rel: string, survival: boolean) => {
    if (!existsSync(join(root, rel))) return;
    items.push({ rel, kind: isSqlite(rel) ? 'sqlite' : 'file', survival: survival && !isSecretPath(rel) });
  };
  for (const [rel, survival] of MIRROR_CORE_FILES) add(rel, survival);
  for (const [dir, survival] of MIRROR_CORE_DIRS) for (const rel of walkMirrorFiles(root, dir)) add(rel, survival);
  for (const rel of walkMirrorFiles(root, 'conatus')) if (isSqlite(rel)) add(rel, false);
  if (existsSync(join(root, 'release'))) {
    for (const version of readdirSync(join(root, 'release'))) {
      for (const name of ['checklist.json', 'manifest.json']) add(join('release', version, name), true);
    }
  }
  return items;
}

/** Canonical deterministic SHA-256 checksum over all replicated HQ ledgers. */
export function computeBundleChecksum(bundle: StandbyStateBundle): string {
  const canonical = {
    mail: [...bundle.mail].sort((a, b) => a.id - b.id),
    cells: [...bundle.cells].sort((a, b) => a.id.localeCompare(b.id)),
    landLedger: [...bundle.landLedger].sort((a, b) => a.id.localeCompare(b.id)),
    stageLedger: [...bundle.stageLedger].sort((a, b) => a.id.localeCompare(b.id)),
    nexusLedger: [...bundle.nexusLedger].sort((a, b) => a.id.localeCompare(b.id)),
    memory: [...bundle.memory].sort((a, b) => a.id.localeCompare(b.id)),
    seatState: Object.fromEntries(Object.entries(bundle.seatState).sort(([a], [b]) => a.localeCompare(b))),
    federationYaml: bundle.federationYaml,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function hasSecretSeatStateKey(seatState: Readonly<Record<string, string>>): string | undefined {
  return Object.keys(seatState).find(key => isSecretPath(key));
}

function formatGenerationId(atMs: number, seq: number): string {
  const iso = new Date(atMs).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${iso}-s${seq}`;
}

function verifyRestoredBundleMatches(expected: StandbyStateBundle, actual: StandbyStateBundle): boolean {
  return computeBundleChecksum(expected) === computeBundleChecksum(actual);
}

/**
 * Pillar ① — Continuously replicate canonical HQ state from primary to warm standby:
 * same build SHA, checksum-verified ledgers, host-to-host keykeeper secret mirroring, standby services check.
 */
export async function replicateToStandby(
  input: { readonly sourceHost: string; readonly targetHost: string },
  policy: HqStandbyPolicy,
  ports: WarmStandbyPorts,
): Promise<ReplicationResult> {
  const events: StandbyAuditEvent[] = [];
  const atMs = ports.nowMs();
  const [sourceSha, targetSha] = await Promise.all([
    ports.readHostBuildSha(input.sourceHost),
    ports.readHostBuildSha(input.targetHost),
  ]);
  if (!sourceSha || !targetSha) {
    events.push({
      atMs, phase: 'replicate', outcome: 'refused',
      observation: `build SHA unavailable (source=${sourceSha ?? 'missing'}, target=${targetSha ?? 'missing'})`,
      rationale: 'cannot verify build parity before replicating canonical state',
      recovery: 'verify install receipt on both hosts and retry replication',
    });
    return { ok: false, reason: 'build-sha-unavailable', events };
  }
  if (policy.replication.sameBuildRequired && sourceSha !== targetSha) {
    events.push({
      atMs, phase: 'replicate', outcome: 'refused',
      observation: `build SHA mismatch: source=${sourceSha} target=${targetSha}`,
      rationale: 'policy.replication.same_build_required forbids cross-build standby promotion',
      recovery: 'align standby build via rail before next replication cycle',
    });
    return { ok: false, reason: 'build-sha-mismatch', events };
  }

  const svc = await ports.checkStandbyServices(input.targetHost, policy.replication.standbyServices);
  if (!svc.ok) {
    events.push({
      atMs, phase: 'replicate', outcome: 'refused',
      observation: `standby services missing on ${input.targetHost}: ${svc.missing.join(', ')}`,
      rationale: 'warm standby must keep required standby services (els, nexus) pre-warmed',
      recovery: 'start missing standby services on target host and retry',
    });
    return { ok: false, reason: `standby-services-down:${svc.missing.join(',')}`, events };
  }

  const snap = await ports.readHostSnapshot(input.sourceHost);
  const leakedSecret = hasSecretSeatStateKey(snap.bundle.seatState);
  if (leakedSecret) {
    events.push({
      atMs, phase: 'replicate', outcome: 'refused',
      observation: `secret-like path in state bundle: ${leakedSecret}`,
      rationale: 'credentials travel exclusively through keykeeper host-to-host mirror, never in state bundles',
      recovery: 'strip secret path from seat-state snapshot before replication',
    });
    return { ok: false, reason: 'secret-in-state-bundle', events };
  }

  const mirror = await ports.mirrorSecretsViaKeykeeper(input.sourceHost, input.targetHost);
  if (!mirror.ok) {
    events.push({
      atMs, phase: 'replicate', outcome: 'failed',
      observation: `keykeeper secret mirror failed: ${mirror.detail ?? 'unknown'}`,
      rationale: 'standby cannot take over without host-to-host keykeeper credentials',
      recovery: 'check keykeeper channel and re-run standby sync',
    });
    return { ok: false, reason: 'keykeeper-mirror-failed', events };
  }

  const checksum = computeBundleChecksum(snap.bundle);
  const generation: StandbyGeneration = {
    generationId: formatGenerationId(atMs, snap.seq),
    seq: snap.seq,
    sourceHost: input.sourceHost,
    targetHost: input.targetHost,
    buildSha: sourceSha,
    capturedAtMs: atMs,
    checksum,
    bundle: snap.bundle,
  };
  await ports.writeHostSnapshot(input.targetHost, generation);
  events.push({
    atMs, phase: 'replicate', outcome: 'ok',
    observation: `replicated generation ${generation.generationId} (${input.sourceHost} -> ${input.targetHost}) mail=${snap.bundle.mail.length} cells=${snap.bundle.cells.length} sha=${checksum.slice(0, 12)}`,
    rationale: 'same build verified, keykeeper mirrored, standby services healthy',
    recovery: 'standby ready for promotion on verified generation',
  });
  return { ok: true, generation, events };
}

/**
 * Pillar ② (part 1) — Guardian heartbeat silence detection.
 * Never triggers prematurely; selects request-approval (default) or auto-promote strictly from YAML policy.
 */
export function detectHqSilence(
  input: { readonly primaryHost: string; readonly lastHeartbeatAtMs: number; readonly nowMs: number; readonly tier: HqFailoverTier },
  policy: HqStandbyPolicy,
): SilenceDetectionResult {
  const thresholdMs = policy.silenceThresholdSec * 1000;
  const elapsedMs = Math.max(0, input.nowMs - input.lastHeartbeatAtMs);
  if (elapsedMs < thresholdMs) {
    return {
      silent: false,
      elapsedMs,
      thresholdMs,
      detectionLatencyMs: 0,
      action: 'healthy',
      event: {
        atMs: input.nowMs,
        phase: 'detect',
        outcome: 'ok',
        observation: `primary ${input.primaryHost} heartbeat age ${elapsedMs}ms < threshold ${thresholdMs}ms`,
        rationale: 'within guardian silence threshold',
        recovery: 'no failover action needed',
      },
    };
  }
  const autoAllowed = input.tier === 'warm-standby'
    ? policy.autoPromote.enabled
    : policy.autoPromote.enabled && policy.autoPromote.tier2AutoPromote;
  const action = autoAllowed ? 'auto-promote' : 'request-approval';
  return {
    silent: true,
    elapsedMs,
    thresholdMs,
    detectionLatencyMs: elapsedMs,
    action,
    event: {
      atMs: input.nowMs,
      phase: 'detect',
      outcome: 'ok',
      observation: `primary ${input.primaryHost} silent for ${elapsedMs}ms (threshold ${thresholdMs}ms)`,
      rationale: autoAllowed
        ? `policy auto_promote enabled for tier=${input.tier}`
        : `policy default requires approval from ${policy.autoPromote.requireApprovalFrom.join('/')}`,
      recovery: autoAllowed ? 'proceed to verified standby promotion' : 'issue approval card to OP/CROWN before promotion',
    },
  };
}

/** Validate an explicit OP/CROWN promotion approval card fail-closed. */
export function validatePromotionApproval(
  approval: PromotionApprovalCard | undefined,
  targetHost: string,
  tier: HqFailoverTier,
  nowMs: number,
  policy: HqStandbyPolicy,
): { readonly ok: boolean; readonly reason?: string } {
  if (!approval) return { ok: false, reason: 'approval-required' };
  const approver = approval.approver.trim().toUpperCase();
  if (!policy.autoPromote.requireApprovalFrom.includes(approver)) {
    return { ok: false, reason: `approval-unauthorized-approver:${approval.approver}` };
  }
  if (approval.targetHost !== targetHost) {
    return { ok: false, reason: `approval-host-mismatch:${approval.targetHost}!=${targetHost}` };
  }
  if (approval.tier !== tier) {
    return { ok: false, reason: `approval-tier-mismatch:${approval.tier}!=${tier}` };
  }
  if (!approval.reason.trim()) {
    return { ok: false, reason: 'approval-empty-reason' };
  }
  const ageMs = nowMs - approval.issuedAtMs;
  if (ageMs < 0 || ageMs > policy.autoPromote.approvalTtlSec * 1000) {
    return { ok: false, reason: 'approval-expired' };
  }
  return { ok: true };
}

/**
 * Pillars ②, ③, ⑤ — Promote either Tier-1 warm standby or Tier-2 cloud VM through the unified
 * `eln federation up --host <target>` path, enforcing approval, checksums, fencing, and remote-hand reconnect.
 */
export async function promoteStandbyHq(
  input: {
    readonly previousHqHost: string;
    readonly targetHost: string;
    readonly targetAddress?: string;
    readonly tier: HqFailoverTier;
    readonly generation: StandbyGeneration;
    readonly outageAtMs: number;
    readonly approval?: PromotionApprovalCard;
    readonly goldenImage?: GoldenImagePin;
    readonly unreplicatedWriteCount?: number;
    readonly remoteHands: readonly string[];
    readonly dryRunFirst?: boolean;
    readonly standbyDecl?: { readonly warm?: string; readonly cloud?: string };
  },
  policy: HqStandbyPolicy,
  ports: WarmStandbyPorts,
): Promise<PromotionResult> {
  const events: StandbyAuditEvent[] = [];
  const now = ports.nowMs();

  // 1. Authorization gate (approval card required by default; auto-promote strictly via policy YAML)
  const autoAllowed = input.tier === 'warm-standby'
    ? policy.autoPromote.enabled
    : policy.autoPromote.enabled && policy.autoPromote.tier2AutoPromote;
  let authorizedBy = 'policy:auto_promote';
  if (!autoAllowed) {
    const check = validatePromotionApproval(input.approval, input.targetHost, input.tier, now, policy);
    if (!check.ok) {
      events.push({
        atMs: now, phase: 'authorize', outcome: 'refused',
        observation: `promotion of ${input.targetHost} (${input.tier}) blocked: ${check.reason}`,
        rationale: 'default policy forbids unapproved HQ promotion',
        recovery: `obtain valid approval card from ${policy.autoPromote.requireApprovalFrom.join('/')} and retry`,
      });
      return { ok: false, reason: check.reason, tier: input.tier, targetHost: input.targetHost, events };
    }
    authorizedBy = `${input.approval!.approver}:${input.approval!.id}`;
  }
  events.push({
    atMs: now, phase: 'authorize', outcome: 'ok',
    observation: `promotion authorized for ${input.targetHost} (${input.tier}) by ${authorizedBy}`,
    rationale: autoAllowed ? 'policy auto_promote enabled' : 'explicit OP/CROWN approval card verified',
    recovery: 'continue to generation verification and fencing',
  });

  // 2. Snapshot integrity verification before any mutation (fail-closed)
  const verifyChecksum = input.tier === 'warm-standby' ? policy.tiers.tier1WarmStandby.verifyBeforePromote : true;
  if (verifyChecksum && computeBundleChecksum(input.generation.bundle) !== input.generation.checksum) {
    events.push({
      atMs: ports.nowMs(), phase: 'restore', outcome: 'refused',
      observation: `standby generation ${input.generation.generationId} checksum mismatch`,
      rationale: 'refusing promotion from tampered or incomplete snapshot',
      recovery: 'select last verified generation or re-sync before promoting',
    });
    return { ok: false, reason: 'checksum-mismatch', tier: input.tier, targetHost: input.targetHost, events };
  }

  // 3. Tier-2 cloud VM golden-image verification and provisioning (same promotion procedure after boot)
  let resolvedTargetAddress = input.targetAddress ?? input.targetHost;
  if (input.tier === 'cloud-vm') {
    if (policy.tiers.tier2CloudVm.requireGoldenImagePin) {
      if (!input.goldenImage || !input.goldenImage.verified || !input.goldenImage.imageId.trim()) {
        events.push({
          atMs: ports.nowMs(), phase: 'provision', outcome: 'refused',
          observation: `cloud VM ${input.targetHost} lacks verified golden image pin`,
          rationale: 'tier-2 cloud failover requires a verified CLOUD-VM-IMAGE golden image pin',
          recovery: 'pin and verify golden image for desired build SHA first',
        });
        return { ok: false, reason: 'golden-image-unpinned', tier: input.tier, targetHost: input.targetHost, events };
      }
      if (policy.replication.sameBuildRequired && input.goldenImage.buildSha !== input.generation.buildSha) {
        events.push({
          atMs: ports.nowMs(), phase: 'provision', outcome: 'refused',
          observation: `golden image build ${input.goldenImage.buildSha} != generation build ${input.generation.buildSha}`,
          rationale: 'cloud VM image SHA must match replicated HQ build SHA',
          recovery: 'bake/pin golden image matching current build SHA',
        });
        return { ok: false, reason: 'golden-image-build-mismatch', tier: input.tier, targetHost: input.targetHost, events };
      }
    }
    if (!ports.provisionCloudVm || !input.goldenImage) {
      return { ok: false, reason: 'cloud-provisioner-unavailable', tier: input.tier, targetHost: input.targetHost, events };
    }
    const prov = await ports.provisionCloudVm(input.targetHost, input.goldenImage);
    if (!prov.ok) {
      events.push({
        atMs: ports.nowMs(), phase: 'provision', outcome: 'failed',
        observation: `cloud VM provisioning failed for ${input.targetHost}: ${prov.detail ?? 'unknown'}`,
        rationale: 'cannot promote tier-2 HQ without live cloud instance',
        recovery: 'escalate to OP/RES for alternate cloud zone',
      });
      return { ok: false, reason: 'cloud-provision-failed', tier: input.tier, targetHost: input.targetHost, events };
    }
    if (prov.address) resolvedTargetAddress = prov.address;
    const keyMirror = await ports.mirrorSecretsViaKeykeeper(input.generation.sourceHost, input.targetHost);
    if (!keyMirror.ok) {
      return { ok: false, reason: 'cloud-keykeeper-mirror-failed', tier: input.tier, targetHost: input.targetHost, events };
    }
    events.push({
      atMs: ports.nowMs(), phase: 'provision', outcome: 'ok',
      observation: `provisioned cloud VM ${input.targetHost} from golden image ${input.goldenImage.imageId} (build ${input.goldenImage.buildSha})`,
      rationale: 'tier-2 emergency failover uses verified golden image and identical promotion flow',
      recovery: 'proceed to fencing and federation up',
    });
  } else {
    const targetSha = await ports.readHostBuildSha(input.targetHost);
    if (policy.replication.sameBuildRequired && targetSha !== input.generation.buildSha) {
      events.push({
        atMs: ports.nowMs(), phase: 'restore', outcome: 'refused',
        observation: `warm standby ${input.targetHost} build ${targetSha ?? 'missing'} != generation ${input.generation.buildSha}`,
        rationale: 'same_build_required prevents mixed-version promotion',
        recovery: 'align standby build before promotion',
      });
      return { ok: false, reason: 'build-sha-mismatch', tier: input.tier, targetHost: input.targetHost, events };
    }
  }

  // 4. Fence previous HQ BEFORE activating target (single-active-HQ invariant)
  const fence = await ports.fenceHost(input.previousHqHost, input.generation.seq + 1);
  if (!fence.ok) {
    events.push({
      atMs: ports.nowMs(), phase: 'fence', outcome: 'failed',
      observation: `failed to fence previous HQ ${input.previousHqHost}: ${fence.detail ?? 'unknown'}`,
      rationale: 'refusing promotion while previous HQ is unfenced to prevent split-brain',
      recovery: 'verify host power/lease fencing before retrying promotion',
    });
    return { ok: false, reason: 'fence-failed', tier: input.tier, targetHost: input.targetHost, events };
  }
  events.push({
    atMs: ports.nowMs(), phase: 'fence', outcome: 'ok',
    observation: `fenced previous HQ ${input.previousHqHost} at seq=${input.generation.seq + 1}`,
    rationale: 'single active HQ guaranteed before state activation',
    recovery: 'old host enters demoted/read-only state until failback',
  });

  // 5. Retarget federation.yaml and restore canonical state bundle on promoted host
  const updatedYaml = updateFederationHqDeclaration(input.generation.bundle.federationYaml, {
    authorityLocation: input.targetHost,
    address: resolvedTargetAddress,
    ...(input.standbyDecl ? { standby: input.standbyDecl } : {}),
  });
  const parsed = parseWorkspaceConfig(updatedYaml, '/hq/.elanous/federation.yaml', '/hq');
  if (!parsed.config || parsed.errors.length > 0) {
    events.push({
      atMs: ports.nowMs(), phase: 'federation-up', outcome: 'failed',
      observation: `retargeted federation.yaml invalid: ${parsed.errors.join('; ')}`,
      rationale: 'refusing federation up on invalid declaration',
      recovery: 'inspect federation.yaml syntax and standby declarations',
    });
    return { ok: false, reason: 'invalid-federation-yaml', tier: input.tier, targetHost: input.targetHost, events };
  }
  const retargetedConfig = retargetFederationForHost(parsed.config, input.targetHost, {
    address: resolvedTargetAddress,
    previousHost: input.previousHqHost,
    allowUndeclaredHost: input.tier === 'cloud-vm',
  });

  const restoredBundle = await ports.restoreStateBundle(input.targetHost, {
    ...input.generation.bundle,
    federationYaml: updatedYaml,
  });
  const zeroDataLossAtSnapshot = verifyRestoredBundleMatches(
    { ...input.generation.bundle, federationYaml: updatedYaml },
    restoredBundle,
  );
  if (!zeroDataLossAtSnapshot) {
    events.push({
      atMs: ports.nowMs(), phase: 'restore', outcome: 'failed',
      observation: `restored state checksum mismatch on ${input.targetHost}`,
      rationale: 'zero-data-loss invariant at snapshot boundary violated',
      recovery: 'abort cutover and verify storage integrity on target host',
    });
    return { ok: false, reason: 'restore-verification-failed', tier: input.tier, targetHost: input.targetHost, events };
  }
  events.push({
    atMs: ports.nowMs(), phase: 'restore', outcome: 'ok',
    observation: `restored mail=${restoredBundle.mail.length} cells=${restoredBundle.cells.length} land=${restoredBundle.landLedger.length} stage=${restoredBundle.stageLedger.length} nexus=${restoredBundle.nexusLedger.length} memory=${restoredBundle.memory.length}`,
    rationale: 'post-restore canonical SHA-256 matches verified snapshot',
    recovery: 'proceed to federation up',
  });

  // 6. Execute unified `eln federation up --host <target>` restoration (services -> loop bodies -> seat tabs)
  const upResult = await ports.applyFederationUp(input.targetHost, retargetedConfig, {
    dryRunFirst: input.dryRunFirst === true,
  });
  if (upResult.exitCode !== 0 || upResult.failed > 0) {
    events.push({
      atMs: ports.nowMs(), phase: 'federation-up', outcome: 'failed',
      observation: `federation up on ${input.targetHost} failed=${upResult.failed}`,
      rationale: 'not all services, loop bodies, or seat tabs came up cleanly',
      recovery: 'inspect up.jsonl and re-run idempotent federation up',
    });
    return { ok: false, reason: 'federation-up-failed', tier: input.tier, targetHost: input.targetHost, events };
  }
  await ports.publishFederationDeclaration(updatedYaml);
  events.push({
    atMs: ports.nowMs(), phase: 'federation-up', outcome: 'ok',
    observation: `federation up on ${input.targetHost}: steps=${upResult.steps.length} changed=${upResult.changed} failed=${upResult.failed}`,
    rationale: 'services, loop bodies, and seat tabs restored idempotently',
    recovery: 'publish federation.yaml and reconnect remote hands',
  });

  // 7. Pillar ⑤ — Remote hands read HQ address from federation.yaml and auto-reconnect
  const hqEndpoint = resolveHqAddressFromFederation(retargetedConfig);
  const reconnectedHands: string[] = [];
  if (policy.remoteHands.autoReconnect) {
    for (const handId of input.remoteHands) {
      const conn = await ports.reconnectRemoteHand(handId, hqEndpoint);
      if (!conn.ok) {
        events.push({
          atMs: ports.nowMs(), phase: 'reconnect', outcome: 'failed',
          observation: `remote hand ${handId} failed to reconnect to ${hqEndpoint.address}: ${conn.detail ?? 'unknown'}`,
          rationale: 'all declared remote hands must rebind to the promoted HQ address',
          recovery: 'retry hand reconnection with policy backoff',
        });
        return { ok: false, reason: `remote-hand-reconnect-failed:${handId}`, tier: input.tier, targetHost: input.targetHost, events };
      }
      reconnectedHands.push(handId);
    }
  }

  const recoveredAtMs = ports.nowMs();
  const rpoMs = Math.max(0, input.outageAtMs - input.generation.capturedAtMs);
  const rtoMs = Math.max(0, recoveredAtMs - input.outageAtMs);
  const restoredServices = upResult.steps.filter(s => s.kind === 'service' && s.action === 'ok').length;
  const restoredLoops = upResult.steps.filter(s => s.kind === 'loop-body' && (s.action === 'ok' || s.action === 'register')).length;
  const restoredSeats = upResult.steps.filter(s => s.kind === 'seat' && ['ok', 'open', 'reopen', 'move'].includes(s.action)).length;

  events.push({
    atMs: recoveredAtMs, phase: 'reconnect', outcome: 'ok',
    observation: `reconnected ${reconnectedHands.length} remote hands to ${hqEndpoint.address} (source=${hqEndpoint.source}) · RPO=${rpoMs}ms · RTO=${rtoMs}ms`,
    rationale: 'promotion complete with verified zero data loss at snapshot boundary',
    recovery: 'monitor returning primary for scheduled failback',
  });

  return {
    ok: true,
    tier: input.tier,
    targetHost: input.targetHost,
    authorizedBy,
    updatedFederationYaml: updatedYaml,
    metrics: {
      rpoMs,
      rtoMs,
      lastReplicatedAtMs: input.generation.capturedAtMs,
      outageAtMs: input.outageAtMs,
      recoveredAtMs,
      unreplicatedWriteCount: input.unreplicatedWriteCount ?? 0,
      zeroDataLossAtSnapshot,
      restoredMailCount: restoredBundle.mail.length,
      restoredCellCount: restoredBundle.cells.length,
      restoredServices,
      restoredLoops,
      restoredSeats,
      reconnectedHands,
      hqEndpoint,
    },
    events,
  };
}

/**
 * Pillar ④ — Failback from temporary HQ to returning original primary:
 * reverse-replicate all mutations -> verify checksum -> fence temporary HQ -> federation up on primary -> reconnect remote hands.
 */
export async function failbackToPrimary(
  input: {
    readonly temporaryHqHost: string;
    readonly primaryHost: string;
    readonly primaryAddress?: string;
    readonly remoteHands: readonly string[];
    readonly dryRunFirst?: boolean;
    readonly standbyDecl?: { readonly warm?: string; readonly cloud?: string };
  },
  policy: HqStandbyPolicy,
  ports: WarmStandbyPorts,
): Promise<FailbackResult> {
  const startedAtMs = ports.nowMs();
  const events: StandbyAuditEvent[] = [];

  const [tempSha, primarySha] = await Promise.all([
    ports.readHostBuildSha(input.temporaryHqHost),
    ports.readHostBuildSha(input.primaryHost),
  ]);
  if (!tempSha || !primarySha || (policy.replication.sameBuildRequired && tempSha !== primarySha)) {
    events.push({
      atMs: ports.nowMs(), phase: 'failback', outcome: 'refused',
      observation: `failback build mismatch: temp=${tempSha ?? 'missing'} primary=${primarySha ?? 'missing'}`,
      rationale: 'returning primary must run matching build SHA before reverse cutover',
      recovery: 'align primary build via rail and retry failback',
    });
    return {
      ok: false, reason: 'failback-build-sha-mismatch',
      primaryHost: input.primaryHost, demotedHost: input.temporaryHqHost,
      zeroDataLoss: false, totalMailRestored: 0, totalCellsRestored: 0,
      reconnectedHands: [], rtoMs: ports.nowMs() - startedAtMs, events,
    };
  }

  // 1. Reverse-replicate all state (including writes made during failover) from temporary HQ -> primary
  const snap = await ports.readHostSnapshot(input.temporaryHqHost);
  const checksum = computeBundleChecksum(snap.bundle);
  const reverseGen: StandbyGeneration = {
    generationId: formatGenerationId(ports.nowMs(), snap.seq),
    seq: snap.seq,
    sourceHost: input.temporaryHqHost,
    targetHost: input.primaryHost,
    buildSha: tempSha,
    capturedAtMs: ports.nowMs(),
    checksum,
    bundle: snap.bundle,
  };
  if (policy.failback.reverseReplicateBeforeCutover) {
    await ports.writeHostSnapshot(input.primaryHost, reverseGen);
    const mirror = await ports.mirrorSecretsViaKeykeeper(input.temporaryHqHost, input.primaryHost);
    if (!mirror.ok) {
      return {
        ok: false, reason: 'failback-keykeeper-mirror-failed',
        primaryHost: input.primaryHost, demotedHost: input.temporaryHqHost,
        zeroDataLoss: false, totalMailRestored: 0, totalCellsRestored: 0,
        reconnectedHands: [], rtoMs: ports.nowMs() - startedAtMs, events,
      };
    }
  }

  // 2. Fence demoted temporary HQ before restoring primary
  if (policy.failback.fenceDemotedHost) {
    const fence = await ports.fenceHost(input.temporaryHqHost, reverseGen.seq + 1);
    if (!fence.ok) {
      return {
        ok: false, reason: 'failback-fence-failed',
        primaryHost: input.primaryHost, demotedHost: input.temporaryHqHost,
        zeroDataLoss: false, totalMailRestored: 0, totalCellsRestored: 0,
        reconnectedHands: [], rtoMs: ports.nowMs() - startedAtMs, events,
      };
    }
  }

  // 3. Retarget federation.yaml back to primary & restore state bundle
  const primaryAddress = input.primaryAddress ?? input.primaryHost;
  const updatedYaml = updateFederationHqDeclaration(snap.bundle.federationYaml, {
    authorityLocation: input.primaryHost,
    address: primaryAddress,
    ...(input.standbyDecl ? { standby: input.standbyDecl } : {}),
  });
  const parsed = parseWorkspaceConfig(updatedYaml, '/hq/.elanous/federation.yaml', '/hq');
  if (!parsed.config || parsed.errors.length > 0) {
    return {
      ok: false, reason: 'failback-invalid-federation-yaml',
      primaryHost: input.primaryHost, demotedHost: input.temporaryHqHost,
      zeroDataLoss: false, totalMailRestored: 0, totalCellsRestored: 0,
      reconnectedHands: [], rtoMs: ports.nowMs() - startedAtMs, events,
    };
  }
  const retargeted = retargetFederationForHost(parsed.config, input.primaryHost, {
    address: primaryAddress,
    previousHost: input.temporaryHqHost,
    allowUndeclaredHost: true,
  });

  const expectedBundle: StandbyStateBundle = { ...snap.bundle, federationYaml: updatedYaml };
  const restored = await ports.restoreStateBundle(input.primaryHost, expectedBundle);
  const zeroDataLoss = verifyRestoredBundleMatches(expectedBundle, restored);
  if (policy.failback.verifyZeroLoss && !zeroDataLoss) {
    return {
      ok: false, reason: 'failback-zero-loss-verification-failed',
      primaryHost: input.primaryHost, demotedHost: input.temporaryHqHost,
      zeroDataLoss: false, totalMailRestored: restored.mail.length, totalCellsRestored: restored.cells.length,
      reconnectedHands: [], rtoMs: ports.nowMs() - startedAtMs, events,
    };
  }

  // 4. Bring federation up on returning primary and reconnect remote hands
  const up = await ports.applyFederationUp(input.primaryHost, retargeted, { dryRunFirst: input.dryRunFirst === true });
  if (up.exitCode !== 0 || up.failed > 0) {
    return {
      ok: false, reason: 'failback-federation-up-failed',
      primaryHost: input.primaryHost, demotedHost: input.temporaryHqHost,
      zeroDataLoss, totalMailRestored: restored.mail.length, totalCellsRestored: restored.cells.length,
      reconnectedHands: [], rtoMs: ports.nowMs() - startedAtMs, events,
    };
  }
  await ports.publishFederationDeclaration(updatedYaml);
  const endpoint = resolveHqAddressFromFederation(retargeted);
  const reconnectedHands: string[] = [];
  for (const handId of input.remoteHands) {
    const conn = await ports.reconnectRemoteHand(handId, endpoint);
    if (!conn.ok) {
      return {
        ok: false, reason: `failback-hand-reconnect-failed:${handId}`,
        primaryHost: input.primaryHost, demotedHost: input.temporaryHqHost,
        zeroDataLoss, totalMailRestored: restored.mail.length, totalCellsRestored: restored.cells.length,
        reconnectedHands, rtoMs: ports.nowMs() - startedAtMs, events,
      };
    }
    reconnectedHands.push(handId);
  }

  const rtoMs = Math.max(0, ports.nowMs() - startedAtMs);
  events.push({
    atMs: ports.nowMs(), phase: 'failback', outcome: 'ok',
    observation: `failed back ${input.temporaryHqHost} -> ${input.primaryHost}: mail=${restored.mail.length} cells=${restored.cells.length} hands=${reconnectedHands.length} RTO=${rtoMs}ms`,
    rationale: 'reverse replication verified with zero loss, temporary HQ fenced, federation restored',
    recovery: 'temporary HQ resumes warm-standby replication role',
  });
  return {
    ok: true,
    primaryHost: input.primaryHost,
    demotedHost: input.temporaryHqHost,
    reverseGeneration: reverseGen,
    zeroDataLoss,
    totalMailRestored: restored.mail.length,
    totalCellsRestored: restored.cells.length,
    reconnectedHands,
    rtoMs,
    updatedFederationYaml: updatedYaml,
    events,
  };
}
