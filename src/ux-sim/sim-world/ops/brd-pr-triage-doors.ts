import { deepStrictEqual } from 'node:assert';
import { runPrTriageNode, type Ports } from '../../../kit/pr-triage/node.js';
import type { PrFacts } from '../../../kit/pr-triage/index.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { readRepairRows } from '../../../kit/smart-merge/repair-lane.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const a = 'a'.repeat(40), b = 'b'.repeat(40), c = 'c'.repeat(40), merged = 'd'.repeat(40);
const pr = (n: number, head: string, facts: Partial<PrFacts>): PrFacts => ({
  pr: n, head, branch: 'work/' + n, title: 'Improve intake', base: 'main', draft: false, body: '', labels: [],
  pushedAtMs: null, green: false, olderReceipt: false, review: null, redSteps: [], landRefusals: [],
  inMain: null, held: false, leasedBy: null, cell: null, owner: 'BRD', ...facts,
});

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BRD-PR-TRIAGE-DOORS',
  title: 'BRD routes green, stale and repair PR heads once',
  async run(ctx) {
    const root = ctx.universeRoot;
    const desk = liveDeskStore(root);
    const calls: string[][] = [];
    const now = Date.parse('2026-12-17T01:00:00Z');
    const unexpected = (): never => { throw new Error('Unexpected close or mail'); };
    const ports: Ports = {
      now: () => now, repairHosts: () => ['room'], close: unexpected, mail: unexpected,
      facts: async () => [pr(11, a, { green: true, review: 'pass' }), pr(12, b, { olderReceipt: true }), pr(13, c, { redSteps: ['ratchet'] })],
      door(argv) {
        calls.push([...argv]);
        if (argv[1] === 'train') return { ok: true, stdout: JSON.stringify({ cars: [{ pr: 11, head: a }], blocked: [] }) };
        if (argv[1] === 'smart-merge') return { ok: true, stdout: JSON.stringify({ result: 'merged', newHead: merged }) };
        if (argv[1] === 'repair') return { ok: true, stdout: JSON.stringify({ pr: 13, head: c, result: 'repaired', why: 'focused passed' }) };
        const params = Object.fromEntries(argv.filter((_, i) => argv[i - 1] === '--param').map(p => p.split('=')));
        const { job } = submit(desk, loadJobKinds(), { kind: argv[3]!, by: argv[5]!, params }, now);
        return { ok: true, stdout: JSON.stringify(job) };
      },
    };
    try {
      for (const jobs of [3, 0]) {
        for (const operation of ['observe', 'classify', 'judge', 'act']) {
          const result = await runPrTriageNode({ nodeInput: { operation }, input: { vars: { stateRoot: root } }, outputs: {} }, ports);
          deepStrictEqual(result.outcome, 'ok');
          if (operation === 'act') deepStrictEqual([result.jobs, result.failed], [jobs, 0]);
        }
      }
      const gates = desk.list().map(j => [j.kind, j.params.pr, j.params.head]);
      const repairs = readRepairRows(root).map(r => [r.pr, r.head, r.result]);
      ctx.recorder.event('triage.jobs', { calls, gates, repairs });
      deepStrictEqual(calls, [
        ['land', 'train', 'resolve', '11', '--diagnose', '--json'],
        ['land', 'smart-merge', '12', '--head', b, '--branch', 'work/12', '--json'],
        ['job', 'submit', '--kind', 'pregate-light', '--by', 'BRD', '--param', 'pr=12', '--param', 'head=' + merged, '--json'],
        ['land', 'repair', 'one', '13', '--head', c, '--branch', 'work/13', '--class', 'normal', '--hosts', 'room'],
      ]);
      deepStrictEqual(gates, [['pregate-light', '12', merged]]);
      deepStrictEqual(repairs, [[13, c, 'repaired']]);
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error), 'Unexpected triage dispatch'); }
  },
}];
