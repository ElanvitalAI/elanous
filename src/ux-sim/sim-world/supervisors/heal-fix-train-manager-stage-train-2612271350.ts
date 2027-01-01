// Replay the real stage-capacity hook and the same train queue across a failed lever's rest expiry.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendRx, loadElanLedgerPolicy, readRx, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { runCoordinatorTickCli, type CoordinatorTickPorts } from '../../../loop-agent/tick-cli.js';
import { createBody as createTrainManagerBody } from '../../../loop-agent/bodies/train-manager.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { readLedger } from '../../../land-graph/land-graph.js';
import type { SubRxResult } from '../../../kit/elan-organ/rx-sub-hook.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { fileQueueStore, isRepairParkedNote, landTrainQueuePath, pickTrain, serveQueue, type QueueLine, type ServeDeps } from '../../../land-graph/train/queue.js';
import { createLoopBreaker } from '../../../land-graph/no-spin/loop-breaker.js';
import { loadNoSpinPolicy } from '../../../land-graph/no-spin/policy.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import { noteRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350',
  title: 'Stage train failure does not stop other cars',
  async run({ universeRoot: root }) {
    const base = Date.parse('2026-12-27T13:50:00.000Z');
    const time = (m: number) => new Date(base + m * 60_000);
    const file = prescriptionsPath(root, 'tc');
    const id = `tc:stage-capacity:stage:train@${time(0).toISOString()}`;
    const row = (name: string, at: Date) => rxRow({ id: name, elan: 'TC', actor: 'TRAIN-MANAGER', kpi: 'train_throughput',
      symptom: 'train 36/50, queue 67', door: 'land-repair-lane', due: time(180).toISOString(), verify: 'train_throughput >= 50', succession: ['COS', 'OP'] }, at, loadElanLedgerPolicy());
    const queueFile = landTrainQueuePath(root);
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(queueFile, Array.from({ length: 67 }, (_, i) => `${201 + i}|head=${'a'.repeat(40)}`).join('\n') + '\n');
    const q = fileQueueStore(queueFile);
    const dir = join(root, 'land-graph');
    writeFileSync(join(dir, 'train.jsonl'), JSON.stringify({ at: time(0).toISOString(), pr: 201, head: 'a'.repeat(40), event: 'train.conflict' }) + '\n');
    writeFileSync(join(dir, 'repair-lane.jsonl'), JSON.stringify({ at: time(0).toISOString(), pr: 201, head: 'a'.repeat(40), result: 'failed', why: 'synthetic repair failed' }) + '\n');
    if (q.read().length !== 67 || q.read()[0]?.pr !== 201 || !q.read()[0]?.note.includes(`head=${'a'.repeat(40)}`))
      return { ok: false, reason: 'conflicted head is not the queued item', diff: JSON.stringify(q.read()) };
    appendRx(file, [row(id, time(0))]);
    const home = join(root, 'loop-agents', 'train-manager');
    let repairAttempts = 0;
    const tickPorts: Partial<CoordinatorTickPorts> = {
      stateRoot: root,
      repairGoalDevice: () => { repairAttempts++; throw new Error('synthetic repair board unavailable'); },
      agentPorts: async card => ({ memory: fileAgentMemory(root, card.id, card.supervisor), llm: null,
        post: () => 1, beat: () => {}, close: () => {} }),
      loadBody: async (_id, env) => createTrainManagerBody(env, { readLedger: () => readLedger(root), listPrs: async () => [], policy: () => null, post: () => null }),
      nodeRunners: () => ({ 'risk-report.respond': async () => 'ok' as const }),
      replacedTab: () => null, inboxPass: async () => null, flushSpeakers: async () => {}, staleSec: () => undefined,
      mail: () => {}, print: () => {}, setExitCode: () => {},
      selfBreachLevers: () => ({}),
    };
    const tick = async (m: number): Promise<SubRxResult> => {
      const result = await runCoordinatorTickCli({ id: 'train-manager' }, { ...tickPorts, now: time(m) });
      if (!result) throw new Error('train-manager tick skipped or failed');
      const door = JSON.parse(readFileSync(join(home, 'rx-levers-last.json'), 'utf8'));
      if (door.at !== time(m).toISOString() || !door.rxLevers || 'error' in door.rxLevers) throw new Error(`train-manager door failed: ${JSON.stringify(door)}`);
      return door.rxLevers;
    };
    for (const m of [1, 2, 3]) {
      const result = await tick(m);
      if (!result.held.some(h => h.rx === id && h.why.includes('already taken 1') && h.why.includes('train.conflict 1'))) return { ok: false, reason: 'stage failure did not identify the queued conflict as already taken', diff: JSON.stringify(result) };
    }
    const stopped = await tick(4);
    const logs = readFileSync(leverLogPath(root, 'TRAIN-MANAGER'), 'utf8').trim().split('\n').map(x => JSON.parse(x));
    if (repairAttempts !== 1 || stopped.pulled.some(p => p.rx === id) || logs.filter(x => x.rx === id && x.result === 'failed').length !== 3 ||
        !stopped.held.some(h => h.rx === id && h.why.includes('no other lever is named') && h.why.includes('no repair goal yet') && h.why.includes('synthetic repair board unavailable')))
      return { ok: false, reason: 'stage train failures or isolated repair refusal were not retained', diff: JSON.stringify({ stopped, logs }) };
    // A second queued head becomes eligible for a fresh pull only at the automatic rest boundary.
    writeFileSync(join(dir, 'train.jsonl'), JSON.stringify({ at: time(62).toISOString(), pr: 202, head: 'a'.repeat(40), event: 'train.conflict' }) + '\n');
    const before = `tc:stage-capacity:stage:train@${time(62).toISOString()}`;
    appendRx(file, [row(before, time(62))]);
    const resting = await tick(62);
    if (!resting.held.some(h => h.rx === before && h.why.includes('no repair goal yet')) || resting.pulled.some(p => p.rx === before) || readRepairWake(root)?.prs.some(w => w.pr === 202))
      return { ok: false, reason: 'stage lever did not remain at rest before expiry', diff: JSON.stringify(resting) };
    const next = `tc:stage-capacity:stage:train@${time(63).toISOString()}`;
    appendRx(file, [row(next, time(63))]);
    const resumed = await tick(63);
    if (!resumed.pulled.some(p => p.rx === id && p.lever === 'land-repair-lane') || !readRepairWake(root)?.prs.some(w => w.pr === 202 && w.head === 'a'.repeat(40)) || readRx(file).find(r => r.id === id)?.status !== 'done' || q.read().length !== 67)
      return { ok: false, reason: 'later stage reading did not resume at rest expiry on the same queue', diff: JSON.stringify(resumed) };
    const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const queue = {
      read: () => q.read(),
      take: (prs: readonly number[]) => { q.transact(before => before.split('\n').filter(l => l.trim() && !prs.includes(Number(l.split('|')[0]))).join('\n') + '\n'); },
      requeue: (lines: readonly QueueLine[]) => { q.transact(before => lines.map(l => `${l.pr}|${l.note}\n`).join('') + before); },
    };
    const landed: number[] = [], events: Record<string, unknown>[] = [];
    let clock = time(64).getTime(), waits = 0, runs = 0;
    const ports: TrainPorts = { main: async () => 'b'.repeat(40), build: async (_base, cs) => ({ commit: 'c'.repeat(40), merged: [...cs], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'green', signature: '' }),
      land: async car => { landed.push(car.pr); return { landed: true, detail: 'merged' }; }, now: () => clock, ledger: e => events.push(e),
      freshness: { inspect: async car => ({ base: '0'.repeat(40), behind: 3, ageH: 1, conflict: car.pr === 201 }),
        pretsc: async () => ({ verdict: 'green', detail: 'green' }),
        divert: row => { noteRepairWake(root, { at: new Date(clock).toISOString(), pr: row.pr, head: row.head, freshness: true }); } } };
    await serveQueue({ queue, resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: [`src/${pr}.ts`], changedLines: 12, priorRefusals: 0, receipt: 'sim' } as Car)), skipped: [] }),
      runTrain: cars => { runs++; return runLandTrain(cars, ports, policy, { root }); }, ledger: e => events.push(e), now: () => clock,
      wait: async () => { waits++; clock += 60_000; }, stop: () => landed.length === 66 || runs > 100 || waits > 500 }, policy);
    const remaining = q.read();
    if (landed.length !== 66 || new Set(landed).size !== 66 || landed.includes(201) || !landed.includes(202) || !landed.includes(267) || remaining.length !== 1 || remaining[0]?.pr !== 201 || !isRepairParkedNote(remaining[0].note) || !events.some(e => e.event === 'train.stale-divert' && e.pr === 201 && e.head === 'a'.repeat(40) && e.why === 'conflict'))
      return { ok: false, reason: 'failed PR did not stay isolated while the other 66 landed', diff: JSON.stringify({ landed, remaining, events }) };
    // Preserve the previous scene's successful external repair-card handoff in its own universe.
    const priorRoot = join(root, 'prior-piece');
    const priorFile = prescriptionsPath(priorRoot, 'tc');
    const priorDir = join(priorRoot, 'land-graph');
    mkdirSync(priorDir, { recursive: true });
    writeFileSync(join(priorDir, 'train.jsonl'), JSON.stringify({ at: time(0).toISOString(), pr: 201, head: 'a'.repeat(40), event: 'train.conflict' }) + '\n');
    writeFileSync(join(priorDir, 'repair-lane.jsonl'), JSON.stringify({ at: time(0).toISOString(), pr: 201, head: 'a'.repeat(40), result: 'failed' }) + '\n');
    appendRx(priorFile, [row(id, time(0))]);
    const priorLevers = { 'land-repair-lane': landRepairLaneLever(liveLandRepairPorts(priorRoot)) };
    const priorRepair: string[] = [];
    const priorTick = (m: number) => subRxTick({ stateRoot: priorRoot, actor: 'TRAIN-MANAGER', now: time(m), levers: priorLevers, organIds: ['tc'], repair: (_cause, evidence) => { priorRepair.push(evidence); return 'SIM-TRAIN-REPAIR'; } });
    for (const m of [1, 2, 3]) {
      const result = priorTick(m);
      if (!result.held.some(h => h.rx === id)) return { ok: false, reason: 'prior piece did not retain three failures', diff: JSON.stringify({ m, result }) };
    }
    const priorStopped = priorTick(4);
    const priorRows = readRx(priorFile);
    if (!priorStopped.carded?.includes(id) || priorRows.find(r => r.id === id)?.status !== 'carded' || !priorRepair[0]?.includes('no other lever is named'))
      return { ok: false, reason: 'prior piece did not retain its repair-card handoff', diff: JSON.stringify({ priorStopped, priorRows, priorRepair }) };
    return { ok: true };
  },
}, {
  id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-TRAIN-2612271350-REST-REMAINING',
  title: 'One identified intake failure rests while later queue entries board',
  async run({ universeRoot: root }) {
    const queueFile = join(root, 'identified-failure', 'hq-lane.queue');
    mkdirSync(join(root, 'identified-failure'), { recursive: true });
    writeFileSync(queueFile, '901|waiting\n');
    const queue = fileQueueStore(queueFile);
    const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const book = join(root, 'identified-failure', 'breaker.json');
    const breaker = createLoopBreaker(() => loadNoSpinPolicy().loop, { file: book });
    const events: Record<string, unknown>[] = [];
    let now = Date.parse('2026-12-27T13:50:00.000Z');
    let readable = false;
    const deps: ServeDeps = {
      queue, breaker, now: () => now, ledger: row => events.push(row), wait: async () => {},
      runTrain: async () => emptyTrainResult(),
      resolve: async prs => ({ cars: prs.filter(pr => pr !== 901 || readable).map(pr => ({ pr, head: 'a'.repeat(40), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'sim' })),
        skipped: prs.includes(901) && !readable ? [{ pr: 901, why: 'PR read failed', transient: true }] : [] }),
    };
    for (let i = 0; i < 3; i++) await pickTrain(deps, policy, new Set(), new Set());
    const until = breaker.blockedUntil('car:901', now);
    if (until !== now + 60_000 || !events.some(e => e.event === 'train.loop-backoff' && e.pr === 901 && e.until === new Date(until).toISOString()))
      return { ok: false, reason: 'identified failure did not record its timed block', diff: JSON.stringify({ events, until }) };
    queue.transact(before => before + Array.from({ length: 67 }, (_, i) => `${1001 + i}|waiting\n`).join(''));
    const progressed: number[] = [];
    for (let i = 0; i < 100 && progressed.length < 67; i++) {
      const cars = await pickTrain(deps, policy, new Set(), new Set());
      progressed.push(...cars.map(c => c.pr));
    }
    if (progressed.length !== 67 || new Set(progressed).size !== 67 || progressed.includes(901) || queue.read().map(q => q.pr).join(',') !== '901')
      return { ok: false, reason: 'later queue entries did not progress while the failed entry rested', diff: JSON.stringify({ progressed, queue: queue.read() }) };
    const restored = createLoopBreaker(() => loadNoSpinPolicy().loop, { file: book });
    now = until - 1;
    if (restored.blockedUntil('car:901', now) !== until) return { ok: false, reason: 'block did not survive restart', diff: String(until) };
    now = until;
    readable = true;
    const after = await pickTrain({ ...deps, breaker: restored }, policy, new Set(), new Set());
    if (after.map(c => c.pr).join(',') !== '901' || queue.read().length !== 0)
      return { ok: false, reason: 'identified entry did not board automatically at expiry', diff: JSON.stringify({ after, queue: queue.read() }) };
    return { ok: true };
  },
}];
