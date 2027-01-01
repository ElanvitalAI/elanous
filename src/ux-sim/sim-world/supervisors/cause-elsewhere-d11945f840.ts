// Exercise the real fleet batch and push hook with a synthetic subagent and local git origin.
import { join } from 'node:path';
import { codeMemberScene } from '../fleet/subagent-code-member.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CAUSE-ELSEWHERE-D11945F840',
  title: 'Push refusal returns to the same subagent',
  async run(ctx) {
    const repaired = await codeMemberScene(join(ctx.universeRoot, 'repaired'), 'push-red');
    const lost = await codeMemberScene(join(ctx.universeRoot, 'lost'), 'push-red-gone');
    const early = await codeMemberScene(join(ctx.universeRoot, 'early'), 'early-end');
    const clean = await codeMemberScene(join(ctx.universeRoot, 'clean'), 'push-wrap-clean');
    ctx.recorder.event('push-repair', { repaired, lost, early, clean });
    const checks = {
      repaired: repaired.ok === true && repaired.state === 'done' && repaired.turns === 3,
      diagnostic: 'third' in repaired && typeof repaired.third === 'string' && repaired.third.includes('TS2322'),
      delivered: 'opened' in repaired && repaired.opened.length === 1,
      sessionLost: lost.ok === true && lost.state === 'failed' && lost.turns === 2 && 'opened' in lost && lost.opened.length === 0,
      earlyFinish: early.ok === true && early.state === 'done' && early.turns === 2,
      cleanPush: clean.ok === true && clean.state === 'done' && clean.turns === 2 && 'opened' in clean && clean.opened.length === 1,
    };
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, diff: JSON.stringify({ checks, repaired, lost }) };
  },
}];
