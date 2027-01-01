import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carryOnce, keepCommit } from '../../../kit/grid/carry.js';
import { execFileSync } from 'node:child_process';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { bookPath, lendLoop, type ChunkShipment, type ChunkShipmentResult, type LendPorts } from '../../../kit/fleet-conductor/lend-chunk.js';
import { loadFleetConductorPolicy, type ConductorDeps } from '../../../kit/fleet-conductor/graph-nodes.js';
import { plainWork } from './grid-work-envelope.js';
import { chunkOf } from './grid-borrows.js';
import type { SimWorldScenario } from '../types.js';

const GATHERED_HEAD = 'b'.repeat(40);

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
    assert.equal(gathered.book.end?.batch, 'fc-gathered-branch');
    assert.ok(gathered.w.working.includes(gathered.book.at));
    await carryOnce(gathered.book, gathered.carry);
    assert.equal(gathered.book.over, 'the captain has ended');
    assert.deepEqual(gathered.book.gathered, { branch: 'grid/fc-gathered-branch', head: end.head });
    assert.equal(gathered.book.end?.head, end.head);
    assert.equal(gathered.book.end?.done, 1);
    assert.equal(gathered.book.end?.stopped, null);
    assert.equal(git(gathered.w.repo('hq'), 'rev-parse', 'refs/op-keep/grid/fc-gathered-branch/gathered'), end.head);
    await carryOnce(gathered.book, gathered.carry);
    assert.equal(attempt, 2);
    assert.equal(gathered.book.end?.done, 1);
    ctx.recorder.event('grid.gather', { case: 'retained-after-retry' });

    // The durable check above does not prove the conductor's settlement door. Run the
    // real lendLoop so settle must ship the retained branch and notify the captain.
    // The shipment service is the network boundary: its fake runGoal answer stands in
    // for the remote check/review/landing train, never for conductor state.
    const policy = loadFleetConductorPolicy();
    const settleCase = async (name: string, refuseFirst: boolean): Promise<{ readonly branch: string; readonly notices: readonly string[] }> => {
      const root = join(ctx.universeRoot, `settle-${ctx.seed}-${name}`), dir = join(root, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      const now = Date.parse('2026-12-27T00:00:00Z') + ctx.seed * 60_000;
      const goal = name === 'landed' ? `GRID-${ctx.seed}` : `GRID-REFUSED-${ctx.seed}`;
      const envelope = plainWork({ do: `Gather ${goal}.`, write: [`src/${goal}.ts`], done: [{ id: 'C1', text: 'the gathered branch is landed' }] });
      const id = envelopeId(envelope);
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [goal]: { id: goal, status: 'verified' } }, batches: {}, pregates: {} }));
      const shipments: ChunkShipment[] = [], notices: string[] = [], trace: string[] = [];
      let runGoalCalls = 0;
      const shipChunk = async (shipment: ChunkShipment): Promise<ChunkShipmentResult> => {
        trace.push('shipChunk'); shipments.push(shipment); assert.equal(shipment.branch, `grid/${shipment.batch}`); assert.equal(shipment.head, GATHERED_HEAD);
        // This is the only fake: check/review/landing happen on the outside train.
        runGoalCalls++; trace.push('runGoal');
        const walked = { green: !(refuseFirst && runGoalCalls === 1), why: refuseFirst && runGoalCalls === 1 ? 'core finding needs repair' : 'check=green review=core-pass land=guarded' };
        return walked.green
          ? { outcome: 'landed', pr: 7000 + ctx.seed, head: GATHERED_HEAD, detail: walked.why }
          : { outcome: 'retry', pr: 7000 + ctx.seed, head: GATHERED_HEAD, detail: walked.why };
      };
      const fresh = (): ConductorDeps => ({
        dir, runId: `settle-${ctx.seed}-${name}`, now: new Date(now), policy: { ...policy, grid: { ...policy.grid, lend: { ...policy.grid.lend, atOnce: 1, perDay: 10, loopSec: 1, minutes: 1, pieces: 1 } } },
        ports: { clock: () => now, mail: () => true } as never,
      });
      const p: LendPorts = {
        plan: () => null, load: () => 0, wait: async () => {}, keepFor: () => true, shipChunk,
        notifyCaptain: (shipment, result) => { trace.push('notifyCaptain'); notices.push(`${shipment.captain}:${result.outcome}:${result.pr ?? 'none'}:${result.detail}`); },
        saveBook: (batch, book) => writeFileSync(bookPath({ dir }, batch), JSON.stringify(book)),
        work: async (_taken, ask) => ({ chunk: { batch: ask.batch, captain: ask.captain, base: GATHERED_HEAD, places: 1, tries: 1, envelopes: [envelope] }, goals: { [id]: [goal] } }),
        carry: async ask => {
          const file = bookPath({ dir }, ask.batch), old = (() => { try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>; } catch { return {}; } })();
          const book = { ...old, ...ask, gathered: { branch: `grid/${ask.batch}`, head: GATHERED_HEAD }, seats: [], running: {}, done: [] };
          writeFileSync(file, JSON.stringify(book)); return { ...book, over: 'the captain has ended' } as never;
        },
        tell: () => {},
      };
      const call = () => lendLoop(fresh, p);
      if (refuseFirst) {
        await assert.rejects(call, /was not landed: core finding needs repair/u);
        assert.equal(runGoalCalls, 1, 'the refused branch must reach the runGoal train once'); assert.equal(shipments.length, 1);
        const first = JSON.parse(readFileSync(bookPath({ dir }, shipments[0]!.batch), 'utf8'));
        assert.equal(first.over, undefined, `expected the refused captain to remain live; observed over=${String(first.over)}`);
        assert.deepEqual(first.gathered, { branch: shipments[0]!.branch, head: GATHERED_HEAD });
        await call();
        assert.equal(runGoalCalls, 2, 'the same captain branch must retry through runGoal');
        assert.equal(shipments[1]!.branch, shipments[0]!.branch, 'repair must stay on the same branch'); assert.equal(shipments[1]!.head, shipments[0]!.head, 'repair must start from the same gathered head');
        assert.equal(notices.length, 2, 'the captain hears refusal and landing'); assert.match(notices[0]!, /retry.*core finding/u); assert.match(notices[1]!, /landed.*check=green/u);
        assert.deepEqual(trace, ['shipChunk', 'runGoal', 'notifyCaptain', 'shipChunk', 'runGoal', 'notifyCaptain'], 'one guarded door orders ship, runGoal, then captain notice');
      } else {
        await call(); assert.equal(runGoalCalls, 1, 'the landed branch must reach the runGoal train'); assert.equal(shipments.length, 1, 'one gathered branch must make one shipment'); assert.equal(notices.length, 1, 'the captain hears exactly one outcome');
        assert.match(notices[0]!, /landed:7\d{3}:check=green/u); assert.deepEqual(trace, ['shipChunk', 'runGoal', 'notifyCaptain'], 'landing has one guarded door and no body/captain merge');
      }
      return { branch: shipments[0]!.branch, notices };
    };
    const landed = await settleCase('landed', false), refused = await settleCase('refused', true);
    assert.equal(landed.notices.length, 1); assert.equal(refused.notices.length, 2);
    ctx.recorder.event('chunk.pr', { branch: landed.branch, head: GATHERED_HEAD, pr: 7000 + ctx.seed, check: 'green', review: 'core-pass', landing: 'guarded', captain: 'notified' });
    ctx.recorder.event('chunk.retry', { branch: refused.branch, sameBranch: true, runGoal: 'non-green', captain: 'notified' });
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the conductor did not ship and return the gathered branch', diff: String(error) }; }
} }];
