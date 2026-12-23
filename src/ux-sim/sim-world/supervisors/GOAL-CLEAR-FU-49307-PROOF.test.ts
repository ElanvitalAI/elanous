import { boardAdds, resetBoard } from './GOAL-CLEAR-FU-49307-PROOF.fixture.js';
import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearNode } from '../../../land-graph/train/clear-sweep.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');
const ID = 'GOAL-CLEAR-FU-49307-PROOF';
const CELL = 'CLEAR-FU-49307';
const NOW = '2026-12-21T12:00:00.000Z';
const HEAD = 'a'.repeat(40);

test(`${ID} is registered: pack row names this proof as the cell's doneProof target`, () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/GOAL-CLEAR-FU-49307-PROOF.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-clear-fu-49307-proof.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: GOAL-CLEAR-FU-49307-PROOF');
  expect(pack).toContain('module: src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49307-PROOF.ts');
  expect(expectJson.entries?.[`supervisors/${ID}`]?.expect).toBe('green');
});

// U1/E1 (CLEAR-FU-49307 finding): the four-hour clear sweep harvests a clear-with-edge review of
// an OPEN pending head into a re-dispatch-safe cell. Drives the real clearNode('review') over a
// real temp review ledger; only the global board boundary is faked (fixture).
test(`${ID}: conductor harvest with PR open dispatches the cell once and re-dispatch adds nothing`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'clear-fu-49307-'));
  mkdirSync(join(stateRoot, 'stage-ledger'), { recursive: true });
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true });
  const batch = { at: NOW, pending: [{ pr: 49307, head: HEAD }] };
  const outputs = { batch: { outcome: 'ok', at: NOW, main: 'b'.repeat(40) } };
  const cursor = join(stateRoot, 'land-graph', 'clear-batch.json');
  writeFileSync(join(stateRoot, 'stage-ledger', 'review.jsonl'), JSON.stringify({
    stage: 'review', id: 'review-49307-fixture', subject: `49307@${HEAD}`, at: NOW,
    meta: { state: 'result', reviewed: true, verdict: 'clear', must: [], securityFindings: [],
      edge: ['E1: first clear capsule failed before dispatch — a re-run of the same batch must not duplicate the cell'] },
  }) + '\n');
  writeFileSync(cursor, JSON.stringify(batch));
  const io = () => ({ input: { vars: { stateRoot } }, outputs });
  resetBoard();
  try {
    // U1: the head is still pending on the batch cursor (PR open) when the harvest dispatches.
    const first = await clearNode('review', io());
    expect(first.outcome).toBe('ok');
    if (!('cells' in first)) throw new Error(`expected review result with cells, got ${JSON.stringify(first)}`);
    expect(first.repairs).toEqual([]); // clear verdict with edge notes only — no repair fleet call
    expect(first.pending).toEqual([]);
    expect(first.cells).toEqual([CELL]);
    expect(boardAdds.map(cell => cell.id)).toEqual([CELL]);
    expect([boardAdds[0]!['owner'], boardAdds[0]!['priority'], boardAdds[0]!['dispatchKind'], boardAdds[0]!['source']])
      .toEqual(['OP', 'P2', 'code', 'Four-hour clear sweep']);
    expect((boardAdds[0]!['doneProof'] as { command: string }).command)
      .toBe('bun test src/ux-sim/sim-world/supervisors/GOAL-CLEAR-FU-49307-PROOF.test.ts');
    const body = String(boardAdds[0]!['body']);
    expect(body).toContain('"pr":49307'); // the board row carries the landed-PR identity (finding ① link material)
    expect(body).toContain(HEAD);
    expect(body).toContain('E1: first clear capsule failed');
    expect(boardAdds[0]!['contract']).toBeTruthy();

    // E1: the first capsule died after dispatch — the sweep re-runs the SAME batch; the cell is
    // re-listed (id returned) but the board gains no duplicate row.
    writeFileSync(cursor, JSON.stringify(batch));
    const second = await clearNode('review', io());
    expect(second.outcome).toBe('ok');
    if (!('cells' in second)) throw new Error(`expected review result with cells, got ${JSON.stringify(second)}`);
    expect(second.cells).toEqual([CELL]);
    expect(boardAdds.map(cell => cell.id)).toEqual([CELL]);
    expect(JSON.parse(readFileSync(cursor, 'utf8'))).toEqual({ at: NOW, pending: [] });
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30000);
