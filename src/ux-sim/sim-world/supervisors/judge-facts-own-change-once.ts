import { appendFileSync, cpSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { indexLandLedger } from '../../../land-graph/ledger-index.js';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileDeskStore } from '../../../kit/gate-desk/index.js';
import { collectLocalFacts } from '../../../kit/pr-facts/local-batch.js';
import { sceneIndexStamp, signingCache } from '../../../kit/pr-facts/sign-cache.js';
import type { CollectorDeps } from '../../../judge-butler/collector.js';
import type { SimWorldScenario } from '../types.js';

// Each child loads its installed pack registry independently, sharing persisted own changes.
const registryChild = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectLocalFacts } from './src/kit/pr-facts/local-batch.js';
import { signingCache } from './src/kit/pr-facts/sign-cache.js';
import { simSceneIndex } from './src/kit/requirement-judge/sim-evidence-scenes.js';
import { fileDeskStore } from './src/kit/gate-desk/index.js';
const dir=process.argv[2], head='b'.repeat(40), prs=[201,202], metaFile=join(dir,'pr-meta.json');
const scene='SC1341-NEW-REGISTRATION', world=process.argv[3] === 'move' ? 'ops' : 'supervisors', path='src/ux-sim/worlds/packs/'+world+'/example.yaml';
if (!existsSync(metaFile)) writeFileSync(metaFile, JSON.stringify({201:{head,files:[path],body:''},202:{head,files:['src/other.ts'],body:''}}));
const open=()=>({cache:signingCache(dir,()=>1,()=>{},{file:join(dir,'sign.json'),epoch:()=> 'rules',inactiveRefreshTicks:100,scenes:simSceneIndex}),sources:{cacheDir:dir,merged:new Map(prs.map(pr=>[pr,head])),landedHead:()=>null,mergedHead:()=>head,prMeta:()=>null,security:()=>[],receipt:()=>null}});
const deps={store:fileDeskStore(join(dir,'desk')),open,metaFile,repo:dir,budgetMs:60000,restMax:0,mirror:()=>({main:()=>head,head:()=>head,paths:()=>null,delta:()=>null,ownChange:(pr)=>{appendFileSync(join(dir,'reads'),String(pr)+'\\n');return pr===201?'diff --git a/'+path+' b/'+path+'\\n+  - id: '+scene+'\\n':'+other';}})};
const stats=collectLocalFacts(deps,prs); const {cache,sources}=open();
console.log(JSON.stringify({registered:simSceneIndex().get(scene) ?? null,stats,reads:readFileSync(join(dir,'reads'),'utf8').trim().split('\\n'),first:cache.cached(201,sources),other:cache.cached(202,sources)}));
`;

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'JUDGE-FACTS-OWN-CHANGE-ONCE', title: 'Read each merged PR own change once per head',
  async run(ctx) {
    const failures: string[] = [];
    const index = new Map([['EXAMPLE', 'supervisors']]);
    const originalStamp = sceneIndexStamp(index);
    index.set('EXAMPLE', 'ops');
    const movedStamp = sceneIndexStamp(index);
    index.set('ANOTHER', 'supervisors');
    const addedStamp = sceneIndexStamp(index);
    if (originalStamp === movedStamp || movedStamp === addedStamp) failures.push('scene index stamp did not reflect a moved or added scene in the same map');
    const table = [
      { part: 'C1.1', event: 'repeat', expect: 'one computation and cached facts' },
      { part: 'C1.2', event: 'ledger', expect: 'updated ledger and other PR preserved' },
      { part: 'E1.1', event: 'repeat', expect: 'one computation over repeated requests' },
      { part: 'E1.2', event: 'ledger', expect: 'updated ledger and other PR preserved' },
      { part: 'E1.3', event: 'registry', expect: 'new registration with no recomputation' },
      { part: 'E1.3', event: 'move', expect: 'moved registration with no recomputation' },
      { part: 'U1.1', event: 'repeat', expect: 'one computation through local batch' },
      { part: 'U1.2', event: 'ledger', expect: 'updated ledger through local batch' },
      { part: 'U1.3', event: 'registry', expect: 'new registration through local batch' },
      { part: 'U1.3', event: 'move', expect: 'moved registration through local batch' },
    ] as const;
    const install = join(ctx.universeRoot, 'install');
    const repoRoot = resolve(import.meta.dir, '../../../..');
    mkdirSync(install, { recursive: true });
    cpSync(join(repoRoot, 'src'), join(install, 'src'), { recursive: true });
    symlinkSync(join(repoRoot, 'node_modules'), join(install, 'node_modules'), 'dir');
    symlinkSync(join(repoRoot, 'graphs'), join(install, 'graphs'), 'dir');
    symlinkSync(join(repoRoot, 'scripts'), join(install, 'scripts'), 'dir'); // the desk reads a test run with a parser that lives there
    writeFileSync(join(install, 'package.json'), '{"type":"module"}');
    writeFileSync(join(install, 'registry-child.ts'), registryChild);
    for (const row of table) {
      const dir = join(ctx.universeRoot, `facts-${row.part}-${row.event}`);
      mkdirSync(dir, { recursive: true });
      if (row.event === 'registry' || row.event === 'move') {
        const from = join(install, 'src/ux-sim/worlds/packs/supervisors/sc1341-registration.yaml');
        const to = join(install, 'src/ux-sim/worlds/packs/ops/sc1341-registration.yaml');
        const pack = (world: string) => `schema: 1\nworld: ${world}\nscenarios:\n  - id: SC1341-NEW-REGISTRATION\n    module: src/ux-sim/sim-world/supervisors/judge-facts-own-change-once.ts\n`;
        const child = () => {
          const r = spawnSync(process.execPath, [join(install, 'registry-child.ts'), dir, row.event], { encoding: 'utf8', timeout: 60000 });
          if (r.status !== 0) throw new Error(`child ${r.status}: ${r.stderr}`);
          return JSON.parse(r.stdout.trim());
        };
        try {
          if (row.event === 'move') writeFileSync(from, pack('supervisors'));
          const before = child();
          if (row.event === 'move') { unlinkSync(from); writeFileSync(to, pack('ops')); }
          else writeFileSync(from, pack('supervisors'));
          const after = child();
          unlinkSync(row.event === 'move' ? to : from);
          const expected = { beforeScenes: [], afterScenes: ['SC1341-NEW-REGISTRATION'], reads: ['201','202'], asked: 1, published: 1, registered: row.event === 'move' ? 'ops' : 'supervisors', otherUnchanged: true };
          const observed = { beforeScenes: before.first?.diffScenes ?? [], afterScenes: after.first?.diffScenes ?? [], reads: after.reads, asked: after.stats.asked, published: after.stats.published, registered: after.registered, otherUnchanged: JSON.stringify(before.other) === JSON.stringify(after.other) };
          if (JSON.stringify(expected) !== JSON.stringify(observed)) failures.push(`${row.part} ${row.expect}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`);
        } catch (e) { failures.push(`${row.part} ${row.expect}: expected successful registry refresh, observed ${String(e)}`); }
        continue;
      }
      const ledger = join(dir, 'land.jsonl'), metaFile = join(dir, 'pr-meta.json');
      const head = 'b'.repeat(40), prs = [201, 202], reads: number[] = [];
      writeFileSync(ledger, JSON.stringify({ event: 'decision', pr: 201, head, decision: 'waiting' }) + '\n');
      writeFileSync(metaFile, JSON.stringify(Object.fromEntries(prs.map(pr => [pr, { head, files: [`src/${pr}.ts`], body: '' }]))));
      const open = () => {
        const cache = signingCache(dir, pr => indexLandLedger(ledger).generation(pr), () => {}, { file: join(dir, 'sign.json'), epoch: () => 'rules', inactiveRefreshTicks: 100 });
        const sources: CollectorDeps = { cacheDir: dir, merged: new Map(prs.map(pr => [pr, head])), landedHead: pr => indexLandLedger(ledger).landedHead(pr), mergedHead: () => head, prMeta: () => null, security: () => [], receipt: () => null };
        return { cache, sources };
      };
      const deps = { store: fileDeskStore(join(dir, 'desk')), open, metaFile, repo: dir, budgetMs: 60_000, restMax: 0,
        mirror: () => ({ main: () => head, head: () => head, paths: () => null, delta: () => null, ownChange: (pr: number) => { reads.push(pr); return `+change ${pr}`; } }) };
      const facts = (pr: number) => { const { cache, sources } = open(); return cache.cached(pr, sources); };
      collectLocalFacts(deps, prs);
      const before = [facts(201), facts(202)];
      if (row.event === 'ledger') appendFileSync(ledger, JSON.stringify({ event: 'landed', pr: 201, head }) + '\n');
      const passes = row.part === 'E1.1' ? 4 : 1;
      const snapshots: (ReturnType<typeof facts>[])[] = [];
      const outcomes = Array.from({ length: passes }, () => {
        const result = collectLocalFacts(deps, prs);
        snapshots.push([facts(201), facts(202)]);
        return result;
      });
      const after = [facts(201), facts(202)];
      const counts = row.event === 'ledger' ? [1] : Array(passes).fill(0);
      const observed = { reads, before, after, snapshots, asked: outcomes.map(x => x.asked), published: outcomes.map(x => x.published) };
      const ok = JSON.stringify(reads) === '[201,202]' && !!before[0] && !!before[1] && JSON.stringify(after[1]) === JSON.stringify(before[1]) &&
        (row.event === 'ledger' ? !before[0]?.ledgerHead && after[0]?.ledgerHead === head : snapshots.every(snapshot => JSON.stringify(snapshot) === JSON.stringify(before))) &&
        JSON.stringify(observed.asked) === JSON.stringify(counts) && JSON.stringify(observed.published) === JSON.stringify(counts);
      if (!ok) failures.push(`${row.part} ${row.expect}: expected ${JSON.stringify({ reads: [201,202], asked: counts, published: counts, otherUnchanged: true, ledgerHead: row.event === 'ledger' ? head : null })}, observed ${JSON.stringify(observed)}`);
      if (row.event === 'repeat') {
        // A new rules epoch forces fact collection, while the unchanged head's
        // scene-derived facts still outlive the 30-day raw-text cache. This is
        // a separate repeat case, not a ledger or registry mutation.
        const repeatDir = join(dir, 'scene-repeat'); mkdirSync(repeatDir, { recursive: true });
        const repeatMeta = join(repeatDir, 'pr-meta.json');
        const scene = 'JUDGE-FACTS-OWN-CHANGE-ONCE';
        const path = 'src/ux-sim/sim-world/supervisors/judge-facts-own-change-once.ts';
        writeFileSync(repeatMeta, JSON.stringify({201: {head, files: [path], body: scene}}));
        let epoch = 'rules-1'; const computations: number[] = [];
        const reopen = () => ({
          cache: signingCache(repeatDir, () => 1, () => {}, { file: join(repeatDir, 'sign.json'), epoch: () => epoch, inactiveRefreshTicks: 100 }),
          sources: { cacheDir: repeatDir, merged: new Map([[201, head]]), landedHead: () => null, mergedHead: () => head, prMeta: () => null, security: () => [], receipt: () => null } satisfies CollectorDeps,
        });
        const repeatDeps = { store: fileDeskStore(join(repeatDir, 'desk')), open: reopen, metaFile: repeatMeta, repo: repeatDir, budgetMs: 60_000, restMax: 0,
          mirror: () => ({ main: () => head, head: () => head, paths: () => null, delta: () => null, ownChange: (pr: number) => { computations.push(pr); return `diff --git a/${path} b/${path}\n+${scene}\n`; } }) };
        collectLocalFacts(repeatDeps, [201]);
        const warm = reopen(); const first = warm.cache.cached(201, warm.sources);
        const rawDir = join(repeatDir, 'own-change', createHash('sha256').update(repeatDir).digest('hex'));
        const raw = join(rawDir, readdirSync(rawDir).find(name => name.startsWith('201-'))!);
        const past = new Date(Date.now() - 31 * 86_400_000); utimesSync(raw, past, past);
        epoch = 'rules-2';
        const stats = collectLocalFacts(repeatDeps, [201]);
        const fresh = reopen(); const again = fresh.cache.cached(201, fresh.sources);
        const expected = { computations: [201], scenes: [scene], sameFacts: true, published: 1 };
        const actual = { computations, scenes: again?.scenes ?? [], sameFacts: JSON.stringify(first) === JSON.stringify(again), published: stats.published };
        if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${row.part} cached scene facts should avoid a second own-change computation: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
      }
    }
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
    const mirror = () => ({ main: () => head, head: () => head, paths: () => null, delta: () => null, ownChange: (pr: number) => { reads.push(pr); return failRead ? null : '+ordinary change'; } });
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
    if (JSON.stringify(reads) !== '[101,102]') failures.push(`legacy own change reads: expected [101,102], observed ${JSON.stringify(reads)}`);
    const cacheDir = join(root, 'own-change', createHash('sha256').update(root).digest('hex'));
    const aged = join(cacheDir, readdirSync(cacheDir).find(name => name.startsWith('101-'))!);
    const old = new Date(Date.now() - 31 * 86_400_000);
    utimesSync(aged, old, old);
    const staleMeta = JSON.parse(readFileSync(metaFile, 'utf8'));
    staleMeta['101'].diffScenesIndex = 'older registry';
    writeFileSync(metaFile, JSON.stringify(staleMeta));
    generations.set(101, 4);
    failRead = true;
    // The facts of an unchanged head outlive the raw text they came from: a text that is 31 days old is not read again, and a reader that is down
    // does not matter.
    const aged31 = collectLocalFacts(deps, prs);
    failRead = false;
    if (aged31.published !== 1 || aged31.unread !== 0 || JSON.stringify(reads) !== '[101,102]') {
      failures.push(`legacy aged own change: expected its facts published without another read, observed ${JSON.stringify({ aged31, reads })}`);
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
    const badDeps = { ...deps, metaFile: badMeta, open: badOpen, repo: badRoot, mirror: () => ({ main: () => head, head: () => head, paths: () => null, delta: () => null, ownChange: () => { calls++; return calls === 1 ? null : '+recovered'; } }) };
    const oldDir = join(badRoot, 'own-change', createHash('sha256').update(badRoot).digest('hex'));
    mkdirSync(oldDir, { recursive: true });
    const oldFile = join(oldDir, `103-${head}.json`);
    writeFileSync(oldFile, JSON.stringify({ version: 2, pr: 103, head, main: head, text: '+old original' }));
    utimesSync(oldFile, old, old);
    const failed = collectLocalFacts(badDeps, [103]);
    const recovered = collectLocalFacts(badDeps, [103]);
    if (failed.published !== 0 || recovered.published !== 1 || calls !== 2) failures.push(`legacy failed read retry: expected published 0 then 1 and 2 calls, observed ${JSON.stringify({ failed, recovered, calls })}`);
    const cache = signingCache(badRoot, () => 1, () => {}, { inactiveRefreshTicks: 100 });
    const sources: CollectorDeps = { merged: new Map([[103, head]]), landedHead: () => head, prMeta: () => null, receipt: () => null, security: () => [] };
    const facts = { pr: 103, merged: true, landedHead: head, ledgerHead: head, files: ['src/c.ts'], receipt: null, securityFindings: [], binding: null };
    cache.begin(103)(facts, true);
    cache.begin(103)({ ...facts, diffReadFailed: true }, false);
    if (cache.tier(103, sources) !== 'active') failures.push('failed refresh must leave the next attempt active');
    if (failures.length) { console.error(failures.join('\u2028')); return { ok: false, diff: failures.join('\u2028') }; }
    return { ok: true };
  },
}];
