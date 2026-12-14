import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAskLaunchFlow, type AskLaunchFlowDeps } from '../../../self-dev/ask-launch-flow.js';
import { CLI_DEV_ASK_ENTRANCE } from '../../../self-dev/entrance-registry.js';
import { tracedPathReferences } from '../../../self-implement/goal-author.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HARNESS-ASK-PATH-INFLATION',
  title: 'Harness ask counts target paths without inflating context',
  async run(ctx) {
    const root = join(ctx.universeRoot, `path-inflation-${ctx.seed}`);
    mkdirSync(root, { recursive: true });
    const goal = join(root, 'goal.md');
    const targets = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts'];
    const references = [...targets, ...Array.from({ length: 8 }, (_, i) => `src/ref${i}.ts`)];
    for (const path of references) { mkdirSync(join(root, 'src'), { recursive: true }); writeFileSync(join(root, path), ''); }
    writeFileSync(goal, `## WHAT TO BUILD\nImplement.\n## TRACED PATHS\n${references.map((p) => `- ${p} — reference`).join('\n')}\n`);
    const events: Array<{ event: string; data: Record<string, unknown> }> = [];
    const deps: AskLaunchFlowDeps = {
      print: () => {}, log: (event, data) => { events.push({ event, data }); },
      readLine: async () => '', readFile: (p) => readFileSync(p, 'utf8'), writeFile: (p, data) => writeFileSync(p, data),
      cwd: () => root, measureToolTreeBehindDefaultBranch: () => null, now: () => 1000, isInteractive: () => false,
      buildPreflightDeps: async () => ({
        readGoalDocument: (p) => readFileSync(p, 'utf8'), tracedPaths: (doc) => tracedPathReferences(doc).map((r) => r.path),
        listOpenPrs: () => [], listUnfinishedRuns: () => [], countRecentChanges: () => ({}),
        listPreexistingFailureTestFiles: () => ({ state: 'checked', files: [] }),
      }),
      priorBlockSamples: () => [], recentAuthoringSamples: () => [], authorGoal: async () => ({ path: goal }),
      relativeToCwd: (p) => p,
    };
    const run = (askText: string) => runAskLaunchFlow({ entrance: CLI_DEV_ASK_ENTRANCE, inputSource: 'say', askText,
      liveRunWindowMinutes: 30, recentChangeWindowDays: 7, forceRequested: false, decomposeBeforeLaunch: false }, deps);
    const result = await run(`대상 경로: ${targets.join(' · ')}\nImplement the change. src/ref0.ts (읽기만). commit 하지 마.`);
    const passed = events.some((e) => e.event === 'goal-precheck' && e.data.verdict === 'pass');
    const cap = await run(`대상 경로: ${Array.from({ length: 9 }, (_, i) => `src/t${i}.ts`).join(' · ')}\nImplement.`);
    const blocked = cap.kind === 'stopped-by-preflight' && cap.blockers.some((b) => b.detail.includes('needs-rewrite'));
    ctx.recorder.event('path-inflation', { result: result.kind, precheckPass: passed, overCapStopped: blocked });
    const ok = result.kind === 'launch' && passed && blocked;
    return ok ? { ok: true } : { ok: false, reason: 'launch, precheck, or cap mismatch', diff: JSON.stringify({ result, passed, cap }) };
  },
}];
