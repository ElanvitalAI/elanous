// THE-TURN-GOES-IN-ORDER — the ones that wait for the conductor's ledger get it in the order they came, and nobody who does not look holds the others.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askUrgent, endTurn, endUrgent, standInLine, tryTurn, withTurn } from '../../../kit/fleet-conductor/turn.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'THE-TURN-GOES-IN-ORDER', DEAD = 2 ** 30;
const wait = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL, title: 'The one that waits longest for the ledger gets it next, and one that does not look holds nobody',
  async run(ctx) {
    const world = (name: string) => {
      const dir = join(ctx.universeRoot, name); mkdirSync(dir, { recursive: true });
      const papers = (): string[] => existsSync(join(dir, 'turn.line')) ? readdirSync(join(dir, 'turn.line')) : [];
      const old = (pid: number, looked: number): void => { mkdirSync(join(dir, 'turn.line'), { recursive: true }); const p = join(dir, 'turn.line', `${String(Date.now() - 60_000).padStart(14, '0')}-${pid}-1`); writeFileSync(p, '{}'); const at = new Date(Date.now() - looked); utimesSync(p, at, at); };
      return { dir, papers, old, who: (runId: string, more: object = {}) => ({ dir, runId, ...more }) };
    };
    // C1: eight come one after the other while the turn is taken, and look at different moments. They get it in the order they came, one at a time.
    {
      const w = world('order'), got: number[] = []; let inside = 0;
      const holder = w.who('holder'); assert.ok(tryTurn(holder));
      const all: Promise<unknown>[] = [];
      for (let i = 0; i < 8; i++) { all.push(withTurn(w.who(`w${i}`, { waitTurn: () => wait(20 + (i * 37 + ctx.seed * 13) % 90) }), 20_000, async () => { assert.equal(++inside, 1); got.push(i); await wait(15); inside--; })); await wait(5); }
      endTurn(holder); await Promise.all(all);
      assert.deepEqual(got, [0, 1, 2, 3, 4, 5, 6, 7]); assert.deepEqual(w.papers(), [], 'everybody took its paper along');
    }
    // C2: the first in line died, and another one is alive but does not look. Neither holds the next one for long.
    {
      const w = world('gone'); w.old(DEAD, 0); let t = Date.now();
      assert.ok((await withTurn(w.who('a'), 5_000, () => true)).ok); assert.ok(Date.now() - t < 1_500, 'a dead one was waited for'); assert.deepEqual(w.papers(), []);
      w.old(process.pid, 1_000); t = Date.now();
      assert.ok((await withTurn(w.who('b'), 8_000, () => true)).ok); assert.ok(Date.now() - t < 4_000, 'one that does not look was waited for'); assert.equal(w.papers().length, 1, 'it keeps its place for when it looks again');
    }
    // C3: whoever gives up takes its paper along, and says who had the turn.
    {
      const w = world('late'), holder = w.who('holder'); assert.ok(tryTurn(holder));
      assert.deepEqual(await withTurn(w.who('a'), 300, () => true), { ok: false, late: 'holder' }); assert.deepEqual(w.papers(), []); endTurn(holder);
      await assert.rejects(withTurn(w.who('b'), 300, () => { throw new Error('its step failed'); })); assert.deepEqual(w.papers(), []); assert.ok(tryTurn(holder), 'the turn is free after a step that failed');
    }
    // C4: the work of a leaving server goes in front of the whole line.
    {
      const w = world('urgent'), first = standInLine(w.who('first')), move = w.who('move'); assert.ok(first.next());
      askUrgent(move); const its = standInLine(move); assert.ok(its.next()); assert.ok(tryTurn(move)); endTurn(move); endUrgent(move); its.leave(); first.leave();
    }
    // E1: the way back: without the order whoever looks first has it, and nothing is written.
    {
      const w = world('back'), one = standInLine(w.who('one')), two = standInLine(w.who('two', { policy: { lock: { turnInOrder: false } } }));
      assert.ok(one.next() && two.next()); assert.equal(w.papers().length, 1); one.leave();
    }
    return { ok: true };
  },
}];
