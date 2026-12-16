import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { appBuildDeclinedFailure, createAppBuildDeclineTurnGuard } from '../../../plugins/core/app-build-decline-guard.js';
import { bashApprovalFinding } from '../../../tool-runtime/bash-approval.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-DECLINE-NO-BYPASS-DEPLOY', title: 'Decline stops bypass, not unrelated work',
  run: async (ctx) => {
    const { fixture } = parse(readFileSync('src/ux-sim/worlds/packs/gate-host/app-build-decline-no-bypass-deploy.yaml', 'utf8')) as { fixture: { build: string; safe: string; exposure: string } };
    const guard = createAppBuildDeclineTurnGuard(() => String(ctx.seed));
    guard.observe(appBuildDeclinedFailure('app_build', 'confirmation-failed'));
    const build = guard.refuse('Bash', { command: fixture.build });
    const safe = guard.refuse('Bash', { command: fixture.safe });
    const approval = bashApprovalFinding(fixture.exposure, 'dangerous');
    const observed = { refused: !!build, safe: !safe, approval: !!approval };
    ctx.recorder.event('app-build.guard', observed);
    return build && !safe && approval ? { ok: true } : simWorldFailure(`Expected refused, safe and approval to be true, got ${JSON.stringify(observed)}`);
  },
}];
