// HEAL-FIX-TRAIN-MANAGER-STAGE-LAND-2612300758 — retain an unreadable train failure signal.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendRx, loadElanLedgerPolicy, rxRow } from '../../../kit/elan-ledger/index.js';
import { prescriptionsPath } from '../../../kit/elan-organ/coordinator-observe.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { judgeStageJam, loadStageJamPolicy } from '../../../kit/elan-organ/stage-jam.js';
import { repairWakePath } from '../../../kit/smart-merge/repair-lane.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { fileQueueStore, landTrainQueuePath, serveQueue, type QueueLine } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-MANAGER-STAGE-LAND-2612300758',
  title: 'Retain unreadable stage-land failure evidence',
  async run({ universeRoot: root }) {
    const policy = loadStageJamPolicy('tc');
    if (!policy) return { ok: false, reason: 'stage-jam policy unavailable', diff: 'Expected a stage-jam policy for tc; got none' };
    const reading = judgeStageJam(policy, { lands_per_hour: 39, land_queue_depth: 139 }, { lands_per_hour: 50 });
    if (reading.stage !== 'land' || reading.cause?.owner !== 'TRAIN-MANAGER' || reading.cause.id !== 'land-queue-jam' || reading.verify !== 'lands_per_hour >= 50' || JSON.stringify(reading.evidence) !== JSON.stringify(['lands_per_hour 39 < 50 (target:lands_per_hour)', 'land_queue_depth 139 >= 10'])) return { ok: false, reason: 'stage-land readings not recognised', diff: JSON.stringify(reading) };
    const now = new Date('2026-12-30T07:58:00.000Z');
    const id = 'tc:stage-capacity:stage:land@2026-12-30T07:58:00.000Z';
    const file = prescriptionsPath(root, 'tc');
    appendRx(file, [rxRow({ id, elan: 'TC', kpi: 'lands_per_hour', symptom: 'land 39/50 · queue 139', actor: 'TRAIN-MANAGER', door: 'land-repair-lane', due: '2026-12-30T10:58:00.000Z', verify: 'lands_per_hour >= 50', succession: ['TC'] }, now, loadElanLedgerPolicy())]);
    const dir = join(root, 'land-graph'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'train.jsonl'), '{broken\n');
    const lever = landRepairLaneLever(liveLandRepairPorts(root));
    for (let i = 0; i < 3; i++) {
      const tick = subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date(now.getTime() + i * 60_000), organIds: ['tc'], repair: () => 'SIM-REPAIR', levers: { 'land-repair-lane': lever } });
      if (!tick.held.some(h => h.rx === id && h.why.includes('train ledger unreadable'))) return { ok: false, reason: 'broken train ledger failure was hidden', diff: JSON.stringify(tick) };
    }
    const log = readFileSync(leverLogPath(root, 'TRAIN-MANAGER'), 'utf8');
    if (log.split('\n').filter(s => s.includes('train ledger unreadable') && s.includes('"result":"failed"')).length !== 3) return { ok: false, reason: 'three failure signals were not retained', diff: log };
    const other = 'tc:stage-capacity:stage:land@2026-12-30T08:01:00.000Z';
    appendRx(file, [rxRow({ id: other, elan: 'TC', kpi: 'lands_per_hour', symptom: 'another land task', actor: 'TRAIN-MANAGER', door: 'land-repair-lane', due: '2026-12-30T10:58:00.000Z', verify: 'lands_per_hour >= 50', succession: ['TC'] }, new Date(now.getTime() + 180_000), loadElanLedgerPolicy())]);
    const setConflict = (at: Date, pr: number) => writeFileSync(join(dir, 'train.jsonl'), `${JSON.stringify({ at: at.toISOString(), event: 'train.conflict', pr, head: 'a'.repeat(40), why: 'conflict' })}\n`);
    const next = new Date(now.getTime() + 180_000); setConflict(next, 902);
    let releases = 0;
    const during = subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: next, organIds: ['tc'], repair: () => { releases++; return 'SIM-REPAIR'; }, levers: { 'land-repair-lane': lever } });
    if (!during.held.some(h => h.rx === id) || releases !== 0) return { ok: false, reason: 'failed task was not held without manual release', diff: JSON.stringify({ during, releases }) };
    // Drive the real queue and train graph while the prescription is resting. Only GitHub/build/check/land are fake devices.
    const trainPolicy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    trainPolicy.intake.workers = 1;
    const queueFile = landTrainQueuePath(root);
    mkdirSync(join(root, 'land-graph', 'train'), { recursive: true });
    writeFileSync(queueFile, [901, 902, ...Array.from({ length: 137 }, (_, i) => 1000 + i)].map(pr => `${pr}|head=${'a'.repeat(40)}`).join('\n') + '\n');
    const queue = fileQueueStore(queueFile);
    const landed: number[] = [], events: Record<string, unknown>[] = [];
    let clock = next.getTime(), waits = 0;
    const sum = await serveQueue({
      queue: {
        read: () => queue.read(),
        take: prs => { queue.transact(before => before.split('\n').filter(l => l.trim() && !prs.includes(Number(l.split('|')[0]))).join('\n') + '\n'); },
        requeue: (lines: readonly QueueLine[]) => { queue.transact(before => lines.map(l => `${l.pr}|${l.note}\n`).join('') + before); },
      },
      resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: 'a'.repeat(40), files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: 'GREEN' })), skipped: [] }),
      runTrain: async (cars, hooks) => runLandTrain(cars, {
        now: () => clock,
        main: async () => 'b'.repeat(40),
        build: async (_main, batch) => ({ commit: 'c'.repeat(40), merged: [...batch], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'fake check passed' }),
        land: async car => { landed.push(car.pr); return { landed: true, detail: 'fake remote accepted' }; },
        ledger: row => { events.push(row); },
        freshness: {
          inspect: async car => ({ base: '0'.repeat(40), behind: 3, ageH: 1, conflict: car.pr === 901 }),
          pretsc: async () => ({ verdict: 'green', detail: 'fake check passed' }),
          divert: () => {},
        },
      }, trainPolicy, { root: join(root, 'train-run'), ...hooks }),
      ledger: row => { events.push(row); },
      wait: async () => { waits++; clock += 60_000; await new Promise<void>(resolve => setImmediate(resolve)); },
      now: () => clock,
      stop: () => landed.includes(902) || waits > 100,
    }, trainPolicy);
    const remaining = queue.read();
    if (!sum.landed.includes(902) || !landed.includes(902) || !remaining.some(line => line.pr === 901 && line.note.includes('parked: repair-lane'))) return { ok: false, reason: 'unrelated queued PR did not land while the conflicting PR was parked', diff: JSON.stringify({ sum, remaining, events }) };
    if (sum.landed.length + remaining.length !== 139 || new Set([...sum.landed, ...remaining.map(line => line.pr)]).size !== 139) return { ok: false, reason: 'queue lost or duplicated a PR', diff: JSON.stringify({ sum, remaining }) };
    if (during.pulled.length !== 1 || during.pulled[0]?.rx !== other) return { ok: false, reason: 'unrelated stage-land prescription was held by the shared failure scope', diff: JSON.stringify({ held: during.held, queueLanded: landed.includes(902), parked: remaining.some(line => line.pr === 901) }) };
    const wake = JSON.parse(readFileSync(repairWakePath(root), 'utf8')) as { prs: { pr: number }[] };
    if (!wake.prs.some(p => p.pr === 902)) return { ok: false, reason: 'unrelated PR was not woken', diff: JSON.stringify(wake) };
    const before = subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date(now.getTime() + 62 * 60_000 - 1), organIds: ['tc'], repair: () => { releases++; return 'SIM-REPAIR'; }, levers: { 'land-repair-lane': lever } });
    if (!before.held.some(h => h.rx === id) || releases !== 0) return { ok: false, reason: 'hold ended before expiry', diff: JSON.stringify({ before, releases }) };
    const after = new Date(now.getTime() + 62 * 60_000); setConflict(after, 903);
    const expired = subRxTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: after, organIds: ['tc'], repair: () => { releases++; return 'SIM-REPAIR'; }, levers: { 'land-repair-lane': lever } });
    if (!expired.pulled.some(p => p.rx === id) || releases !== 0) return { ok: false, reason: 'failed task did not automatically resume at expiry', diff: JSON.stringify({ expired, releases }) };
    const afterWake = JSON.parse(readFileSync(repairWakePath(root), 'utf8')) as { prs: { pr: number }[] };
    if (!afterWake.prs.some(p => p.pr === 903)) return { ok: false, reason: 'resumed task did not wake a PR', diff: JSON.stringify(afterWake) };
    return { ok: true };
  },
}];
