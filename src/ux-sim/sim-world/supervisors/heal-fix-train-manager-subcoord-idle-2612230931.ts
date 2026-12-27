// Partial evidence: repair wake capacity must not discard unrelated queued work.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { observeCoordinatorOrgan, prescriptionsPath, type OrganMailPort } from '../../../kit/elan-organ/coordinator-observe.js';
import { readRx } from '../../../kit/elan-ledger/index.js';
import { subRxTick } from '../../../kit/elan-organ/rx-sub-hook.js';
import { leverLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { landRepairLaneLever, liveLandRepairPorts } from '../../../kit/elan-organ/rx-levers-bodies.js';
import { readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-TRAIN-MANAGER-SUBCOORD-IDLE-2612230931',
  title: 'Preserve queued repair work when the wake is full',
  async run({ universeRoot: root }) {
    const dir = join(root, 'land-graph'); mkdirSync(dir, { recursive: true });
    const at = '2026-12-23T09:00:00.000Z', head = 'a'.repeat(40);
    const queued = Array.from({ length: 49 }, (_, i) => ({ pr: i + 1, head, at }));
    writeFileSync(join(dir, 'repair-wake.json'), JSON.stringify({ at, prs: queued }));
    writeFileSync(join(dir, 'train.jsonl'), [51, 52].map(pr => JSON.stringify({ at, pr, head, event: 'train.conflict' })).join('\n') + '\n');
    const pull = landRepairLaneLever(liveLandRepairPorts(root));
    const first = pull({} as never, new Date('2026-12-23T09:01:00Z'));
    const wake = readRepairWake(root)?.prs ?? [];
    if (wake.length !== 50 || !queued.every(q => wake.some(w => w.pr === q.pr)) || !wake.some(w => w.pr === 51) || wake.some(w => w.pr === 52))
      return { ok: false, reason: 'capacity discarded queued work or admitted beyond the limit', diff: JSON.stringify({ first, wake }) };
    if (!first.ok || !first.why.includes('capacity')) return { ok: false, reason: 'partial admission did not report capacity', diff: JSON.stringify(first) };
    writeFileSync(join(dir, 'train.jsonl'), JSON.stringify({ at, pr: 52, head, event: 'train.conflict' }) + '\n');
    const again = pull({} as never, new Date('2026-12-23T09:02:00Z'));
    if (again.ok || !again.why.includes('capacity') || readRepairWake(root)?.prs.length !== 50)
      return { ok: false, reason: 'full wake did not retain work and report failure', diff: JSON.stringify(again) };
    // Recorded TC readings enter through the real coordinator and prescription hook.
    const incident = join(root, 'incident');
    const t0 = Date.parse('2026-12-23T09:00:00.000Z');
    const time = (m: number) => new Date(t0 + m * 60_000);
    const mail: OrganMailPort = { unread: () => [], reply: () => {}, ack: () => {}, notify: () => true, fileGoal: c => c };
    const observe = (m: number) => observeCoordinatorOrgan({ stateRoot: incident, agentId: 'tc-super-agent', now: time(m), actPort: false, mail,
      stageFacts: () => ({ facts: { lands_per_hour: 16, greens_per_hour: 10, judge_queue_median_wait: 100 }, ageMin: 1 }),
      stageTargets: () => ({ lands_per_hour: 50, greens_per_hour: 10 }),
      subTicks: () => ({ 'TRAIN-MANAGER': { ageMin: 2, kpiOk: false, kpiLine: 'lands_per_hour 16 /h (target ≥ 50)', acted: 0 } }),
    });
    await observe(0); await observe(10);
    const file = prescriptionsPath(incident, 'tc');
    const idle = readRx(file).find(r => r.id.includes(':subcoord:idle:TRAIN-MANAGER@'));
    if (!idle || !idle.symptom.includes('lands_per_hour 16 /h (target ≥ 50)') || !idle.symptom.includes('2 TC ticks'))
      return { ok: false, reason: 'recorded idle reading not prescribed', diff: JSON.stringify(idle) };
    const repair = (cause: string, evidence: string) => { repairs.push({ cause, evidence }); return 'HEAL-FIX-TRAIN-MANAGER-SUBCOORD-IDLE-2612230931'; };
    const repairs: Array<{ cause: string; evidence: string }> = [];
    const realLever = landRepairLaneLever(liveLandRepairPorts(incident));
    const levers = { 'land-repair-lane': realLever };
    for (const m of [11, 12, 13]) {
      const tick = subRxTick({ stateRoot: incident, actor: 'TRAIN-MANAGER', now: time(m), levers, organIds: ['tc'], repair });
      if (!tick.held.some(h => h.rx === idle.id && h.why.includes('lever land-repair-lane failed')))
        return { ok: false, reason: 'recorded repair failure missing', diff: JSON.stringify(tick) };
    }
    const stopped = subRxTick({ stateRoot: incident, actor: 'TRAIN-MANAGER', now: time(14), levers, organIds: ['tc'], repair });
    const log = readFileSync(leverLogPath(incident, 'TRAIN-MANAGER'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as { rx?: string; result?: string });
    if (!stopped.carded?.includes(idle.id) || readRx(file).find(r => r.id === idle.id)?.status !== 'carded' || repairs.length !== 1 || !repairs[0]?.evidence.includes('no other lever is named') || log.filter(r => r.rx === idle.id && r.result === 'failed').length !== 3)
      return { ok: false, reason: 'three failures were not retained and isolated', diff: JSON.stringify({ stopped, repairs, log }) };
    // The real train runs while the failed prescription remains carded; only external build/check/land devices are faked.
    const cars: Car[] = [201, 202].map(pr => ({ pr, head: String(pr % 10).repeat(40), files: [`src/${pr}.ts`], changedLines: 12, priorRefusals: 0, receipt: 'sim' }));
    const ports: TrainPorts = { main: async () => 'b'.repeat(40), build: async (_base, cs) => ({ commit: 'c'.repeat(40), merged: [...cs], conflicts: [] }),
      check: async () => ({ verdict: 'green', detail: 'green', signature: '' }), land: async () => ({ landed: true, detail: 'merged' }), now: () => time(15).getTime(), ledger: () => {} };
    const policy = parseLandTrainPolicy(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    const train = await runLandTrain(cars, ports, policy, { root: incident });
    if (train.landed.map(c => c.pr).sort().join(',') !== '201,202' || readRx(file).find(r => r.id === idle.id)?.status !== 'carded')
      return { ok: false, reason: 'unrelated train cars did not land while failure remained carded', diff: JSON.stringify(train) };
    // A later independently observed breach can act after the rest interval; no one releases the first card.
    const healthy = (m: number) => observeCoordinatorOrgan({ stateRoot: incident, agentId: 'tc-super-agent', now: time(m), actPort: false, mail,
      stageFacts: () => ({ facts: { lands_per_hour: 50, greens_per_hour: 10, judge_queue_median_wait: 100 }, ageMin: 1 }),
      stageTargets: () => ({ lands_per_hour: 50, greens_per_hour: 10 }),
      subTicks: () => ({ 'TRAIN-MANAGER': { ageMin: 2, kpiOk: true, kpiLine: 'lands_per_hour 50 /h (target ≥ 50)', acted: 1 } }),
    });
    await healthy(20); await observe(75); await observe(85);
    const next = readRx(file).filter(r => r.id.includes(':subcoord:idle:TRAIN-MANAGER@')).at(-1);
    if (!next || next.id === idle.id) return { ok: false, reason: 'new idle reading missing after rest', diff: JSON.stringify(next) };
    const incidentDir = join(incident, 'land-graph'); mkdirSync(incidentDir, { recursive: true });
    writeFileSync(join(incidentDir, 'train.jsonl'), JSON.stringify({ at: time(85).toISOString(), pr: 301, head, event: 'train.conflict' }) + '\n');
    const resumed = subRxTick({ stateRoot: incident, actor: 'TRAIN-MANAGER', now: time(86), levers, organIds: ['tc'], repair });
    if (!resumed.pulled.some(p => p.rx === next.id) || !readRepairWake(incident)?.prs.some(w => w.pr === 301) || readRx(file).find(r => r.id === idle.id)?.status !== 'carded')
      return { ok: false, reason: 'later breach did not resume automatically with failure retained', diff: JSON.stringify(resumed) };
    return { ok: true };
  },
}];
