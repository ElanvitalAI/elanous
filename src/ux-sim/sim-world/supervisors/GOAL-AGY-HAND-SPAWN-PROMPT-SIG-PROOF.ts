// Exercise the real spawn entry point with synthetic screen and classifier ports.
import { join } from 'node:path';
import { fileVerdictCache } from '../../../kit/hand-spawn/screen-judge.js';
import type { SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { runFirstRun } from '../hands/hand-spawn-first-run-screen.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-AGY-HAND-SPAWN-PROMPT-SIG-PROOF',
  title: 'AGY 1.6 first screen reaches hand spawn and duplicate uses cache',
  async run(ctx) {
    const input = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\n? for shortcuts';
    const banner = `Antigravity CLI 1.6.0\nAuto is now the default agent mode\nesc to dismiss\n${input}`;
    const cache = fileVerdictCache(join(ctx.universeRoot, 'agy-proof-cache.json'));
    let calls = 0;
    const judge: SpawnDeps['screenJudge'] = () => ({ cache, classify: async (_system, user) => {
      calls++;
      return JSON.stringify({ state: user.includes('esc to dismiss') ? 'banner' : 'ready', keys: [], why: 'input visible' });
    } });
    const first = await runFirstRun([banner], 'agy', undefined, judge);
    const duplicate = await runFirstRun([banner], 'agy', undefined, judge);
    const changed = await runFirstRun([input], 'agy', undefined, judge);
    const danger = await runFirstRun(['Purchase credits to continue\n> Auto mode: ready'], 'agy', undefined, judge);
    const observations = { first, duplicate, changed, danger, calls };
    ctx.recorder.event('agy-hand-spawn', observations);
    const ok = [first, duplicate, changed].every(x => x.result.outcome === 'spawned' && x.actions.length === 1 && x.actions[0]!.includes('work next'))
      && first.result.steps.some(s => s.startsWith('screen judge banner (llm)'))
      && duplicate.result.steps.some(s => s.startsWith('screen judge banner (cache)'))
      && changed.result.steps.some(s => s.startsWith('screen judge ready (llm)'))
      && calls === 2 && danger.result.outcome === 'refused' && danger.actions.length === 0;
    return ok ? { ok: true } : { ok: false, reason: 'AGY screen spawn or safety regression', diff: JSON.stringify(observations) };
  },
}];
