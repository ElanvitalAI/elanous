import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { milestones, type RunView } from '../../../loop-agent/bodies/release-rocket.js';
import { loadCard } from '../../../loop-agent/card.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'RELEASE-GRAPH-SHADOW-WOULDRUN-STUCK-1',
  title: 'Live release status excludes would-run steps',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'release-run.json');
    const clock = {
      rehearsalAt: '2026-12-17T13:00:00Z',
      cutAt: '2026-12-17T19:00:00Z',
      publishAt: '2026-12-17T21:00:00Z',
    };
    return withPolicies(loadCard('release-rocket').policies, async () => {
      // For an unpublished, unfinished cut, only startedStatus can produce "started".
      for (const [mode, status, minutes, expected] of [
        ['live', 'would-run', 0, 'pending'],
        ['live', 'would-run', 20, 'late'],
        ['shadow', 'would-run', 20, 'started'],
        ['live', 'running', 20, 'started'],
        ['live', undefined, 20, 'late'],
      ] as const) {
        const steps = status ? { cut: status } : {};
        writeFileSync(file, JSON.stringify({ mode, exists: true, done: false, hardStop: null, steps }));
        const run: RunView = JSON.parse(readFileSync(file, 'utf8'));
        const now = new Date(Date.parse(clock.cutAt) + minutes * 60_000);
        const cut = milestones({
          version: '0.4.14', published: false, clock, clockSource: 'run', run, rehearsal: null, yellow: [],
        }, now).find(m => m.id === 'cut');
        ctx.recorder.event('release.cut', { mode, steps, minutes, state: cut?.state });
        if (cut?.state !== expected) {
          return simWorldFailure(`${mode} cut=${status ?? 'missing'} at +${minutes}m: expected ${expected}, got ${cut?.state}`);
        }
      }
      return { ok: true } as const;
    });
  },
}];
