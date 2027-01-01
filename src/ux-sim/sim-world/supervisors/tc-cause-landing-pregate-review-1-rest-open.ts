// Synthetic regression coverage only: the six-hour production audit window must be measured separately.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readAudits, runAudit } from '../../../kit/landing-audit/live.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { simWorldScenarios as reviewScenes } from '../judge/LANDED-RECEIPT-NO-REVIEW-HOLD.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TC-CAUSE-LANDING-PREGATE-REVIEW-1-REST-OPEN',
  title: 'Landing audit preserves review door behavior',
  async run(ctx) {
    const root = ctx.universeRoot;
    const start = Date.parse('2026-12-23T10:00:00Z');
    const head = 'a'.repeat(40);
    const ledger = join(root, 'land-graph');
    mkdirSync(ledger, { recursive: true });
    const store = liveDeskStore(root);
    const kinds = loadJobKinds();
    const attempts: number[] = [];
    // source: graphs/policies/op-landing-audit.yaml (hourly audit); contract C1 requires five audits within six hours.
    for (let i = 0; i < 5; i++) {
      const now = start + i * 60 * 60_000;
      const at = new Date(now - 60_000).toISOString();
      const openPr = 100 + i;
      writeFileSync(join(ledger, 'ledger.jsonl'), [
        JSON.stringify({ at, event: 'decision', action: 'refuse', cls: i % 2 ? 'ratchet-mismatch' : 'stale-head', pr: openPr, head, why: 'stale' }),
        JSON.stringify({ at, event: 'decision', action: 'refuse', cls: 'stale-head', pr: 1, head, why: 'stale' }),
      ].join('\n') + '\n');
      writeFileSync(join(ledger, 'train.jsonl'), JSON.stringify({ at, event: 'train.landed', pr: 1, head }) + '\n');
      const audit = runAudit({ stateRoot: root, nowMs: now, incidents: null, run: argv => {
        if (argv[0] !== 'job' || argv[1] !== 'submit') return { rc: 0, out: 'posted' };
        const params: Record<string, string> = {};
        for (let j = 0; j < argv.length; j++) if (argv[j] === '--param') {
          const [key, value] = (argv[j + 1] ?? '').split('=');
          if (key && value) params[key] = value;
        }
        attempts.push(Number(params.pr));
        try {
          const job = submit(store, kinds, { kind: 'pregate-light', by: 'COS', params }, now);
          return { rc: 0, out: job.job.status };
        } catch (e) { return { rc: 1, out: (e as Error).message }; }
      } });
      if ('reason' in audit) return simWorldFailure(`audit failed: ${audit.reason}`);
      if (audit.acts.filter(a => a.act === 'pregate-head' && a.pr === openPr && a.rc === 0).length !== 1)
        return simWorldFailure(`open receipt not submitted: ${JSON.stringify(audit)}`);
      if (audit.acts.some(a => a.act === 'pregate-head' && a.pr === 1)) return simWorldFailure('landed PR was not excluded');
    }
    const audits = readAudits(root).filter(row => Date.parse(row.at) > start - 60 * 60_000);
    const failures = audits.flatMap(row => row.doors ?? []).filter(door => door.act === 'pregate-head' && door.cause === 'review-must-open');
    if (audits.length !== 5 || failures.length !== 0 || JSON.stringify(attempts) !== '[100,101,102,103,104]')
      return simWorldFailure(`synthetic audit window: ${JSON.stringify({ count: audits.length, failures, attempts })}`);
    const reviewScene = reviewScenes.find(scene => scene.id === 'LANDED-RECEIPT-NO-REVIEW-HOLD');
    if (!reviewScene) return simWorldFailure('existing review-door scene missing');
    const review = await reviewScene.run({ ...ctx, universeRoot: join(root, 'review-control') });
    if (!review.ok) return review;
    ctx.recorder.event('synthetic-audit-window', { count: audits.length, failures: failures.length, attempts });
    return { ok: true };
  },
}];
