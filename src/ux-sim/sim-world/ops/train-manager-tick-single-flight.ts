import { deepStrictEqual, rejects, strictEqual } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLandTickSnapshot } from '../../../cli/land-graph-cli.js';
import { liveOverlapMap } from '../../../kit/feature-overlap/live.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import type { SimWorldScenario } from '../types.js';

const main = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const head7 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const head9 = 'cccccccccccccccccccccccccccccccccccccccc';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TRAIN-MANAGER-TICK-SINGLE-FLIGHT',
  title: 'Train manager serializes ticks and uses one Git snapshot',
  async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'train-state');
    const repo = join(ctx.universeRoot, 'repo');
    const home = join(stateRoot, 'loop-agents', 'train-manager');
    const lastTick = join(home, 'last-tick.json');
    mkdirSync(repo, { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(lastTick, '{"at":"2026-12-07T00:00:00.000Z"}');
    mkdirSync(join(stateRoot, 'land-graph'));
    writeFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'),
      JSON.stringify({ event: 'decision', action: 'land', pr: 9, head: head9, at: '2026-12-07T04:59:00.000Z' }) + '\n');

    let clock = new Date('2026-12-07T05:00:00Z');
    const now = () => clock;
    const hold = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const fetches: string[][] = [];
    const diffInputs: string[][] = [];
    let metadataReads = 0;
    const tick = runLockedTick(home, async () => {
      started.resolve();
      await hold.promise;
      const snapshot = readLandTickSnapshot(stateRoot, {}, { root: repo, slug: 'sim/train' }, {
        now: () => clock.getTime(),
        readPrs: () => {
          metadataReads++;
          return [
            { number: 7, headRefOid: head9, files: [{ path: 'old.ts' }], state: 'OPEN' },
            { number: 9, headRefOid: head9, files: [{ path: 'missing.ts' }], state: 'OPEN' },
          ];
        },
        git: (_cwd, args) => {
          if (args[0] === 'fetch') {
            fetches.push([...args]);
            return { status: 0, stdout: '', stderr: '' };
          }
          const refs: Record<string, string> = {
            'refs/remotes/origin/main': main, 'refs/remotes/origin/pr/7': head7, 'refs/remotes/origin/pr/9': head9,
          };
          return { status: 0, stdout: refs[args[2] ?? ''] ?? '', stderr: '' };
        },
      });
      const { map } = liveOverlapMap({
        repo, stateRoot, nowMs: clock.getTime(), openPrs: snapshot.openPrs, gitSnapshot: snapshot.gitSnapshot,
        git: (_cwd, args, _timeout, opts) => {
          if (args[0] === 'fetch') fetches.push([...args]);
          strictEqual(opts?.noLazyFetch, true);
          if (args[0] === 'cat-file') return { status: 0, out: `${head7} commit\n${head9} missing\n` };
          if (args[0] === 'diff') diffInputs.push([...args]);
          return { status: 1, out: '' };
        },
      });
      deepStrictEqual(map.nodes.filter(n => n.pr).map(n => [n.pr, n.head, n.stage]), [
        [7, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'pr-opened'],
        [9, 'cccccccccccccccccccccccccccccccccccccccc', 'landing-queue'],
      ]);
      return { at: '2026-12-07T05:00:00.000Z' };
    }, now);

    await Promise.race([started.promise, tick]);
    clock = new Date('2026-12-07T05:21:00Z');
    try {
      const skip = await runLockedTick(home, async () => {
        throw new Error('Overlapping tick ran');
      }, now);
      // TRAIN-MANAGER-RETRY-WAIT-STALL-1209: the skip also names the holder (pid ⊕ age) — no staleSec here, so never stale
      deepStrictEqual('skipped' in skip ? { skipped: skip.skipped, stale: 'stale' in skip } : skip, { skipped: 'tick-running', stale: false });
      deepStrictEqual(JSON.parse(readFileSync(lastTick, 'utf8')), { at: '2026-12-07T00:00:00.000Z' });
    } finally { hold.resolve(); }
    await tick;
    deepStrictEqual(JSON.parse(readFileSync(lastTick, 'utf8')), { at: '2026-12-07T05:21:00.000Z' });
    strictEqual(metadataReads, 1);
    deepStrictEqual(fetches, [[
      'fetch', '--quiet', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main',
      '+refs/pull/7/head:refs/remotes/origin/pr/7', '+refs/pull/9/head:refs/remotes/origin/pr/9',
    ]]);
    strictEqual(diffInputs.length, 2);
    strictEqual(diffInputs[0]?.at(-1), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa...bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    strictEqual(diffInputs[1]?.at(-1), 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa...cccccccccccccccccccccccccccccccccccccccc');

    await rejects(runLockedTick(home, async () => { throw new Error('Tick failed'); }, now), /Tick failed/);
    deepStrictEqual(JSON.parse(readFileSync(lastTick, 'utf8')), { at: '2026-12-07T05:21:00.000Z' });
    clock = new Date('2026-12-07T05:31:00Z');
    await runLockedTick(home, async () => ({ at: '2026-12-07T05:30:00.000Z' }), now);
    deepStrictEqual(JSON.parse(readFileSync(lastTick, 'utf8')), { at: '2026-12-07T05:31:00.000Z' });
    ctx.recorder.event('train-manager-tick', { metadataReads, fetches: fetches.length, overlap: 'skipped', retry: 'completed' });
    return { ok: true };
  },
}];
