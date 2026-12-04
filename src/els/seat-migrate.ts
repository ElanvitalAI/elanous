/**
 * ELS-SEAT-MIGRATE-ONE-COMMAND (`els seat migrate <seat>`):
 * Authenticated single-command herdr/PTY → ELS seat migration satisfying TC #222464:
 *   1. Identity-bound graceful stop + supervisor exit event + OS identity-absence check (fencing lease).
 *   2. Runtime & model pinning via explicit argv + env (strictly ignoring global `llm.model`, never falling back).
 *   3. Live bottom-footer model verification (fail-closed on mismatch).
 *   4. Priority-1 HANDOFF first-turn injection (rank 0 ahead of any queued backlog).
 *   5. LIVE 1-turn response + mail ping/pong roundtrip receipt (zero raw secret values in receipts/logs).
 */
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ElsResult } from './core.js';
import type { ElsRequest } from './protocol.js';

export type SeatMigrateRuntime = 'eln' | 'codex' | 'claude';

/** Authenticated source process identity bound by the owning supervisor (TC #222464). */
export interface SourceProcessIdentity {
  readonly host: string;
  readonly bootId: string;
  readonly pid: number;
  readonly startedAtMs: number;
  readonly sessionId: string;
  readonly paneId: string;
  readonly leaseGeneration: number;
}

/** Structured launch configuration from the owning supervisor or seat declaration (secret-free). */
export interface SeatMigrateLaunchConfig {
  readonly seat: string;
  readonly runtime: SeatMigrateRuntime;
  readonly cwd: string;
  readonly workspace: string;
  readonly provider?: string;
  readonly model: string;
  /** Allowlisted env-key references (names only — never raw secret values in config/logs/receipts). */
  readonly envRefs?: readonly string[];
  readonly extraArgs?: readonly string[];
}

export interface PinnedLaunchSpec {
  readonly seat: string;
  readonly runtime: SeatMigrateRuntime;
  readonly cwd: string;
  readonly workspace: string;
  readonly argv: readonly string[];
  /** Explicit non-secret pinning env variables that force global `llm.model` to be ignored. */
  readonly pinEnv: Readonly<Record<string, string>>;
  readonly envRefs: readonly string[];
  readonly pinnedProvider: string | null;
  readonly pinnedModel: string;
}

export interface SourceStopReceipt {
  readonly ok: boolean;
  readonly identity: SourceProcessIdentity;
  readonly leaseGeneration: number;
  readonly exitCode?: number;
  readonly osProcessAbsent: boolean;
  readonly pidReused?: boolean;
  readonly reason?: string;
}

export interface HandoffInjectionReceipt {
  readonly ok: boolean;
  readonly priority: 'handoff-first';
  readonly rank: number;
  readonly backlogBehind: number;
  readonly handoffBytes: number;
  readonly reason?: string;
}

export interface LiveTurnReceipt {
  readonly ok: boolean;
  readonly turnId: string;
  readonly acknowledgedHandoff: boolean;
  readonly replySummary: string;
  readonly reason?: string;
}

export interface MailRoundtripReceipt {
  readonly ok: boolean;
  readonly pingMsgId: string;
  readonly pongMsgId: string;
  readonly elapsedMs: number;
  readonly reason?: string;
}

export interface SeatMigrateReceipt {
  readonly ok: boolean;
  readonly seat: string;
  readonly runtime: SeatMigrateRuntime;
  readonly pinnedProvider: string | null;
  readonly pinnedModel: string;
  readonly globalModelIgnored: boolean;
  readonly fencingGeneration: number | null;
  readonly sourceStopped: SourceStopReceipt | null;
  readonly newPane: string | null;
  readonly footerModelObserved: string | null;
  readonly footerModelVerified: boolean;
  readonly handoffInjected: HandoffInjectionReceipt | null;
  readonly liveTurn: LiveTurnReceipt | null;
  readonly mailRoundtrip: MailRoundtripReceipt | null;
  readonly envRefs: readonly string[];
  readonly abortedAt?: 'preflight' | 'lease' | 'stop' | 'launch' | 'footer-model' | 'handoff' | 'live-turn' | 'mail-roundtrip';
  readonly reason?: string;
}

