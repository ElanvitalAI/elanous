// A repair ended without a result after pushing. GitHub, the check desk, and the hosts are synthetic;
// the persisted ledger and walkConductorGraph are the shipped entry path.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLedger, walkConductorGraph, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { goal, world } from './fleet-place-in-two-minutes.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const OLD = 'a'.repeat(40), HEAD = 'b'.repeat(40), ID = 'LAND-REPAIR-7';
const RED = 'changed-tsc_RED';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REPAIR-PUSHED-ASKS-FOR-THE-CHECK', title: 'An ended repair asks for its pushed head check once',
  async run(ctx) {
    const problem = (label: string, expected: unknown, observed: unknown) => simWorldFailure(`${label}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
    for (const mode of ['merged', 'new', 'green', 'red', 'same', 'unreadable'] as const) {
      const g = { ...goal(ID, 'placed', 'B1'), kind: 'land-repair', summary: 'tests failed', repairHead: OLD, files: undefined };
      const w = world(ctx.universeRoot, mode, { goals: [g], batches: [] });
      const path = join(w.dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8'));
      l.batches.B1 = { id: 'B1', host: 'h1', goals: [ID], at: '2026-12-22T06:00:00Z', state: 'placed', executionPath: 'capsule', account: null, repairHeads: { [ID]: OLD }, produced: { [ID]: `head:7:${HEAD}` } };
      writeFileSync(path, JSON.stringify(l));
      w.seen.ended.push('B1');
      const asks: string[] = []; let answer = false;
      const receipt = JSON.stringify({ pr: 7, head: HEAD, status: 'RED', failure: RED, steps: [{ name: 'frozen-install', exit: 0 }, { name: 'changed-tsc', exit: 1 }] });
      const ports = { ...w.d('x').ports, readBatch: (_host: string, batch: string) => batch === 'B1' ? JSON.stringify({ plan: { slots: { slots: 1 } }, envelopes: [{ id: ID, state: 'failed', summary: 'git status: must be run in a work tree' }] }) : null, boardList: () => [], boardSet: () => false, openPrs: () => [], openRepairs: () => [],
        prView: () => mode === 'unreadable' ? null : { state: mode === 'merged' ? 'MERGED' : 'OPEN', head: mode === 'same' ? OLD : HEAD, branch: 'fleet/repair', base: 'main', title: 'fleet: repair', body: '', labels: [], isCrossRepository: false, isDraft: false },
        pregateFacts: () => ({ cpus: 32, load1: 0, ramFreeMb: 65536 }),
        pregateStart: (pr: number) => { asks.push(`${pr}:${readLedger({ dir: w.dir }).pregates[String(pr)]?.head}`); return { ok: true, detail: 'ok' }; },
        pregatePoll: () => !answer ? null : mode === 'red' ? { rc: 1, lastLine: JSON.stringify({ status: 'RED', head: HEAD, receipt: '/r/receipt.json', receiptSha256: createHash('sha256').update(receipt).digest('hex') }) } : { rc: 0, lastLine: JSON.stringify({ status: 'LIGHT_PASS_NOT_FULL_GATE', head: HEAD }) },
        pregateRedEvidence: () => ({ receipt, focused: 'the red line from changed-tsc' }), prReady: () => true,
      } as unknown as ConductorPorts;
      const tick = async (n: number) => walkConductorGraph({ ...w.d(`${mode}-${n}`, n), ports });
      const first = await tick(0);
      if (!first.path.includes('autopsy') || !first.path.includes('pregate') || first.terminal !== 'done') return problem(`${mode}: shipped graph path`, 'autopsy and pregate and done', first);
      if (mode === 'merged') {
        const actual = [w.goals()[ID]?.status, w.seen.launched.length, asks.length];
        if (JSON.stringify(actual) !== JSON.stringify(['done', 0, 0])) return problem('merged repair', ['done', 0, 0], actual);
      } else if (mode === 'new' || mode === 'green' || mode === 'red') {
        for (let i = 1; i <= 3; i++) await tick(i);
        const actual = [w.goals()[ID]?.status, w.seen.launched.length, asks];
        if (JSON.stringify(actual) !== JSON.stringify(['autopsy', 0, [`7:${HEAD}`]])) return problem(`${mode}: new repair head waits for one check`, ['autopsy', 0, [`7:${HEAD}`]], actual);
        if (mode !== 'new') {
          answer = true; await tick(4); await tick(5);
          const row = w.goals()[ID];
          if (mode === 'green' && row?.status !== 'done') return problem('green check closes repair', 'done', row?.status);
          if (mode === 'red' && (w.seen.launched.length !== 1 || !row?.goal?.includes(RED))) return problem('red check launches repair with red line', [1, RED], [w.seen.launched.length, row?.status, row?.why, w.events('placement-wait'), w.events('host-error')]);
        }
      } else {
        const row = w.goals()[ID];
        if (mode === 'unreadable' && row?.status === 'done') return problem('unreadable PR must not close', 'not done', row.status);
        if (mode === 'same' && w.seen.launched.length !== 1) return problem('same head starts another repair', 1, [w.seen.launched.length, row?.status, row?.why, first, w.events('goal-error'), w.events('retry')]);
        if (asks.length) return problem(`${mode}: no check for new head`, 0, asks.length);
      }
    }
    return { ok: true };
  },
}];
