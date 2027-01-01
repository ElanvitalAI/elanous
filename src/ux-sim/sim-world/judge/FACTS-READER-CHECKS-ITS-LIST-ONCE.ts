// 12-29 03:10–03:22: the reader of pull request facts had 2,131 on its list and read 74 in 12 minutes. Every pass of two minutes checked the whole list again,
// which took the two minutes; one packet of 15 went out, and the next pass began from the front. After each packet it also opened every saved row.
// The clock of this scene moves only when a row is checked, so a pass has the same small time for the same work here.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { readWantedFacts } from '../../../kit/pr-facts/facts-reader.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FIRST = 41_001, WINDOW = 40, CHECK_MS = 1000, PASS_MS = 120_000;
const head = (pr: number) => pr.toString(16).padStart(40, 'a'), main = 'b'.repeat(40);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FACTS-READER-CHECKS-ITS-LIST-ONCE', title: 'The facts reader spends its time on reading, not on checking its list again',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'judge'), reader = join(home, 'facts-reader'), metaFile = join(home, 'pr-meta.json');
    mkdirSync(reader, { recursive: true });
    const prs = Array.from({ length: 240 }, (_, i) => FIRST + i), vain = new Set(prs.slice(0, WINDOW + 5)); // more unreadable ones in front than one pass looks at
    const metaText = JSON.stringify(Object.fromEntries(prs.map(pr => [pr, { head: head(pr), files: ['src/a.ts'], title: `t${pr}`, body: '', headRef: 'b' }])));
    writeFileSync(metaFile, metaText);
    writeFileSync(join(reader, 'wanted.json'), JSON.stringify({ version: '0.0.0', prs, at: '2026-12-29T00:00:00Z' }));
    let clock = Date.parse('2026-12-29T00:00:00Z');
    const caches: ReturnType<typeof signingCache>[] = [], gitReads: number[] = [], passes: number[] = [];
    const open = () => {
      const cache = signingCache(home, () => 1, () => {}, { file: join(home, 'sign-cache.json'), epoch: () => 'rules', scenes: () => new Map([['A', 'judge']]), inactiveRefreshTicks: 100 });
      caches.push(cache);
      const sources: CollectorDeps = { signingCache: cache, cacheDir: home, merged: new Map(prs.map(pr => [pr, main])), landedHead: () => { clock += CHECK_MS; return null; },
        mergedHead: head, prMeta: () => null, deferMissingMeta: true, security: () => [], contractReview: () => ({ reviewCoreClear: true, securityClear: true }), receipt: () => null };
      return { cache, sources };
    };
    const mirror = () => ({ main: () => main, settled: () => true, paths: () => null, head: (pr: number) => vain.has(pr) ? main : head(pr), delta: () => null,
      ownChange: (pr: number) => { gitReads.push(pr); return `own change of ${pr}`; } });
    const old = join(home, 'own-change'), read = (wanted: readonly number[]) => {
      const said = collectLocalFacts({ store: fileDeskStore(join(home, 'desk')), open, metaFile, repo: home, budgetMs: PASS_MS, restMax: 0, window: WINDOW, now: () => clock, mirror, merged: () => ({ rows: new Map(), refused: false }) }, wanted);
      passes.push(said.published); return said;
    };
    await readWantedFacts(home, wanted => read(wanted.prs), 60_000);
    const rows = readdirSync(join(home, 'sign-cache.json.d')).length, scans = caches.reduce((n, cache) => n + cache.walkStats().sceneCollectionScans, 0);
    const left = (JSON.parse(readFileSync(join(reader, 'wanted.json'), 'utf8')) as { prs: number[] }).prs;
    ctx.recorder.event('reading', { passes, rows, scans, left: left.length, gitReads: gitReads.length });
    const wrong: string[] = [], readable = prs.length - vain.size;
    if (rows !== readable) wrong.push(`${rows} of ${readable} readable pull requests were saved`);
    if (left.length !== vain.size || !left.every(pr => vain.has(pr))) wrong.push(`${left.length} stay on the list, ${vain.size} cannot be read`);
    if (!passes.some(n => n > 15)) wrong.push(`no pass read more than one packet of 15: ${passes.join(' ')}`);
    if (passes.length > Math.ceil(prs.length / 15)) wrong.push(`${passes.length} passes for ${prs.length} pull requests`);
    if (scans) wrong.push(`the reader looked for unused lists ${scans} times; the round does that once`);
    if (new Set(gitReads).size !== gitReads.length) wrong.push('git was asked twice for the same landed change');

    // Edges: a text of 31 days is still dropped, a younger one stays and is used, and a list that is all read asks nobody.
    const dir = existsSync(old) ? join(old, readdirSync(old)[0]!) : '', file = (pr: number) => join(dir, `${pr}-${head(pr)}.json`);
    if (!dir) return simWorldFailure(wrong.concat('no text was kept').join('\u2028'));
    const [stale, young] = prs.slice(-2) as [number, number], month = new Date(Date.now() - 31 * 86_400_000);
    writeFileSync(join(dir, 'left-over.json'), '{}'); utimesSync(join(dir, 'left-over.json'), month, month); utimesSync(file(stale), month, month);
    rmSync(join(home, 'pr-meta'), { recursive: true, force: true }); writeFileSync(metaFile, metaText); // without the scenes that were found in the texts
    for (const pr of [stale, young]) writeFileSync(join(home, 'sign-cache.json.d', `${pr}.json`), '{}');
    const before = gitReads.length, again = read([stale, young]), asked = gitReads.slice(before);
    if (asked.join() !== String(stale)) wrong.push(`git was asked for ${asked.join(' ') || 'nothing'}, expected only the text of 31 days`);
    if (existsSync(join(dir, 'left-over.json'))) wrong.push('an old text nobody asks for was not dropped');
    if (again.published !== 2) wrong.push(`${again.published} of 2 damaged rows were read again`);
    const calls = clock; read([stale, young]);
    ctx.recorder.event('again', { asked, published: again.published, checksOfAReadList: (clock - calls) / CHECK_MS });
    if (gitReads.length !== before + 1) wrong.push('a list that is all read asked git');
    return wrong.length ? simWorldFailure(wrong.join('\u2028')) : { ok: true };
  },
}];
