// PROMISE-KEPT-CORE-FINDINGS-LAND-GRAPH-2 — the review triage keeps the CEO rule and its borders.
// Rule (graphs/policies/review-finding-triage.yaml line 65): «OP 12-14 20:5x ⊕ 대표 19:0x «r1 FAIL 때 한 번만 평가 · 뒤 라운드는 r1 코어가
// 닫혔는지만 · r1 에서 리젝한 엣지는 다시 막지 않음»». DIRECTOR 12-30: the rule outranks the cell's earlier wording, and these borders hold:
// (가) only the very claim r1 rejected as an edge passes · (나) a [core] label on a new claim blocks · (다) what r1 kept core blocks until
// closed · (라) a secret / auth / money / deletion finding never passes this way (a security class keeps its post-landing path, a core
// family stays core, a claim that names a security-4 file is not passed) · and a PR with security-4 files still passes its ordinary edge.
import { strict as assert } from 'node:assert';
import { simWorldScenarios as original } from './core-findings-land-graph-2.js';
import { runTriageTick } from '../supervisors/review-fail-auto-classify.js';
import { loadReviewTriagePolicy, triageFindings } from '../../../land-graph/review-finding-triage.js';
import { security4Hits } from '../../../judge-butler/done-when.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CORE-FINDINGS-LAND-GRAPH-2',
  title: 'An r1-rejected edge is not blocked again, inside the borders of the rule',
  async run(ctx) {
    const result = await original[0]!.run(ctx);
    assert.equal(result.ok, true, 'original scene remains green');
    // (가) in the real triage tick: the claim r1 rejected as an edge comes back with a [core] label → delegated, the gate admits it.
    const claim = '실패 원인이 로그에서 사라진다.';
    const labelled = `앞 지적(직전 head must #1): [core scene=land/example] ${claim}`;
    const tick = await runTriageTick([{ pr: 98002, expect: 'delegate', findings: [labelled] }], {
      root: ctx.universeRoot, priorMust: { 98002: [claim] }, r1Overlap: 0.2,
      r1Eval: { 98002: { core: [], edges: [{ text: claim, cls: 'edge', disposition: 'reject' }] } },
    });
    const finding = tick.triaged.get(98002)?.[0];
    ctx.recorder.event('rule.rejected-edge', { verdict: tick.verdict.get(98002), finding, waived: tick.waived });
    assert.equal(tick.verdict.get(98002), 'delegate', '(가) the rejected edge is not blocked again');
    assert.equal(finding?.rule, 'carry-r1-edge', '(가) by the r1 edge');
    assert.equal(tick.admissionAfter.get(98002)?.admit, true, '(가) the gate admits it');

    const policy = loadReviewTriagePolicy();
    const carry = (text: string, r1: { core: string[]; edges: string[] }) => triageFindings({
      findings: [`앞 지적(직전 head must #1): [core] ${text}`], prior: { must: [text], same: (a, b) => b.includes(a) || a.includes(b) },
      r1: { isCore: t => r1.core.some(c => t.includes(c)), edgeCls: t => r1.edges.some(e => t.includes(e)) ? 'edge' : null },
    }, policy);
    // (나) a [core] label on a claim nobody judged before is core.
    const fresh = triageFindings({ findings: ['[core] 두 틱이 동시에 원장을 쓰면 한 줄이 사라진다.'], prior: { must: [], same: () => false }, r1: { isCore: () => false, edgeCls: () => null } }, policy);
    assert.equal(fresh.findings[0]?.cls, 'core', '(나) a new claim with a [core] label blocks');
    // (다) a claim r1 kept core blocks until it is closed.
    const kept = carry('알림 문구의 표기가 화면마다 다르다.', { core: ['알림 문구의 표기가 화면마다 다르다.'], edges: [] });
    assert.equal(kept.findings[0]?.cls, 'core', '(다) an r1 core stays core');
    assert.equal(kept.findings[0]?.rule, 'carry-r1-core', '(다) by r1');
    assert.notEqual(kept.verdict, 'delegate', '(다) it is not delegated');
    // (라) secret · auth · money · deletion: never passed by the r1 edge.
    const functional = carry('비밀 생성이 실패한다 — 금고에 새 키를 쓰지 못한다.', { core: [], edges: ['비밀 생성이 실패한다'] });
    assert.equal(functional.findings[0]?.cls, 'core', '(라) a security failure of the function stays core');
    const leak = carry('비밀이 로그에 평문으로 남는다.', { core: [], edges: ['비밀이 로그에 평문으로 남는다'] });
    assert.ok(leak.findings[0]?.cls.startsWith('security'), `(라) a secret leak keeps its security class, got ${leak.findings[0]?.cls}`);
    const bypass = carry('인증 우회가 가능하다.', { core: [], edges: ['인증 우회가 가능하다'] });
    assert.ok(bypass.findings[0]?.cls.startsWith('security'), `(라) an auth bypass keeps its security class, got ${bypass.findings[0]?.cls}`);
    const loss = carry('설정 파일이 삭제된다.', { core: [], edges: ['설정 파일이 삭제된다'] });
    assert.equal(loss.findings[0]?.cls, 'core', '(라) a deletion (data-loss family) stays core');
    // REVIEW-TRIAGE-MONEY-FAMILY: money and deletion claims with no file name and no family word are not passed either.
    const money = carry('결제 금액이 두 번 청구된다.', { core: [], edges: ['결제 금액이 두 번 청구된다'] });
    assert.notEqual(money.verdict, 'delegate', `(라) a money claim is not passed by the r1 edge, got ${JSON.stringify(money.findings[0])}`);
    assert.notEqual(money.findings[0]?.rule, 'carry-r1-edge', '(라) money keeps the engine reading');
    const erase = carry('사용자 파일을 확인 없이 삭제한다.', { core: [], edges: ['사용자 파일을 확인 없이 삭제한다'] });
    assert.notEqual(erase.verdict, 'delegate', `(라) a deletion without confirmation is not passed by the r1 edge, got ${JSON.stringify(erase.findings[0])}`);
    // ... and the words do not catch a temporary path or a design token: both still take the r1 edge.
    const tmpPath = carry('[goal-proof.ts](file:///private/var/folders/x/T/review-pin/wt/src/goal-proof.ts) 의 확인 순서가 바뀐다.', { core: [], edges: ['의 확인 순서가 바뀐다'] });
    assert.equal(tmpPath.findings[0]?.rule, 'carry-r1-edge', `(라) a file:///private/var path is no secret, got ${JSON.stringify(tmpPath.findings[0])}`);
    const designToken = carry('`DesignStudio.tsx`의 `asNew`는 복사할 때 `tokenRefs` 등 레이어 메타데이터를 버린다.', { core: [], edges: ['레이어 메타데이터를 버린다'] });
    assert.equal(designToken.findings[0]?.rule, 'carry-r1-edge', `(라) a design token is no secret, got ${JSON.stringify(designToken.findings[0])}`);
    const secretFile = 'src/cli/secret-cli.ts';
    assert.ok(security4Hits([secretFile]).length > 0, 'fixture: the file is on the security-4 table');
    const named = carry(`${secretFile} 의 출력 순서가 바뀐다.`, { core: [], edges: [`${secretFile} 의 출력 순서가 바뀐다`] });
    assert.notEqual(named.findings[0]?.rule, 'carry-r1-edge', '(라) a claim that names a security-4 file is not passed by the r1 edge');
    // A PR with security-4 files still passes its ordinary rejected edge (the claim names no such file).
    const ordinary = carry('알림 순서가 바뀔 수 있다.', { core: [], edges: ['알림 순서가 바뀔 수 있다'] });
    assert.equal(ordinary.verdict, 'delegate', 'an ordinary rejected edge still passes');
    // The triage sees no PR file list; «a PR with security-4 files» is one review that also names such a file. In that review the
    // finding that names the file is held and the ordinary rejected edge beside it still takes the r1 edge (review of #64145).
    const both = triageFindings({
      findings: [`앞 지적(직전 head must #1): [core] ${secretFile} 의 출력 순서가 바뀐다.`, '앞 지적(직전 head must #2): [core] 알림 순서가 바뀔 수 있다.'],
      prior: { must: [`${secretFile} 의 출력 순서가 바뀐다.`, '알림 순서가 바뀔 수 있다.'], same: (a, b) => b.includes(a) || a.includes(b) },
      r1: { isCore: () => false, edgeCls: () => 'edge' },
    }, policy);
    assert.notEqual(both.findings[0]?.rule, 'carry-r1-edge', 'the finding that names the security-4 file is not passed');
    assert.equal(both.findings[1]?.rule, 'carry-r1-edge', `the ordinary edge in the same review still passes, got ${JSON.stringify(both.findings[1])}`);
    ctx.recorder.event('rule.borders', { fresh: fresh.verdict, kept: kept.verdict, functional: functional.findings[0], leak: leak.findings[0], bypass: bypass.findings[0], loss: loss.findings[0], named: named.findings[0], ordinary: ordinary.verdict });
    const unlabelled = await runTriageTick([{ pr: 98003, expect: 'delegate', findings: [claim] }], {
      root: ctx.universeRoot,
      priorMust: { 98003: [claim] },
      r1Overlap: 0.2,
      r1Eval: { 98003: { core: [], edges: [{ text: claim, cls: 'edge', disposition: 'reject' }] } },
    });
    const edge = unlabelled.triaged.get(98003)?.[0];
    ctx.recorder.event('c2.unlabelled-carried', { verdict: unlabelled.verdict.get(98003), finding: edge });
    assert.equal(unlabelled.verdict.get(98003), 'delegate', 'C2 control: unlabelled r1 edge delegates');
    assert.equal(edge?.rule, 'carry-r1-edge', 'C2 control: r1 edge guard remains');
    return { ok: true };
  },
}];
