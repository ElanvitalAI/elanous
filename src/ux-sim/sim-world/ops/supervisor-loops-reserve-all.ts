import { deepStrictEqual, strictEqual, ok } from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prHeadFiles, type GitRunner } from '../../../kit/feature-overlap/git.js';
import { fileHeadFilesCache } from '../../../kit/feature-overlap/live.js';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { gitReadTtlMs } from '../../../kit/git-read-cache/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUPERVISOR-LOOPS-RESERVE-ALL',
  title: 'Supervisor overlap head cache under run timeouts',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'loop-agents', 'train-manager');
    mkdirSync(home, { recursive: true });
    const path = join(ctx.universeRoot, 'cache', 'heads.json');
    const a = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const b = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const c = 'cccccccccccccccccccccccccccccccccccccccc';
    const d = 'dddddddddddddddddddddddddddddddddddddddd';
    let now = Date.parse('2026-12-07T00:00:00Z');
    let calls: string[][] = [];
    const git: GitRunner = (_repo, args) => { calls.push([...args]); return { status: 0, out: 'src/a.ts\n' }; };
    strictEqual(gitReadTtlMs('pr_head_files'), 21600000);
    for (let minute = 0; minute <= 120; minute += 10) {
      now = Date.parse('2026-12-07T00:00:00Z') + minute * 60000;
      await runLockedTick(home, async () => {
        const cache = fileHeadFilesCache(path, now)!;
        deepStrictEqual(prHeadFiles(git, '/fake', minute ? b : a, c, 5000, cache.cache), ['src/a.ts']);
        cache.save();
        return { at: new Date(now).toISOString() };
      }, () => new Date(now));
      const at = Date.parse(JSON.parse(readFileSync(join(home, 'last-tick.json'), 'utf8')).at);
      ok(now - at < 1800000);
    }
    deepStrictEqual(calls, [['diff', '--name-only', `${a}...${c}`]]);
    const cache = fileHeadFilesCache(path, now)!;
    prHeadFiles(git, '/fake', b, d, 5000, cache.cache);
    strictEqual(calls.length, 2);
    const expired = fileHeadFilesCache(path, Date.parse('2026-12-07T06:00:00Z'))!;
    prHeadFiles(git, '/fake', b, c, 5000, expired.cache);
    strictEqual(calls.length, 3);
    const fail: GitRunner = () => ({ status: 128, out: '' });
    strictEqual(prHeadFiles(fail, '/fake', b, d, 5000, expired.cache), null);
    strictEqual(expired.cache.get(d), undefined);
    strictEqual(fileHeadFilesCache(path, now, 0), null);
    prHeadFiles(git, '/fake', b, c, 5000, null);
    strictEqual(calls.length, 4);
    ctx.recorder.event('head-cache-and-ticks', { simulatedMinutes: 120, unchangedHeadDiffs: 1, ttlHours: 6 });
    return { ok: true };
  },
}];
