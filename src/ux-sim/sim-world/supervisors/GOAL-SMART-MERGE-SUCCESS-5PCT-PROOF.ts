import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRepairRows, readRepairWake } from '../../../kit/smart-merge/repair-lane.js';
import { runSmartMergeGraph, readSmartMergeReceipt } from '../../../land-graph/smart-merge/body.js';
import { doorResolveWith, loadSmartMergeGraphPolicy } from '../../../land-graph/smart-merge/live.js';
import { boundaries, cloneLand, envOf, makeWorld, unionResolve } from '../land/smart-merge-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'GOAL-SMART-MERGE-SUCCESS-5PCT-PROOF',
  title: 'Smart merge keeps both intents or wakes repair without publishing',
  async run(ctx) {
    const policy = loadSmartMergeGraphPolicy();
    for (const mode of ['resolve', 'known-red', 'unresolved', 'unmeasured', 'security']) {
      const w = makeWorld(ctx, mode);
      const files = mode === 'security' ? ['src/auth/session.ts'] : mode === 'known-red' ? ['src/imports.ts'] :
        ['src/browser-tabs.ts', 'src/browser-pages.ts', 'src/ops-values.ts', 'src/imports.ts'];
      function write(side: string) {
        for (const file of files) w.write(file, file.endsWith('imports.ts') ? `import { ${side} } from './keys';\n` :
          file.endsWith('ops-values.ts') ? `export const keys = [\n  '${side}',\n];\n` : `export const ${side} = true;\n`);
        w.commit(side);
      }
      write('base'); w.push('main');
      w.branch('topic', 'main'); write('fromPr'); w.push('topic');
      w.branch('main', 'origin/main'); write('fromMain'); w.push('main');
      cloneLand(w);
      const before = w.remoteHead('topic');
      const env = envOf(w);
      const seen = new Set<string>();
      const { b, f } = boundaries(w, { 1: 'topic' }, {
        intent: () => [{ from: 'DSP cell', text: 'retain both keys' }],
        brain: () => doorResolveWith(policy, { async complete(_, prompt) {
          const [context, file] = prompt.split('--- conflicted file ---\n');
          if (!context || !file || !['sim change', 'retain both keys', 'Conflicting hunks', 'fromMain', 'fromPr'].every(s => context.includes(s))) throw Error('incomplete intent');
          seen.add(context.split('\n')[0]!);
          return { model: 'sim', text: mode === 'unresolved' || mode === 'security' ? file : mode === 'known-red' ? "import { fromMain, fromPr } from './keys';\n" : unionResolve(file) };
        } }),
      });
      let checked: readonly string[] = [];
      let checks = 0;
      b.checks = async q => {
        if (++checks === 1 && mode === 'known-red') return { verdict: 'red', detail: 'import collision' };
        checked = q.files;
        return { verdict: mode === 'unmeasured' ? 'unmeasured' : 'green', detail: mode };
      };
      const r = await runSmartMergeGraph(1, env, b, policy, { root: join(w.root, 'runs') });
      ctx.recorder.event(mode, { path: r.path, outcome: r.outcome });
      const after = w.remoteHead('topic');
      const fail = () => ({ ok: false as const, reason: mode, diff: JSON.stringify({ r, checked, seen: [...seen] }) });
      if (!seen.size || f.cards.length !== Number(mode === 'security')) return fail();
      if (mode === 'resolve' || mode === 'known-red') {
        if (mode === 'known-red' && (checks !== 2 || r.path.indexOf('verify') > r.path.indexOf('intent'))) return fail();
        if (r.outcome !== 'merged' || before === after || !readSmartMergeReceipt(env.landDir, 1, after) || (mode === 'resolve' && seen.size < 2)) return fail();
        for (const file of files) {
          const text = w.git(['show', `topic:${file}`], w.origin);
          if (!checked.includes(file) || !text.includes('fromMain') || !text.includes('fromPr')) return fail();
        }
        const { kpi } = JSON.parse(readFileSync(join(env.landDir, 'smart-merge.jsonl'), 'utf8'));
        if (kpi.value !== 1 || kpi.target !== policy.autoMergeTarget) return fail();
      } else if (before !== after || r.receiptPath) return fail();
      else if (mode === 'security') { if (r.outcome !== 'card') return fail(); }
      else if (r.outcome !== 'aside' || readRepairWake(w.root)?.prs[0]?.head !== before ||
        !readRepairRows(w.root)[0]?.why.includes(mode === 'unmeasured' ? mode : 'invalid')) return fail();
    }
    return { ok: true };
  },
}];
