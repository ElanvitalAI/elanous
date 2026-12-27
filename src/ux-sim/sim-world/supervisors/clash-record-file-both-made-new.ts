import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { expectMainLines } from '../../../kit/smart-merge/conflict-ladder.js';
import { smartMergeHandlers } from '../../../land-graph/smart-merge/body.js';
import { kitKnownPatterns, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { mergeRegistry } from '../../../kit/smart-merge/registry-merge.js';
import { excludeMainWonLines, sceneMainTitleLines } from '../../../land-graph/smart-merge/body.js';
import { lostAdditions, revertSuspect } from '../../../land-graph/smart-merge/revert-suspect.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const records = [
  {
    path: 'src/ux-sim/worlds/expect/els/core-findings-els-rest-u1.json', id: 'els/CORE-FINDINGS-ELS-REST-U1',
    branch: { expect: 'green', greenSince: '2026-12-26 CORE-FINDINGS-ELS-REST-U1', reason: 'The ELS socket listing bounds Git probes and shows the final change while the existing storm scene stays green.' },
    main: { expect: 'green', reason: 'The shipped listing bounds probes and reports the final change.', greenSince: '2026-12-26 CORE-FINDINGS-ELS-REST-U1' },
  },
  {
    path: 'src/ux-sim/worlds/expect/supervisors/core-findings-resource-ledger-rest-c2.json', id: 'supervisors/CORE-FINDINGS-RESOURCE-LEDGER-REST-C2',
    branch: { expect: 'green', greenSince: '2026-12-26 CORE-FINDINGS-RESOURCE-LEDGER-REST-C2', reason: 'Registered off actors retain their fields through reactivation during and after compaction.' },
    main: { expect: 'green', greenSince: '2026-12-26', reason: 'Registered off temporary actors retain owner and registration fields through actual compaction, a single status-only patch, and foldWorld.', redReason: '' },
  },
] as const;
const json = (id: string, entry: object) => JSON.stringify({ schema: 1, entries: { [id]: entry } }, null, 2) + '\n';
const empty = '{"schema":1,"entries":{}}';
const patch = (file: string, content: string) => `+++ b/${file}\n@@ -0,0 +1,1 @@\n${content.split('\n').map(l => `+${l}`).join('\n')}\n`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLASH-RECORD-FILE-BOTH-MADE-NEW', title: 'New expectation records merge without losing branch promises',
  async run(ctx) {
    const worlds: GitWorld[] = []; let asked = 0;
    try {
      const solve = async (n: number, path: string, branch: string, mainText: string) => {
        const w = new GitWorld({ 'README.md': 'base\n' }); worlds.push(w);
        const base = w.a(['rev-parse', 'HEAD']), head = w.onBranch('feature', { [path]: branch }, 'branch', base), main = w.onMain({ [path]: mainText });
        w.l(['fetch', '-q', 'origin', 'main', 'feature']); w.l(['checkout', '-q', '--detach', head]);
        const state = { target: { ok: true as const, pr: n, head, branch: 'feature', body: '' }, worktree: w.land, git: w.landRun,
          main, mergeBase: base, ownBase: base, state: 'conflict' as const, conflicted: [], headMarkers: [], shared: [], resolutions: [],
          llmTries: 0, mainMoves: 0, moved: 0, checks: 'green' as const, checksDetail: '', outcome: 'unstarted' as const,
          intent: '', intentFrom: [], unresolved: [], ownerAsked: false, fixupTried: false };
        const policy = loadSmartMergeGraphPolicy();
        const handlers = smartMergeHandlers(n, { repo: w.land, remote: 'origin', mainBranch: 'main', landDir: join(ctx.universeRoot, 'land'), pinnedMain: main, pushToPr: false, ...kitKnownPatterns() }, {
          resolvePr: async () => state.target, brain: () => { asked++; return null; }, checks: async () => ({ verdict: 'green', detail: 'synthetic' }),
          exec: () => { throw Error('unexpected generator'); }, card: () => { throw Error('unexpected card'); }, lesson: () => {}, now: Date.now,
        }, policy, state);
        const merge = await handlers['smart-merge-merge']!({} as never);
        assert.equal(merge.outcome, 'ok', JSON.stringify(merge));
        const known = await handlers['smart-merge-known']!({} as never);
        assert.equal(known.outcome, 'ok', JSON.stringify(known));
        assert.equal(state.conflicted.length, 0, JSON.stringify(state.conflicted));
        const verify = await handlers['smart-merge-verify']!({} as never);
        return { verify, state, w };
      };
      for (const [n, rec] of records.entries()) {
        const branch = json(rec.id, rec.branch), main = json(rec.id, rec.main);
        const run = await solve(n + 1, rec.path, branch, main);
        assert.equal(run.verify.outcome, 'ok', JSON.stringify(run.verify));
        assert.equal(asked, 0, 'the add/add record must not ask a brain');
        assert.ok((run.state.resolutions as { path: string; type: string }[]).some(r => r.path === rec.path && r.type === 'known:registry-structural'));
        const changed = json(rec.id, { ...rec.branch, expect: 'red' });
        const clash = mergeRegistry(rec.path, empty, changed, main);
        assert.ok(!clash.ok && clash.semantic && clash.keys.some(k => k.endsWith('.expect')));
        const removed = json('unrelated/SCENE', { expect: 'green' });
        const exempt = new Set(expectMainLines(rec.path, null, branch, main, removed).map(l => `${rec.path}: ${l}`));
        const lost = lostAdditions(patch(rec.path, branch), patch(rec.path, main), () => removed).filter(l => !exempt.has(l));
        assert.ok(lost.some(l => l.includes(rec.id)), 'a removed scene remains lost');
      }
      // Tampering after the mechanical resolution must not inherit its exemptions.
      {
        const rec = records[0]!, branch = json(rec.id, rec.branch), main = json(rec.id, rec.main);
        const run = await solve(11, rec.path, branch, main);
        writeFileSync(join(run.w.land, rec.path), json('unrelated/SCENE', { expect: 'green' }));
        run.w.l(['add', rec.path]); run.w.l(['commit', '-qm', 'drop scene']);
        const handlers = smartMergeHandlers(11, { repo: run.w.land, remote: 'origin', mainBranch: 'main', landDir: join(ctx.universeRoot, 'land'), pinnedMain: run.state.main, pushToPr: false, ...kitKnownPatterns() }, {
          resolvePr: async () => run.state.target, brain: () => { asked++; return null; }, checks: async () => ({ verdict: 'green', detail: 'synthetic' }),
          exec: () => { throw Error('unexpected generator'); }, card: () => { throw Error('unexpected card'); }, lesson: () => {}, now: Date.now,
        }, loadSmartMergeGraphPolicy(), run.state);
        const verdict = await handlers['smart-merge-verify']!({} as never);
        assert.equal(verdict.outcome, 'red', JSON.stringify(verdict));
        assert.match(JSON.stringify(verdict), /lost added lines/u);
      }
      const file = 'src/ux-sim/sim-world/supervisors/core-findings-resource-ledger-rest-c2.ts';
      const branch = `export const scenarios = [{\n  id: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-C2', title: 'Registered off actors survive compaction and reactivation',\n  run() { assert('branch promise'); }\n}];\n`;
      const main = `export const scenarios = [{\n  id: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-C2',\n  title: 'Registered off temporary actors revive with their owner and registration fields',\n  run() { assert('main promise'); }\n}];\n`;
      const gone = sceneMainTitleLines(file, branch, main, main);
      assert.deepEqual(gone, ["id: 'CORE-FINDINGS-RESOURCE-LEDGER-REST-C2', title: 'Registered off actors survive compaction and reactivation',"]);
      const lost = lostAdditions(patch(file, branch), patch(file, main), () => main).filter(l => !gone.map(x => `${file}: ${x}`).includes(l));
      assert.ok(lost.some(l => l.includes('branch promise')), 'the lost assertion is still refused');
      {
        const w = new GitWorld({ 'README.md': 'base\n' }); worlds.push(w);
        const base = w.a(['rev-parse', 'HEAD']), own = w.onBranch('feature', { [file]: branch }, 'branch', base), mainHead = w.onMain({ [file]: main });
        w.l(['fetch', '-q', 'origin', 'main', 'feature']);
        const raw = revertSuspect(w.landRun, base, own, mainHead, mainHead);
        const left = excludeMainWonLines(w.landRun, base, own, mainHead, mainHead, raw);
        assert.ok(raw.some(l => l.includes('title:')), 'the original title was reported lost');
        assert.ok(!left.some(l => l.includes('title:')), 'only the title is exempted');
        assert.ok(left.some(l => l.includes('branch promise')), 'the actual verify still refuses the lost assertion');
      }
      const els = 'src/ux-sim/sim-world/els/core-findings-els-rest-u1.ts';
      const scene = (title: string) => `export const scenarios = [{ id: 'CORE-FINDINGS-ELS-REST-U1',\n  title: '${title}',\n  run() {}\n}];\n`;
      const old = scene('Git label storm through the shipped ELS entry'), newer = scene('Git label storm through the shipped listing entry');
      assert.deepEqual(sceneMainTitleLines(els, old, newer, newer), ["title: 'Git label storm through the shipped ELS entry',"]);
      assert.deepEqual(sceneMainTitleLines('graphs/policies/ops-values.yaml', old, newer, newer), []);
      assert.deepEqual(expectMainLines('graphs/policies/ops-values.yaml', null, old, newer, newer), []);
      // Missing-base policy files never use the synthetic record base, even if their syntax matches.
      for (const [i, subject] of ['permissions', 'money', 'secrets', 'deletion'].entries()) {
        const w = new GitWorld({ 'README.md': 'base\n' }); worlds.push(w);
        const base = w.a(['rev-parse', 'HEAD']), path = `registry/${subject}.json`;
        const own = w.onBranch('feature', { [path]: json('scene', { expect: 'green', reason: 'branch' }) }, 'branch', base);
        const main = w.onMain({ [path]: json('scene', { expect: 'green', reason: 'main' }) });
        w.l(['fetch', '-q', 'origin', 'main', 'feature']); w.l(['checkout', '-q', '--detach', own]);
        const state = { target: { ok: true as const, pr: i + 20, head: own, branch: 'feature', body: '' }, worktree: w.land, git: w.landRun,
          main, mergeBase: base, ownBase: base, state: 'conflict' as const, conflicted: [], headMarkers: [], shared: [], resolutions: [],
          llmTries: 0, mainMoves: 0, moved: 0, checks: 'green' as const, checksDetail: '', outcome: 'unstarted' as const,
          intent: '', intentFrom: [], unresolved: [], ownerAsked: false, fixupTried: false };
        const h = smartMergeHandlers(i + 20, { repo: w.land, remote: 'origin', mainBranch: 'main', landDir: join(ctx.universeRoot, 'land'), pinnedMain: main, ...kitKnownPatterns() }, {
          resolvePr: async () => state.target, brain: () => null, checks: async () => ({ verdict: 'green', detail: '' }),
          exec: () => { throw Error('unexpected generator'); }, card: () => {}, lesson: () => {}, now: Date.now,
        }, loadSmartMergeGraphPolicy(), state);
        await h['smart-merge-merge']!({} as never); await h['smart-merge-known']!({} as never);
        assert.ok((state.conflicted as string[]).includes(path), `${subject} must remain unresolved`);
      }
      ctx.recorder.event('clash-record-file-both-made-new', { records: 2, noBrain: true, expectClash: true, assertionRefused: true });
      return { ok: true };
    } catch (e) { return simWorldFailure(String(e)); }
    finally { for (const w of worlds) w.dispose(); }
  },
}];
