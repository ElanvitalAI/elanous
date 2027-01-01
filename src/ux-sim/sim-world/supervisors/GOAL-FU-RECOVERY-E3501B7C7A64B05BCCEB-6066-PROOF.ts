// 칸: FU-RECOVERY-E3501B7C7A64B05BCCEB-6066 · SCENE-AUTHOR-AD5A731473614FFA16E9AA0B
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { lookAtVerdicts } from '../../../kit/gate-desk/verdict-wait.js';
import { withAct } from '../../../kit/flow-step/index.js';
import { simWorldScenarios as liveScenarios } from './gate-body-end-to-verdict.js';
import { liveDeskStore, loadJobKinds, deskRegistryHosts } from '../../../kit/gate-desk/live.js';
import { gateDeskScaleWith } from '../../../loop-agent/v3/kind-runners.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { parkServerFrom, parkedServer } from '../../../worker/spot-park.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger } from '../../../loops/trigger-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

async function operational(root: string, now: number, recorder: import('../types.js').SimWorldScenarioContext['recorder']) {
  const oldState = process.env.ELANOUS_STATE_DIR, oldLedger = process.env.RESOURCE_FACTS_LEDGER;
  process.env.ELANOUS_STATE_DIR = root;
  const ledger = process.env.RESOURCE_FACTS_LEDGER = join(root, 'resource-ledger.jsonl');
  try {
    for (const host of ['avoid', 'busy', 'draining', 'full']) {
      const added = writeHost({ op: 'add', host, by: 'loop:guardian', reason: 'synthetic host', health: 'ready', addTags: ['role:gate'] }, { ledgerPath: ledger, now: new Date(now) });
      if (added.result !== 'applied') return { error: 'host registration', added };
    }
    resetResourceFactsCache();
    const registered = [...deskRegistryHosts(now)].sort();
    parkServerFrom(root, 'draining', new Date(now).toISOString(), now, now + 1);
    parkedServer(root, 'draining', now);
    const registry = openTriggerRegistry(root);
    try { registerTrigger(registry, readTriggerDecl('graphs/triggers/host-readiness.yaml', process.cwd()), { now: new Date(now) }); } finally { registry.close(); }
    const store = liveDeskStore(root), kinds = loadJobKinds();
    const cheap = submit(store, kinds, { kind: 'cheap-check', by: 'sim', params: { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40) } }, now).job;
    store.write({ ...cheap, status: 'running', host: 'busy', startedAt: new Date(now).toISOString(), runner: { host: 'sim', pid: process.pid } });
    const queued = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'c'.repeat(40), main: 'd'.repeat(40), avoid_hosts: 'avoid', head_move_not_measured: '1' } }, now).job;
    const attempts: { body: string; key: string; delivered: boolean }[] = [];
    let failTell = true;
    const tick = gateDeskScaleWith({ mailbox: () => ({}),
      tellServers: (body, key) => { attempts.push({ body, key, delivered: !failTell }); return !failTell; },
      boundary: { room: () => [{ host: 'avoid', free: 2, slotCap: 2 }, { host: 'busy', free: 2, slotCap: 2 }, { host: 'draining', free: 2, slotCap: 2 }, { host: 'full', free: 0, slotCap: 2 }], laneCap: () => null, sameHead: () => () => null, launch: () => { throw new Error('held job must not launch'); } },
    });
    // source: src/ux-sim/sim-world/supervisors/gate-body-end-to-verdict.ts
    const run = async (minutes: number) => {
      const at = now + minutes * 60_000;
      store.write({ ...cheap, status: 'running', host: 'busy', startedAt: new Date(at).toISOString(), runner: { host: 'sim', pid: process.pid } });
      return (await tick({ stateRoot: root, nowMs: at })).summary as any;
    };
    const first = await run(20), second = await run(50), refused = await run(80);
    failTell = false;
    const recovered = await run(81), repeated = await run(82), later = await run(802), laterRecheck = await run(832), laterRepair = await run(862);
    const observed = { registered, first: first.verdict, waiting: first.dispatch?.waiting, second: second.verdict, refused: refused.verdict, recovered: recovered.verdict, repeated: repeated.verdict, later: later.verdict, laterRecheck: laterRecheck.verdict, laterRepair: laterRepair.verdict, attempts, failures: failures(root), job: store.read(queued.key)?.status };
    recorder.event('gate-verdict.multi-host-live', observed);
    return observed;
  } finally {
    if (oldState === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldState;
    if (oldLedger === undefined) delete process.env.RESOURCE_FACTS_LEDGER; else process.env.RESOURCE_FACTS_LEDGER = oldLedger;
    resetResourceFactsCache();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-E3501B7C7A64B05BCCEB-6066-PROOF',
  title: 'Gate verdict preserves avoided, running cheap check and draining spot',
  async run(ctx) {
    const now = Date.parse('2026-12-23T12:00:00Z');
    const store = fileDeskStore(ctx.universeRoot, () => now);
    const kinds = parseJobKinds(readFileSync(resolve('graphs/policies/job-kinds.yaml'), 'utf8'));
    const cheap = submit(store, kinds, { kind: 'cheap-check', by: 'sim', params: { pr: '1', head: 'a'.repeat(40), main: 'b'.repeat(40) } }, now - 60_000).job;
    store.write({ ...cheap, status: 'running', host: 'busy', startedAt: new Date(now - 60_000).toISOString(), runner: { host: 'sim', pid: null } });
    const queued = submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr: '2', head: 'c'.repeat(40), main: 'd'.repeat(40), avoid_hosts: 'avoid', head_move_not_measured: '1' } }, now - 1_200_000).job;
    const report = dispatchOnce(store, kinds, {
      nowMs: now, runnerHost: 'hq', alive: () => true, kill: () => {},
      launch: () => { throw new Error('held check must not launch'); },
      room: () => [{ host: 'avoid', free: 2, slotCap: 2 }, { host: 'busy', free: 2, slotCap: 2 }, { host: 'draining', free: 2, slotCap: 2 }, { host: 'full', free: 0, slotCap: 2 }],
      registryHosts: () => new Set(['avoid', 'busy', 'draining', 'full']),
      spotSignal: host => host === 'draining' ? 'park' : undefined,
    });
    // source: src/ux-sim/sim-world/supervisors/goal-fu-recovery-d8bf98dff6d562aa8be7-4825-proof.ts
    const policy = { lateMs: 1_200_000, settleMs: 1_800_000, restMs: 21_600_000, idsMax: 200, repairsMax: 2, windowMs: 3_600_000 };
    const jobs = store.open(), lanes = [{ lane: 'pregate', roomZero: { overloaded: 3 } }];
    const first = lookAtVerdicts(jobs, report, lanes, null, policy, new Date(now));
    const step = first.steps[0];
    const settled = step ? lookAtVerdicts(jobs, report, lanes, withAct(first.row, step), policy, new Date(now + 1_800_000)) : null;
    const next = settled ? lookAtVerdicts(jobs, report, lanes, settled.row, policy, new Date(now + 1_800_001)) : null;
    const waiting = report.waiting?.find(row => row.key === queued.key);
    const observed = { waiting, first: first.steps, settled: settled?.undo, next: next?.steps, job: store.read(queued.key)?.status };
    ctx.recorder.event('gate-verdict.avoided-draining', observed);
    const checks = [
      ['dispatch reasons', waiting?.code === 'no lane room' && waiting.why === 'avoid: avoided, busy: cheap check running, draining: spot draining, full: room-0 (available 0, need 1)'],
      ['capacity request preserves evidence', step?.code === 'no lane room' && step.way === 'gate-room-request' && step.why === 'avoid: avoided, busy: cheap check running, draining: spot draining, full: room-0 (available 0, need 1) (pregate:overloaded=3)'],
      ['job remains queued and recheck follows', store.read(queued.key)?.status === 'queued' && settled?.undo.length === 1 && next?.steps[0]?.code === 'no lane room' && next.steps[0]?.way === 'closed-hosts-recheck'],
    ] as const;
    const failed = checks.find(([, ok]) => !ok);
    if (failed) return simWorldFailure(failed[0], JSON.stringify(observed));
    const liveObserved = await operational(join(ctx.universeRoot, 'multi-host-live'), now, ctx.recorder);
    if ('error' in liveObserved) return simWorldFailure('live host setup failed', JSON.stringify(liveObserved));
    const why = 'avoid: avoided, busy: cheap check running, draining: spot draining, full: room-0 (available 0, need 1)';
    const liveChecks = [
      ['registered hosts', JSON.stringify(liveObserved.registered) === JSON.stringify(['avoid', 'busy', 'draining', 'full'])],
      ['live dispatch', liveObserved.waiting?.length === 1 && liveObserved.waiting[0]?.code === 'no lane room' && liveObserved.waiting[0]?.why === why && liveObserved.job === 'queued'],
      ['failed request advances to recheck', liveObserved.first.results.length === 1 && liveObserved.first.results[0]?.way === 'gate-room-request' && liveObserved.first.results[0]?.ok === false && liveObserved.first.steps[0]?.why === why && liveObserved.second.results.length === 1 && liveObserved.second.results[0]?.way === 'closed-hosts-recheck' && liveObserved.second.results[0]?.ok === true && liveObserved.second.steps[0]?.why === why],
      ['failed notification retried', liveObserved.refused.results.length === 1 && liveObserved.refused.results[0]?.way === 'repair' && liveObserved.refused.results[0]?.ok === false && liveObserved.refused.results[0]?.why === 'the owner of the servers could not be told' && liveObserved.recovered.results.length === 1 && liveObserved.recovered.results[0]?.way === 'repair' && liveObserved.recovered.results[0]?.ok === true],
      ['later notification and repair suppressed', liveObserved.later.results[0]?.way === 'gate-room-request' && liveObserved.later.results[0]?.ok === false && liveObserved.laterRecheck.results[0]?.way === 'closed-hosts-recheck' && liveObserved.laterRecheck.results[0]?.ok === true && liveObserved.laterRepair.results.length === 1 && liveObserved.laterRepair.results[0]?.way === 'repair' && liveObserved.laterRepair.results[0]?.ok === true && liveObserved.laterRepair.results[0]?.why === 'the owner of the servers has it already'],
      ['one successful notification and no repair', JSON.stringify(liveObserved.attempts) === JSON.stringify([{ body: '1 checks wait for a server since 2026-12-23T12:00Z (80 min): avoid: avoided, busy: cheap check running, draining: spot draining, full: room-0 (available 0, need 1)', key: 'checks-wait-for-a-server:2026-12-23T12:00', delivered: false }, { body: '1 checks wait for a server since 2026-12-23T12:00Z (81 min): avoid: avoided, busy: cheap check running, draining: spot draining, full: room-0 (available 0, need 1)', key: 'checks-wait-for-a-server:2026-12-23T12:00', delivered: true }]) && liveObserved.failures.length === 0 && liveObserved.repeated.results.length === 0],
    ] as const;
    ctx.recorder.event('gate-verdict.multi-host-checks', { checks: liveChecks });
    const failedLive = liveChecks.find(([, ok]) => !ok);
    if (failedLive) return simWorldFailure(failedLive[0], JSON.stringify(liveObserved));
    const live = liveScenarios.find(s => s.id === 'GATE-BODY-END-TO-VERDICT');
    if (!live) return simWorldFailure('live gate proof missing');
    const result = await live.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'live-gate-proof') });
    if (!result || result.ok !== true) return simWorldFailure('live gate proof failed', JSON.stringify(result));
    return { ok: true };
  },
}];
