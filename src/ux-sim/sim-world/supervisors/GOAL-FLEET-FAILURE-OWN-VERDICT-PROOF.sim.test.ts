// FLEET-CANDIDATES-TRUTH (12-22: 17 of 99 harvested goals were filed as isolation refusals because their report said that the isolation gate
// passed). The real harvest and autopsy nodes with the shipped classes. Stand-in: the mission reply.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeAutopsy, nodeHarvest, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';

const NONE = 0;
const now = new Date('2026-12-22T05:45:00Z'), policy = loadFleetConductorPolicy();
/** The class one mission reply gets after a harvest and an autopsy. */
function classOf(summary: string, status: 'done' | 'failed' = 'done'): string | undefined {
  const root = mkdtempSync(join(tmpdir(), 'own-verdict-')), dir = join(root, 'state', 'conductor'); mkdirSync(dir, { recursive: true });
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ pregates: {}, goals: { CELL: { id: 'CELL', version: '0.4.24', kind: 'implement', world: 'ops', priority: 'P0', title: 'CELL', done: 'works',
      route: 'goal', why: '', status: 'placed', attempts: NONE, at: now.toISOString(), triedHosts: ['pad'], goal: 'CELL goal', batch: 'B', host: 'pad' } },
      batches: { B: { id: 'B', host: 'pad', goals: ['CELL'], at: now.toISOString(), state: 'placed', executionPath: 'mission', missionDoor: 'native', missionId: 'M', missionVerifiedAt: now.toISOString() } } }));
    const ports = { boards: () => ['0.4.24'], throughput: () => ({ lands: 5, target: 20 }), boardList: () => [], boardSet: () => true, brain: async () => null, hosts: () => ['pad'],
      accountPin: () => ({ account: null, why: 'sim' }), launch: () => ({ ok: true, detail: '' }), readBatch: () => null, pregateStart: () => ({ ok: true, detail: '' }), pregatePoll: () => null,
      prView: () => null, prReady: () => true, mail: () => true, readMission: () => ({ status, summary }) } as unknown as ConductorPorts;
    const d: ConductorDeps = { now, dir, runId: 'sim', policy, ports };
    nodeHarvest(d); nodeAutopsy(d);
    return readLedger(d).goals.CELL!.cls;
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const line = (rest: string) => `CHILD_RESULT CELL pr=none head=${'a'.repeat(40)}${rest}`;

test('C1 · words in the report of a finished body name no failure', () => {
  for (const said of ['- `ci-isolation-hardcode-gate.ts`: PASS', 'HQ heavy checks: none', 'the retry is in progress on main', 'one edge returns 401 Unauthorized as expected', 'no slots → refused, proven in the scene'])
    expect(classOf(`${said}\n\n${line(' expect=green')}`)).toBe('unclassified');
});

test('C2 · what the body itself decided still counts', () => {
  expect(classOf(`isolation gate: PASS\n${line(' needs-decompose spans four areas')}`)).toBe('child-needs-decompose');
  expect(classOf(`needs-decompose — spans four areas\nisolation gate: PASS\n${line('')}`)).toBe('child-needs-decompose');
  expect(classOf(`Blocked: the failure record is not in the prompt.\nisolation gate: PASS\n${line('')}`)).toBe('blocked');
});

test('E1 · the words of the machine keep naming the failure', () => {
  expect(classOf('refused: worktree isolation refused the write', 'failed')).toBe('isolation-refusal');
  expect(classOf(`incomplete blocked · implement-abort=no-diff · terminal aborted (failed) · last reply: ${line(' implement-abort=no-diff')}`, 'failed')).toBe('no-diff');
  expect(classOf(`fatal: invalid reference: FETCH_HEAD\nlast reply: ${line('')}`, 'failed')).toBe('checkout-race');
});

test('E2 · an empty reply and a reply cut before its verdict line are read as before', () => {
  expect(classOf(' ', 'failed')).toBe('unclassified');
  expect(classOf('fatal: invalid reference: FETCH_HEAD', 'failed')).toBe('checkout-race');
});
