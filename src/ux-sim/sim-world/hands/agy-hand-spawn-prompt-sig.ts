// AGY 1.6's notice and changed prompt must reach the real hand-spawn judge.
import { join } from 'node:path';
import { fileVerdictCache } from '../../../kit/hand-spawn/screen-judge.js';
import type { SpawnDeps } from '../../../kit/hand-spawn/live.js';
import { runFirstRun } from './hand-spawn-first-run-screen.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'AGY-HAND-SPAWN-PROMPT-SIG',
  title: 'AGY 1.6 banner and prompt spawn safely',
  async run(ctx) {
    const input = '> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\n? for shortcuts';
    const banner = `Antigravity CLI 1.6.0\nAuto is now the default agent mode\nesc to dismiss\n${input}`;
    const cache = fileVerdictCache(join(ctx.universeRoot, 'agy-screen-cache.json'));
    let calls = 0;
    const judge: SpawnDeps['screenJudge'] = () => ({
      cache,
      classify: async (_system, user) => {
        calls++;
        return JSON.stringify({ state: user.includes('esc to dismiss') ? 'banner' : 'ready', keys: [], why: 'input visible' });
      },
    });
    const first = await runFirstRun([banner], 'agy', undefined, judge);
    const duplicate = await runFirstRun([banner], 'agy', undefined, judge);
    const noBanner = await runFirstRun([input], 'agy', undefined, judge);
    const danger = await runFirstRun(['Purchase credits to continue\n> Auto mode: ready'], 'agy', undefined, judge);
    const ok = first.result.outcome === 'spawned' && duplicate.result.outcome === 'spawned' && noBanner.result.outcome === 'spawned'
      && first.result.steps.some(s => s.startsWith('screen judge banner (llm)'))
      && duplicate.result.steps.some(s => s.startsWith('screen judge banner (cache)'))
      && noBanner.result.steps.some(s => s.startsWith('screen judge ready (llm)'))
      && [first, duplicate, noBanner].every(x => x.actions.length === 1 && x.actions[0]!.includes('work next'))
      && calls === 2 && danger.result.outcome === 'refused' && danger.actions.length === 0;
    ctx.recorder.event('agy-first-screen', { first: first.result.steps, duplicate: duplicate.result.steps, noBanner: noBanner.result.steps, danger: danger.result.steps, calls });
    return ok ? { ok: true } : { ok: false, reason: 'AGY screen spawn or safety regression', diff: JSON.stringify({ first, duplicate, noBanner, danger, calls }) };
  },
}];
