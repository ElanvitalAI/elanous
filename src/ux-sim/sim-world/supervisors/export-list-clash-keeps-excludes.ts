import { parse } from 'yaml';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { mergeRegistry } from '../../../kit/smart-merge/registry-merge.js';
import { exportListPolicies, guardExportList } from '../../../kit/smart-merge/export-list-guard.js';
import { smartRefresh, smartRefreshSync } from '../../../kit/smart-merge/smart-refresh.js';
import { mergeWorktreeThroughKit } from '../../../kit/smart-merge/worktree-merge.js';
import type { SimWorldScenario } from '../types.js';

// Small excerpts of the three #49895 snapshots; one overlapping item and one PR-only item.
const path = 'release/public-export.yaml';
const include = 'include:\n  - src/**\n  - test/**\n';
const old = '  - src/ux-sim/sim-world/supervisors/COREFIX-46986-*.ts # These scenes exercise the private desktop PPPC implementation.\n';
const shared = '  - src/ux-sim/sim-world/desktop/browser-agent-downloads.ts\n';
const own = '  - src/ux-sim/sim-world/supervisors/browser-extension-probe.ts\n';
const mainOnly = '  - src/ux-sim/sim-world/desktop/gen3d-viewer-file-url.ts # scene imports the private desktop viewer\n';
const base = `${include}exclude:\n${old}`;
const pr = `${include}exclude:\n${shared}${own}${old}`;
const main = `${include}exclude:\n${mainOnly}${shared}${old}`;
const fail = (diff: string) => ({ ok: false as const, diff });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'EXPORT-LIST-CLASH-KEEPS-EXCLUDES',
  title: 'Export-list conflicts retain publication blocks and refuse a lossy brain result',
  async run(ctx) {
    const w = new GitWorld({ [path]: base });
    try {
      const branch = 'scene/export-list';
      w.checkout(branch, 'main'); w.write({ [path]: pr }); const head = w.commit('PR additions'); w.a(['push', '-q', 'origin', branch]);
      w.onMain({ [path]: main }, 'main additions');
      const result = smartRefreshSync({ repo: w.land, pr: 1, head, branch, lockDir: w.lockDir });
      if (result.result !== 'merged' || !result.resolved.some(r => r.rule === 'registry-structural')) return fail(`Expected registry rule: ${JSON.stringify(result)}`);
      const merged = w.show(branch, path); const items = parse(merged).exclude as string[];
      for (const value of [...parse(base).exclude, ...parse(pr).exclude, ...parse(main).exclude]) if (!items.includes(value)) return fail(`Missing ${value}`);
      if (items.filter(x => x === parse(`v:\n${shared}`).v[0]).length !== 1) return fail('Overlap repeated');
      const withoutInclude = base.replace('  - test/**\n', '');
      const addExclude = base + mainOnly;
      const includeMerge = mergeRegistry(path, base, withoutInclude, addExclude);
      if (!includeMerge.ok || parse(includeMerge.text).include.includes('test/**') || !parse(includeMerge.text).exclude.includes(parse(main).exclude[0])) return fail('Include removal or exclude addition lost');
      if (mergeRegistry(path, base, base.replace(old, ''), addExclude).ok || mergeRegistry(path, base, base.replace(old, ''), base).ok) return fail('Exclude removal resolved by rule');
      const policy = exportListPolicies().find(x => x.path === path);
      if (!policy || guardExportList(base, withoutInclude, addExclude, addExclude, policy).ok) return fail('Removed include was restored');
      if (!policy || guardExportList(base, pr, main, pr, policy).ok) return fail('Lossy result passed guard');
      ctx.recorder.event('export-list-rule-and-edges', {});
    } finally { w.dispose(); }

    const retired = '  - private/retired/**\n';
    const kept = '  - private/kept/**\n';
    const fresh = '  - private/new/**\n';
    const oldBase = `${include}exclude:\n${retired}${kept}`;
    const olderPr = oldBase.replace(retired, fresh + retired);
    const newerMain = oldBase.replace(retired, '');
    const a = new GitWorld({ [path]: oldBase });
    try {
      const branch = 'scene/main-removal';
      a.checkout(branch, 'main'); a.write({ [path]: olderPr }); const head = a.commit('PR adds'); a.a(['push', '-q', 'origin', branch]);
      a.onMain({ [path]: newerMain }, 'main removes');
      const result = smartRefreshSync({ repo: a.land, pr: 3, head, branch, lockDir: a.lockDir });
      if (result.result !== 'merged' || !result.resolved.some(r => r.rule === 'registry-structural')) return fail(`Main removal should resolve by rule: ${JSON.stringify(result)}`);
      const text = a.show(branch, path);
      if (text.includes('private/retired/**') || !text.includes('private/new/**') || !text.includes('private/kept/**')) return fail('Main removal or PR addition was lost');
      const policy = exportListPolicies().find(x => x.path === path)!;
      if (!guardExportList(oldBase, olderPr, newerMain, text + '\n' + retired, policy).ok) return fail('Reintroducing an exclusion was refused');
    } finally { a.dispose(); }
    const c = new GitWorld({ [path]: oldBase, 'feature.txt': 'before\n' });
    try {
      c.onBranch('scene/clean-main-removal', { 'feature.txt': 'after\n' }, 'PR', 'main');
      c.onMain({ [path]: newerMain }, 'main removes');
      c.a(['fetch', '-q', 'origin']); c.checkout('scene/clean-main-removal');
      const result = await mergeWorktreeThroughKit(c.author, 'origin/main');
      if (result.status !== 'merged' || c.a(['show', `HEAD:${path}`]).includes('private/retired/**')) return fail(`Clean merge refused: ${JSON.stringify(result)}`);
      ctx.recorder.event('export-list-main-removal', {});
    } finally { c.dispose(); }

    const d = new GitWorld({ [path]: oldBase, 'main.txt': 'before\n' });
    try {
      const branch = 'scene/pr-removal';
      d.onBranch(branch, { [path]: newerMain }, 'PR removes', 'main');
      const head = d.remoteHead(branch);
      d.onMain({ 'main.txt': 'after\n' }, 'main advances');
      const result = smartRefreshSync({ repo: d.land, pr: 4, head, branch, lockDir: d.lockDir });
      if (result.result !== 'guard' || !result.card.includes('The lines that block publication would shrink. DIRECTOR reads it.') || !result.card.includes('private/retired/**') || d.remoteHead(branch) !== head) return fail(`PR removal should be refused: ${JSON.stringify(result)}`);
      ctx.recorder.event('export-list-pr-removal-refused', {});
    } finally { d.dispose(); }

    const commentBase = `${include}exclude:\n  - private/base/** # base\n`;
    const commentPr = `${include}exclude:\n  - private/base/** # pr\n  - private/pr/**\n`;
    const commentMain = `${include}exclude:\n  - private/base/** # main\n  - private/main/**\n`;
    const b = new GitWorld({ [path]: commentBase });
    try {
      const branch = 'scene/export-brain';
      b.checkout(branch, 'main'); b.write({ [path]: commentPr }); const head = b.commit('PR'); b.a(['push', '-q', 'origin', branch]);
      b.onMain({ [path]: commentMain }, 'main');
      let calls = 0, pushes = 0;
      const result = await smartRefresh({ repo: b.land, pr: 2, head, branch, lockDir: b.lockDir, onPushAttempt: () => { pushes++; }, llm: async () => { calls++; return commentPr; } });
      if (calls !== 1 || pushes !== 0 || b.remoteHead(branch) !== head || result.result !== 'guard' || !result.card.includes('The lines that block publication would shrink. DIRECTOR reads it.') || !result.card.includes('private/main/**')) return fail(`Expected lossy brain refusal: ${JSON.stringify({ calls, pushes, result })}`);
      ctx.recorder.event('export-list-brain-refused', {});
      return { ok: true };
    } finally { b.dispose(); }
  },
}];