export interface SeatMigrateSupervisorPort {
  /** Read authenticated process identity from the owning supervisor (never guessed from snapshot text). */
  inspectSourceIdentity(seat: string): Promise<SourceProcessIdentity | null>;
  /** Acquire atomic fencing lease bound to the exact source identity. */
  acquireFencingLease(seat: string, identity: SourceProcessIdentity): Promise<{ readonly ok: true; readonly generation: number } | { readonly ok: false; readonly reason: string }>;
  /** Release fencing lease on completion or fail-closed abort. */
  releaseFencingLease(seat: string, generation: number): Promise<void>;
  /** Re-verify identity immediately before stop, request graceful exit, and confirm supervisor exit + OS identity absence. */
  stopSourceAndConfirmExit(seat: string, identity: SourceProcessIdentity, generation: number): Promise<SourceStopReceipt>;
}

export interface SeatMigrateElsPort {
  /** Launch the seat inside ELS with explicit pinned argv + env. */
  launchSeat(spec: PinnedLaunchSpec): Promise<{ readonly ok: true; readonly pane: string } | { readonly ok: false; readonly reason: string }>;
  /** Read the live terminal screen of the newly launched pane for footer model verification. */
  readPaneScreen(pane: string): Promise<string>;
  /** Inject HANDOFF at priority rank 0 ahead of any queued backlog items. */
  injectPriorityHandoff(pane: string, handoffText: string): Promise<HandoffInjectionReceipt>;
  /** Wait for and verify the first LIVE turn acknowledging the HANDOFF. */
  verifyLiveTurn(pane: string, seat: string, migrationId: string): Promise<LiveTurnReceipt>;
  /** Perform a real mail ping→pong roundtrip with the migrated seat. */
  verifyMailRoundtrip(seat: string, migrationId: string): Promise<MailRoundtripReceipt>;
}

export interface MigrateSeatInput {
  readonly config: SeatMigrateLaunchConfig;
  readonly handoffText: string;
  readonly migrationId: string;
  readonly supervisor: SeatMigrateSupervisorPort;
  readonly els: SeatMigrateElsPort;
}

const SEAT_NAME_RE = /^[A-Z][A-Z0-9_-]{0,63}$/;
const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;

/**
 * Build a fail-closed, pinned launch specification.
 * Refuses missing model/provider rather than falling back to global `llm.model`.
 */
export function buildSeatMigrateLaunchSpec(
  config: SeatMigrateLaunchConfig,
): { readonly ok: true; readonly spec: PinnedLaunchSpec } | { readonly ok: false; readonly reason: string } {
  const seat = config.seat.trim().toUpperCase();
  if (!SEAT_NAME_RE.test(seat)) return { ok: false, reason: `invalid-seat-name:${config.seat}` };
  if (!config.cwd.trim()) return { ok: false, reason: 'missing-cwd' };
  const model = config.model.trim();
  if (!model) return { ok: false, reason: 'runtime-pin-missing:model' };

  const provider = config.provider?.trim() || null;
  if (config.runtime === 'eln' && !provider) {
    return { ok: false, reason: 'runtime-pin-missing:provider-required-for-eln' };
  }

  const envRefs: string[] = [];
  for (const key of config.envRefs ?? []) {
    if (!ENV_KEY_RE.test(key)) return { ok: false, reason: `invalid-env-ref:${key}` };
    if (!envRefs.includes(key)) envRefs.push(key);
  }

  const extra = [...(config.extraArgs ?? [])];
  let argv: string[];
  if (config.runtime === 'eln') {
    argv = ['eln', '--provider', provider!, '--model', model, ...extra];
  } else if (config.runtime === 'codex') {
    argv = ['codex', '-m', model, ...extra];
  } else {
    argv = ['claude', '--model', model, ...extra];
  }

  const pinEnv: Record<string, string> = {
    ELANOUS_SEAT: seat,
    ELANOUS_MIGRATE_RUNTIME: config.runtime,
    ELANOUS_PIN_MODEL: model,
    ELANOUS_IGNORE_GLOBAL_MODEL: '1',
    ...(provider ? { ELANOUS_PIN_PROVIDER: provider } : {}),
  };

  return {
    ok: true,
    spec: {
      seat,
      runtime: config.runtime,
      cwd: config.cwd,
      workspace: config.workspace.trim() || 'HQ',
      argv,
      pinEnv,
      envRefs,
      pinnedProvider: provider,
      pinnedModel: model,
    },
  };
}

/**
 * Extract the model label shown in the bottom status line of an ELS/TUI pane
 * and verify it matches the pinned model (case-insensitive substring or exact token).
 */
