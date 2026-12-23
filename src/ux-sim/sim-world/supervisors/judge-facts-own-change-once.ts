import { mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-OWN-CHANGE-ONCE', title: 'Read each merged PR own change once per head',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'facts-once');
    mkdirSync(root, { recursive: true });
    const metaFile = join(root, 'pr-meta.json');
    const head = 'a'.repeat(40), prs = [101, 102];
    writeFileSync(metaFile, JSON.stringify({ 101: { head, files: ['src/a.ts'], body: '' }, 102: { head, files: ['src/b.ts'], body: '' } }));
    const store = fileDeskStore(join(root, 'desk'));
    const generations = new Map([[101, 1], [102, 1]]);
    const reads: number[] = [];
    const open = () => {
      const cache = signingCache(root, pr => generations.get(pr), () => {}, { file: join(root, 'sign.json'), epoch: () => 'rules', inactiveRefreshTicks: 100 });
      const sources: CollectorDeps = { cacheDir: root, merged: new Map(prs.map(pr => [pr, head])), landedHead: () => head, prMeta: () => null, security: () => [], receipt: () => null };
      return { cache, sources };
    };
    let failRead = false;
    const mirror = () => ({ head: () => head, paths: () => null, delta: () => null, ownChange: (pr: number) => { reads.push(pr); return failRead ? null : '+ordinary change'; } });
    const deps = { store, open, metaFile, repo: root, budgetMs: 60_000, restMax: 0, mirror };
    collectLocalFacts(deps, prs);
    collectLocalFacts(deps, prs);
    generations.set(101, 2);
    collectLocalFacts(deps, prs);
    // A registry change invalidates the derived scene sets, not the immutable change.
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    meta['101'].diffScenesIndex = 'older registry';
    writeFileSync(metaFile, JSON.stringify(meta));
    generations.set(101, 3);
    collectLocalFacts(deps, prs);
    ctx.recorder.event('facts.once', { reads });
    if (JSON.stringify(reads) !== '[101,102]') return { ok: false, diff: `own change reads: ${JSON.stringify(reads)}, expected [101,102]` };
    const cacheDir = join(root, 'own-change', createHash('sha256').update(root).digest('hex'));
    const aged = join(cacheDir, readdirSync(cacheDir).find(name => name.startsWith('101-'))!);
    const old = new Date(Date.now() - 31 * 86_400_000);
    utimesSync(aged, old, old);
    const staleMeta = JSON.parse(readFileSync(metaFile, 'utf8'));
    staleMeta['101'].diffScenesIndex = 'older registry';
    writeFileSync(metaFile, JSON.stringify(staleMeta));
    generations.set(101, 4);
    failRead = true;
    const expiredFailed = collectLocalFacts(deps, prs);
    failRead = false;
    const expiredRecovered = collectLocalFacts(deps, prs);
    if (expiredFailed.published !== 0 || expiredFailed.unread !== 1 || expiredRecovered.published !== 1 || JSON.stringify(reads) !== '[101,102,101,101]') {
      return { ok: false, diff: `expired own change refresh: ${JSON.stringify({ expiredFailed, expiredRecovered, reads })}` };
    }
    const badRoot = join(root, 'failed');
    mkdirSync(badRoot, { recursive: true });
    const badMeta = join(badRoot, 'pr-meta.json');
    writeFileSync(badMeta, JSON.stringify({ 103: { head, files: ['src/c.ts'], body: '' } }));
    let calls = 0;
    const badOpen = () => {
      const cache = signingCache(badRoot, () => 1, () => {}, { file: join(badRoot, 'sign.json'), epoch: () => 'rules' });
      const sources: CollectorDeps = { cacheDir: badRoot, merged: new Map([[103, head]]), landedHead: () => head, prMeta: () => null, security: () => [], receipt: () => null };
      return { cache, sources };
    };
    const badDeps = { ...deps, metaFile: badMeta, open: badOpen, mirror: () => ({ head: () => head, paths: () => null, delta: () => null, ownChange: () => { calls++; return calls === 1 ? null : '+recovered'; } }) };
    const failed = collectLocalFacts(badDeps, [103]);
    const recovered = collectLocalFacts(badDeps, [103]);
    if (failed.published !== 0 || recovered.published !== 1 || calls !== 2) return { ok: false, diff: `failed read was not retried: ${JSON.stringify({ failed, recovered, calls })}` };
    return { ok: true };
  },
}];
