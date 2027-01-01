import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { managerLedgerTick, liveManagerDoors } from '../../../land-graph/train/manager-act.js';
import { liveReviewIo, readLandReviewLive } from '../../../kit/stage-ledger/review-live.js';
import { projectReviewLedger, recordReviewResult, reviewSubject } from '../../../kit/stage-ledger/review.js';
import { loadIncidentPolicy } from '../../../land-graph/lane-order.js';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { createLiveReviewHold } from '../../../land-graph/review-hold.js';
import { readCases } from '../../../kit/case-ledger/index.js';
import { reconcileIncidents, type Refusal } from '../../../land-graph/refusal-incident.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-17D25C3DCC52E5AE0529-3694-PROOF',
  title: 'A review refusal reaches a timely case resolution',
  async run(ctx) {
    try {
      const root = ctx.universeRoot, pr = 54411, head = 'a'.repeat(40);
      const at = (min: number) => new Date(Date.parse('2026-12-24T10:21:00Z') + min * 60_000);
      const incident = loadIncidentPolicy();
      if (!incident) throw Error('Incident policy unavailable');
      const receiptDir = join(root, 'receipt');
      mkdirSync(receiptDir, { recursive: true });
      const receipt = JSON.stringify({ pr, head, host: 'simhost', status: 'GREEN', security: { status: 'REVIEW_REQUIRED', candidates: [] } });
      writeFileSync(join(receiptDir, 'receipt.json'), receipt);
      writeFileSync(join(receiptDir, 'SUMMARY.json'), JSON.stringify({ pr, head, host: 'simhost', status: 'GREEN', receipt: join(receiptDir, 'receipt.json'), receiptSha256: createHash('sha256').update(receipt).digest('hex') }));
      const item: PrInfo = { number: pr, head, base: 'main', draft: false, state: 'OPEN', title: 'review the landing gate', author: 'DEV', files: ['src/oauth/token.ts'], body: '작성: OP' };
      const hold = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'different head' }) });
      let time = at(0);
      const deps: LandDeps = { now: () => time, stateRoot: root, mode: 'live', synthetic: true, slots: 1, incident,
        listPrs: async () => [item], prNow: async () => item,
        receipt: (_n, h) => ({ dir: receiptDir, head: h, host: 'simhost', focused: ['src/x.test.ts'], rawDir: '', focusedExit: 0 }),
        olderReceiptHead: () => null, focused: () => ({ pass: 3, fail: 0 }), security: () => [],
        terra: (n, h) => {
          const r = readLandReviewLive(root, n, h);
          return r ? { verdict: r.verdict, securityFindings: [...r.securityFindings], ...(r.mustFix ? { mustFix: [...r.mustFix] } : {}) } : null;
        },
        reviewHold: (p, r) => hold.admission(p, r?.dir ?? null, null), staleRevert: () => ({ ok: true }),
        land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {} };
      mkdirSync(join(root, 'land-graph'), { recursive: true });
      writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), '');
      await managerLedgerTick(root, time, liveManagerDoors(root, time, async () => head));
      // An already-open historical incident is the state recorded in the failure.
      const refusal: Refusal = { pr, head, cls: 'review-required', title: item.title, fix: 'review current head', owner: { seat: 'OP', basis: 'pr-body' }, coordinator: 'TC' };
      const seeded = reconcileIncidents({ stateRoot: root, policy: incident, domain: 'land-refusal-synthetic', now: time, refusals: [refusal], openPrs: new Map([[pr, head]]), stillBlocked: new Set([pr]), post: () => {} });
      assert.deepEqual(seeded.opened, ['pr-54411-review-required']);
      const blocked = await tickLand(deps);
      assert.equal(blocked.decisions.find(d => d.pr === pr)?.cls, 'review-required');
      assert.equal(readCases(root, 'land-refusal-synthetic').find(c => c.id === 'pr-54411-review-required')?.state, 'detected');
      time = at(1);
      await managerLedgerTick(root, time, liveManagerDoors(root, time, async () => head));
      const io = liveReviewIo(root);
      if (!io) throw Error('Review intake unavailable');
      const requested = io.store.read();
      if (!requested.ok) throw Error('Review ledger unreadable');
      const entry = projectReviewLedger(requested.rows).entries.get(reviewSubject(pr, head));
      assert.equal(entry?.state, 'requested');
      assert.equal(entry?.requestedBy, 'TRAIN-MANAGER');
      const saved = recordReviewResult(io, { pr, head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: 'terra', reviewed: true, verdict: 'PASS', disposition: 'clear', must: [], securityFindings: [] }, at(20));
      assert.equal(saved.ok, true);
      assert.equal(readLandReviewLive(root, pr, head)?.verdict?.toUpperCase(), 'PASS');
      time = at(20);
      const closed = await tickLand(deps);
      assert.deepEqual(closed.incidents?.resolved, ['pr-54411-review-required'], 'closed: ' + JSON.stringify({ decisions: closed.decisions, incidents: closed.incidents }));
      assert.equal(closed.incidents?.acted, 1);
      assert.equal(closed.incidents?.expired, 0);
      assert.equal(readCases(root, 'land-refusal-synthetic').find(c => c.id === 'pr-54411-review-required')?.state, 'resolved');
      ctx.recorder.event('timely-review-resolution', { resolved: closed.incidents?.resolved, at: time.toISOString() });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message.replaceAll('\n', ' ') : String(error)); }
  },
}];
