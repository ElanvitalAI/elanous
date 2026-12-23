// FU-MAIN-E3DEB27D518DB83984FB: reproduce-first investigation, not a passing-test claim.
// The supplied inbox ID does not include the original test name. Preserve that uncertainty
// until the original inbox row or release gate report is available.
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-E3DEB27D518DB83984FB',
  title: 'Investigate RECOVERY failure identity A404C06975139874E707-109',
  async run(ctx) {
    const name = 'src/fixture/sample.test.ts > sample > fails';
    const id = recordFailure(name, { kind: 'test', ref: name, by: 'sim' }, ctx.universeRoot, 1_800_000_000_000);
    const rows = failures(ctx.universeRoot);
    ctx.recorder.event('failure-inbox-fixture', { id, count: rows.length });
    if (id !== 'D4A17A15EF98C11A8018-0' || rows.length !== 1 || rows[0]?.line !== name) {
      return simWorldFailure('fixture failure identity or persistence changed', 'failure inbox fixture failed');
    }
    ctx.recorder.event('reproduction-status', {
      target: 'A404C06975139874E707-109',
      status: 'unknown',
      missing: 'original failure inbox row or release gate report with test identity',
    });
    return simWorldFailure('original test identity unavailable; current test status unknown', 'reproduction incomplete');
  },
}];
