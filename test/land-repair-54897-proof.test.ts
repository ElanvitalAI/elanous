import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envelopeId } from '../src/kit/grid/envelope.js';
import { world } from '../src/ux-sim/sim-world/fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { envelope } from '../src/ux-sim/sim-world/fleet/grid-work-envelope.js';

test('the lending entrypoint carries distinct planned chunks at the same time', async () => {
  const root = mkdtempSync(join(tmpdir(), 'land-repair-54897-'));
  try {
    const q = world(root, 'many', () => null, { policy: { loopSec: 1 } });
    const plan = { at: q.w.now, main: 'main', step: 3, why: 'work', chunks: [
      { organ: 'test', branch: 'find-lines', cells: ['CELL-0'] },
      { organ: 'test', branch: 'find-lines', cells: ['CELL-1'] },
    ] };
    const started: string[] = [];
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    Object.assign(q.p, {
      plan: () => ({ plan, atOnce: 2 }),
      work: async (_taken: ReadonlySet<string>, o: { batch: string; captain: string; places: number; plan: { cells: string[] } }) => {
        const e = envelope({ do: `Measure ${o.plan.cells[0]}` });
        return { chunk: { batch: o.batch, captain: o.captain, base: 'a'.repeat(40), places: o.places, tries: 1, envelopes: [e] }, goals: { [envelopeId(e)]: o.plan.cells } };
      },
      carry: async (ask: { batch: string }) => { started.push(ask.batch); await held; throw Error('outside carrier interrupted'); },
      wait: async (ms: number) => { q.w.now += ms; await new Promise<void>(resolve => setImmediate(resolve)); },
    });
    const running = q.loop();
    for (let i = 0; i < 1000 && started.length < 2; i++) await new Promise<void>(resolve => setImmediate(resolve));
    expect(started.length).toBe(2);
    expect(new Set(started).size).toBe(2);
    const cells = q.rows().flatMap(row => Object.keys(row.goals));
    expect(cells.sort()).toEqual(['CELL-0', 'CELL-1']);
    expect((await q.loop()).waits).toBe('another process carries the chunk');
    release();
    await running;
    expect(q.rows().length).toBe(2);
    expect(q.rows().every(row => !row.end)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
