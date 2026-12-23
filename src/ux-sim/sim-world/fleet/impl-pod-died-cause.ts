// FLEET-IMPL-POD-DIED-EARLY — pod-died records termination cause (signal · rc · memory/time limit) in the run ledger
// and routes each cause through distinct recovery handling.
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyEnvelope } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy } from '../../../kit/fleet-conductor/graph-nodes.js';
import { buildImplementReport } from '../../../self-implement/off-diff-evidence.js';
import { classifyPodDiedCause, formatImplementExitTag, handlePodDiedByCause, readPodDiedCause, type PodDiedCause, type PodDiedHandlingAction } from '../../../self-implement/pod-died-cause.js';
import { loadRunLedger, runLedgerDir } from '../../../self-implement/run-ledger.js';
import { readRunStopRecord } from '../../../self-implement/run-stop.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

interface DeathCaseSpec {
  readonly label: string;
  readonly runId: string;
  readonly exitCode: number | null;
  readonly exitSignal: NodeJS.Signals | null;
  readonly stopReason?: string;
  readonly rssBytes?: number;
  readonly driverRssLimitMb?: number | null;
  readonly expectedCause: Partial<PodDiedCause> & { readonly kind: PodDiedCause['kind'] };
  readonly expectedAction: PodDiedHandlingAction;
  readonly expectedRequeueWithoutAttempt: boolean;
}

const CASES: readonly DeathCaseSpec[] = [
  {
    label: 'signal-sigterm',
    runId: 'run-sim-pod-signal',
    exitCode: null,
    exitSignal: 'SIGTERM',
    expectedCause: { kind: 'signal', signal: 'SIGTERM' },
    expectedAction: 'retry-after-signal',
    expectedRequeueWithoutAttempt: true,
  },
  {
    label: 'nonzero-rc',
    runId: 'run-sim-pod-rc2',
    exitCode: 2,
    exitSignal: null,
    expectedCause: { kind: 'rc', rc: 2 },
    expectedAction: 'inspect-child-failure',
    expectedRequeueWithoutAttempt: false,
  },
  {
    label: 'limit-memory',
    runId: 'run-sim-pod-oom',
    exitCode: null,
    exitSignal: 'SIGKILL',
    stopReason: 'rss exceeded limit',
    rssBytes: 2_000 * 1024 * 1024,
    driverRssLimitMb: 512,
    expectedCause: { kind: 'limit', limit: 'memory', signal: 'SIGKILL' },
    expectedAction: 'retry-higher-memory',
    expectedRequeueWithoutAttempt: true,
  },
  {
    label: 'limit-time',
    runId: 'run-sim-pod-timeout',
    exitCode: null,
    exitSignal: 'SIGTERM',
    stopReason: 'goal timeout: over 90 min',
    expectedCause: { kind: 'limit', limit: 'time', signal: 'SIGTERM' },
    expectedAction: 'salvage-and-split',
    expectedRequeueWithoutAttempt: false,
  },
];

async function runDeathCase(universeRoot: string, spec: DeathCaseSpec) {
  const repo = join(universeRoot, `repo-${spec.label}`);
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(repo, '.git'), { recursive: true });
  let childHandle: ChildProcess | null = null;
  let observedStateDir = '';
  const host: ChildHarnessHost = {
    git: (_cwd, args) => {
      if (args[0] === 'worktree' && args[1] === 'add') mkdirSync(args[4]!, { recursive: true });
      if (args[0] === 'worktree' && args[1] === 'remove') rmSync(args.at(-1)!, { recursive: true, force: true });
      return args[0] === 'rev-parse' ? 'base0000\n' : '';
    },
    start: (_argv, _cwd, env) => {
      observedStateDir = env.ELANOUS_STATE_DIR!;
      const ledgerDir = runLedgerDir(observedStateDir);
      mkdirSync(ledgerDir, { recursive: true });
      writeFileSync(join(ledgerDir, `${spec.runId}.jsonl`), `${JSON.stringify({
        timestamp: '2026-12-09T00:00:00.000Z',
        runId: spec.runId,
        event: 'run-origin',
        data: { launch: { entrance: 'self-implement', actor: env.ELANOUS_LOOP_NAME, viaQueue: false } },
      })}\n`);
      if (spec.stopReason && spec.rssBytes !== undefined) {
        // Real detached process so terminateTree probes child.pid, honors SIGTERM trap, and escalates to SIGKILL.
        const real = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], {
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        childHandle = real;
        return real;
      }
      const emitter = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: (sig?: string) => boolean; pid?: number };
      emitter.stdout = new EventEmitter();
      emitter.stderr = new EventEmitter();
      emitter.kill = () => {
        setTimeout(() => {
          emitter.stdout.emit('data', Buffer.from('codex turn screen output without terminal\n'));
          emitter.emit('close', spec.exitCode, spec.exitSignal);
        }, 2);
        return true;
      };
      childHandle = emitter as unknown as ChildProcess;
      queueMicrotask(() => emitter.emit('spawn'));
      if (!spec.stopReason) {
        setTimeout(() => {
          emitter.stdout.emit('data', Buffer.from('codex turn screen output without terminal\n'));
          if (spec.label === 'signal-sigterm') emitter.stderr.emit('data', Buffer.from(`first line\nerror: no graph for ${TOKEN}\n`));
          emitter.emit('close', spec.exitCode, spec.exitSignal);
        }, 2);
      }
      return emitter as unknown as ChildProcess;
    },
    rssBytes: () => spec.rssBytes ?? null,
  };
  const fleetPolicy = loadWorkerFleetPolicy();
  const baseDriver = fleetPolicy.drivers['child-harness']!;
  const driverPolicy = spec.driverRssLimitMb !== undefined
    ? { ...baseDriver, cost: { ...baseDriver.cost, rssMb: spec.driverRssLimitMb } }
    : baseDriver;
  const driver = createChildHarnessFleetDriver(host, {
    salvagePushPolicy: null,
    rulesGatePolicy: null,
    afterDone: null,
    stopGraceMs: spec.stopReason && spec.rssBytes !== undefined ? 20 : 0,
  });
  const spawned = await driver.spawn({
    goal: `reproduce ${spec.label}`,
    owner: 'sim',
    params: { repo },
  }, driverPolicy, () => {}, fleetPolicy);
  if (spec.stopReason && childHandle) {
    await driver.stop!(spawned.ref, spec.stopReason);
  }
  await driver.cleanup!(spawned.ref, driverPolicy);
  const entries = observedStateDir ? (loadRunLedger(spec.runId, runLedgerDir(observedStateDir)) ?? []) : [];
  const stopEntry = entries.find((entry) => entry.event === 'stop');
  const stopRecord = stopEntry ? readRunStopRecord(stopEntry) : undefined;
  const terminationCause = stopEntry ? readPodDiedCause(stopEntry) : undefined;
  const handling = terminationCause ? handlePodDiedByCause(terminationCause) : undefined;
  return { end: driver.end(spawned.ref), stopRecord, terminationCause, handling, ledgerCount: entries.length };
}

