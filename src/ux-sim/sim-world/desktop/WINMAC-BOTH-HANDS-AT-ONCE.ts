import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runBothHands, type BothHandsPart } from '../../../rtcu/multi-os/both-hands.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-BOTH-HANDS-AT-ONCE',
  title: 'Independent Windows and Mac parts overlap; linked work checks its input',
  async run(ctx) {
    const table = Buffer.from('synthetic table');
    const digest = createHash('sha256').update(table).digest('hex');
    const plan: BothHandsPart[] = [
      { id: 'table', hand: 'windows' }, { id: 'note', hand: 'mac' },
      { id: 'page', hand: 'mac', dependsOn: { id: 'table', sha256: digest } },
    ];
    const started: string[] = [];
    const rows = await runBothHands(plan, {
      signal: new AbortController().signal, now: () => Date.now(),
      windows: async part => { started.push(part.id); await Bun.sleep(200); return table; },
      mac: async (part, input) => {
        started.push(part.id);
        if (part.id === 'page') assert.deepEqual(input, table, `Expected checked table; observed ${input?.toString()}`);
        await Bun.sleep(200); return Buffer.from(part.id);
      },
    });
    const [win, note, page] = rows;
    assert.equal(rows.length, 3, `Expected three rows; observed ${rows.length}`);
    assert(rows.every(row => row.status === 'done'), `Expected all done; observed ${JSON.stringify(rows)}`);
    assert(win!.startedAt! < note!.endedAt! && note!.startedAt! < win!.endedAt!, `Expected overlap; observed ${JSON.stringify(rows)}`);
    assert(page!.startedAt! >= win!.endedAt!, `Expected page after table; observed ${JSON.stringify(rows)}`);
    assert.deepEqual(started.slice(0, 2).sort(), ['note', 'table'], `Expected independent starts; observed ${started}`);
    const bad = await runBothHands([{ id: 'table', hand: 'windows' }, { id: 'page', hand: 'mac', dependsOn: { id: 'table', sha256: '0'.repeat(64) } }], {
      signal: new AbortController().signal, now: () => Date.now(), windows: async () => table,
      mac: async () => { throw Error('Expected no call; observed page started'); },
    });
    assert.equal(bad[1]!.status, 'blocked', `Expected digest mismatch blocked; observed ${JSON.stringify(bad)}`);
    const failed = await runBothHands(plan, {
      signal: new AbortController().signal, now: () => Date.now(),
      windows: async () => { throw Error('synthetic Windows failure'); },
      mac: async () => { await Bun.sleep(20); return Buffer.from('note'); },
    });
    assert.deepEqual(failed.map(row => row.status), ['failed', 'done', 'blocked'], `Expected failure, success, blocked; observed ${JSON.stringify(failed)}`);
    const stop = new AbortController();
    const interrupted = await runBothHands(plan, {
      signal: stop.signal, now: () => Date.now(),
      windows: async () => { stop.abort('person'); return table; },
      mac: async () => Buffer.from('note'),
    });
    assert(interrupted.every(row => row.status === 'stopped'), `Expected stop on person activity; observed ${JSON.stringify(interrupted)}`);
    ctx.recorder.event('desktop.both-hands', { seed: ctx.seed, rows: rows.length });
    return { ok: true };
  },
}];
