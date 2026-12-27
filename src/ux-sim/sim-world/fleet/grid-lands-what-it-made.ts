import assert from 'node:assert/strict';
import { carryOnce, keepCommit } from '../../../kit/grid/carry.js';
import { execFileSync } from 'node:child_process';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { chunkOf } from './grid-borrows.js';
import type { SimWorldScenario } from '../types.js';

// Partial evidence: this measures durable independent checks, not PR review or landing.
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-LANDS-WHAT-IT-MADE', title: 'A saved grid check survives another carrying round', async run(ctx) {
  const c = await chunkOf(ctx.universeRoot, 'durable-check', { pieces: 1, hosts: 1, want: 0 });
  const e = { ...c.book.chunk.envelopes[0]!, measurement: { locked: [], patches: {}, stored: [] } }, id = envelopeId(e), head = 'a'.repeat(40);
  Object.assign(c.book, { chunk: { ...c.book.chunk, envelopes: [e] } });
  const proposal = { cell: 'A', row: 'R', text: 'row', scene: 'fleet/example', parts: [{ text: 'part', patch: 'patch' }] };
  const result = { record: { cell: 'A', row: 'R', part: 'part', scene: proposal.scene, rowHash: 'hash', patch: 'patch', sceneFiles: {}, productFiles: {}, without: 'red' }, reason: '', withRunId: 'one', withoutRunId: 'two' };
  let writes = 0, starts = 0;
  const answers: unknown[] = [];
  Object.assign(c.carry, { look: () => ({ out: [], keep: [{ envelope: id, head }], without: [], ended: false, quiet: 0 }), keep: () => ({ ok: true }),
    put: (_h: string, _d: string, name: string, value: unknown) => { if (name === `kept/${id}.json`) answers.push(value); return true; },
    lendCheck: async () => [{ seat: 'sample', epoch: 1, places: 1 }], hostOf: () => 'other', back: async () => {},
    measured: () => ({ envelope: id, head, whole: ['A'], left: [], proposals: [proposal], results: [result] }),
    startCheck: () => { starts++; return true; }, readCheck: () => [result], saveProposals: () => { writes++; return true; } });
  try {
    await carryOnce(c.book, c.carry);
    assert.equal(answers.length, 0);
    await carryOnce(c.book, c.carry);
    const restarted = JSON.parse(JSON.stringify(c.book));
    await carryOnce(restarted, c.carry);
    assert.equal(starts, 1);
    assert.equal(writes, 1, 'saved proposals must not be written again after restart');
    assert.deepEqual(answers, [{ head }, { head }]);
    ctx.recorder.event('grid.check', { case: 'saved-once-after-restart' });

    const gathered = await chunkOf(ctx.universeRoot, 'gathered-branch', { pieces: 1, hosts: 0, want: 0 });
    const end = await gathered.run();
    assert.equal(end.branch, 'grid/fc-gathered-branch');
    assert.ok(end.head);
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    let attempt = 0;
    Object.assign(gathered.carry, { keepGathered: (branch: string, commit: string) => {
      attempt++;
      if (attempt === 1) return { again: 'unavailable' };
      return keepCommit({ git: (...args: string[]) => { try { git(gathered.w.repo('hq'), ...args); return null; } catch { return 'git failed'; } }, bytes: () => 1 },
        { from: gathered.w.repo(gathered.book.at), batch: gathered.book.batch, base: gathered.w.base, piece: 'gathered', head: commit, most: 100, ref: `refs/heads/${branch}` });
    } });
    await carryOnce(gathered.book, gathered.carry);
    assert.equal(gathered.book.gatherPending, true);
    assert.equal(gathered.book.over, undefined);
    assert.ok(gathered.w.working.includes(gathered.book.at));
    await carryOnce(gathered.book, gathered.carry);
    assert.equal(gathered.book.over, 'the captain has ended');
    assert.deepEqual(gathered.book.gathered, { branch: 'grid/fc-gathered-branch', head: end.head });
    assert.equal(git(gathered.w.repo('hq'), 'rev-parse', 'refs/op-keep/grid/fc-gathered-branch/gathered'), end.head);
    await carryOnce(gathered.book, gathered.carry);
    assert.equal(attempt, 2);
    ctx.recorder.event('grid.gather', { case: 'retained-after-retry' });
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'saved grid check was repeated', diff: String(error) }; }
} }];