export function verifyFooterModel(
  screen: string,
  expectedModel: string,
): { readonly verified: boolean; readonly observed: string | null } {
  const lines = screen
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const footerWindow = lines.slice(-4).join(' | ');
  if (!footerWindow) return { verified: false, observed: null };

  const modelMatch = /(?:Model\s+|model[:=]\s*|[a-z]+\/)([A-Za-z0-9._:-]+)/i.exec(footerWindow);
  const observed = modelMatch ? modelMatch[1]! : footerWindow.slice(0, 80);
  const needle = expectedModel.trim().toLowerCase();
  const verified = Boolean(needle) && footerWindow.toLowerCase().includes(needle);
  return { verified, observed };
}

/**
 * Execute the full one-command seat migration pipeline with fail-closed gates at every stage.
 */
export async function migrateSeat(input: MigrateSeatInput): Promise<SeatMigrateReceipt> {
  const seat = input.config.seat.trim().toUpperCase();
  const built = buildSeatMigrateLaunchSpec(input.config);
  if (!built.ok) {
    return {
      ok: false,
      seat,
      runtime: input.config.runtime,
      pinnedProvider: input.config.provider?.trim() || null,
      pinnedModel: input.config.model.trim(),
      globalModelIgnored: false,
      fencingGeneration: null,
      sourceStopped: null,
      newPane: null,
      footerModelObserved: null,
      footerModelVerified: false,
      handoffInjected: null,
      liveTurn: null,
      mailRoundtrip: null,
      envRefs: [],
      abortedAt: 'preflight',
      reason: built.reason,
    };
  }
  const { spec } = built;

  if (!input.handoffText.trim()) {
    return {
      ok: false,
      seat: spec.seat,
      runtime: spec.runtime,
      pinnedProvider: spec.pinnedProvider,
      pinnedModel: spec.pinnedModel,
      globalModelIgnored: true,
      fencingGeneration: null,
      sourceStopped: null,
      newPane: null,
      footerModelObserved: null,
      footerModelVerified: false,
      handoffInjected: null,
      liveTurn: null,
      mailRoundtrip: null,
      envRefs: spec.envRefs,
      abortedAt: 'preflight',
      reason: 'empty-handoff-text',
    };
  }

  const identity = await input.supervisor.inspectSourceIdentity(spec.seat);
  if (!identity || !identity.bootId || identity.pid <= 0 || identity.startedAtMs <= 0 || !identity.sessionId) {
    return {
      ok: false,
      seat: spec.seat,
      runtime: spec.runtime,
      pinnedProvider: spec.pinnedProvider,
      pinnedModel: spec.pinnedModel,
      globalModelIgnored: true,
      fencingGeneration: null,
      sourceStopped: null,
      newPane: null,
      footerModelObserved: null,
      footerModelVerified: false,
      handoffInjected: null,
      liveTurn: null,
      mailRoundtrip: null,
      envRefs: spec.envRefs,
      abortedAt: 'preflight',
      reason: 'source-identity-unauthenticated',
    };
  }

  const lease = await input.supervisor.acquireFencingLease(spec.seat, identity);
  if (!lease.ok) {
    return {
      ok: false,
      seat: spec.seat,
      runtime: spec.runtime,
      pinnedProvider: spec.pinnedProvider,
      pinnedModel: spec.pinnedModel,
      globalModelIgnored: true,
      fencingGeneration: null,
      sourceStopped: null,
      newPane: null,
      footerModelObserved: null,
      footerModelVerified: false,
      handoffInjected: null,
      liveTurn: null,
      mailRoundtrip: null,
      envRefs: spec.envRefs,
      abortedAt: 'lease',
      reason: lease.reason,
    };
  }

  let sourceStopped: SourceStopReceipt | null = null;
  let newPane: string | null = null;
  let footerModelObserved: string | null = null;
  let footerModelVerified = false;
  let handoffInjected: HandoffInjectionReceipt | null = null;
  let liveTurn: LiveTurnReceipt | null = null;
  let mailRoundtrip: MailRoundtripReceipt | null = null;

  try {
    sourceStopped = await input.supervisor.stopSourceAndConfirmExit(spec.seat, identity, lease.generation);
    if (!sourceStopped.ok || !sourceStopped.osProcessAbsent || sourceStopped.pidReused === true || sourceStopped.exitCode === undefined) {
      return {
        ok: false,
        seat: spec.seat,
        runtime: spec.runtime,
        pinnedProvider: spec.pinnedProvider,
        pinnedModel: spec.pinnedModel,
        globalModelIgnored: true,
        fencingGeneration: lease.generation,
        sourceStopped,
        newPane: null,
        footerModelObserved: null,
        footerModelVerified: false,
        handoffInjected: null,
        liveTurn: null,
        mailRoundtrip: null,
        envRefs: spec.envRefs,
        abortedAt: 'stop',
        reason: sourceStopped.pidReused ? 'pid-reuse-detected' : sourceStopped.reason ?? 'exit-unconfirmed',
      };
    }

    const launched = await input.els.launchSeat(spec);
    if (!launched.ok) {
      return {
        ok: false,
        seat: spec.seat,
        runtime: spec.runtime,
        pinnedProvider: spec.pinnedProvider,
        pinnedModel: spec.pinnedModel,
        globalModelIgnored: true,
        fencingGeneration: lease.generation,
        sourceStopped,
        newPane: null,
        footerModelObserved: null,
        footerModelVerified: false,
        handoffInjected: null,
        liveTurn: null,
        mailRoundtrip: null,
        envRefs: spec.envRefs,
        abortedAt: 'launch',
        reason: launched.reason,
      };
    }
    newPane = launched.pane;

    const screen = await input.els.readPaneScreen(newPane);
    const footer = verifyFooterModel(screen, spec.pinnedModel);
    footerModelObserved = footer.observed;
    footerModelVerified = footer.verified;
    if (!footerModelVerified) {
      return {
        ok: false,
        seat: spec.seat,
        runtime: spec.runtime,
        pinnedProvider: spec.pinnedProvider,
        pinnedModel: spec.pinnedModel,
        globalModelIgnored: true,
        fencingGeneration: lease.generation,
        sourceStopped,
        newPane,
        footerModelObserved,
        footerModelVerified: false,
        handoffInjected: null,
        liveTurn: null,
        mailRoundtrip: null,
        envRefs: spec.envRefs,
        abortedAt: 'footer-model',
        reason: `footer-model-mismatch:expected=${spec.pinnedModel},observed=${footerModelObserved ?? 'none'}`,
      };
    }

    handoffInjected = await input.els.injectPriorityHandoff(newPane, input.handoffText);
    if (!handoffInjected.ok || handoffInjected.priority !== 'handoff-first' || handoffInjected.rank !== 0) {
      return {
        ok: false,
        seat: spec.seat,
        runtime: spec.runtime,
        pinnedProvider: spec.pinnedProvider,
        pinnedModel: spec.pinnedModel,
        globalModelIgnored: true,
        fencingGeneration: lease.generation,
        sourceStopped,
        newPane,
        footerModelObserved,
        footerModelVerified: true,
        handoffInjected,
        liveTurn: null,
        mailRoundtrip: null,
        envRefs: spec.envRefs,
        abortedAt: 'handoff',
        reason: handoffInjected.reason ?? `handoff-not-rank-zero:${handoffInjected.rank}`,
      };
    }

    liveTurn = await input.els.verifyLiveTurn(newPane, spec.seat, input.migrationId);
    if (!liveTurn.ok || !liveTurn.acknowledgedHandoff) {
      return {
        ok: false,
        seat: spec.seat,
        runtime: spec.runtime,
        pinnedProvider: spec.pinnedProvider,
        pinnedModel: spec.pinnedModel,
        globalModelIgnored: true,
        fencingGeneration: lease.generation,
        sourceStopped,
        newPane,
        footerModelObserved,
        footerModelVerified: true,
        handoffInjected,
        liveTurn,
        mailRoundtrip: null,
        envRefs: spec.envRefs,
        abortedAt: 'live-turn',
        reason: liveTurn.reason ?? 'live-turn-unverified',
      };
    }

    mailRoundtrip = await input.els.verifyMailRoundtrip(spec.seat, input.migrationId);
    if (!mailRoundtrip.ok) {
      return {
        ok: false,
        seat: spec.seat,
        runtime: spec.runtime,
        pinnedProvider: spec.pinnedProvider,
        pinnedModel: spec.pinnedModel,
        globalModelIgnored: true,
        fencingGeneration: lease.generation,
        sourceStopped,
        newPane,
        footerModelObserved,
        footerModelVerified: true,
        handoffInjected,
        liveTurn,
        mailRoundtrip,
        envRefs: spec.envRefs,
        abortedAt: 'mail-roundtrip',
        reason: mailRoundtrip.reason ?? 'mail-roundtrip-failed',
      };
    }

    return {
      ok: true,
      seat: spec.seat,
      runtime: spec.runtime,
      pinnedProvider: spec.pinnedProvider,
      pinnedModel: spec.pinnedModel,
      globalModelIgnored: true,
      fencingGeneration: lease.generation,
      sourceStopped,
      newPane,
      footerModelObserved,
      footerModelVerified: true,
      handoffInjected,
      liveTurn,
      mailRoundtrip,
      envRefs: spec.envRefs,
    };
  } finally {
    await input.supervisor.releaseFencingLease(spec.seat, lease.generation);
  }
}

