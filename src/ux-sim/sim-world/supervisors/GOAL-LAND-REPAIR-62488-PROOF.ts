// GOAL-LAND-REPAIR-62488-PROOF — the sealed pregate regression for a carried r1-edge finding.
// S: a later head re-raised the same claim with a reviewer [core] label, but the saved r1 review had rejected that claim as an edge.
// A: triageFindings is the product path; the saved r1 edge wins only for a non-blocking class, while a blocking r1 class remains repair.
// 세 얼굴: 관측 = triage finding class/rule/verdict · 판단 근거 = the loaded review triage policy and r1 result · 수복과 인계 = delegate the edge,
//          keep the blocking class in repair. No shadow mode.
import { strict as assert } from 'node:assert';
import { loadReviewTriagePolicy, triageFindings } from '../../../land-graph/review-finding-triage.js';
import type { SimWorldScenario } from '../types.js';

// R1-EDGE-KEEPS-SECURITY-AND-CORE-FAMILIES (12-30): the delegated case is an ordinary claim — a claim a core family names (a race)
// stays core even when r1 rejected it, and that is checked below.
const claim = '알림 문구의 표기가 화면마다 다르다.';
const finding = `앞 지적(직전 head must #1): [core] ${claim}`;
const raceClaim = 'notify() 는 두 틱이 동시에 실행되면 알림 순서가 바뀔 수 있다.';
const race = `앞 지적(직전 head must #1): [core concurrency] ${raceClaim}`;
const prior = { must: [claim], same: () => true };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-62488-PROOF',
  title: 'A saved r1 edge keeps a carried core-labelled claim delegated without lowering blocking r1 classes',
  async run(ctx) {
    const policy = loadReviewTriagePolicy();
    const edgeR1 = { isCore: () => false, edgeCls: () => 'edge' };
    const blockingR1 = { isCore: () => false, edgeCls: () => 'core' };
    const fresh = triageFindings({ findings: [finding] }, policy);
    assert.equal(fresh.findings[0]?.cls, 'core');
    assert.equal(fresh.findings[0]?.rule, 'reviewer-core-label');
    assert.equal(fresh.verdict, 'repair');
    const delegated = triageFindings({ findings: [finding], prior, r1: edgeR1 }, policy);
    const blocked = triageFindings({ findings: [finding], prior, r1: blockingR1 }, policy);
    ctx.recorder.event('land-repair.62488', {
      delegated: { verdict: delegated.verdict, finding: delegated.findings[0] },
      blocked: { verdict: blocked.verdict, finding: blocked.findings[0] },
    });
    assert.equal(delegated.findings[0]?.cls, 'edge');
    assert.equal(delegated.findings[0]?.rule, 'carry-r1-edge');
    assert.equal(delegated.verdict, 'delegate');
    assert.deepEqual(delegated.blocking, []);
    assert.equal(blocked.findings[0]?.cls, 'core');
    // the r1 class is blocking, so the claim keeps the engine's own core reading (here the current [core] label).
    assert.equal(blocked.findings[0]?.rule, 'reviewer-core-label');
    assert.equal(blocked.verdict, 'repair');
    // a core family (concurrency) is not passed by an r1 edge: the family rule names it, and it blocks.
    const raced = triageFindings({ findings: [race], prior: { must: [raceClaim], same: () => true }, r1: edgeR1 }, policy);
    assert.equal(raced.findings[0]?.cls, 'core');
    assert.match(raced.findings[0]?.rule ?? '', /^core#\d+\.\d+$/u);
    assert.notEqual(raced.verdict, 'delegate');
    return { ok: true };
  },
}];
