import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runReviewBody } from '../../../agent-substrate/review-body.js';
import { loadReviewPlacementPolicy } from '../../../agent-substrate/review-placement.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { decideReviewer, loadReviewMixPolicy, reviewerModel } from '../../../kit/review-mix/index.js';
import { selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { simWorldScenarios as retryScenes } from './GOAL-FAIL-STRUCT-98F7731B2FC7D707F353-343-PROOF.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-98F7731B2FC7D707F353-5120-PROOF',
  title: 'Review refusal is actionable and the same unavailable host is not retried',
  async run(ctx) {
    if (!ctx.universeRoot) return simWorldFailure('missing isolated universe root');
    const root = mkdtempSync(join(ctx.universeRoot, 'review-proof-'));
    try {
      const policy = loadReviewPlacementPolicy();
      const mix = loadReviewMixPolicy();
      const reviewer = decideReviewer({ pr: 49715, policy: mix, signals: null }).primary;
      const args = selfReviewArgsFor({ engine: mix.reviewers[reviewer].engine, model: reviewerModel(reviewer, mix) } as Parameters<typeof selfReviewArgsFor>[0]);
      let output = '';
      const code = await runReviewBody(['self', 'review', '49715', '--json', ...args], {
        ...process.env, ELANOUS_REVIEW_FLEET_HOST: 'fixture-fleet',
      }, root, {
        policy: { ...policy, waitMaxMin: 0, waitPollSec: 0 },
        local: async () => { throw new Error('unexpected local review'); },
        print: text => { output += text; }, err: () => {},
        ports: {
          localHost: 'mshq', hosts: () => ({ localCap: 0, hosts: [] }),
          ssh: () => ({ rc: 255 }), localFiles: () => null, takeFiles() {},
          overCapAllow: () => [], seedOutbox: () => null,
          mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: () => 'fixture-call',
          sleep: async () => false, now: () => Date.parse('2026-12-28T00:00:00Z'),
          log(event, data) { ctx.recorder.event('placement.' + event, data); }, fail() {},
          out: buf => { output += buf.toString(); },
        },
      });
      if (code !== 75) return simWorldFailure(`expected exit 75, got ${code}`);
      const result = JSON.parse(output.trim()) as { pr?: number; reviewed?: boolean; refusal?: string };
      if (result.pr !== 49715 || result.reviewed !== false || result.refusal !== 'review-placement-unavailable')
        return simWorldFailure(`unexpected result: ${output}`);
      const incidents = failures(root).filter(row => row.line === 'REVIEW fleet unavailable for review');
      if (incidents.length !== 1) return simWorldFailure(`expected one incident, got ${incidents.length}`);
      const evidence = incidents[0]?.evidence ?? '';
      ctx.recorder.event('shortage.evidence', { evidence });
      if (!evidence.includes('fixture-fleet') || !evidence.includes('=wait') || !evidence.includes('wait-expired') || !evidence.includes(`${reviewer}: mshq: review cap 0`))
        return simWorldFailure(`missing placement refusal evidence: ${evidence}`);
      const retry = await retryScenes[0]!.run(ctx);
      if (!retry.ok) return retry;
      return { ok: true };
    } catch (error) { return simWorldFailure(String(error)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
