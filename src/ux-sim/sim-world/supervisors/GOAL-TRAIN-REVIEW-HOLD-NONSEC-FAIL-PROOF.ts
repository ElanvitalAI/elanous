// No review of the new head exists when the old head's core failure must hold it.
// Real Git, review ledger, receipt writer, policy and CLI wiring; only PR lookup/merge are external fakes.
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { getElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';
import { REVIEW_UNPARSED_FAIL_PLACEHOLDER } from '../../../kit/review-loop/unparsed-placeholder.js';
import { liveGreenDir } from '../../../commitment/pregate-receipt-dir.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { liveReviewIo } from '../../../kit/stage-ledger/review-live.js';
import { recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import { appendLedger, landOne, type PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, writeReviewWaiver } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

export const scenarioId = 'GOAL-TRAIN-REVIEW-HOLD-NONSEC-FAIL-PROOF';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scenarioId,
  title: 'An old non-security core FAIL holds a new head until delta review or an authorized exact-head disposition',
  async run(ctx) {
    const root = ctx.universeRoot;
    const config = join(root, 'config');
    const repo = join(root, 'repo');
    const seat = join(root, 'seat');
    mkdirSync(config, { recursive: true }); mkdirSync(repo, { recursive: true });
    const previousConfig = getElanousConfigDir();
    const previousSeat = process.env.ELANOUS_SEAT_STATE;
    setElanousConfigDir(config); process.env.ELANOUS_SEAT_STATE = seat;
    try {
      const policy = { ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW };
      // A docs-only change has no independent path-review hold: only the unresolved prior FAIL can stop it.
      const file = `${policy.docsOnlyExempt!.prefixes[0]}fixture${policy.docsOnlyExempt!.suffixes[0]}`;
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');
      git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
      mkdirSync(join(repo, policy.docsOnlyExempt!.prefixes[0]!), { recursive: true });
      writeFileSync(join(repo, file), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
      git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      writeFileSync(join(repo, file), 'broken instructions\n'); git('commit', '-qam', 'old head');
      const old = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, file), 'claimed repair\n'); git('commit', '-qam', 'new head');
      const head = git('rev-parse', 'HEAD');
      writeFileSync(join(config, 'config.json'), JSON.stringify({ land: { graph: { repo } } }));
      const io = liveReviewIo(config); assert.ok(io, `Review IO expected available, observed ${io}.`);
      const reviewer = resourceFacts().review.primary;
      const at = new Date(policy.absenceDelegation!.grantedAt);
      const prs: PrInfo[] = [];
      const merged: number[] = [];
      const makeDeps = () => defaultLandDeps({ stateRoot: config, mode: 'live',
        prNow: async n => prs.find(p => p.number === n) ?? null,
        land: async p => { merged.push(p.number); return { rc: 0, text: 'synthetic merge boundary' }; },
      });
      const attempt = (pr: PrInfo) => {
        const d = makeDeps(); // reconstruct the command wiring on every attempt (restart)
        return landOne({ stateRoot: config, mode: 'live', receipt: d.receipt.bind(d),
          prNow: d.prNow, reviewHold: d.reviewHold!.bind(d), land: d.land }, pr.number, head, { why: 'scene reservation' });
      };
      const result = (pr: PrInfo, h: string, verdict: string, kind: 'legacy' | 'core' | 'unknown' | 'mixed' = 'legacy') => {
        const requested = requestReview(io, { pr: pr.number, head: h, actor: 'REVIEW-LOOP', via: 'review-loop' }, at);
        assert.ok(requested.ok, `Review request expected success, observed ${JSON.stringify(requested)}.`);
        const recorded = recordReviewResult(io, { pr: pr.number, head: h, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer, model: reviewer,
          reviewed: true, verdict, must: verdict === 'fail' ? [kind === 'unknown' ? REVIEW_UNPARSED_FAIL_PLACEHOLDER : 'core behavior still broken'] : [], securityFindings: kind === 'mixed' ? ['security behavior still broken'] : [],
          ...(kind === 'core' || kind === 'mixed' ? { findings: [{ text: 'core behavior still broken', class: 'core' as const }] } : {}),
        }, at);
        assert.ok(recorded.ok, `Review result expected success, observed ${JSON.stringify(recorded)}.`);
      };
      // Legacy unclassified FAIL is the regression; classified core FAIL must retain the same hold.
      for (const kind of ['legacy', 'core', 'unknown', 'mixed'] as const) {
        const pr: PrInfo = { number: prs.length + 1, head, base: 'main', draft: false, state: 'OPEN', title: 'Synthetic repair', author: 'fixture', files: [file] };
        prs.push(pr);
        const dir = join(liveGreenDir(seat, { NODE_ENV: 'test' }), `${pr.number}-${head.slice(0, 12)}-fixture`);
        const receipt = { pr: pr.number, head, host: 'fixture', status: 'GREEN', focused: ['fixture.test.ts'],
          steps: [{ name: 'focused', exit: 0 }], security: { scanned: true, status: 'CLEAR', candidates: [] } };
        writePregateReceipt(dir, receipt, receipt);
        result(pr, old, 'fail', kind);
        appendLedger(config, { at: at.toISOString(), mode: 'live', pr: pr.number, head, event: 'landing', why: 'about to land' });
        const ledger = readFileSync(join(config, 'stage-ledger', 'review.jsonl'), 'utf8');
        ctx.recorder.event('nonsec-hold.about-to-attempt', { pr: pr.number, kind });
        const held = await attempt(pr);
        assert.notEqual(held.rc, 0, `No review of the new head: ${kind} expected held (nonzero rc), observed rc ${held.rc}: ${held.text}`);
        assert.match(held.text, /core fix awaiting delta verdict/, `The ${kind} hold expected a delta verdict reason, observed ${JSON.stringify(held.text)}.`);
        const again = await Promise.all([attempt(pr), attempt(pr)]);
        assert.ok(again.every(r => r.rc !== 0 && r.text.includes('core fix awaiting delta verdict')), `Concurrent ${kind} attempts expected two delta holds, observed ${JSON.stringify(again)}.`);
        assert.deepEqual(merged, [], `Unreviewed heads expected no merges, observed ${JSON.stringify(merged)}.`);
        const after = readFileSync(join(config, 'stage-ledger', 'review.jsonl'), 'utf8');
        assert.equal(after, ledger, `Review ledger expected unchanged, observed ${JSON.stringify(after)} instead of ${JSON.stringify(ledger)}.`);
        ctx.recorder.event('nonsec-hold.result', { pr: pr.number, held: true, restarted: true, concurrentReaders: true });
      }
      // A delta verdict on this head releases only that PR; the other FAIL stays held.
      result(prs[0]!, head, 'pass');
      const reviewed = await attempt(prs[0]!);
      assert.equal(reviewed.rc, 0, `Reviewed legacy head expected rc 0, observed rc ${reviewed.rc}: ${reviewed.text}`);
      const other = await attempt(prs[1]!);
      assert.notEqual(other.rc, 0, `Other unreviewed head expected nonzero rc, observed rc ${other.rc}: ${other.text}`);
      // Exercise EDGE/CARRY as audit text on an authorized waiver; the text itself grants no authority.
      const by = policy.waiverActors[0]!;
      for (const [index, disposition] of ['EDGE', 'CARRY'].entries()) {
        const pr = prs[index + 1]!;
        writeReviewWaiver(config, policy, { pr: pr.number, head: old, by, reason: `DIRECTOR ${disposition}: old-head disposition` }, at);
        const oldWaiver = await attempt(pr);
        assert.notEqual(oldWaiver.rc, 0, `Old-head waiver expected nonzero rc, observed rc ${oldWaiver.rc}: ${oldWaiver.text}`);
        let rejected = false;
        try { writeReviewWaiver(config, policy, { pr: pr.number, head, by: 'fixture-untrusted', reason: 'invalid actor' }, at); } catch { rejected = true; }
        assert.equal(rejected, true, `Unauthorized waiver expected rejection, observed ${rejected ? 'rejection' : 'acceptance'}.`);
        const unauthorized = await attempt(pr);
        assert.notEqual(unauthorized.rc, 0, `Unauthorized waiver expected nonzero rc, observed rc ${unauthorized.rc}: ${unauthorized.text}`);
        writeReviewWaiver(config, policy, { pr: pr.number, head, by, reason: `DIRECTOR ${disposition}: current-head disposition` }, at);
        const authorized = await attempt(pr);
        assert.equal(authorized.rc, 0, `Authorized current-head waiver expected rc 0, observed rc ${authorized.rc}: ${authorized.text}`);
      }
      result(prs[3]!, head, 'pass');
      const mixedReviewed = await attempt(prs[3]!);
      assert.equal(mixedReviewed.rc, 0, `Reviewed mixed-failure head expected rc 0, observed rc ${mixedReviewed.rc}: ${mixedReviewed.text}`);
      assert.deepEqual(merged, prs.map(p => p.number), `Expected merges ${JSON.stringify(prs.map(p => p.number))}, observed ${JSON.stringify(merged)}.`);
      return { ok: true };
    } finally {
      setElanousConfigDir(previousConfig);
      if (previousSeat === undefined) delete process.env.ELANOUS_SEAT_STATE; else process.env.ELANOUS_SEAT_STATE = previousSeat;
    }
  },
}];
