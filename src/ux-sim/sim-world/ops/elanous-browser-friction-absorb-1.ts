import { join } from 'node:path';
import { createBrowserLedger } from '../../../nexus/worker-registry/browser-providers.js';
import { runFrictionScene } from '../browser-world/friction-absorb.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELANOUS-BROWSER-FRICTION-ABSORB-1',
  title: 'Both browser ledgers contribute to partner counts and actionable feature drafts',
  async run(ctx) {
    // The shared fixture adds an ego-lite contract failure to this worker failure.
    createBrowserLedger(join(ctx.universeRoot, 'browser-workers')).appendFriction({
      at: '2026-12-06T00:00:00.000Z', runId: 'worker-failure', provider: 'ego-lite',
      kind: 'failed', detail: 'private diagnostic', recovered: false,
    });
    const { report, drafts, prompt, rosterWritten } = await runFrictionScene(
      ctx.universeRoot, name => ctx.recorder.event(name, {}),
    );
    ctx.recorder.event('friction.drafts', { count: drafts.length });
    const expectedReport = `# Browser friction report

Please review profile selection in Aside and extension compatibility in the desktop browser.

## Observed counts

- aside | missing-feature | 3
- cloud | overflow | 1
- desktop | failure | 1
- desktop | missing-feature | 3
- desktop | slowness | 1
- ego-lite | failure | 2
- ego-lite | missing-feature | 3
- ego-lite | slowness | 1
`;
    if (report !== expectedReport) return simWorldFailure(report, 'Unexpected partner report or grouped counts');
    if (prompt.includes('private diagnostic') || rosterWritten) {
      return simWorldFailure('Private diagnostic reached the model or drafts reached the live checklist');
    }

    // The three ego-lite gaps span two actions, neither of which meets the threshold.
    const actual = drafts.map(row => [row.title, row.doneCriterion]);
    const expected = [
      [
        'Draft: Support CLI profile selection in aside',
        'A regression scene exercises CLI profile selection on aside, verifies the expected browser result, and records no missing-feature friction for that action.',
      ],
      [
        'Draft: Support extension compatibility in desktop',
        'A regression scene exercises extension compatibility on desktop, verifies the expected browser result, and records no missing-feature friction for that action.',
      ],
    ];
    return JSON.stringify(actual) === JSON.stringify(expected)
      ? { ok: true }
      : simWorldFailure(JSON.stringify(actual), 'Unexpected draft titles or done-when criteria');
  },
}];
