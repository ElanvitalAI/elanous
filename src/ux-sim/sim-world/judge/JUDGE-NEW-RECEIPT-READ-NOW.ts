import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { fleetFacts } from '../../../kit/pr-facts/fleet.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

/** Source: 12-23 19:11 KST. 65 landed heads had a passing receipt on disk, the oldest for an hour. The judge still wrote «no same-head
 *  receipt» for their cells and asked its reader for none of them, because a saved row was served until its refresh was due.
 *  The world is a real git repository, the judge's saved facts, its question to them in a tick, and its reader. Receipts arrive
 *  between two ticks: a first one, a pass after a failure, and a second failure with another count. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-NEW-RECEIPT-READ-NOW', title: 'A receipt that arrived since the last tick is read in the next one, and nothing else is read again',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'new-receipt'), origin = join(root, 'origin'), home = join(root, 'home'), file = 'src/change.ts';
    for (const dir of [origin, join(root, 'review-results'), home]) mkdirSync(dir, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', origin);
    const base = git('rev-parse', 'HEAD'), first = 47000 + ctx.seed;
    const [FIRST, PASS_AFTER_FAIL, FAIL_AGAIN, STILL_NONE, STILL_FAIL, PASSED] = [0, 1, 2, 3, 4, 5].map(i => first + i) as [number, number, number, number, number, number];
    const all = [FIRST, PASS_AFTER_FAIL, FAIL_AGAIN, STILL_NONE, STILL_FAIL, PASSED], heads = new Map<number, string>();
    for (const pr of all) {
      git('checkout', '-q', '--detach', base); mkdirSync(join(origin, 'src'), { recursive: true }); writeFileSync(join(origin, file), `change ${pr}`);
      git('add', file); git('commit', '-qm', `change ${pr}`);
      heads.set(pr, git('rev-parse', 'HEAD')); git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
    }
    const metaFile = join(home, 'pr-meta.json');
    writeFileSync(metaFile, JSON.stringify(Object.fromEntries(all.map(pr => [pr, { head: heads.get(pr), files: [file], title: `C-${pr}`, body: `칸: C-${pr}`, headRef: `b${pr}` }]))));
    const fails = new Map<number, number>([[PASS_AFTER_FAIL, 2], [FAIL_AGAIN, 2], [STILL_FAIL, 1], [PASSED, 0]]);
    const cells: CellIn[] = all.map(pr => ({ id: `C-${pr}`, title: `C-${pr}`, status: 'yellow', owner: 'SIM-H-01', evidence: `#${pr} merged`, doneCriterion: 'done', updatedAt: '2026-12-23T00:00:00.000Z', updatedBy: 'SIM-H-01' }));
    const open = () => {
      const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: 1000, ruling: () => '' });
      const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(all.map(pr => [pr, base])), landedHead: pr => heads.get(pr) ?? null, mergedHead: pr => heads.get(pr) ?? null,
        prMeta: () => { throw new Error('a tick never reads metadata itself'); }, cells: cells.map(c => ({ id: c.id })), security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }),
        receipt: (pr, head) => { const fail = fails.get(pr); return fail === undefined ? null
          : { head, dir: `PREGATE-${fail ? 'RED' : 'GREEN'}/${pr}-${head.slice(0, 12)}-sim`, focusedFiles: 1, focused: { pass: 3, fail }, grade: 'L2', focusedExit: fail ? 1 : 0, focusedList: [file] }; } };
      return { cache, sources };
    };
    const store = fileDeskStore(join(root, 'desk'));
    /** One tick: the judge asks its saved facts, then hands what it lacks to the reader. */
    const tick = () => {
      const pending = new Set<number>(), { cache, sources } = open();
      const asked = fleetFacts({ cache, sources, store, kinds: { kinds: new Map() } as never, build: null, policyHash: null, main: null, version: '0.4.25', pending: pr => pending.add(pr) })(all, true, 'cache-only');
      const wanted = [...pending].sort();
      orderedFactsRead({ cells, pending, due: new Set(), stateRoot: root, sources,
        batch: () => ({ store, open, metaFile, repo: origin, budgetMs: 60_000, restMax: 0, mirror: prs => judgeMirror(origin, prs, origin) }) })(new Set());
      return { wanted, saw: Object.fromEntries([...asked].map(([pr, f]) => [pr, f.receipt?.focusedExit ?? null])) };
    };
    const cold = tick(), quiet = tick();
    fails.set(FIRST, 0); fails.set(PASS_AFTER_FAIL, 0); fails.set(FAIL_AGAIN, 1);
    const arrived = tick(), after = tick();
    ctx.recorder.event('judge.receipt.arrived', { cold: cold.wanted, quiet: quiet.wanted, arrived: arrived.wanted, after });
    const same = (a: readonly number[], b: readonly number[]) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    if (!same(cold.wanted, all)) return { ok: false, diff: `the first tick read ${cold.wanted}` };
    if (quiet.wanted.length) return { ok: false, diff: `nothing changed, yet ${quiet.wanted} were read again` };
    if (!same(arrived.wanted, [FIRST, PASS_AFTER_FAIL, FAIL_AGAIN])) return { ok: false, diff: `new receipts of ${[FIRST, PASS_AFTER_FAIL, FAIL_AGAIN]}, but the tick asked for ${arrived.wanted}` };
    if (after.wanted.length || after.saw[FIRST] !== 0 || after.saw[PASS_AFTER_FAIL] !== 0 || after.saw[STILL_NONE] !== null || after.saw[STILL_FAIL] !== 1 || after.saw[PASSED] !== 0)
      return { ok: false, diff: `the tick after it: asked ${after.wanted}, saw ${JSON.stringify(after.saw)}` };
    return { ok: true };
  },
}];
