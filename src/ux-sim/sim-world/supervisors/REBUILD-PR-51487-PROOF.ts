// Synthetic proof of the existing read-before-lock decision door, using real ledger files and lock ownership.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decideWorldEvents, readResourceLedger, resetResourceLedgerCache, type WorldLedgerEvent } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const at = '2026-12-23T00:00:00.000Z';
const actor = (id: string): WorldLedgerEvent => ({ event: 'world-actor', at, by: 'sim', actor: {
  id: `host:${id}`, kind: 'host', mode: 'owner', host: id, meta: { tags: ['role:synthetic'] },
} });
const line = (id: string) => JSON.stringify(actor(id));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-51487-PROOF',
  title: 'Read before the ledger lock and recheck concurrent changes',
  async run(ctx) {
    const path = join(ctx.universeRoot, 'read-before-lock.jsonl');
    const lock = `${path}.lock`;
    try {
      writeFileSync(path, `${line('seed')}\n`);
      // The simulated other writer already owns the real lock. The early planner must run
      // before acquisition; it completes that writer's append and releases its lock.
      writeFileSync(lock, `${process.pid}\n`);
      const seen: string[][] = [];
      const written = decideWorldEvents(path, events => {
        const ids = events.filter(e => e.event === 'world-actor').map(e => e.actor.id);
        seen.push(ids);
        if (seen.length === 1) {
          assert.equal(existsSync(lock), true, 'planning must happen before acquiring the held lock');
          appendFileSync(path, `${line('concurrent')}\n`);
          unlinkSync(lock);
        }
        return ids.includes('host:concurrent') ? [] : [actor('duplicate')];
      });
      assert.deepEqual(seen, [['host:seed'], ['host:seed', 'host:concurrent']]);
      assert.equal(written, 0);
      assert.deepEqual(readResourceLedger(path).filter(e => e.event === 'world-actor').map(e => e.actor.id), ['host:seed', 'host:concurrent']);
      assert.equal(existsSync(lock), false);

      // A complete row without a newline remains readable and is separated from the new row.
      writeFileSync(path, line('no-newline'));
      assert.equal(decideWorldEvents(path, () => [actor('added')]), 1);
      assert.deepEqual(readResourceLedger(path).filter(e => e.event === 'world-actor').map(e => e.actor.id), ['host:no-newline', 'host:added']);

      // A cut-off row must not be joined to a new event or silently discarded.
      const partial = `${line('seed')}\n{"event":`;
      writeFileSync(path, partial);
      assert.throws(() => decideWorldEvents(path, () => [actor('forbidden')]), /incomplete last line/);
      assert.equal(readFileSync(path, 'utf8'), partial);
      assert.equal(existsSync(lock), false);
      ctx.recorder.event('ledger-read-before-lock', { seen, written, newlinePreserved: true, incompleteRejected: true });
      return { ok: true };
    } finally {
      resetResourceLedgerCache();
      if (existsSync(lock)) unlinkSync(lock);
    }
  },
}];
