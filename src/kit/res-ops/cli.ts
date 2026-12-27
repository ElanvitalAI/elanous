// RES-OPS-SCRIPTS-ABSORB (0.4.2 P1):
// Single CLI entrypoint called by the zero-logic thin wrappers under `scripts/res-ops/*.ts`.
import { readFileSync } from 'node:fs';
import type { HostExecDeps } from '../host-exec/index.js';
import type { ResOpsScriptId } from './actor-ledger.js';
import { runHostMaintDrain, runHostMaintRestore, type HostMaintState } from './host-maint.js';
import { runHostMaintMeshCheck, runHostMaintMeshRepair } from './host-maint-mesh.js';
import { evaluatePoolGate, type PoolGateMemberProbe, type PoolGateMemberState } from './pool-gate.js';
import { loadResOpsScriptMap } from './registry.js';
import { collectResUtil, type HostUtilSample } from './res-util.js';
import { runTrainManagerTick, type TrainLaneSnapshot } from './train-manager.js';
import { evaluateVmAuto, type HostProbeSample, type VmAutoState } from './vm-auto.js';

function flag(argv: readonly string[], name: string): string | undefined {
  const idx = argv.indexOf(name);
  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

export async function runResOpsCli(scriptId: ResOpsScriptId, argv: readonly string[], hostExecDeps?: HostExecDeps): Promise<number> {
  const map = loadResOpsScriptMap();
  const entry = map.scripts.find((s) => s.scriptId === scriptId);
  if (!entry) {
    console.error(`res-ops: unknown scriptId ${scriptId}`);
    return 2;
  }
  if (argv.includes('--describe')) {
    console.log(JSON.stringify(entry));
    return 0;
  }
  const stateRoot = flag(argv, '--state-dir');
  const actor = flag(argv, '--actor') ?? process.env.ELANOUS_TRACK ?? '';
  const dryRun = argv.includes('--dry-run');
  if (!stateRoot) {
    console.error(`res-ops ${scriptId}: --state-dir <dir> is required`);
    return 2;
  }

  try {
    if (scriptId === 'host-maint') {
      const mode = flag(argv, '--mode') ?? 'drain';
      const host = flag(argv, '--host') ?? '';
      if (mode === 'mesh-check' || mode === 'mesh-repair') {
        const peer = flag(argv, '--peer');
        if (!host || !peer || dryRun) {
          console.error(`res-ops host-maint: ${mode} requires --host <worker> and --peer <worker> and executes live`);
          return 2;
        }
        const res = mode === 'mesh-repair'
          ? runHostMaintMeshRepair({ stateRoot, actor, host, peer }, hostExecDeps)
          : runHostMaintMeshCheck({ stateRoot, actor, host, peer }, hostExecDeps);
        console.log(JSON.stringify(res));
        return res.ok ? 0 : 1;
      }
      const configPath = flag(argv, '--config') ?? '';
      const rosterPath = flag(argv, '--roster') ?? '';
      if (mode === 'restore') {
        const previous: HostMaintState = {
          host,
          wasDrained: flag(argv, '--was-drained') === '1',
          rosterPrev: flag(argv, '--roster-prev') === 'no' ? 'no' : 'yes',
        };
        const res = runHostMaintRestore({ stateRoot, actor, host, configPath, rosterPath, previous, dryRun });
        console.log(JSON.stringify(res));
        return res.ok ? 0 : 1;
      }
      const res = runHostMaintDrain({
        stateRoot,
        actor,
        host,
        configPath,
        rosterPath,
        isPrimaryHqHost: argv.includes('--primary-hq'),
        failoverReceiptPath: flag(argv, '--failover-receipt'),
        dryRun,
      });
      console.log(JSON.stringify(res));
      return res.ok ? 0 : 1;
    }

    const inputFile = flag(argv, '--input');
    const payload = inputFile ? (JSON.parse(readFileSync(inputFile, 'utf8')) as Record<string, unknown>) : {};

    if (scriptId === 'vm-auto') {
      const res = evaluateVmAuto({
        stateRoot,
        actor,
        nowMs: typeof payload.nowMs === 'number' ? payload.nowMs : Date.now(),
        inWindow: Boolean(payload.inWindow),
        probes: (payload.probes as HostProbeSample[] | undefined) ?? [],
        state: (payload.state as VmAutoState | undefined) ?? { since: {}, idleSince: {} },
        policy: map.policies.vmAuto,
        dryRun,
      });
      console.log(JSON.stringify(res));
      return 0;
    }

    if (scriptId === 'pool-gate') {
      const res = evaluatePoolGate({
        stateRoot,
        actor,
        nowMs: typeof payload.nowMs === 'number' ? payload.nowMs : Date.now(),
        drillWindow: Boolean(payload.drillWindow),
        currentPodPool: (payload.currentPodPool as string[] | undefined) ?? [],
        probes: (payload.probes as PoolGateMemberProbe[] | undefined) ?? [],
        state: (payload.state as Record<string, PoolGateMemberState> | undefined) ?? {},
        policy: map.policies.poolGate,
        fallbackSpec: typeof payload.fallbackSpec === 'string' ? payload.fallbackSpec : undefined,
        dryRun,
      });
      console.log(JSON.stringify(res));
      return res.ok ? 0 : 1;
    }

    if (scriptId === 'res-util') {
      const res = collectResUtil({
        stateRoot,
        actor,
        samples: (payload.samples as HostUtilSample[] | undefined) ?? [],
        policy: map.policies.resUtil,
        dryRun,
      });
      console.log(JSON.stringify(res));
      return 0;
    }

    const res = runTrainManagerTick({
      stateRoot,
      actor,
      nowMs: typeof payload.nowMs === 'number' ? payload.nowMs : Date.now(),
      lanes: (payload.lanes as TrainLaneSnapshot[] | undefined) ?? [],
      queuedPrs: (payload.queuedPrs as number[] | undefined) ?? [],
      policy: map.policies.trainManager,
      dryRun,
    });
    console.log(JSON.stringify(res));
    return res.ok ? 0 : 1;
  } catch (error) {
    console.error(`res-ops ${scriptId}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}
