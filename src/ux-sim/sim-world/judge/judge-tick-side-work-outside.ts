import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { CellIn } from '../../../judge-butler/done-when.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { orderedFactsRead } from '../../../kit/pr-facts/read-order.js';
import { handOffFacts, readWantedFacts, type FactsWanted } from '../../../kit/pr-facts/facts-reader.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { SimWorldScenario } from '../types.js';

/** 출처: 12-23 06:47–07:48 KST — each judge tick read missing pull request facts for 251 to 281 seconds before it ended, and signed nothing
 *  in that time. Here a real tick finds 12 unread PRs: it must end with none of them read, and the reader that it started reads them later. */
export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-TICK-SIDE-WORK-OUTSIDE', title: 'A judge tick ends while the facts it asked for are read by a process of its own',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'facts-outside'), origin = join(root, 'origin'), home = join(root, 'home');
    mkdirSync(origin, { recursive: true }); mkdirSync(join(root, 'review-results'), { recursive: true }); mkdirSync(join(root, 'memory'), { recursive: true }); mkdirSync(home, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    const file = 'src/change.ts';
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', origin);
    const base = git('rev-parse', 'HEAD');
    const all = Array.from({ length: 12 }, (_, i) => 41000 + i + ctx.seed);
    const heads = new Map<number, string>();
    for (const pr of all) {
      git('checkout', '-q', '--detach', base);
      mkdirSync(dirname(join(origin, file)), { recursive: true }); writeFileSync(join(origin, file), `change ${pr}`);
      git('add', file); git('commit', '-qm', `change ${pr}`);
      heads.set(pr, git('rev-parse', 'HEAD')); git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
    }
    const metaFile = join(home, 'pr-meta.json');
    writeFileSync(metaFile, JSON.stringify(Object.fromEntries(all.map(pr => [pr, { head: heads.get(pr), files: [file], title: `C-${pr}`, body: `칸: C-${pr}`, headRef: `b${pr}` }]))));
    const cell = (id: string, prs: number[], day: number): CellIn => ({ id, title: id, status: 'yellow', owner: 'SIM-H-01', evidence: prs.map(pr => `#${pr} merged`).join('\n'),
      doneCriterion: 'done', updatedAt: `2026-12-${String(day).padStart(2, '0')}T00:00:00.000Z`, updatedBy: 'SIM-H-01' });
    const cells = all.map((pr, i) => cell(`C-${pr}`, [pr], 1 + i));
    const open = () => {
      const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map(), inactiveRefreshTicks: 2 });
      const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(all.map(pr => [pr, base])), landedHead: () => null, mergedHead: pr => heads.get(pr) ?? null,
        prMeta: () => { throw new Error('a tick never reads metadata itself'); }, cells: cells.map(c => ({ id: c.id })), security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }), receipt: () => null };
      return { cache, sources };
    };
    const store = fileDeskStore(join(root, 'desk')), readNow = () => { const { cache, sources } = open(); return all.filter(pr => cache.tier(pr, sources) === 'reuse'); };
    const batch = () => ({ store, open, metaFile, repo: origin, budgetMs: 60_000, restMax: 0, mirror: (prs: number[]) => judgeMirror(origin, prs, origin) });
    const read = ({ prs }: FactsWanted) => collectLocalFacts(batch(), prs);
    let starts = 0;
    const tick = async (waiting = cells) => {
      const pending = new Set<number>();
      const ports: ButlerPorts = { memory: fileMemory(join(root, 'memory')), merged: new Set(all), sign: () => { throw new Error('nothing can be signed without facts'); },
        readCell: id => cells.find(c => c.id === id) ?? null, freshFacts: () => new Map(), pendingFacts: pr => pending.has(pr),
        enqueueFacts: orderedFactsRead({ cells: waiting, pending, due: new Set(), stateRoot: root, sources: open().sources, batch,
          handOff: prs => handOffFacts(home, { version: '0.4.25', prs, at: '2026-12-22T22:52:43.000Z' }, () => { starts++; }) }),
        expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null };
      const view: ButlerView = { now: new Date('2026-12-22T22:52:43.000Z'), version: '0.4.25', cells: [], factsWaiting: waiting, prFacts: new Map(), holds: [], blocks: [], hands: [] };
      return (await runTick(view, ports) as { factsReader?: ReturnType<typeof handOffFacts> }).factsReader;
    };

    const first = await tick(), afterTick = readNow();
    ctx.recorder.event('judge.facts.handoff', { wanted: first?.wanted, starts, readByTick: afterTick.length });
    if (afterTick.length || first?.wanted !== all.length || starts !== 1) return { ok: false, diff: `the tick read ${afterTick.length} PRs itself, handed off ${first?.wanted}, started ${starts}` };
    const wanted = (JSON.parse(readFileSync(join(home, 'facts-reader', 'wanted.json'), 'utf8')) as FactsWanted).prs;
    if (wanted.join() !== all.join()) return { ok: false, diff: `the oldest waiting cell must stay first: ${wanted}` };

    // A reader that dies frees its lock, and the next tick says what happened to it.
    const died = await readWantedFacts(home, () => { throw new Error('the reader died'); });
    const second = await tick();
    if (!('error' in died) || !second?.last?.error?.includes('the reader died')) return { ok: false, diff: `a dead reader is not in the next report: ${JSON.stringify(second)}` };

    // While one reader works, another one is refused, and a tick that opened the cache before it keeps the rows that it publishes.
    const sweep = open(); sweep.cache.beginPass();
    let other: Awaited<ReturnType<typeof readWantedFacts>> | undefined, asked = 0;
    const slow = readWantedFacts(home, w => { asked++; void readWantedFacts(home, () => { asked++; return { asked: 0, published: 0 }; }).then(r => { other = r; }); return read(w); });
    const done = await slow; await Promise.resolve();
    sweep.cache.flush(true);
    const known = readNow();
    ctx.recorder.event('judge.facts.read', { report: done, other, readers: asked, known: known.length });
    if (asked !== 1 || !other || !('skipped' in other)) return { ok: false, diff: `two readers ran at once: ${asked} ${JSON.stringify(other)}` };
    if (known.length !== all.length) return { ok: false, diff: `${known.length} of ${all.length} PRs are known after the reader and an overlapping tick` };

    // JUDGE-FACTS-COLD-CACHE: a pass has room for 5 of the 12 PRs. The same reader goes on until the list is read, and stops when a pass reads nothing.
    rmSync(join(home, 'sign-cache.json'), { force: true });
    await tick();
    let passes = 0;
    const small = await readWantedFacts(home, ({ prs }) => { passes++; const have = new Set(readNow()), left = prs.filter(pr => !have.has(pr)); return { asked: left.length, published: collectLocalFacts(batch(), left.slice(0, 5)).published }; }, 60_000);
    ctx.recorder.event('judge.facts.cold', { passes, report: small, known: readNow().length });
    if (passes !== 3 || readNow().length !== all.length || !('published' in small) || small.asked !== all.length || small.published !== all.length) return { ok: false, diff: `a cold cache stayed cold: ${passes} passes, ${readNow().length} of ${all.length} known, ${JSON.stringify(small)}` };

    // A tick with nothing left to read starts no reader and still shows the last result.
    const before = starts, idle = await tick([]);
    if (starts !== before || idle?.wanted !== 0 || idle.last?.published !== all.length) return { ok: false, diff: `an idle tick started ${starts - before} and reports ${JSON.stringify(idle)}` };
    let empty = 0; await tick();
    await readWantedFacts(home, () => { empty++; return { asked: 3, published: 0 }; }, 60_000);
    if (empty > 1) return { ok: false, diff: `a reader that reads nothing went on ${empty} times` };
    return { ok: true };
  },
}];
