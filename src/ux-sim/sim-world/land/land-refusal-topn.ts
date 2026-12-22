import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readLedger, tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { codeOf } from '../../../land-graph/train/refusals.js';
import { parseTrainSituations } from '../../../land-graph/train/adapt.js';
import { emptyTrainResult, trainHandlers, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const now = Date.parse('2026-12-06T12:00:00Z');
type Row = Record<string, unknown>;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REFUSAL-TOPN',
  title: 'Supervise top refusal patterns by reason',
  async run(ctx) {
    const input = join(ctx.universeRoot, 'refusals.jsonl');
    const ledger = join(ctx.universeRoot, 'train.jsonl');
    const shapes = [
      { count: 32, why: 'reason=slots-unmeasured' },
      { count: 27, why: 'reason=no-free-slot runner=stale(land-checks-remote.ts)' },
      { count: 22, why: 'reason=no-free-slot waited=120s' },
      { count: 21, why: 'reason=unknown' },
    ];
    const rows = shapes.flatMap(({ count, why }, group) => Array.from({ length: count }, (_, i) => ({
      at: '2026-12-06T11:30:00.000Z', event: 'refused', cls: 'tsc-timeout', why,
      pr: 1000 + group * 100 + i % 5, head: `head-${group}-${i % 5}`,
    })));
    writeFileSync(input, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    writeFileSync(ledger, '');
    const situations = parseTrainSituations(readFileSync(join(root, 'graphs/land/train-situations.yaml'), 'utf8'));
    const policy = parseLandTrainPolicy(readFileSync(join(root, 'graphs/policies/land-train.yaml'), 'utf8'));
    const org = join(ctx.universeRoot, 'federation.yaml');
    writeFileSync(org, 'org:\n  duties:\n    landing: TC\n    veto: JUD\n');
    const pr: PrInfo = { number: 39961, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN', title: 'synthetic', author: 'UX', files: ['src/example.ts'], headRef: 'synthetic', createdAt: '2026-11-27T05:00:00Z' };
    const deps: LandDeps = {
      now: () => new Date(now), stateRoot: ctx.universeRoot, mode: 'live', slots: 2, org: { path: org },
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (_n, head) => ({ dir: '/synthetic/receipt', head, host: 'fake', focused: ['src/example.test.ts'], rawDir: '', focusedExit: 0 }),
      olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
      land: async () => ({ rc: 10, text: 'TSC_PREFLIGHT result=unmeasured main=a head=b host= secs=120 reason=no-free-slot waited=120s runner=stale(land-checks-remote.ts)\nSTOP tsc-preflight rc=2 (land-enqueue …)' }),
      post: () => {}, record: () => {},
    };
    await tickLand(deps);
    const refusal = readLedger(ctx.universeRoot).find(row => row.event === 'refused' && row.pr === 39961);
    const landedActual = [refusal?.cls, refusal?.why, refusal && codeOf(refusal as unknown as Row, situations.refusals!)?.code];
    const landedExpected = ['tsc-timeout', 'STOP tsc-preflight rc=2 (land-enqueue …) · reason=no-free-slot waited=120s runner=stale(land-checks-remote.ts)', 'tsc-timeout:runner-stale'];
    ctx.recorder.event('land-refusal-reason', { actual: landedActual, expected: landedExpected });
    if (JSON.stringify(landedActual) !== JSON.stringify(landedExpected)) {
      return { ok: false, diff: `landing refusal expected ${JSON.stringify(landedExpected)} got ${JSON.stringify(landedActual)}` };
    }
    const ports = {
      now: () => now,
      ledger: (row: Row) => appendFileSync(ledger, JSON.stringify(row) + '\n'),
      history: () => [], situations: () => situations,
      supervise: {
        accountable: 'TRAIN-MANAGER',
        rows: () => readFileSync(input, 'utf8').trim().split('\n').map(line => JSON.parse(line) as Row),
        upOf: () => null, post: () => 'synthetic-signal', kpi: () => {},
      },
    } as unknown as TrainPorts;
    await trainHandlers([], ports, policy, emptyTrainResult())['land-train-adapt']!({} as never);
    const actual = readFileSync(ledger, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line) as Row).filter(row => row.event === 'train.supervise')
      .map(row => [row.code, row.act, row.to, row.category]);
    const expected = [
      ['tsc-timeout:slots-unmeasured', 'repair', 'TC', 'code'],
      ['tsc-timeout:runner-stale', 'repair', 'TC', 'code'],
      ['tsc-timeout:no-free-slot', 'reroute', 'GUARDIAN', 'host'],
      ['tsc-timeout', 'repair', 'TC', 'code'],
    ];
    ctx.recorder.event('refusal-ledger', { actual, expected });
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      return { ok: false, diff: `ledger expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}` };
    }
    return { ok: true };
  },
}];
