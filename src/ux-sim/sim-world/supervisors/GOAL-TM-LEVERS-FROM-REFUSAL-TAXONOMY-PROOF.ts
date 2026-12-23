// #48385 (d06cec9a562a) exercised each bottleneck separately. Compete for the same five slots here.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRx, rxPath, loadElanLedgerPolicy } from '../../../kit/elan-ledger/index.js';
import type { SelfLever } from '../../../kit/elan-organ/self-breach-act.js';
import { emptyTrainResult, trainHandlers } from '../../../land-graph/train/body.js';
import { livePorts } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const at = '2026-12-19T05:45:00.000Z';
const batch = (count: number, first: number, shape: (pr: number) => object) =>
  Array.from({ length: count }, (_, i) => ({ at, ...shape(first + i % 3) }));
const hours = [
  {
    name: 'bottlenecks',
    train: [
      // Still open from the previous UTC hour, with a different PR set and no escalation due.
      { at, event: 'train.supervise', act: 'repair', code: 'train.check:red', category: 'code', count: 25, prIds: [999] },
      ...batch(25, 101, pr => ({ event: 'train.check', verdict: 'red', cars: [pr] })),
      ...batch(24, 201, pr => ({ event: 'train.conflict', pr })),
    ],
    land: [
      ...batch(23, 301, pr => ({ event: 'refused', cls: 'no-receipt', pr })),
      ...batch(22, 401, pr => ({ event: 'refused', cls: 'win-real-machine-missing', pr })),
      ...batch(21, 501, pr => ({ event: 'refused', cls: 'tsc-timeout', why: 'reason=no-free-slot', pr })),
      ...batch(20, 601, pr => ({ event: 'refused', cls: 'sixth', pr })),
    ],
    // code, attempted lever, fallback owner (null means the device moved), affected PRs
    expected: [
      ['train.check:red', 'land-order-pin', null, '101,102,103'],
      ['train.conflict', 'land-repair-lane', 'TC', '201,202,203'],
      ['no-receipt', 'land-stack-rebind', 'GATE-DESK', '301,302,303'],
      ['win-real-machine-missing', 'land-repair-lane', 'TC', '401,402,403'],
      ['tsc-timeout:no-free-slot', 'land-order-pin', 'GUARDIAN', '501,502,503'],
    ],
  },
  {
    name: 'mixed',
    train: [
      // A previous leader is still open at rank six. It must not displace the new fifth cause.
      { at, event: 'train.supervise', act: 'repair', code: 'sixth', category: 'unclassified-refusal', count: 1 },
      ...batch(30, 701, pr => ({ event: 'train.car-left', outcome: 'landed', reason: 'landed', pr })),
      ...batch(24, 801, pr => ({ event: 'train.car-left', outcome: 'held', reason: 'held', pr })),
      ...batch(23, 901, pr => ({ event: 'train.intake-skip', skipped: [{ pr, reason: 'review-wait' }] })),
      ...batch(22, 111, pr => ({ event: 'train.green-intake-skip', why: 'stale-head', pr })),
    ],
    land: [
      ...batch(25, 211, pr => ({ event: 'decision', action: 'skip', cls: 'review-required', pr })),
      // A single affected PR still ranks fifth, below the signal-board pattern threshold.
      { at, event: 'refused', cls: 'gate-red', pr: 311 },
      { at, event: 'refused', cls: 'sixth', pr: 411 },
    ],
    expected: [
      ['review-required', null, 'REVIEW-LOOP', '211,212,213'],
      ['train.car-left:held', null, 'TC', '801,802,803'],
      ['review-wait', null, 'REVIEW-LOOP', '901,902,903'],
      ['stale-head', null, 'GATE-DESK', '111,112,113'],
      ['gate-red', null, 'REVIEW-LOOP', '311'],
    ],
  },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TM-LEVERS-FROM-REFUSAL-TAXONOMY-PROOF',
  title: 'Train adapt remedies hourly refusal leaders and routes unknown causes to TC',
  async run(ctx) {
    const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
    for (const hour of hours) {
      const root = join(ctx.universeRoot, hour.name);
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      const ledgerFile = join(root, 'train.jsonl');
      const write = (file: string, rows: readonly object[]) => writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      write(join(root, 'land-graph', 'ledger.jsonl'), hour.land);
      const ports = livePorts(policy, { stateRoot: root, seatState: root, repo: root, tools: root, ledgerFile,
        landLock: join(root, 'land.lk'), predictorFile: join(root, 'predictor.json'), knowhowFile: join(root, 'lessons.md') });
      ports.supervise!.act = undefined; // Exercise the legacy taxonomy lever adapter.
      ports.now = () => Date.parse('2026-12-19T06:00:00.000Z');
      const signals: string[] = [];
      ports.supervise!.post = act => { signals.push(act.code); return 'signal'; };
      const calls: string[] = [];
      const device = (name: string): SelfLever => ({ pull({ refusalCode, prIds }) {
        calls.push([refusalCode, name, prIds].join('/'));
        return { ok: refusalCode === 'train.check:red', why: 'synthetic lane availability' };
      } });
      const remedy = ports.supervise!.remedy!;
      ports.supervise!.remedy = { ...remedy, levers: Object.fromEntries(Object.keys(remedy.levers).map(name => [name, device(name)])) };
      const effects: Record<string, unknown>[] = [];
      ports.ledger = row => { if (row.event === 'train.taxonomy') effects.push(row); };
      // Replay identical input without the new supervision rows. The durable hourly claim must prevent a second pull or Rx.
      write(ledgerFile, hour.train);
      for (const tick of [1, 2]) {
        await trainHandlers([], ports, policy, emptyTrainResult())['land-train-adapt']!({} as never);
        const rows = readRx(rxPath(root, 'organ', { organ: 'tc' }, loadElanLedgerPolicy()));
        ctx.recorder.event('taxonomy.hour', { hour: hour.name, tick, codes: effects.map(r => r.code), calls: [...calls], rx: rows.map(r => r.id) });
        const fail = (why: string) => simWorldFailure(JSON.stringify({ effects, calls, rows }), hour.name + ' tick ' + tick + ': ' + why);
        if (signals.includes('train.check:red') || signals.includes('gate-red'))
          return fail('hourly coverage must not reopen a pattern or signal a singleton');
        const pulls = hour.expected.flatMap(([code, lever, , prs]) => lever ? [[code, lever, prs].join('/')] : []);
        if (effects.length !== 5 || calls.join('|') !== pulls.join('|') || rows.length !== hour.expected.filter(e => e[2]).length)
          return fail('expected exactly five remedies and one attempt per mapped cause');
        for (const [code, lever, owner, prs] of hour.expected) {
          const effect = effects.find(r => r.code === code);
          if (!effect || effect.lever !== lever || effect.pulled !== (owner === null)) return fail(code);
          if (!owner) continue;
          const id = 'tm:taxonomy:' + code + '@2026-12-19T06';
          const rx = rows.find(r => r.id === id);
          if (effect.rx !== id || effect.owner !== owner || rx?.actor !== owner || !rx.symptom.startsWith(code + ' · ')
            || !rx.symptom.includes('#' + prs.replaceAll(',', ', #') + ' · ') || rx.due !== '2026-12-19T07:00:00.000Z'
            || rx.verify !== 'land_refusal_top1_cleared_1h measured') return fail('incomplete prescription for ' + code);
        }
      }
    }
    return { ok: true };
  },
}];
