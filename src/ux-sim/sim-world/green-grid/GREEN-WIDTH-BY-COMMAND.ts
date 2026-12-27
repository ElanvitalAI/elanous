// A person steers the lending loop with `eln green width` and `eln green stop` while a chunk runs.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveLend } from '../../../kit/fleet-conductor/lend-chunk-live.js';
import { envelopeId } from '../../../kit/grid/envelope.js';
import { seedRecord, seedRecordPath } from '../../../kit/grid/green-status.js';
import { opsNumber } from '../../../kit/ops-values/reader.js';
import { world } from '../fleet/CONDUCTOR-LENDS-A-CHUNK.js';
import { envelope } from '../fleet/grid-work-envelope.js';
import type { SimWorldScenario } from '../types.js';
import { type } from './green-cli-hand.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-WIDTH-BY-COMMAND', title: 'A person makes the green command wider, narrower, or stops it', async run(ctx) {
  const q = world(ctx.universeRoot, 'width', piece => piece === 0 ? { settled: 'agreed' } : null, { policy: { loopSec: 900, atOnce: 1 } }), root = join(ctx.universeRoot, 'width'), width = () => opsNumber('green-command.yaml#width', root), waits: Array<() => void> = [], starts: string[] = [], carry = q.p.carry;
  const put = (path: string, value: unknown): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(value)); };
  const flush = async (): Promise<void> => { for (let i = 0; i < 200; i++) await new Promise<void>(ok => { setImmediate(ok); }); };
  const tick = async (): Promise<void> => { q.w.now += 60_000; for (const go of waits.splice(0)) go(); await flush(); };
  const plan = (...cells: string[]): void => put(join(root, 'loop-agents/grid/green-command-plan.json'), { at: q.w.now, main: 'a'.repeat(40), step: 1, why: 'x', chunks: cells.map(c => ({ organ: 'o', branch: 'find-lines', cells: [c] })) });
  const drain = async (run: Promise<unknown>): Promise<void> => { let done = false; void run.finally(() => { done = true; }); for (let i = 0; !done && i < 50; i++) await tick(); assert.ok(done, 'the window ends'); await run; };
  try {
    // Without a clean record of the seeds only 0 and 1.
    const no = async (value: string, why: RegExp, code = 3): Promise<void> => { const got = await type(root, ['width', value]); assert.match(got.said, why); assert.equal(got.code, code); assert.equal(width(), 1, `width ${value} changed nothing`); };
    await no('3', /기록이 없습니다/u); await no('all', /기록이 없습니다/u); await no('2', /0, 1, 3, 8, all/u, 2);
    const lines = (n: number, broken: Record<number, string[]> = {}): string[] => Array.from({ length: n }, (_, i) => JSON.stringify({ seed: i + 1, broken: broken[i + 1] ?? [] })), record = (said: readonly string[]): void => put(seedRecordPath(root), seedRecord(said, 'a'.repeat(12), 1));
    record(lines(199)); await no('3', /199개만/u); record([...lines(199), '{"seed":7,"broken":[]}']); await no('3', /199개만/u);
    record(lines(200, { 9: ['1: green, proves nothing'] })); await no('3', /거짓 초록 1/u); record(lines(200, { 9: ['3: gone'], 10: ['5: waits'] })); await no('3', /잃은 일 1, 끝없는 기다림 1/u); record([...lines(200), '{"seed":201,"fell":"Error"}']); await no('8', /멈춘 씨앗 1/u);
    // The running loop: one chunk runs, `stop` keeps the next one of the plan back and lets the first end; width 1 starts it.
    const live = liveLend(q.d); q.w.silent = true;
    Object.assign(q.p, { plan: live.plan, wait: () => new Promise<void>(ok => { waits.push(ok); }), carry: async (...a: Parameters<typeof carry>) => { starts.push(a[0].batch); return carry(...a); },
      work: async (_taken: ReadonlySet<string>, o: { batch: string; captain: string; places: number; plan?: { cells: readonly string[] } }) => { if (!o.plan?.cells.length) return 'no planned chunk'; const e = envelope({ do: `Chunk ${o.batch}` }); return { chunk: { batch: o.batch, captain: o.captain, base: 'a'.repeat(40), places: o.places, tries: 1, envelopes: [e] }, goals: { [envelopeId(e)]: o.plan.cells } }; } });
    plan('A', 'B'); let run = q.loop(); await flush(); assert.equal(starts.length, 1, 'one chunk runs');
    const stop = await type(root, ['stop']); assert.equal(stop.code, 0); assert.match(stop.said, /돌고 있는 묶음은 끝까지/u); assert.equal(width(), 0);
    q.w.silent = false; await drain(run); assert.equal(starts.length, 1, 'nothing new after stop'); assert.equal(q.rows().filter(r => r.end).length, 1, 'the running chunk came to its end');
    assert.match((await type(root, ['status'], { now: () => q.w.now, history: () => [] })).said, /폭 0 .*[\s\S]*막는 것: 폭이 0 이라 멈춰/u);
    assert.equal((await type(root, ['width', '1'])).code, 0); q.next(); plan('B'); run = q.loop(); await flush(); assert.equal(starts.length, 2, 'width 1 starts the next one within a minute');
    await drain(run);
    record(lines(200)); assert.equal((await type(root, ['width', '3'])).code, 0); assert.equal(width(), 3); assert.equal((await type(root, ['width', 'all'])).code, 0); assert.equal(width(), 16);
    record(lines(1)); assert.equal((await type(root, ['stop'])).code, 0, 'stop never asks for the seeds'); assert.equal(width(), 0);
    return { ok: true };
  } catch (error) { q.w.silent = false; await type(root, ['stop']); for (let i = 0; i < 50; i++) await tick(); return { ok: false, reason: 'the width a person typed did not steer the loop', diff: saw(error) }; }
} }];
