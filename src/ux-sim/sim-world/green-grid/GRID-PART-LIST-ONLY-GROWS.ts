// A sealed list that left a part out. The grid adds it; no part goes away, and a stamp of a part that stayed is not made again.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeGreenChunk } from '../../../kit/grid/green-chunk.js';
import { lockedHash, selectLocked, type LockedCell } from '../../../kit/grid/green-measure.js';
import { currentHashes, rowTextHash, writeUndoStore } from '../../../kit/undo-records/store.js';
import { partWorld } from './part-list-world.js';
import { saw } from './saw.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-PART-LIST-ONLY-GROWS', title: 'A sealed list can only grow, and the stamps of its parts stay', async run(ctx) {
  try {
    const seen = await partWorld(ctx.universeRoot, 'grow'); ctx.recorder.event('grid', { seen });
    const [old, next] = seen.locked as [LockedCell, LockedCell];
    assert.equal(seen.writes, 2, 'an answer that dropped a sealed part went back to its writer');
    assert.equal(seen.locked.length, 2, 'the first seal is still in the book'); assert.equal(old.written_by, 'first');
    assert.deepEqual([next.grows, next.why, next.second_reader], [old.sha256, 'the closing is in no part', 'fixture'], 'the new seal names the old one, why, and who read it');
    assert.deepEqual(next.parts.map(p => p.part), ['opens', 'closes', 'opens when pressed']);

    // The measuring asks for the added part only.
    const repo = join(ctx.universeRoot, 'measured'), state = join(ctx.universeRoot, 'stamps'), git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...a], { encoding: 'utf8' }).trim();
    const put = (at: string, text: string) => { mkdirSync(dirname(join(repo, at)), { recursive: true }); writeFileSync(join(repo, at), text); };
    mkdirSync(repo, { recursive: true }); git('init', '-q'); put('src/kit/door.ts', 'export const door = 1;\n'); git('add', '-A'); git('commit', '-qm', 'start');
    put('src/kit/door.ts', 'export const door = 2;\n'); put('src/ux-sim/sim-world/fleet/DOOR.ts', 'export const simWorldScenarios = [];\n'); put('src/ux-sim/worlds/packs/fleet/DOOR.yaml', 'schema: 1\nworld: fleet\nscenarios:\n  - id: DOOR\n    module: src/ux-sim/sim-world/fleet/DOOR.ts\n'); git('add', '-A'); git('commit', '-qm', 'The door (#1001)');
    const base = git('rev-parse', 'HEAD'), hashes = currentHashes(repo, base, 'fleet/DOOR', ['src/kit/door.ts']);
    writeUndoStore(state, [], old.parts.map(p => ({ cell: old.cell, row: p.row, part: p.part, rowHash: rowTextHash(old.rows.find(r => r[0] === p.row)![1]), scene: 'fleet/DOOR', ...hashes, commit: base, patch: 'p', firstRedLine: 'red', greenSeeds: [1, 2, 3, 4, 5], without: 'red' as const, server: 's', time: '2026-12-24T00:00:00Z' })));
    const chunk = (locked: readonly LockedCell[]) => makeGreenChunk({ repo, stateRoot: state, base, batch: 'b', captain: 'c', places: 1, names: [old.cell], busy: [], locked, evidenceOf: () => 'landed #1001' });
    assert.match(chunk([old]).omitted[0]!.reason, /already measured: 2 red/u, 'by the old list everything was measured');
    const asked = chunk(seen.locked).chunk.envelopes[0]!.measurement!; assert.equal(asked.locked[0]!.parts.length, 3); assert.deepEqual(asked.stored.map(s => s.part), ['opens', 'opens when pressed'], 'the two old stamps count, the added part has none');

    // A later seal that lost, reworded or moved a part, or that does not say why, changes nothing.
    const forged = (change: Partial<LockedCell>): LockedCell => { const c = { ...next, ...change }; return { ...c, sha256: lockedHash(c) }; }, now = { [old.cell]: old.rows };
    const three = next.parts, more = { ...three[1]!, part: 'closes twice' };
    for (const [what, row] of Object.entries({ lost: forged({ parts: [three[1]!, three[2]!, more] }), reworded: forged({ parts: [{ ...three[0]!, part: 'opens a little' }, three[1]!, three[2]!] }), moved: forged({ parts: [{ ...three[0]!, kind: 'incident' }, three[1]!, three[2]!] }), silent: forged({ why: ' ' }), stranger: forged({ grows: 'f'.repeat(64) }) }))
      assert.equal(selectLocked([old, row], now).get(old.cell)!.sha256, old.sha256, `${what}: the old list holds`);
    return { ok: true as const };
  } catch (error) { return { ok: false as const, reason: 'the list did not grow as it may', diff: saw(error) }; }
} }];
