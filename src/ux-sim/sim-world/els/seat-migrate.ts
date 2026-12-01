// SIM-WORLD els · E-SEAT-MIGRATE-ONE-COMMAND:
// Verifies authenticated single-command seat migration across codex + eln seats, a non-core hand hybrid run
// (real isolated filesystem HANDOFF.md + mocked outer model), and fail-closed safety gates (TC #222464):
// PID reuse / unconfirmed exit, footer model mismatch against conflicting global llm.model, missing runtime pin,
// priority-1 HANDOFF injection ahead of 16 queued backlog items, LIVE 1-turn + mail roundtrip, and secret hygiene.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  migrateSeat,
  resolveCanonicalSeatHandoff,
  type PinnedLaunchSpec,
  type SeatMigrateElsPort,
  type SeatMigrateSupervisorPort,
  type SourceProcessIdentity,
} from '../../../els/seat-migrate.js';
import type { SimWorldDeviceDef, SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface SimMigrateDeviceOptions {
  readonly seat: string;
  readonly seed: number;
  readonly globalModel: string;
  readonly backlogSize: number;
  readonly secretCanary: string;
  readonly injectPidReuse?: boolean;
  readonly injectFooterMismatch?: boolean;
}

interface SimMigrateHarness {
  readonly supervisor: SeatMigrateSupervisorPort;
  readonly els: SeatMigrateElsPort;
  readonly spawnedSpecs: PinnedLaunchSpec[];
  readonly activeLeases: Set<number>;
  readonly deliveryOrder: string[];
}

function createSimMigrateHarness(opts: SimMigrateDeviceOptions): SimMigrateHarness {
  let leaseSeq = opts.seed * 100;
  const activeLeases = new Set<number>();
  const spawnedSpecs: PinnedLaunchSpec[] = [];
  const deliveryOrder: string[] = [];
  const backlog = Array.from({ length: opts.backlogSize }, (_, i) => `backlog-msg-${i + 1}`);
  const paneModels = new Map<string, string>();
  const paneHandoffs = new Map<string, string>();

  const identity: SourceProcessIdentity = {
    host: `sim-host-${opts.seed}`,
    bootId: `boot-${opts.seed}-canonical`,
    pid: 41_000 + opts.seed,
    startedAtMs: 1_700_000_000_000 + opts.seed * 1_000,
    sessionId: `sess-${opts.seat.toLowerCase()}-${opts.seed}`,
    paneId: `herdr-${opts.seat.toLowerCase()}-${opts.seed}`,
    leaseGeneration: leaseSeq,
  };

  const supervisor: SeatMigrateSupervisorPort = {
    async inspectSourceIdentity(seat) {
      return seat === opts.seat ? identity : null;
    },
    async acquireFencingLease(seat, expected) {
      if (seat !== opts.seat || expected.pid !== identity.pid || expected.bootId !== identity.bootId) {
        return { ok: false, reason: 'identity-mismatch-at-lease' };
      }
      const generation = ++leaseSeq;
      activeLeases.add(generation);
      return { ok: true, generation };
    },
    async releaseFencingLease(_seat, generation) {
      activeLeases.delete(generation);
    },
    async stopSourceAndConfirmExit(seat, expected, generation) {
      if (!activeLeases.has(generation) || seat !== opts.seat || expected.startedAtMs !== identity.startedAtMs) {
        return { ok: false, identity: expected, leaseGeneration: generation, osProcessAbsent: false, reason: 'fencing-stale' };
      }
      if (opts.injectPidReuse) {
        return {
          ok: false,
          identity: expected,
          leaseGeneration: generation,
          exitCode: 0,
          osProcessAbsent: false,
          pidReused: true,
          reason: 'pid-reuse-detected',
        };
      }
      return {
        ok: true,
        identity: expected,
        leaseGeneration: generation,
        exitCode: 0,
        osProcessAbsent: true,
        pidReused: false,
      };
    },
  };

  const els: SeatMigrateElsPort = {
    async launchSeat(spec) {
      spawnedSpecs.push(spec);
      const pane = `els-pane-${spec.seat.toLowerCase()}-${opts.seed}`;
      // Simulate real model selection: honor pinned env/argv over globalModel unless mismatch is injected.
      const effectiveModel = opts.injectFooterMismatch
        ? opts.globalModel
        : spec.pinEnv.ELANOUS_IGNORE_GLOBAL_MODEL === '1'
          ? spec.pinnedModel
          : opts.globalModel;
      paneModels.set(pane, effectiveModel);
      return { ok: true, pane };
    },
    async readPaneScreen(pane) {
      const shownModel = paneModels.get(pane) ?? opts.globalModel;
      return `❯ ready\nTurn idle · Model ${shownModel} · Queue ${backlog.length} · Bg 0\n`;
    },
    async injectPriorityHandoff(pane, handoffText) {
      // Priority-1 head insertion ahead of all 16+ backlog items.
      const queue = ['HANDOFF_FIRST', ...backlog];
      deliveryOrder.push(...queue);
      paneHandoffs.set(pane, handoffText);
      return {
        ok: true,
        priority: 'handoff-first',
        rank: queue.indexOf('HANDOFF_FIRST'),
        backlogBehind: backlog.length,
        handoffBytes: Buffer.byteLength(handoffText, 'utf8'),
      };
    },
    async verifyLiveTurn(pane, seat, migrationId) {
      const received = paneHandoffs.get(pane) ?? '';
      return {
        ok: received.length > 0 && deliveryOrder[0] === 'HANDOFF_FIRST',
        turnId: `turn-${seat.toLowerCase()}-${migrationId}`,
        acknowledgedHandoff: received.includes('HANDOFF'),
        replySummary: `${seat} acknowledged HANDOFF on ${pane}`,
      };
    },
    async verifyMailRoundtrip(seat, migrationId) {
      return {
        ok: true,
        pingMsgId: `ping-${migrationId}`,
        pongMsgId: `pong-${seat.toLowerCase()}-${migrationId}`,
        elapsedMs: 120 + opts.seed * 10,
      };
    },
  };

  return { supervisor, els, spawnedSpecs, activeLeases, deliveryOrder };
}

interface SeatMigrateDevice {
  readonly seed: number;
  readonly root: string;
  close(): void;
}

export const simWorldDevices: readonly SimWorldDeviceDef<SeatMigrateDevice>[] = [{
  id: 'FAKE-SEAT-MIGRATE-SUPERVISOR',
  title: 'authenticated herdr/PTY supervisor + ELS migration harness with global-model conflict, 16-item backlog, and fault injection',
  create: (ctx) => {
    const root = mkdtempSync(join(tmpdir(), `seat-migrate-sim-s${ctx.seed}-`));
    return {
      seed: ctx.seed,
      root,
      close() { rmSync(root, { recursive: true, force: true }); },
    };
  },
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'E-SEAT-MIGRATE-ONE-COMMAND',
  title: 'els seat migrate migrates codex & eln seats + non-core hand hybrid, pins runtime/model over global llm.model, injects HANDOFF rank 0 ahead of 16 queued items, and fails closed on PID reuse / footer mismatch / missing pin',
  devices: ['FAKE-SEAT-MIGRATE-SUPERVISOR'],
  async run(ctx: SimWorldScenarioContext) {
    const dev = ctx.device<SeatMigrateDevice>('FAKE-SEAT-MIGRATE-SUPERVISOR');
    const globalModel = 'sim-global-conflict-model';
    const codexModel = 'sim-codex-pinned-model';
    const elnModel = 'sim-eln-pinned-model';
    const hybridModel = 'sim-hybrid-pinned-model';
    const secretCanary = `sk-canary-never-leak-seed-${dev.seed}`;
    const backlogSize = 16; // Matches the 11-22 live incident where HANDOFF fell behind 16 queued items.

    try {
      // 1. Test-universe seat #1: codex runtime
      const codexHarness = createSimMigrateHarness({ seat: 'HAND-SIM-CX', seed: dev.seed, globalModel, backlogSize, secretCanary });
      const codexReceipt = await migrateSeat({
        config: {
          seat: 'HAND-SIM-CX',
          runtime: 'codex',
          cwd: join(dev.root, 'seats', 'HAND-SIM-CX'),
          workspace: 'HND',
          model: codexModel,
          envRefs: ['OPENAI_API_KEY'],
        },
        handoffText: `# HANDOFF HAND-SIM-CX seed=${dev.seed}\nContinue work cleanly.`,
        migrationId: `mig-cx-${dev.seed}`,
        supervisor: codexHarness.supervisor,
        els: codexHarness.els,
      });
      if (!codexReceipt.ok || !codexReceipt.footerModelVerified || codexReceipt.handoffInjected?.rank !== 0 || codexReceipt.handoffInjected?.backlogBehind !== backlogSize) {
        return { ok: false, reason: 'codex seat migration failed', diff: JSON.stringify(codexReceipt) };
      }
      if (codexHarness.activeLeases.size !== 0) {
        return { ok: false, reason: 'codex fencing lease leaked', diff: `activeLeases=${codexHarness.activeLeases.size}` };
      }

      // 2. Test-universe seat #2: eln runtime (must pin provider + model & ignore conflicting globalModel)
      const elnHarness = createSimMigrateHarness({ seat: 'HAND-SIM-ELN', seed: dev.seed, globalModel, backlogSize, secretCanary });
      const elnReceipt = await migrateSeat({
        config: {
          seat: 'HAND-SIM-ELN',
          runtime: 'eln',
          cwd: join(dev.root, 'seats', 'HAND-SIM-ELN'),
          workspace: 'HND',
          provider: 'anthropic',
          model: elnModel,
          envRefs: ['ANTHROPIC_API_KEY'],
        },
        handoffText: `# HANDOFF HAND-SIM-ELN seed=${dev.seed}\nResume queue cleanly.`,
        migrationId: `mig-eln-${dev.seed}`,
        supervisor: elnHarness.supervisor,
        els: elnHarness.els,
      });
      if (!elnReceipt.ok || !elnReceipt.footerModelVerified || elnReceipt.pinnedProvider !== 'anthropic' || elnReceipt.handoffInjected?.rank !== 0 || !elnReceipt.mailRoundtrip?.ok) {
        return { ok: false, reason: 'eln seat migration failed', diff: JSON.stringify(elnReceipt) };
      }
      if (JSON.stringify(elnReceipt).includes(secretCanary)) {
        return { ok: false, reason: 'secret canary leaked into receipt', diff: 'raw secret appeared in receipt' };
      }

      // 3. Non-core hand hybrid migration (real isolated seat-state/HANDOFF.md + seats/<SEAT> directory)
      const stateRoot = join(dev.root, 'seat-state');
      const hybridSeat = 'HAND-HYBRID-SIM';
      mkdirSync(join(dev.root, 'seats', hybridSeat), { recursive: true });
      mkdirSync(join(stateRoot, hybridSeat), { recursive: true });
      writeFileSync(join(stateRoot, hybridSeat, 'HANDOFF.md'), `# HANDOFF ${hybridSeat}\n- Seed ${dev.seed} hybrid handoff.\n`);
      const resolved = resolveCanonicalSeatHandoff(hybridSeat, stateRoot);
      if (!resolved.ok) {
        return { ok: false, reason: 'hybrid canonical handoff resolution failed', diff: resolved.reason };
      }
      const hybridHarness = createSimMigrateHarness({ seat: hybridSeat, seed: dev.seed, globalModel, backlogSize, secretCanary });
      const hybridReceipt = await migrateSeat({
        config: {
          seat: hybridSeat,
          runtime: 'eln',
          cwd: resolved.cwd,
          workspace: 'HND',
          provider: 'anthropic',
          model: hybridModel,
          envRefs: ['ANTHROPIC_API_KEY'],
        },
        handoffText: resolved.handoffText,
        migrationId: `mig-hybrid-${dev.seed}`,
        supervisor: hybridHarness.supervisor,
        els: hybridHarness.els,
      });
      if (!hybridReceipt.ok || !hybridReceipt.liveTurn?.acknowledgedHandoff || !hybridReceipt.mailRoundtrip?.ok) {
        return { ok: false, reason: 'hybrid non-core hand migration failed', diff: JSON.stringify(hybridReceipt) };
      }

      // 4. Fail-closed gate A: PID reuse / unconfirmed exit -> MUST abort, 0 new panes spawned, lease released
      const pidReuseHarness = createSimMigrateHarness({ seat: 'HAND-SIM-PID', seed: dev.seed, globalModel, backlogSize, secretCanary, injectPidReuse: true });
      const pidReuseReceipt = await migrateSeat({
        config: {
          seat: 'HAND-SIM-PID',
          runtime: 'codex',
          cwd: join(dev.root, 'seats', 'HAND-SIM-PID'),
          workspace: 'HND',
          model: codexModel,
        },
        handoffText: '# HANDOFF pid-reuse test',
        migrationId: `mig-pid-${dev.seed}`,
        supervisor: pidReuseHarness.supervisor,
        els: pidReuseHarness.els,
      });
      if (pidReuseReceipt.ok || pidReuseReceipt.abortedAt !== 'stop' || pidReuseReceipt.reason !== 'pid-reuse-detected' || pidReuseHarness.spawnedSpecs.length !== 0 || pidReuseHarness.activeLeases.size !== 0) {
        return { ok: false, reason: 'PID reuse fail-closed check failed', diff: JSON.stringify({ pidReuseReceipt, spawned: pidReuseHarness.spawnedSpecs.length }) };
      }

      // 5. Fail-closed gate B: Footer model mismatch (global model leaked onto footer) -> MUST abort
      const mismatchHarness = createSimMigrateHarness({ seat: 'HAND-SIM-GLM', seed: dev.seed, globalModel, backlogSize, secretCanary, injectFooterMismatch: true });
      const mismatchReceipt = await migrateSeat({
        config: {
          seat: 'HAND-SIM-GLM',
          runtime: 'eln',
          cwd: join(dev.root, 'seats', 'HAND-SIM-GLM'),
          workspace: 'HND',
          provider: 'anthropic',
          model: elnModel,
        },
        handoffText: '# HANDOFF footer-mismatch test',
        migrationId: `mig-glm-${dev.seed}`,
        supervisor: mismatchHarness.supervisor,
        els: mismatchHarness.els,
      });
      if (mismatchReceipt.ok || mismatchReceipt.abortedAt !== 'footer-model' || mismatchReceipt.footerModelVerified) {
        return { ok: false, reason: 'footer model mismatch fail-closed check failed', diff: JSON.stringify(mismatchReceipt) };
      }

      // 6. Fail-closed gate C: Missing runtime/model pin -> MUST refuse before stopping source
      const missingPinReceipt = await migrateSeat({
        config: {
          seat: 'HAND-SIM-NOPIN',
          runtime: 'eln',
          cwd: join(dev.root, 'seats', 'HAND-SIM-NOPIN'),
          workspace: 'HND',
          model: '',
        },
        handoffText: '# HANDOFF missing-pin test',
        migrationId: `mig-nopin-${dev.seed}`,
        supervisor: codexHarness.supervisor,
        els: codexHarness.els,
      });
      if (missingPinReceipt.ok || missingPinReceipt.abortedAt !== 'preflight' || !missingPinReceipt.reason?.startsWith('runtime-pin-missing')) {
        return { ok: false, reason: 'missing runtime pin fail-closed check failed', diff: JSON.stringify(missingPinReceipt) };
      }

      ctx.recorder.event('els:seat-migrate-one-command', {
        seed: dev.seed,
        codexPane: codexReceipt.newPane,
        elnPane: elnReceipt.newPane,
        hybridPane: hybridReceipt.newPane,
        backlogBehind: backlogSize,
        failClosedChecks: ['pid-reuse', 'footer-model-mismatch', 'runtime-pin-missing'],
      });
      return { ok: true };
    } finally {
      dev.close();
    }
  },
}];
