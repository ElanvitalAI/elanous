import { capsuleShellCommandReject } from '../../../worker/capsule-shell-guard.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-63988-PROOF',
  title: 'Only executed API writes are refused, including the final method',
  async run(ctx) {
    const unrelated = capsuleShellCommandReject('true gh api repos/o/r/contents/f -X PUT', ctx.universeRoot);
    const write = capsuleShellCommandReject('env FOO=1 bash -c "gh api repos/o/r/contents/f -X GET -X PUT"', ctx.universeRoot);
    const read = capsuleShellCommandReject('gh api repos/o/r/contents/f -X PUT -X GET', ctx.universeRoot);
    const checks = { unrelatedAllowed: unrelated === null, writeRefused: write?.includes('workspace-requires-child-harness') === true, readAllowed: read === null };
    ctx.recorder.event('land-repair-63988', { checks, unrelated, write, read });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('capsule API classification failed', JSON.stringify(checks));
  },
}];