/**
 * Resolve a seat's canonical folder and HANDOFF.md within the seat-state tree (symlink-safe).
 */
export function resolveCanonicalSeatHandoff(
  seatArg: string,
  stateRoot: string,
  explicitHandoffPath?: string,
): { readonly ok: true; readonly seat: string; readonly cwd: string; readonly handoffPath: string; readonly handoffText: string } | { readonly ok: false; readonly reason: string } {
  const seat = seatArg.trim().toUpperCase();
  if (!SEAT_NAME_RE.test(seat)) return { ok: false, reason: `invalid-seat-name:${seatArg}` };
  const seatsDir = join(dirname(stateRoot), 'seats');
  const cwd = join(seatsDir, seat);
  try {
    if (!lstatSync(cwd).isDirectory() || realpathSync(cwd) !== join(realpathSync(seatsDir), seat)) {
      return { ok: false, reason: `seat-dir-unsafe:${seat}` };
    }
  } catch {
    return { ok: false, reason: `seat-dir-missing:${seat}` };
  }

  const candidate = explicitHandoffPath?.trim()
    || (existsSync(join(stateRoot, seat, 'HANDOFF.md')) ? join(stateRoot, seat, 'HANDOFF.md') : join(cwd, 'HANDOFF.md'));
  if (!existsSync(candidate)) return { ok: false, reason: `handoff-missing:${candidate}` };
  const text = readFileSync(candidate, 'utf8').trim();
  if (!text) return { ok: false, reason: `handoff-empty:${candidate}` };
  return { ok: true, seat, cwd, handoffPath: candidate, handoffText: text };
}

