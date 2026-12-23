/** CONFLICTS-GO-TO-FLEET: a conflict the merge step may not read opens its repair case at once and takes no repair slot. */
import { conflictFilesOf, routeConflict } from '../../../land-graph/conflict-route.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { repairRun } from '../../../land-graph/repair-run.js';
import { loadSmartMergePolicy } from '../../../kit/smart-merge/api.js';
import { GitWorld } from '../../../kit/smart-merge/fixture.js';
import { classifyTarget, landExcludedDetail, loadRepairPolicy, readRepairRows } from '../../../kit/smart-merge/repair-lane.js';
import type { SimWorldScenario } from '../types.js';

const AT = Date.parse('2026-12-23T06:00:00Z');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONFLICTS-GO-TO-FLEET', title: 'A conflict past the merge step\'s bounds opens its repair case without taking a repair slot',
  async run(ctx) {
    const cap = loadSmartMergePolicy()!.llmCap, policy = { ...loadRepairPolicy()!, perTickMax: 2 };
    const many = Array.from({ length: cap.maxFiles + 1 }, (_, i) => `src/m${i}.ts`), few = many.slice(0, cap.maxFiles);
    const notes = many.map((_, i) => `docs/n${i}.md`);
    const code = (v: string) => `export const a = ${v};\n`;
    const w = new GitWorld({ ...Object.fromEntries(many.map(f => [f, code('1')])), ...Object.fromEntries(notes.map(f => [f, 'one\n'])), 'src/gone.ts': code('1') });
    try {
      const put = (files: readonly string[], text: string) => Object.fromEntries(files.map(f => [f, text]));
      const heads: Record<string, string> = {
        wide: w.onBranch('wide', put(many, code('2')), 'wide', 'main'),
        wide2: w.onBranch('wide2', put(many, code('4')), 'wide2', 'main'),
        wide3: w.onBranch('wide3', put(many, code('5')), 'wide3', 'main'),
        atTheBound: w.onBranch('atTheBound', put(few, code('2')), 'atTheBound', 'main'),
        onlyAdds: w.onBranch('onlyAdds', put(notes, 'one\nmine\n'), 'onlyAdds', 'main'),
        deleted: w.onBranch('deleted', { 'src/gone.ts': code('2') }, 'deleted', 'main'),
      };
      w.onMain({ ...put(many, code('3')), ...put(notes, 'one\ntheirs\n') });
      w.a(['rm', '-q', 'src/gone.ts']); w.commit('main removes it'); w.a(['push', '-q', 'origin', 'main']);
      w.l(['fetch', '-q', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
      const main = w.l(['rev-parse', 'origin/main']), names = Object.keys(heads);
      const prs: PrInfo[] = names.map((n, i) => ({ number: i + 1, title: n, author: 'a', files: [], head: heads[n]!, headRef: n, state: 'OPEN', draft: false, base: 'main', createdAt: new Date(AT - 3_600_000 + i).toISOString() }));
      const slots: string[] = [];
      const run = async (minute: number) => repairRun({
        stateRoot: ctx.universeRoot, now: new Date(AT + minute * 60_000), prs, policy, incident: null, behind: () => policy.staleBehind,
        classify: (t, semanticOnHead) => classifyTarget(w.landRun, { head: t.head, main, policy, semanticOnHead, llmCap: cap }),
        repair: t => { slots.push(names[t.pr - 1]!); return { pr: t.pr, head: t.head, result: 'repaired', newHead: `${t.pr}`.repeat(40), why: 'merged' }; },
        post: () => {},
      });
      const cases = () => readRepairRows(ctx.universeRoot).filter(r => r.result === 'rework').map(r => names[r.pr - 1]);
      await run(0); const first = cases();
      await run(1); await run(2); const all = cases();
      const row = landExcludedDetail(ctx.universeRoot, [{ number: 1, head: heads.wide! }], policy).get(1);
      const route = routeConflict({ files: conflictFilesOf(row?.detail ?? ''), nowMs: AT }, null);
      const got = { first, all, slots: [...slots].sort(), route: route.kind, files: route.files };
      ctx.recorder.event('land.conflicts-go-to-fleet', got);
      const want = { first: ['wide', 'wide2'], all: ['wide', 'wide2', 'wide3'], slots: ['atTheBound', 'deleted', 'onlyAdds'], route: 'repair-cell', files: many };
      return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'conflict went to the wrong place', diff: JSON.stringify({ got, want }) };
    } finally { w.dispose(); }
  },
}];
