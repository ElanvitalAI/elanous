import assert from 'node:assert/strict';
import { runPartQueue } from '../../../rtcu/multi-os/part-queue.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINGRID-LOST-PC-PART-TAKEN',
  title: 'A lost PC leaves a read-only part for another PC',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run() {
    // Synthetic guest replies; the actual queue is the shipped entry.
    let late!: (value: string) => void;
    let calls = 0;
    const receipt = await runPartQueue(Array.from({ length: 6 }, (_, i) => ({ id: `part-${i + 1}`, input: i, readOnly: true })), ['pc-1', 'pc-2', 'pc-3'], {
      leaseMs: 20,
      async wake() { return true; },
      async run(pc, part, ctx) {
        ctx.step('reading');
        if (pc === 'pc-2' && ++calls === 2) return new Promise<string>(resolve => { late = resolve; });
        return part.id;
      },
    });
    assert.equal(receipt.results.length, 6, `Expected six accepted results; observed ${receipt.results.length}`);
    assert.equal(new Set(receipt.results.map(r => r.part)).size, 6, 'Expected six distinct parts; observed duplicate results');
    assert.equal(receipt.handoffs.length, 0, `Expected no handoffs; observed ${JSON.stringify(receipt.handoffs)}`);
    assert.equal(receipt.moves.length, 1, `Expected one move; observed ${JSON.stringify(receipt.moves)}`);
    const move = receipt.moves[0]!;
    assert.equal(move.from, 'pc-2', `Expected source pc-2; observed ${move.from}`);
    assert.notEqual(move.to, move.from, `Expected a different destination; observed ${move.to}`);
    assert.match(move.reason, /lease expired/, `Expected lease expiry; observed ${move.reason}`);
    assert.equal(receipt.results.find(r => r.part === move.part)?.pc, move.to, `Expected moved part at ${move.to}; observed ${JSON.stringify(receipt.results)}`);
    late('old result');
    await Promise.resolve();
    assert.equal(receipt.results.length, 6, `Expected old result rejected; observed ${receipt.results.length} results`);
    assert.ok(receipt.results.every(r => r.result !== 'old result'), 'Expected old result rejected; observed old result');

    const unsafe = await runPartQueue([{ id: 'write', input: 0, readOnly: false }], ['pc-1', 'pc-2'], {
      leaseMs: 20, async wake() { return true; },
      async run(_pc, _part, ctx): Promise<string> { ctx.step('sent externally'); throw Error('connection lost'); },
    });
    assert.equal(unsafe.results.length, 0, `Expected no write result; observed ${JSON.stringify(unsafe.results)}`);
    assert.deepEqual(unsafe.handoffs.map(h => [h.part, h.lastStep]), [['write', 'sent externally']], `Expected human handoff with last step; observed ${JSON.stringify(unsafe.handoffs)}`);
    assert.equal(unsafe.moves.length, 0, `Expected no repeat of write; observed ${JSON.stringify(unsafe.moves)}`);

    const alone = await runPartQueue([{ id: 'one', input: 0, readOnly: true }], ['pc-1'], {
      leaseMs: 20, async wake() { return false; }, async run() { return 'unexpected'; },
    });
    assert.equal(alone.results.length, 0, `Expected no result on lost only PC; observed ${JSON.stringify(alone.results)}`);
    assert.equal(alone.handoffs.length, 1, `Expected handoff when no other PC exists; observed ${JSON.stringify(alone.handoffs)}`);
    return { ok: true };
  },
}];
