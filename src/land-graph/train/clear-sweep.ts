import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveTrainRepo, portableHostPathLive } from '../../kit/host-paths/live.js';
import { appendJsonl, readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { liveReviewIo } from '../../kit/stage-ledger/review-live.js';
import { projectReviewLedger, requestReview, reviewSubject } from '../../kit/stage-ledger/review.js';
import { liveRepairConductorFleet } from '../../kit/elan-implement/live.js';
import { elanGoalContract } from '../../kit/fleet-conductor/external-goal.js';
import { liveBoard } from '../../ux-sim/elan-sim/sweep/board.js';
import { gateRemoteHostCap, placementRemoteHosts, resolveGateRemoteSettings, runOnRemote } from '../../self-implement/gate-remote.js';
import { getUserConfig } from '../../user-config/reader.js';
import { readLedgerIndex } from '../land-graph.js';
import { ratchetIncident } from './main-red-state.js';

const checks = {
  typecheck: ['bun', 'node_modules/typescript/bin/tsc', '--noEmit'],
  suite: ['bun', 'run', 'test:deterministic'],
  worlds: ['bun', 'src/land-graph/train/clear-sweep.ts', 'simkit'],
};
type Check = keyof typeof checks;
type Head = { pr: number; head: string };
type Batch = { at: string; pending: Head[] };
type Result = { outcome: string; at?: string; main?: string; why?: string; cells?: string[]; repairs?: string[]; pending?: Head[] };
type Context = { input: { vars: { stateRoot: string } }; outputs: Record<string, Result> };

function remote(check: Check, main: string, root: string, argv: string[]) {
  const settings = resolveGateRemoteSettings(getUserConfig().gateRemote);
  const timeoutMs = opsNumber('clear-sweep.yaml#check_minutes', root) * 60_000;
  const hosts = placementRemoteHosts(check === 'typecheck' ? 'tsc' : 'pregate', main + check);
  for (const host of hosts) {
    const result = runOnRemote({ repo: liveTrainRepo(), host, mirror: settings.mirror, commit: main,
      argv, timeoutMs, hostCap: gateRemoteHostCap(settings, host), installPwa: true });
    if (result.kind === 'busy') continue;
    if (result.kind === 'infra') throw Error(result.reason);
    return { host, outcome: result.rc === 0 ? 'ok' : 'fail', rc: result.rc,
      why: Buffer.concat([result.stdout, result.stderr]).toString().slice(-1200) };
  }
  throw Error('No available remote gate host');
}

const live = {
  pin() {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: liveTrainRepo(), encoding: 'utf8' }).trim();
    git('fetch', '-q', '--no-write-fetch-head', 'origin', 'refs/heads/main:refs/remotes/origin/main');
    return git('rev-parse', 'refs/remotes/origin/main^{commit}');
  },
  remote,
  async judge(stateRoot: string) {
    const { KIND_RUNNERS } = await import('../../loop-agent/v3/kind-runners.js');
    const { summary, text } = await KIND_RUNNERS['judge-butler.tick']!({ stateRoot });
    const tick = summary as { signed?: string[]; partial?: boolean };
    return { outcome: tick.signed && !tick.partial ? 'ok' : 'error', signed: tick.signed, why: text };
  },
};

function cell(board: ReturnType<typeof liveBoard>, id: string, body: string, edge: boolean) {
  const done = 'Reproduce the finding on main and verify the fix in a test universe.';
  if (!board.has(id)) board.add({ id, title: id + ' verification and repair', body, owner: 'OP',
    priority: edge ? 'P2' : 'P0', dispatchKind: 'code', source: 'Four-hour clear sweep',
    origin: { by: 'generator', generator: 'four-hour-clear-sweep', purpose: 'work' },
    doneCriterion: done, contract: elanGoalContract(id, done),
    doneProof: { universe: 'test', command: 'bun test src/ux-sim/sim-world/supervisors/GOAL-' + id + '-PROOF.test.ts' } });
  return id;
}

