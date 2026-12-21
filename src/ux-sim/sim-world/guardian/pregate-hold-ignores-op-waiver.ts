import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-HOLD-IGNORES-OP-WAIVER',
  title: 'PREGATE honors a matching OP core waiver and holds uncovered findings',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'review-results');
    mkdirSync(dir, { recursive: true });
    const store = liveDeskStore(ctx.universeRoot);
    const kinds = loadJobKinds();
    const head = 'a'.repeat(40);
    const mustFix = ['Missing retry', 'Duplicate delivery'];
    writeFileSync(join(dir, 'pr-42-aaaaaaaaaaaa.json'), JSON.stringify({
      pr: 42, headCommit: head, reviewed: true, verdict: 'FAIL', at: '2026-12-20T00:00:00Z',
      mustFix, findings: mustFix.map(text => ({ class: 'core', text })), securityFindings: [],
    }));
    const attempt = () => {
      try {
        const result = submit(store, kinds, { kind: 'pregate-light', by: 'OP', params: { pr: '42', head } }, Date.now());
        return result.reused ? 'reused' : result.job.status;
      } catch (error) { return (error as Error).message; }
    };
    const stamp = (headCommit: string, count: number) => {
      writeFileSync(join(dir, 'opwaiver-core-42-aaaaaaaaaaaa.json'), JSON.stringify({
        pr: 42, headCommit, waiver: {
          by: 'OP', approvedBy: 'CEO 12-19 standing grant', scope: 'core-must', at: '2026-12-20T00:01:00Z',
          dispositions: mustFix.slice(0, count).map((must, i) => ({
            finding: i + 1, must, disposition: 'reviewer-error', evidence: 'Replay shows one delivery after retry',
          })),
        },
      }));
      return attempt();
    };
    const missing = attempt();
    const other = stamp('aaaaaaaaaaaa' + 'b'.repeat(28), 2);
    const partial = stamp(head, 1);
    const complete = stamp(head, 2);
    // Recheck before returning a cached job if the waiver is subsequently narrowed.
    const narrowed = stamp(head, 1);
    const results = { missing, other, partial, complete, narrowed };
    ctx.recorder.event('pregate-waiver', results);
    const hold = 'review-must-open: PR #42 head aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa review FAIL must 2';
    if (complete !== 'queued' || [missing, other, partial, narrowed].some(value => value !== hold)) {
      return simWorldFailure(JSON.stringify(results), 'Only complete same-head coverage may release PREGATE');
    }
    return { ok: true };
  },
}];
