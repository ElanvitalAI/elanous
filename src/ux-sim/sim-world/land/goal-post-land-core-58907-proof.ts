// Regression: the recovery artifact is not evidence that the door was called.
import { join } from 'node:path';
import { catchTick } from '../../../kit/director-catch/live.js';
import { readJson, writeJsonAtomic } from '../../../kit/homeostasis/ledger.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-POST-LAND-CORE-58907-PROOF',
  title: 'Fleet canary dispatch survives recovery reporting',
  async run(ctx) {
    const now = Date.parse('2026-12-26T12:00:00Z');
    const root = ctx.universeRoot;
    const calls: string[][] = [];
    const tick = () => catchTick(root, now, {
      git: () => ({ status: 1, stdout: '', stderr: '' }), hosts: () => ['a', 'b'], decisions: [],
      snapshot: { at: now, count: 1 },
      door: args => { calls.push([...args]); return { rc: 0, out: '' }; },
    }).result;
    writeJsonAtomic(join(root, 'loop-agents/fleet-lead/last-tick.json'), { at: now, canary_pass_ratio: 2 / 3 });
    const result = tick();
    const heal = readJson<{ episodes: Record<string, { line: string; ref: string; owner: string; status: string }> }>(join(root, 'loop-agents/fed-auditor/catch/heal.json'));
    const episode = heal?.episodes['Fleet canary below target:fleet-canary'];
    if (!result.active.includes('Fleet canary below target:fleet-canary')) return simWorldFailure('missing active canary', 'active canary');
    if (!episode || episode.line !== 'Fleet canary below target' || episode.ref !== 'fleet-canary' || episode.owner !== 'RUN-DOCTOR' || episode.status !== 'open') return simWorldFailure('missing heal episode', 'heal episode');
    const dispatched = calls.filter(a => a[0] === 'fail' && a[1] === 'submit' && a[2] === 'Fleet canary below target' && a[3] === '--kind' && a[4] === 'loop' && a[5] === '--ref' && a[6] === 'fleet-canary');
    ctx.recorder.event('canary-door', { calls: dispatched.length });
    if (dispatched.length !== 1) return simWorldFailure(`expected one fleet-canary door command, got ${dispatched.length}`, 'fleet canary dispatch');
    tick();
    if (calls.filter(a => a[0] === 'fail' && a[1] === 'submit' && a[6] === 'fleet-canary').length !== 1) return simWorldFailure('repeated canary dispatch', 'repeat dispatch');
    return { ok: true };
  },
}];
