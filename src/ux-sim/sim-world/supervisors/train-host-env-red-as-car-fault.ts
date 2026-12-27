import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { finishShard, repeatedUnmeasuredHosts, runShard, type LivePaths } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { readResourceLedger, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const spot = 'spot-aws-12200340-57b207d0';
const car: Car = { pr: 48434, head: 'car', files: ['src/car.ts'], changedLines: 5, priorRefusals: 0, receipt: 'GREEN' };
const diagnostic = (file: string) => `TSC_ERR src/ux-sim/mock-seat-pty-${file}.ts(130,73): error TS2307: Cannot find module 'node-pty' or its corresponding type declarations.`;
const out = [diagnostic('frame'), diagnostic('sequence'), `TSC_PREFLIGHT result=failed new_errors=2 host=${spot}`].join('\n');

export async function replay() {
  const root = mkdtempSync(join('/tmp', 'train-host-env-'));
  try {
    const paths = { repo, stateRoot: root, ledgerFile: join(root, 'train.jsonl') } as LivePaths;
    const policy = parseLandTrainPolicy(readFileSync(join(repo, 'graphs/policies/land-train.yaml'), 'utf8'));
    policy.check.shards = ['tsc'];
    const attempts: string[] = [];
    const events: Record<string, unknown>[] = [];
    const ports: TrainPorts = {
      now: () => Date.parse('2026-12-19T23:44:00Z'),
      main: async () => 'main',
      build: async (_, cars) => ({ commit: 'HEAD', merged: [...cars], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'main green' }),
      shards: {
        pool: async () => [{ host: spot, spot: true }, { host: 'gate2', spot: false }],
        async run(kind, host, commit, _, cars) {
          attempts.push(host.host);
          const r = host.spot && cars.length ? { rc: 1, out } : { rc: 0, out: 'passed' };
          return finishShard(paths, kind, host, host.host, cars, false, 600000, 40, r, commit);
        },
      },
      land: async () => ({ landed: true, detail: 'sim', mergeSha: 'merged' }),
      ledger: e => events.push(e),
      predictor: () => ({ cars: {}, paths: {} }),
      freshness: {
        inspect: async () => ({ base: 'base', behind: policy.freshness.pretscBehind, ageH: 1, conflict: false }),
        pretsc: async () => ({ verdict: 'green', detail: 'green' }),
        divert: () => events.push({ event: 'divert' }),
      },
    };
    const result = await runLandTrain([car], ports, policy, { root });
    const excluded = repeatedUnmeasuredHosts(readFileSync(paths.ledgerFile, 'utf8'), 'tsc', [car], false, Date.now(), policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60);
    // E2/E3 use the same shard boundary. Neither a manifest edit nor a mixed red can blame the host.
    for (const [files, output] of [
      [['package.json'], out], [['bun.lock'], out], [car.files, out.replaceAll('node-pty', 'undeclared-example')],
      [car.files, out.replace(diagnostic('sequence'), 'TSC_ERR src/car.ts(1,2): error TS2322: incompatible type')],
    ] as const) {
      const red = finishShard(paths, 'tsc', { host: spot, spot: true }, spot,
        [{ ...car, files: files ? [...files] : null }], false, 600000, 40, { rc: 1, out: output }, 'HEAD');
      if (red.verdict !== 'red') return { ok: false as const, reason: 'car fault masked', diff: red.detail };
    }
    const observations = readResourceLedger(resourceLedgerPath(root));
    const first = events.find(e => e.event === 'train.shard');
    if (first?.verdict !== 'unmeasured' || !String(first.detail).includes('node-pty') || !excluded.has(spot)
      || attempts.join() !== [spot, 'gate2'].join() || observations.length !== 1
      || !result.landed.length || result.culprits.length || events.some(e => ['divert', 'train.stale-divert'].includes(String(e.event)))) {
      return { ok: false as const, reason: 'host fault replay', diff: JSON.stringify({ attempts, first, observations, result }) };
    }
    // Single-gate recovery: after a host/native-module failure, the gate is benched within the window
    // and automatically re-tested once the window expires so a repaired module recovers the car.
    const singleRoot = join(root, 'single-gate');
    mkdirSync(singleRoot, { recursive: true });
    const singlePaths = { repo, stateRoot: singleRoot, ledgerFile: join(singleRoot, 'train.jsonl'), tools: singleRoot } as LivePaths;
    const windowMs = (policy.check.hostUnmeasuredBench?.windowMin ?? policy.check.timeoutSec / 60) * 60_000;
    let clock = Date.parse('2026-12-19T23:44:00Z');
    const singleResources = {
      ranked: ['gate2'], slots: null,
      get facts() {
        return [{
          host: 'gate2', source: 'ledger' as const, health: 'healthy' as const, registryHealth: 'ready' as const,
          roles: ['gate' as const], preemptible: false, hq: false, paid: false, paidApproved: false,
          priority: 0, ncpu: 32, load1: 0, loadAt: new Date(clock).toISOString(), memAvailGb: 64, note: null,
          readiness: { verdict: 'ready' as const, failed: [], at: new Date(clock).toISOString() },
        }];
      },
    };
    let fixed = false;
    let ran = 0;
    const runSingle = () => runShard(singlePaths, policy, 'ratchet', { host: 'gate2', spot: false }, 'HEAD', 'main', [car], undefined, undefined, {
      gates: ['gate2'], resources: singleResources, now: () => clock,
      execute: async () => {
        ran += 1;
        return fixed
          ? { rc: 0, out: 'RATCHET_HOST host=gate2 sec=1 result=passed rc=0' }
          : { rc: 1, out: [diagnostic('frame'), 'RATCHET_PREFLIGHT result=failed', 'RATCHET_HOST host=gate2 sec=1 result=failed rc=1'].join('\n') };
      },
    });
    const r1 = await runSingle();
    clock += 60_000;
    fixed = true;
    const r2 = await runSingle();
    clock += windowMs;
    const r3 = await runSingle();
    if (r1.signature !== 'ratchet:host-env:native-module' || r2.verdict !== 'unmeasured' || ran !== 2 || r3.verdict !== 'green') {
      return { ok: false as const, reason: 'single gate recovery', diff: JSON.stringify({ r1, r2, r3, ran }) };
    }
    return { ok: true as const };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-HOST-ENV-RED-AS-CAR-FAULT-SHARD', title: 'Declared node-pty missing on spot rehosts #48434 without a stale divert', run: replay,
}];