const TOKEN = `ghp_${'a1B2'.repeat(9)}`; // a made-up token: only its shape matters

export const implPodDiedCauseScene: SimWorldScenario = {
  id: 'FLEET-IMPL-POD-DIED-EARLY',
  title: 'pod-died records termination cause (signal, rc, limit) in run ledger with per-cause handling',
  async run(ctx) {
    const conductorPolicy = loadFleetConductorPolicy();
    for (const spec of CASES) {
      const outcome = await runDeathCase(join(ctx.universeRoot, spec.label), spec);
      ctx.recorder.event('fleet.impl-pod-died-cause', {
        label: spec.label,
        stopClass: outcome.stopRecord?.class ?? null,
        terminationCause: outcome.terminationCause ?? null,
        action: outcome.handling?.action ?? null,
        requeueWithoutAttempt: outcome.handling?.requeueWithoutAttempt ?? null,
        endReason: outcome.end?.reason ?? null,
      });
      if (!outcome.stopRecord || outcome.stopRecord.class !== 'pod-died') {
        return { ok: false, diff: `${spec.label}: expected pod-died stop record, got ${JSON.stringify(outcome.stopRecord)}`, reason: 'missing pod-died stop record' };
      }
      const tc = outcome.terminationCause;
      if (!tc || tc.kind !== spec.expectedCause.kind
        || (spec.expectedCause.signal !== undefined && tc.signal !== spec.expectedCause.signal)
        || (spec.expectedCause.rc !== undefined && tc.rc !== spec.expectedCause.rc)
        || (spec.expectedCause.limit !== undefined && tc.limit !== spec.expectedCause.limit)) {
        return { ok: false, diff: `${spec.label}: expected terminationCause ${JSON.stringify(spec.expectedCause)}, got ${JSON.stringify(tc)}`, reason: 'wrong terminationCause in ledger' };
      }
      if (!outcome.handling || outcome.handling.action !== spec.expectedAction
        || outcome.handling.requeueWithoutAttempt !== spec.expectedRequeueWithoutAttempt) {
        return { ok: false, diff: `${spec.label}: expected action=${spec.expectedAction}, got ${JSON.stringify(outcome.handling)}`, reason: 'wrong per-cause handling' };
      }
      if (spec.label === 'signal-sigterm' && !/^graph run printed no terminal \(exit SIGTERM\) · last error line: error: no graph for ghp_\*+$/.test(outcome.end?.reason ?? '')) {
        return { ok: false, diff: `${spec.label}: expected the signal and the last error line, without its secret, in end.reason, got ${outcome.end?.reason}`, reason: 'why the child died is dropped from end.reason' };
      }
    }

    const baseReport = buildImplementReport('codex screen dump only', {
      changed: false,
      toolCalls: 33,
      reached: false,
      timedOut: false,
    });
    const exitTag = formatImplementExitTag({ exitCode: 1, exitSignal: 'SIGTERM', exitReason: 'child-exit', reached: false });
    const summaryWithExit = exitTag ? `${baseReport.summary} [${exitTag}]` : baseReport.summary;
    if (!summaryWithExit.includes('signal=SIGTERM') || !summaryWithExit.includes('rc=1') || !summaryWithExit.includes('exitReason=child-exit')) {
      return { ok: false, diff: `formatImplementExitTag dropped termination facts: ${summaryWithExit}`, reason: 'screen dump lacked exit facts' };
    }

    const unknownCause = classifyPodDiedCause({});
    const unknownHandling = handlePodDiedByCause(unknownCause);
    const envelopeClass = classifyEnvelope('incomplete blocked · graph run printed no terminal (exit SIGTERM)', conductorPolicy);
    ctx.recorder.event('fleet.impl-pod-died-fallback', { unknownCause, unknownAction: unknownHandling.action, envelopeClass });
    if (unknownCause.kind !== 'unknown' || unknownHandling.action !== 'needs-owner') {
      return { ok: false, diff: `expected unknown -> needs-owner, got ${JSON.stringify({ unknownCause, unknownHandling })}`, reason: 'unknown cause handling mismatch' };
    }
    if (envelopeClass.cls !== 'pod-died' || envelopeClass.action !== 'retry') {
      return { ok: false, diff: `expected conductor autopsy pod-died/retry, got ${JSON.stringify(envelopeClass)}`, reason: 'conductor autopsy missed pod-died' };
    }

    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [implPodDiedCauseScene];