/**
 * Local CLI entrypoint helper for `els seat migrate <seat>`:
 * supports `--dry-run` (validates pinned spec + canonical seat + HANDOFF without mutating processes)
 * and fail-closed live preflight when an authenticated source supervisor adapter is not bound.
 */
export async function runSeatMigrateCli(options: {
  readonly seat: string;
  readonly stateRoot: string;
  readonly runtime?: string;
  readonly provider?: string;
  readonly model?: string;
  readonly ws?: string;
  readonly handoff?: string;
  readonly dryRun?: boolean;
  readonly request?: (r: ElsRequest) => Promise<ElsResult>;
}): Promise<{ readonly exitCode: number; readonly receipt: Record<string, unknown> }> {
  const resolved = resolveCanonicalSeatHandoff(options.seat, options.stateRoot, options.handoff);
  if (!resolved.ok) {
    return { exitCode: 1, receipt: { ok: false, stage: 'preflight', reason: resolved.reason } };
  }
  const runtimeRaw = (options.runtime ?? 'eln').trim().toLowerCase();
  if (runtimeRaw !== 'eln' && runtimeRaw !== 'codex' && runtimeRaw !== 'claude') {
    return { exitCode: 2, receipt: { ok: false, stage: 'preflight', reason: `unsupported-runtime:${runtimeRaw}` } };
  }
  const built = buildSeatMigrateLaunchSpec({
    seat: resolved.seat,
    runtime: runtimeRaw,
    cwd: resolved.cwd,
    workspace: options.ws ?? 'HQ',
    ...(options.provider ? { provider: options.provider } : {}),
    model: options.model ?? '',
  });
  if (!built.ok) {
    return { exitCode: 1, receipt: { ok: false, stage: 'preflight', reason: built.reason } };
  }
  if (options.dryRun) {
    return {
      exitCode: 0,
      receipt: {
        ok: true,
        mode: 'dry-run',
        seat: built.spec.seat,
        runtime: built.spec.runtime,
        argv: built.spec.argv,
        pinEnvKeys: Object.keys(built.spec.pinEnv),
        globalModelIgnored: built.spec.pinEnv.ELANOUS_IGNORE_GLOBAL_MODEL === '1',
        handoffPath: resolved.handoffPath,
        handoffBytes: Buffer.byteLength(resolved.handoffText, 'utf8'),
      },
    };
  }
  // Fail-closed per TC #222464: live host cutover requires an authenticated owning-supervisor identity & exit contract.
  return {
    exitCode: 1,
    receipt: {
      ok: false,
      seat: built.spec.seat,
      stage: 'preflight',
      reason: 'live-supervisor-adapter-unbound:use-authenticated-supervisor-or-dry-run',
    },
  };
}
