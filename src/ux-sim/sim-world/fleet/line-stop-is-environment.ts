// LINE-STOP-IS-ENVIRONMENT: a body that left its account at the line, or could not learn the account's use, says nothing about its goal and nothing
// about its kind of body. The words are the ones oauth/codex-own-line.ts throws, as the subagent driver passes them on; the conductor's harvest is real.
import type { SimWorldScenario } from '../types.js';
import { harvest } from './dead-child-not-implemented.js';

const END = 'subagent incomplete or aborted: ';
const CASES = {
  atLine: `${END}account-at-line: third is at 95% (line 95%), so this body stopped before its paid credits`,
  notKnown: `${END}codex-line-unknown: nobody could say how much of third is used, so this body stopped before its next answer`,
  ownFailure: `${END}the test of the goal is still red`,
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LINE-STOP-IS-ENVIRONMENT', title: 'A body stopped at its account\'s line costs its goal no attempt and closes no other body',
  async run(ctx) {
    const seen = Object.fromEntries(Object.entries(CASES).map(([n, said]) => { const r = harvest(ctx, n, said, false, 'subagent'); return [n, [r.goal, r.class === 'environment', r.bodyStaysOpen]]; }));
    ctx.recorder.event('line-stop', seen as never);
    const stopped = ['verified/0', true, 'open'];
    const ok = JSON.stringify([seen.atLine, seen.notKnown]) === JSON.stringify([stopped, stopped]) && seen.ownFailure![1] === false;
    return ok ? { ok: true } : { ok: false, reason: 'A stop for the account was read as a failed goal, or closed the whole kind of body', diff: JSON.stringify(seen) };
  },
}];
