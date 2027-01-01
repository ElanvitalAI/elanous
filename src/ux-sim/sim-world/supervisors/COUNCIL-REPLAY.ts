// The 12-27 stage ledger rail request/result pair rail-my54zzjd-14at7-0 records one
// successful install. Replay its anonymized single-event count, not a total throughput.
// The other stage readings and the one-install target are synthetic. Truth is hidden by replay().
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';
import { decideWith, nothing, replay, type LeverPolicy, type Meeting } from '../../../kit/council-replay/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const at = '2026-12-27T01:00:00.000Z';
const reading = (value: number | null) => ({ value, at, source: 'synthetic-ledger' });
const meetings: Meeting[] = [{
  at, levers: [],
  stages: [
    { id: 'pregate', owner: 'GATE-DESK', lever: 'gate-room-request', target: 100, red: true, room: 5, running: 3,
      shown: reading(5), queue: reading(40), read: { value: 30, queue: 40, target: 100, red: true }, true: reading(30) },
    { id: 'supply', owner: 'BRD', lever: 'brd-ready-refill', target: 100, red: false,
      shown: reading(120), queue: reading(0), read: { value: 120, queue: 0, target: 100, red: false }, true: reading(120) },
    { id: 'judge', owner: 'JUDGE-BUTLER', lever: 'judge-evidence-rerequest', target: 100, red: true,
      shown: reading(null), queue: reading(null), read: { value: null, queue: null, target: 100, red: null }, true: reading(null) },
    { id: 'rail-install', owner: 'GUARDIAN', lever: '', target: 1, red: false,
      shown: reading(1), queue: reading(0), read: { value: 1, queue: 0, target: 1, red: false },
      true: { value: 1, at: '2026-12-27T00:59:17.005Z', source: 'stage-ledger/rail:rail-my54zzjd-14at7-0:result' } },
  ],
  after: [{ lever: 'gate-room-request', at, result: 'pulled', why: 'synthetic queued checks' }],
}];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COUNCIL-REPLAY',
  title: 'Replay synthetic council meetings against doing nothing',
  async run(ctx) {
    const policy = parse(readFileSync(resolve(import.meta.dir, '../../../../graphs/policies/council-levers.yaml'), 'utf8')) as LeverPolicy;
    const repaired = replay(meetings, decideWith(policy, { context: true, sight: true, logic: true }));
    const baseline = replay(meetings, nothing);
    const score = (r: typeof repaired) => ({ right: r.right, wrong: r.wrong, unknown: r.unknown, acts: r.acts, actsRight: r.actsRight, missed: r.missed });
    const actual = { repaired: score(repaired), baseline: score(baseline), decisions: repaired.rows.map(r => [r.stage, r.choice, r.grade]) };
    const expected = { repaired: { right: 3, wrong: 0, unknown: 1, acts: 1, actsRight: 1, missed: 0 },
      baseline: { right: 2, wrong: 1, unknown: 1, acts: 0, actsRight: 0, missed: 1 },
      decisions: [['pregate', 'act', 'right'], ['supply', 'none', 'right'], ['judge', 'unknown', 'unknown'], ['rail-install', 'none', 'right']] };
    ctx.recorder.event('council-replay-scores', { engine: ctx.engine, ...actual });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) return simWorldFailure('replay scores differ from the pinned ledger scene', JSON.stringify({ expected, actual }));
    return { ok: true };
  },
}];
