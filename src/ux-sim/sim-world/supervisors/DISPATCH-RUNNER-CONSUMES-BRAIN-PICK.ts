import { rejects } from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { loadScaleState } from '../../../kit/loop-scale-out/index.js';
import { readCapsuleReceipts } from '../../../kit/loop-scale-out/capsule-executor.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { budget } from '../../../kit/tick-clock/index.js';
import { lintAgentDir } from '../../../loop-agent/v3/agent-yaml.js';
import { KIND_RUNNERS, elanOrganObserveWith } from '../../../loop-agent/v3/kind-runners.js';
import { runListedTick } from '../../../loop-agent/v3/listed-tick.js';
import { type ScaleDispatchPorts, scaleDispatchOnce } from '../../../loop-agent/v3/scale-dispatch.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import type { SimWorldScenario } from '../types.js';

const dispatchScene: SimWorldScenario = {
  id: 'DISPATCH-RUNNER-CONSUMES-BRAIN-PICK',
  title: 'TC reassignment breach requests one lease beyond routine demand',
  async run(ctx) {
    const graphs = join(import.meta.dir, '../../../../graphs');
    const agent = lintAgentDir(join(graphs, 'loop-agents/tc-super-agent'), { triggersDir: join(graphs, 'triggers') }).compiled;
    if (!agent?.scale || !agent.elan?.brain) throw new Error('Missing TC scale or brain policy');
    const stateRoot = ctx.universeRoot;
    const home = join(stateRoot, 'loop-agents', agent.id);
    mkdirSync(home, { recursive: true });
    const start = Date.parse('2026-12-20T00:00:00Z');
    let nowMs = start;
    const release = join(stateRoot, 'release');
    mkdirSync(release, { recursive: true });
    const board = new Database(join(release, 'features.sqlite'));
    board.exec(`CREATE TABLE features (id TEXT PRIMARY KEY, owner TEXT);
      CREATE TABLE assignments (feature_id TEXT, version TEXT, status TEXT, owner TEXT, updated_at TEXT, priority TEXT);
      CREATE TABLE release_schedules (version TEXT, cut_at TEXT);
      INSERT INTO release_schedules VALUES ('0.4.20', '2026-12-21T00:00:00.000Z')`);
    const wait = (cell: string, since = nowMs) => {
      board.run('INSERT INTO features VALUES (?, ?)', [cell, agent.address]);
      board.run("INSERT INTO assignments VALUES (?, '0.4.20', 'yellow', NULL, ?, 'P1')", [cell, new Date(since).toISOString()]);
    };
    const executed: string[] = [];
    let room = 0;
    let hostReads = 0;
    let refused = false;
    let cards = 0;
    let stopAfterLeaseSave = false;
    const scalePorts: ScaleDispatchPorts = {
      registryDir: stateRoot,
      hosts: () => {
        hostReads++;
        return [
          { name: `worker-${ctx.seed}-a`, healthy: true, freeSlots: room },
          { name: `worker-${ctx.seed}-b`, healthy: true, freeSlots: room },
        ];
      },
      budgetGate: { authorize: () => refused ? { ok: false, reason: 'monthly cap reached' } : { ok: true } },
      postCard: () => { cards++; },
      afterLeaseSave: () => { if (stopAfterLeaseSave) throw new Error('Stopped right after saveScaleState'); },
      runner: { run: async ({ invocation }) => {
        executed.push(invocation.args[invocation.args.indexOf('--prompt') + 1]!);
        return { ok: true, exitCode: 0, summary: 'Synthetic door completed' };
      } },
    };
    const observe = elanOrganObserveWith({ mail: () => undefined, liveness: () => false,
      organs: () => loadOrgans(undefined, undefined, []).flatMap(row => row.spec ? [row.spec] : []) });
    const dispatch = KIND_RUNNERS['loop-scale-out.dispatch']!;
    const pick = { action: 'scale-dispatch', target: 'self', why: 'Reassign waiting work' };
    const key = 'scale-dispatch:self';
    const prompts: string[] = [];
    const tick = async (minutes: number) => {
      nowMs = start + minutes * 60_000;
      const idle = async () => ({ summary: {}, text: 'Idle', acted: false });
      return runListedTick({ agentId: agent.id, compiled: agent, stateRoot, home, level: 'live', supervisor: 'OP',
        wall: budget('none', {}), startedMs: nowMs, nowMs, now: () => new Date(nowMs),
        scalePorts,
        runners: { ...KIND_RUNNERS, 'elan-organ.observe': observe, 'risk-report.respond': idle },
        deps: async () => {
          if (stopAfterLeaseSave) throw new Error('Process stopped after saveScaleState');
          if (minutes === 36) throw new Error('Organ pass interrupted');
          return { agentId: agent.id, existence: agent.address, build: () => null,
            contract: { write: () => {}, missing: () => {} },
            brain: () => ({ complete: async (_system, user) => {
              prompts.push(user);
              return { model: agent.elan!.brain!.model, text: JSON.stringify({ picks: [pick], missing: [] }) };
            } }),
          };
        },
      });
    };
    try {
      // Seed 5 aged items + 1 orphan worker row at t=0, stop right after lease save, then let them expire before tick(35)
      // so production liveScaleDispatch writes last-scale.json with reassignments > capsule_reassignments_max.
      for (let i = 0; i < 5; i++) wait(`SEED-${i}`, start - 15 * 60_000);
      room = 3;
      stopAfterLeaseSave = true;
      await tick(0);
      stopAfterLeaseSave = false;
      const orphanReg = new WorkerRegistryStore(join(stateRoot, 'worker-registry.sqlite'), () => new Date(start));
      try {
        orphanReg.upsertHost({ name: `worker-${ctx.seed}-a` });
        orphanReg.registerWorker({ id: `${agent.id}-orphan-seed`, kind: 'cli', goal: 'orphan-seed', parent: agent.id, host: `worker-${ctx.seed}-a`, isolation: 'isolated-session' });
      } finally { orphanReg.close(); }
      room = 0;
      const decision = await tick(35);
      const scaleAfterBreach = JSON.parse(readFileSync(join(home, 'last-scale.json'), 'utf8')) as { reassignments?: number };
      board.run("DELETE FROM assignments WHERE feature_id LIKE 'SEED-%'");
      await dispatch({ stateRoot, agentId: agent.id, nowMs, scalePorts });

      nowMs = start + 36 * 60_000;
      // One active worker covers the age target. Only the pick can start the second item.
      room = 1;
      const registry = new WorkerRegistryStore(join(stateRoot, 'worker-registry.sqlite'), () => new Date(nowMs));
      try {
        scaleDispatchOnce({ agent, registry, nowMs, ...scalePorts, supplyLanes: () => null, kindCaps: () => ({}),
          incoming: () => [{ id: 'ACTIVE', cell: 'ACTIVE', kind: 'generic', head: '0.4.20',
            enqueuedAtMs: nowMs, estDurationMs: 1000, estCostUsd: 0 }] });
      } finally { registry.close(); }
      const input = { stateRoot, agentId: agent.id, nowMs, scalePorts };
      const requested = { ...input, picks: [{ ...pick, at: new Date(nowMs).toISOString() }] };
      board.exec('ALTER TABLE assignments RENAME TO unavailable');
      const unreadable = await dispatch(requested);
      board.exec('ALTER TABLE unavailable RENAME TO assignments');
      const empty = await dispatch(requested);
      wait('CONTROL');
      const routine = await dispatch(input);
      // Only the listed walk can discover REQUESTED. It must also reconcile away the withdrawn control.
      board.run("UPDATE assignments SET status = 'green' WHERE feature_id = 'CONTROL'");
      wait('REQUESTED');
      const picksFile = () => JSON.parse(readFileSync(join(home, 'elan-picks.json'), 'utf8'));
      await rejects(dispatch({ ...input, picks: [pick] }), /requires a stamped pick/);
      const stamp = picksFile().at;
      const next = await tick(36);
      const pending = picksFile();
      const db = new WorkerRegistryStore(join(stateRoot, 'worker-registry.sqlite'));
      const saved = (() => {
        try { return loadScaleState(db, agent.id)?.lastDispatchPick; } finally { db.close(); }
      })();
      const node = next.walked.runs.find(r => r.node === 'dispatch');
      const result = node?.picked?.[key];
      const receipts = readCapsuleReceipts(join(home, 'capsule-receipts.jsonl'));
      wait('WAITING');
      const beforeRetry = hostReads;
      const retry = await tick(36.5);
      const retryHostReads = hostReads - beforeRetry;
      const replay = retry.walked.runs.find(r => r.node === 'dispatch');
      const afterRetry = executed.slice();
      const { marks } = JSON.parse(readFileSync(join(home, 'elan-state.json'), 'utf8'));
      const outcome = JSON.parse(marks['elan:outcomes']).at(-1);
      const settled = picksFile();
      input.nowMs = requested.nowMs = nowMs;
      const checkHold = async (ports: ScaleDispatchPorts, cell: string) => {
        const run = await dispatch({ ...requested, scalePorts: ports });
        const db = new WorkerRegistryStore(join(stateRoot, 'worker-registry.sqlite'));
        try {
          const state = loadScaleState(db, agent.id);
          return { result: run.picked?.[key], acted: run.acted, retained: state?.queue.some(q => q.cell === cell),
            active: state?.active.length };
        } finally { db.close(); }
      };
      const breaker = await checkHold({ ...scalePorts, breakerProbe: () => 0 }, 'WAITING');
      const lane = await checkHold({ ...scalePorts, supplyLanes: () => [{ name: 'test', healthy: true, cap: 0 }] }, 'WAITING');
      room = 0;
      const blocked = await dispatch(requested);
      room = 2;
      refused = true;
      const first = await dispatch(requested);
      const second = await dispatch(requested);
      refused = false;
      wait('SECOND', start);
      const normal = await dispatch(input);
      // Fill the parallel cap on other hosts, leaving room on the requesting host.
      const max = agent.scale.maxParallel;
      const fill = new WorkerRegistryStore(join(stateRoot, 'worker-registry.sqlite'), () => new Date(nowMs));
      try {
        scaleDispatchOnce({ agent, registry: fill, nowMs, ...scalePorts, supplyLanes: () => null, kindCaps: () => ({}),
          hosts: () => Array.from({ length: max }, (_, i) => ({ name: `extra-${i}`, healthy: true, freeSlots: 1 })),
          incoming: () => Array.from({ length: max - 1 }, (_, i) => ({ id: `busy-${i}`, cell: `busy-${i}`, kind: 'generic',
            head: '0.4.20', enqueuedAtMs: start, estDurationMs: 1000, estCostUsd: 0 })) });
      } finally { fill.close(); }
      wait('CAPPED');
      const parallel = await checkHold(scalePorts, 'CAPPED');
      const observed = { scaleAfterBreach, retryHostReads, stamp, pending, saved, outcome, settled, parallel, breaker, lane, unreadable: unreadable.picked?.[key], empty: empty.picked?.[key],
        failure: next.elanPass, replay: replay?.picked?.[key], afterRetry, prompts: prompts.length, picks: decision.picks, routine: routine.acted, result,
        node: node?.text, receipts: receipts.map(r => [r.shardKey, r.signed, r.door]), blocked: blocked.picked?.[key], cards, first: first.picked?.[key],
        second: second.picked?.[key], normal: normal.acted, normalPicked: normal.picked, executed };
      ctx.recorder.event('dispatch.pick', observed);
      const ok = prompts.some(p => p.includes('capsule_reassignments') && p.includes('scale-dispatch'))
        && (scaleAfterBreach.reassignments ?? 0) > agent.policies.capsule_reassignments_max!
        && decision.picks.includes('scale-dispatch self') && routine.acted === false
        && parallel.active === max && [parallel, breaker, lane].every(h => h.retained && h.acted === false
          && h.result?.ok === false && h.result.line.includes('No eligible lease'))
        && observed.unreadable?.ok === false && observed.unreadable.line.includes('unavailable')
        && observed.empty?.ok === false && observed.empty.line.includes('No queued work')
        && JSON.stringify(next.elanPass) === JSON.stringify({ error: 'Organ pass interrupted' })
        && stamp === new Date(start + 35 * 60_000).toISOString()
        && pending.at === stamp && pending.picks[0]?.action === pick.action && pending.leases === 1
        && saved?.at === stamp && saved?.shardKey === 'REQUESTED@0.4.20'
        && outcome?.key === key && ['done', 'no-effect'].includes(outcome.result)
        && (settled.at !== stamp || !settled.picks.length)
        && !!retry.elanPass && !('error' in Object(retry.elanPass))
        && result?.line.includes('REQUESTED@0.4.20') && observed.replay?.ok && observed.replay.line === result?.line && replay?.acted === false
        && retryHostReads === 0 && afterRetry.join() === 'REQUESTED@0.4.20'
        && result?.ok && node?.acted && receipts.length === 1 && receipts[0]?.shardKey === 'REQUESTED@0.4.20'
        && receipts[0].signed && receipts[0].door === 'mission-hand'
        && observed.blocked?.ok === false && observed.blocked.line.includes('No eligible lease') && !blocked.acted
        && cards === 1 && [observed.first, observed.second].every(r => r?.ok === false && r.line.includes('monthly cap reached'))
        && normal.acted && normal.picked === undefined && executed.join() === 'REQUESTED@0.4.20,WAITING@0.4.20,SECOND@0.4.20';
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally { board.close(); }
  },
};

export const simWorldScenarios = [dispatchScene, { ...dispatchScene, id: 'GOAL-REPAIR-48655-PROOF' }];
