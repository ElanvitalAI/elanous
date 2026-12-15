import { extractPrNumber, makePrManager, type CmdRunner } from '../../../autopilot/pr-manager.js';
import type { SimWorldScenario } from '../types.js';

/** Exercise the actual PR manager with a deterministic injected git/gh boundary. */
function observePrLabelProof() {
  function runCase(kind: 'missing' | 'read-failure' | 'create-failure') {
    let creates = 0;
    const calls: string[][] = [];
    const run: CmdRunner = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') return { ok: true, out: '' };
      if (cmd === 'gh' && args[0] === 'label' && args[1] === 'create') return { ok: false, out: '', err: 'HTTP 403' };
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
        creates++;
        if (kind === 'read-failure') return creates === 1 ? { ok: false, out: '', err: 'failed to read repository labels: HTTP 403' } : { ok: true, out: 'https://github.com/o/r/pull/124' };
        if (creates < 3) return { ok: false, out: '', err: "could not add label: 'seat:TC' not found" };
        if (kind === 'create-failure') return { ok: false, out: '', err: 'repository permission denied' };
        return { ok: true, out: 'https://github.com/o/r/pull/123' };
      }
      return { ok: true, out: '' };
    };
    const result = makePrManager(run, () => ({ status: 'allow', reasons: [], warnings: [] })).upsertPr({
      branch: 'se/proof', worktreePath: '/tmp', title: 'proof', body: 'body', base: 'main', commitMessage: 'proof', seat: 'TC', draft: true,
    });
    return { result, creates, calls };
  }
  const missing = runCase('missing');
  const read = runCase('read-failure');
  const failure = runCase('create-failure');
  return {
    missingWarning: missing.result.ok && missing.result.labelsOmitted === true,
    number: missing.result.ok ? extractPrNumber(missing.result.url) : null,
    labelFreeRetry: missing.calls.some(c => c[1] === 'pr' && c[2] === 'create' && !c.includes('--label')),
    readFailure: read.result.ok && read.result.labelsOmitted === true && read.result.labelFailureDetail === 'failed to read repository labels: HTTP 403' && extractPrNumber(read.result.url) === 124 && read.calls.some(c => c[1] === 'pr' && c[2] === 'create' && c.includes('--draft') && !c.includes('--label')),
    createFailure: !failure.result.ok && failure.result.reason === 'gh' && failure.result.detail.includes('repository permission denied'),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PR-LABEL-MISSING-NONBLOCKING-PROOF',
  title: 'Missing PR labels are warned without hiding real failures',
  async run(ctx) {
    const observed = observePrLabelProof();
    ctx.recorder.event('pr-label-proof', observed);
    return observed.missingWarning && observed.number === 123 && observed.labelFreeRetry && observed.readFailure && observed.createFailure
      ? { ok: true } : { ok: false, reason: 'pr-label-proof-failed', diff: JSON.stringify(observed) };
  },
}];