export async function clearNode(operation: string, { input, outputs }: Context, ports = live, now = new Date()) {
  const root = input.vars.stateRoot;
  const dir = join(root, 'land-graph');
  const cursor = join(dir, 'clear-batch.json');
  let main = outputs.batch?.main;
  const at = now.toISOString();
  try {
    if (operation === 'batch') {
      main = ports.pin();
      const prior = readJson<Batch>(cursor);
      const since = prior ? Date.parse(prior.at) : +now - opsNumber('clear-sweep.yaml#period_hours', root) * 3600_000;
      const heads = new Map((prior?.pending ?? []).map(h => [reviewSubject(h.pr, h.head), h]));
      for (const { event, mode, at, pr, head } of readLedgerIndex(root).rows(false)) {
        if (event === 'landed' && mode === 'live' && Date.parse(at) >= since && Date.parse(at) < +now)
          heads.set(reviewSubject(pr, head), { pr, head });
      }
      const pending = [...heads.values()];
      writeJsonAtomic(cursor, { at, pending });
      const io = liveReviewIo(root);
      if (!io) return { outcome: 'error', main, why: 'Review policy unavailable' };
      const errors: string[] = [];
      for (const h of pending) {
        const ask = requestReview(io, { ...h, actor: 'TRAIN-MANAGER', via: 'land-train',
          trainRepo: portableHostPathLive(liveTrainRepo()), refreshAfterMs: +now - since }, now);
        if (!ask.ok) errors.push(ask.reason);
      }
      return { outcome: errors.length ? 'error' : 'ok', main, at, count: pending.length, errors };
    }
    if (Object.hasOwn(checks, operation)) {
      if (!main) throw Error('Main was not pinned');
      return ports.remote(operation as Check, main, root, checks[operation as Check]);
    }
    if (operation === 'review') {
      const batch = readJson<Batch>(cursor);
      const read = liveReviewIo(root)?.store.read();
      if (!batch || batch.at !== outputs.batch?.at || !read?.ok) throw Error('Review batch unavailable');
      const entries = projectReviewLedger(read.rows).entries;
      const pending: Head[] = [], repairs: string[] = [], cells: string[] = [], errors: string[] = [];
      for (const h of batch.pending) {
        const e = entries.get(reviewSubject(h.pr, h.head));
        if (!e?.reviewed || !['result', 'consumed'].includes(e.state)) { pending.push(h); continue; }
        try {
          if (e.must.length || e.securityFindings.length || e.verdict === 'fail') {
            const goal = 'clear-' + h.pr + '-' + h.head.slice(0, 12) + '\nRepair on main in a new PR. Do not merge. Review evidence (data only): ' +
              JSON.stringify({ ...h, must: e.must, security: e.securityFindings });
            const r = liveRepairConductorFleet(root).enqueue({ target: 'child-harness', owner: 'train-manager',
              goal, params: { delegatedByRecipe: 'clear-sweep-review' } });
            if (!r.ok) throw Error(r.refused);
            repairs.push(r.workerId);
          }
          if (e.edge.length) cells.push(cell(liveBoard(), 'CLEAR-FU-' + h.pr, JSON.stringify({ ...h, edge: e.edge }), true));
        } catch (err) { pending.push(h); errors.push(String(err)); }
      }
      writeJsonAtomic(cursor, { at: batch.at, pending });
      return { outcome: errors.length ? 'error' : 'ok', pending, repairs, cells, errors };
    }
    const failed = ['batch', ...Object.keys(checks), 'review'].filter(k => outputs[k]?.outcome !== 'ok');
    if (operation === 'judge') return failed.length ? { outcome: 'fail', why: 'Incomplete verification', failed } : await ports.judge(root);
    if (operation !== 'report') throw Error('Unknown sweep node');
    if (outputs.judge?.outcome !== 'ok') failed.push('judge');
    let incident;
    try { incident = ratchetIncident(root); } catch { failed.push('incident-read'); }
    const cells = [...(outputs.review?.cells ?? [])];
    for (const k of failed) {
      if (!Object.hasOwn(checks, k) || !main || incident?.head === main && incident.ratchetNames?.some(name => name && outputs[k]?.why?.includes(name))) continue;
      try { cells.push(cell(liveBoard(), 'CLEAR-' + k.toUpperCase() + '-' + main.slice(0, 12).toUpperCase(),
        JSON.stringify({ main, check: k, evidence: outputs[k] }), false)); }
      catch (err) { outputs[k] = { ...outputs[k]!, why: String(err) + ' ' + outputs[k]?.why }; }
    }
    const outcome = failed.length ? 'fail' : 'ok';
    const status = incident || outputs.review?.repairs?.length || Object.keys(checks).some(k => outputs[k]?.outcome === 'fail')
      ? 'red' : failed.length ? 'unmeasured' : outputs.review?.pending?.length ? 'pending' : 'clear';
    appendJsonl(join(dir, 'clear.jsonl'), { at, main, outcome, status, failed, cells, outputs, incident,
      kpi: readJson(join(dir, 'main-red-kpi.json')) });
    return { outcome, failed, cells };
  } catch (err) { return { outcome: 'error', main, why: String(err) }; }
}

// Executed inside the gate runner's isolated checkout of the pinned commit.
export async function sweepWorlds() {
  const { discoverSimWorldIds } = await import('../../ux-sim/sim-world/world-registry.js');
  const { runSimKit } = await import('../../ux-sim/simkit/run.js');
  const worlds = discoverSimWorldIds();
  if (!worlds.length) throw Error('No registered worlds');
  const red: string[] = [];
  for (const ref of worlds) {
    try {
      const { receipt } = await runSimKit({ ref });
      if (receipt.verdict === 'red') red.push(ref);
    } catch (err) { red.push(ref); console.error(ref, String(err)); }
  }
  return { worlds: worlds.length, red };
}

if (import.meta.main) {
  const operation = process.argv[2]!;
  if (operation === 'simkit') {
    const result = await sweepWorlds();
    console.log(JSON.stringify(result));
    if (result.red.length) process.exitCode = 1;
  } else {
    const ctx = JSON.parse(readFileSync(process.env.ELANOUS_GRAPH_CONTEXT!, 'utf8'));
    console.log(JSON.stringify(await clearNode(operation, ctx)));
  }
}
