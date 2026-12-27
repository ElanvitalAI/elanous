import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { handOffFacts, readWantedFacts, type FactsWanted } from '../../../kit/pr-facts/facts-reader.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { judgeMirror } from '../../../kit/pr-facts/judge-mirror.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { InstallIdentity, InstallProbe } from '../../../kit/serve-upgrade-watch/index.js';
import type { SimWorldScenario } from '../types.js';

const identity = (id: string, versionDir: string): InstallIdentity => ({ id, versionDir, commit: id });
const oldId = identity('old@aaaaaaaaaaaa', 'old'), newId = identity('new@bbbbbbbbbbbb', 'new');

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-READER-ONE-BUILD', title: 'A facts reader stops at an install and cannot erase the new build cache',
  async run(ctx) {
    const root = join(ctx.universeRoot, `facts-one-build-${ctx.seed}`), origin = join(root, 'origin');
    mkdirSync(origin, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', origin, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'base'); git('remote', 'add', 'origin', origin);
    const base = git('rev-parse', 'HEAD'), prs = [41001, 41002, 41003], heads = new Map<number, string>(), file = 'src/change.ts';
    for (const pr of prs) {
      git('checkout', '-q', '--detach', base); mkdirSync(dirname(join(origin, file)), { recursive: true });
      writeFileSync(join(origin, file), `change ${pr}`); git('add', file); git('commit', '-qm', `change ${pr}`);
      heads.set(pr, git('rev-parse', 'HEAD')); git('update-ref', `refs/pull/${pr}/head`, heads.get(pr)!);
    }
    const oldScenes = new Map<string, string>(), newScenes = new Map([['NEW-SCENE', 'supervisors']]);
    const failures: string[] = [];
    const eq = (part: string, what: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part}: ${what} expected ${JSON.stringify(expected)} observed ${JSON.stringify(actual)}`);
    };
    const world = (name: string) => {
      const home = join(root, name), metaFile = join(home, 'pr-meta.json'); mkdirSync(home, { recursive: true });
      writeFileSync(metaFile, JSON.stringify(Object.fromEntries(prs.map(pr => [pr, { head: heads.get(pr), files: [file], title: `C-${pr}`, body: pr === prs[1] ? 'proof: NEW-SCENE' : `C-${pr}`, headRef: `b${pr}` }]))));
      const store = fileDeskStore(join(home, 'desk'));
      const open = (scenes: ReadonlyMap<string, string>, probe?: InstallProbe) => {
        const cache = signingCache(home, () => undefined, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => scenes, inactiveRefreshTicks: 100, installProbe: probe });
        const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(prs.map(pr => [pr, base])), landedHead: () => null, mergedHead: pr => heads.get(pr) ?? null,
          prMeta: () => { throw new Error('metadata is cached'); }, cells: prs.map(pr => ({ id: `C-${pr}` })), security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }), receipt: () => null };
        return { cache, sources };
      };
      const collect = (scenes: ReadonlyMap<string, string>, asked: readonly number[], probe?: InstallProbe) => collectLocalFacts({ store, open: () => open(scenes, probe), metaFile, repo: origin, budgetMs: 60_000, restMax: 0, mirror: (group: number[]) => judgeMirror(origin, group, origin) }, asked);
      const known = (scenes: ReadonlyMap<string, string>) => { const { cache, sources } = open(scenes); return prs.filter(pr => cache.tier(pr, sources) === 'reuse' && cache.cached(pr, sources)); };
      const wanted = () => handOffFacts(home, { version: '0.4.27', prs, at: '' }, () => {});
      return { home, open, collect, known, wanted };
    };
    try {
      const w = world('reader'); w.wanted(); let installed = oldId, oldPasses = 0;
      const oldProbe: InstallProbe = { running: oldId, installed: () => installed };
      const old = await readWantedFacts(w.home, ({ prs: wanted }: FactsWanted) => {
        oldPasses++; const left = wanted.filter(pr => !w.known(oldScenes).includes(pr));
        const r = w.collect(oldScenes, left.slice(0, 1)); installed = newId;
        return { asked: left.length, published: r.published };
      }, 60_000, oldProbe);
      eq('C1', 'old reader passes', oldPasses, 1);
      eq('C1', 'stop reason', 'error' in old ? old.error : null, 'another build is installed');
      let nextPasses = 0;
      const next = await readWantedFacts(w.home, ({ prs: wanted }) => {
        nextPasses++; const left = wanted.filter(pr => !w.known(newScenes).includes(pr));
        const r = w.collect(newScenes, left.slice(0, 1)); return { asked: left.length, published: r.published };
      }, 60_000, { running: newId, installed: () => installed });
      eq('U1', 'new reader passes', nextPasses, 2);
      eq('U1', 'new reader published', 'published' in next ? next.published : null, 2);
      eq('U1', 'known facts', w.known(newScenes), prs);
    } catch (e) { failures.push(`C1/U1: reader expected successful execution observed ${String(e)}`); }
    for (const [name, probe] of [
      ['same commit in another directory', { running: oldId, installed: () => ({ ...oldId, versionDir: 'other' }) }],
      ['no probe', undefined], ['unreadable install', { running: oldId, installed: () => undefined }],
      ['unreadable identity', { running: oldId, installed: () => ({ id: 'unknown', versionDir: 'unknown' }) }],
    ] as const) {
      try {
        const w = world(`edge-${name.replaceAll(' ', '-')}`); w.wanted(); let passes = 0;
        await readWantedFacts(w.home, ({ prs: wanted }) => { passes++; const left = wanted.filter(pr => !w.known(oldScenes).includes(pr)); const r = w.collect(oldScenes, left.slice(0, 1)); return { asked: left.length, published: r.published }; }, 60_000, probe);
        eq('E1', `${name} passes`, passes, 3); eq('E1', `${name} known facts`, w.known(oldScenes), prs);
      } catch (e) { failures.push(`E1: ${name} expected successful execution observed ${String(e)}`); }
    }
    try {
      const w = world('race');
      const stale = w.open(oldScenes); stale.cache.beginPass();
      eq('C1', 'new build published rows', w.collect(newScenes, prs).published, 3);
      stale.cache.flush(true);
      const savedRowPrs = (disk: { rows?: Record<string, unknown> }) => disk.rows
        ? Object.keys(disk.rows).map(Number).sort()
        : readdirSync(join(w.home, 'sign-cache.json.d')).map(f => Number(f.replace(/\.json$/u, ''))).filter(Number.isSafeInteger).sort();
      const disk = JSON.parse(readFileSync(join(w.home, 'sign-cache.json'), 'utf8'));
      eq('C1', 'rows after old save', savedRowPrs(disk), prs);
      eq('C1', 'new build registry after old save', disk.scenes, [['NEW-SCENE', 'supervisors']]);
      eq('C1', 'rows served without new reads', w.collect(newScenes, prs).asked, 0);
      const lateOld = w.open(oldScenes, { running: oldId, installed: () => newId }); lateOld.cache.beginPass(); lateOld.cache.flush(true);
      const later = JSON.parse(readFileSync(join(w.home, 'sign-cache.json'), 'utf8'));
      eq('C1', 'rows after stale install saves', savedRowPrs(later), prs);
      eq('C1', 'registry after stale install saves', later.scenes, [['NEW-SCENE', 'supervisors']]);
    } catch (e) { failures.push(`C1: cache race expected successful execution observed ${String(e)}`); }
    try {
      const w = world('changed-scene'); eq('E1', 'old build initial reads', w.collect(oldScenes, prs).published, 3);
      const fresh = w.collect(newScenes, prs);
      eq('E1', 'changed scene rows read again', fresh.asked, 1); eq('E1', 'changed scene rows published again', fresh.published, 1);
      eq('E1', 'all rows after changed scene', w.known(newScenes), prs);
    } catch (e) { failures.push(`E1: changed scene expected successful execution observed ${String(e)}`); }
    ctx.recorder.event('judge.facts.one-build', { failures });
    return failures.length ? { ok: false, diff: failures.join('\u2028') } : { ok: true };
  },
}];
