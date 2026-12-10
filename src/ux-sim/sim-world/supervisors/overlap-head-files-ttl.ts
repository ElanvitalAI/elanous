// SUPERVISOR-LOOPS-RESERVE-ALL-1 — prove the shipped head-files cache through the PR diff entry point.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { prHeadFiles, type GitRunner } from '../../../kit/feature-overlap/git.js';
import { fileHeadFilesCache } from '../../../kit/feature-overlap/live.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = 'a'.repeat(40);
const TTL = 100;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SUP-OVERLAP-HEAD-FILES-TTL',
  title: 'PR head diff reuses unchanged heads, expires at TTL, retries faults and bypasses at TTL zero',
  async run(ctx) {
    // The only device is a local fake Git reader; neither a real repo nor the host state root is touched.
    const repo = join(ctx.universeRoot, 'fake-git');
    const path = join(ctx.universeRoot, 'cache', 'git-read', 'pr-head-files.json');
    mkdirSync(repo, { recursive: true });
    let diffCalls = 0;
    let failNext = false;
    const git: GitRunner = (cwd, args) => {
      if (cwd !== repo || args[0] !== 'diff' || args[1] !== '--name-only')
        throw new Error(`unexpected fake Git call: ${cwd} ${args.join(' ')}`);
      diffCalls++;
      if (failNext) { failNext = false; return { status: 1, out: '' }; }
      return { status: 0, out: `src/change-${diffCalls}.ts\n` };
    };
    const observed: Array<{ case: string; files: string[] | null; calls: number; persisted: boolean }> = [];
    const read = (caseName: string, base: string, now: number, ttl = TTL): void => {
      const holder = fileHeadFilesCache(path, now, ttl);
      const files = prHeadFiles(git, repo, base, HEAD.toUpperCase(), 1000, holder?.cache ?? null);
      holder?.save();
      observed.push({ case: caseName, files, calls: diffCalls, persisted: existsSync(path) });
    };
    read('initial', 'main-1', 1000);
    read('unchanged-head-moving-main', 'main-2', 1099);
    read('ttl-boundary', 'main-3', 1100);
    read('ttl-fresh', 'main-4', 1199);
    failNext = true;
    read('failed-diff', 'main-5', 1200);
    const afterFailure = JSON.parse(readFileSync(path, 'utf8')) as Record<string, { at: number; files: string[] }>;
    const failureUncached = afterFailure[HEAD]?.at === 1100
      && JSON.stringify(afterFailure[HEAD]?.files) === JSON.stringify(['src/change-2.ts']);
    read('retry-failed-diff', 'main-6', 1201);
    read('ttl-zero', 'main-7', 1202, 0);
    const expected = [
      { case: 'initial', files: ['src/change-1.ts'], calls: 1, persisted: true },
      { case: 'unchanged-head-moving-main', files: ['src/change-1.ts'], calls: 1, persisted: true },
      { case: 'ttl-boundary', files: ['src/change-2.ts'], calls: 2, persisted: true },
      { case: 'ttl-fresh', files: ['src/change-2.ts'], calls: 2, persisted: true },
      { case: 'failed-diff', files: null, calls: 3, persisted: true },
      { case: 'retry-failed-diff', files: ['src/change-4.ts'], calls: 4, persisted: true },
      { case: 'ttl-zero', files: ['src/change-5.ts'], calls: 5, persisted: true },
    ];
    // A failed diff must not replace the previous disk row; the successful retry must.
    const rows = JSON.parse(readFileSync(path, 'utf8')) as Record<string, { at: number; files: string[] }>;
    const diskMatches = Object.keys(rows).length === 1 && rows[HEAD]?.at === 1201
      && JSON.stringify(rows[HEAD]?.files) === JSON.stringify(['src/change-4.ts']);
    const ok = JSON.stringify(observed) === JSON.stringify(expected) && failureUncached && diskMatches;
    ctx.recorder.event('overlap-head-files-ttl', { observed, failureUncached, diskMatches });
    return ok ? { ok: true } : { ok: false, reason: 'head-files-ttl-mismatch', diff: JSON.stringify({ observed, expected, failureUncached, diskMatches }) };
  },
}];
