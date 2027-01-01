import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runReviewBody } from '../../../agent-substrate/review-body.js';
import { EX_TEMPFAIL, loadReviewPlacementPolicy } from '../../../agent-substrate/review-placement.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { decideReviewer, loadReviewMixPolicy, reviewerModel } from '../../../kit/review-mix/index.js';
import { selfReviewArgsFor } from '../../../llm-route/route-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-CASE-REPAIR-98F7731B-5120-2-PROOF',
    title: 'Preserve actionable placement refusal reasons in recoverFleet shortage evidence',
    async run(ctx) {
      const stateRoot = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'case-repair-98f7731b-'));
      try {
        const policy = loadReviewPlacementPolicy();
        const mixPolicy = loadReviewMixPolicy();
        let nowMs = Date.parse('2026-12-28T00:00:00Z');
        let stdout = '', stderr = '', printed = '';
        const pr = 49715;
        const fleetHost = 'fixture-fleet';
        const secretToken = 'sk-secret-provider-token-1234567890';
        const reviewer = decideReviewer({ pr, policy: mixPolicy, signals: null }).primary;
        const args = selfReviewArgsFor({
          engine: mixPolicy.reviewers[reviewer].engine,
          model: reviewerModel(reviewer, mixPolicy),
        } as Parameters<typeof selfReviewArgsFor>[0]);
        const code = await runReviewBody(['self', 'review', String(pr), '--json', ...args], {
          ...process.env,
          ELANOUS_REVIEW_FLEET_HOST: fleetHost,
        }, stateRoot, {
          policy: { ...policy, waitMaxMin: 0, waitPollSec: 0 },
          local: async () => { throw new Error('Unexpected local review'); },
          print: text => { printed += text; },
          err: text => { stderr += text; },
          ports: {
            localHost: 'mshq',
            hosts: () => ({ localCap: 0, hosts: [] }),
            ssh: () => ({ rc: 255 }),
            localFiles: () => null,
            takeFiles: () => {},
            overCapAllow: () => [],
            seedOutbox: () => null,
            mergeOutbox: async () => ({ appended: {}, jud: [] }),
            callId: () => 'c1',
            sleep: async () => { nowMs += 1000; return true; },
            now: () => nowMs,
            log(event, data) { ctx.recorder.event('placement.' + event, data); },
            fail() {},
            out: buf => { stdout += buf.toString(); },
          },
        });
        if (code !== EX_TEMPFAIL) return simWorldFailure(`expected EX_TEMPFAIL (75), got ${code} (stderr: ${stderr})`);
        const rawOut = (stdout || printed).trim();
        if (!rawOut) return simWorldFailure(`empty output (stderr: ${stderr})`);
        const parsed = JSON.parse(rawOut) as { pr?: number; reviewed?: boolean; refusal?: string; failureReason?: string };
        if (parsed.pr !== pr || parsed.reviewed !== false || parsed.refusal !== 'review-placement-unavailable') {
          return simWorldFailure(`unexpected placement output: ${rawOut}`);
        }
        const rows = failures(stateRoot).filter(row => row.line === 'REVIEW fleet unavailable for review');
        if (rows.length !== 1) return simWorldFailure(`expected 1 shortage incident, observed ${rows.length}`);
        const evidence = rows[0]!.evidence ?? '';
        ctx.recorder.event('shortage.evidence', { evidence });
        if (!evidence.includes(fleetHost)) return simWorldFailure(`missing fleet host ${fleetHost} in evidence: ${evidence}`);
        if (!evidence.includes('=wait') || !evidence.includes('wait-expired')) {
          return simWorldFailure(`missing wait outcome in evidence: ${evidence}`);
        }
        if (!evidence.includes(`${reviewer}: mshq: review cap 0`)) {
          return simWorldFailure(`missing underlying placement refusal reason in evidence: ${evidence}`);
        }
        ctx.recorder.event('simkit.metric', { tasks: 1, completed: 1, hints: 0, calls: 1 });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(String(error));
      } finally {
        rmSync(stateRoot, { recursive: true, force: true });
      }
    },
  },
];
