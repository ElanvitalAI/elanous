import { describe, expect, test } from 'bun:test';
import { buildRuntimeOverlayState, evaluateOverlayCondition, l1OverlayStateInput, parseOverlayCondition } from './graph-overlay-condition.js';
import { evaluateOverlayCondition as evaluateExtractedCondition } from './graph-condition-eval.js';
import { enableLandingFreeze, disableLandingFreeze, readLandingFreeze } from '../release-loop/landing-freeze.js';
import { resolveRunContract } from './graph-run-contract.js';
import { routeGate } from './graph-authority.js';
import { inspectActiveProvider } from '../provider-summary.js';
import { buildUserConfig } from '../user-config.js';
import { listMachineResources } from '../cli/control-cli.js';
import { ResourceLedger } from '../control-plane/ledger.js';
import { assessQuotaExhaustion } from './orchestrator.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfImplement } from './orchestrator.js';
import { seams } from './test-seams.js';
import { appendRunLedgerEntries, appendRunLedgerEntry, loadRunLedger, type RunLedgerEntry } from './run-ledger.js';
import { projectRunLedgerSteps } from './run-step-projection.js';
import { GRAPH_SPECS, GRAPH_TEMPLATES } from './graph-templates.js';
import type { GraphOverlaySpec } from './graph-overlay-yaml.js';
import { RUN_STOP_CLASSES } from './run-stop.js';

test('extracted evaluator preserves the public overlay outcomes', () => {
  for (const [condition, state] of [['attempts >= 2', { attempts: 3 }], ['attempts >= 2', {}], ['attempts >= 2;', { attempts: 3 }]] as const) { // 출처: #53437 same sample as the public evaluator below, not a limit
    expect(evaluateExtractedCondition(condition, state)).toEqual(evaluateOverlayCondition(condition, state));
  }
});

describe('RFC §5 4단계 — applies_when 을 «코드»가 판정한다', () => {
  test('수 비교 — 참·거짓이 갈린다', () => {
    expect(evaluateOverlayCondition('heal_attempts >= 2', { heal_attempts: 2 })).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('heal_attempts >= 2', { heal_attempts: 1 })).toEqual({ kind: 'does-not-apply' });
  });

  test('낱말 비교 — == 와 != 만 읽는다', () => {
    expect(evaluateOverlayCondition('goal_type == research', { goal_type: 'research' })).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('goal_type != research', { goal_type: 'implement' })).toEqual({ kind: 'applies' });
  });

  test('🔑 ⛔ 「그 키가 «없다»」는 「거짓」과 «다른 값»이다 — 계측 결손을 정상으로 접지 않는다', () => {
    expect(evaluateOverlayCondition('heal_attempts >= 2', {}))
      .toEqual({ kind: 'key-absent', key: 'heal_attempts' });
    // 값이 «수가 아니면» 비교 불가다 — 거짓으로 접으면 「비교했는데 안 맞았다」로 읽힌다.
    expect(evaluateOverlayCondition('heal_attempts >= 2', { heal_attempts: 'many' }))
      .toEqual({ kind: 'key-absent', key: 'heal_attempts' });
  });

  test('🔑 ⛔ «못 읽는» 조건은 조용히 참이 되지 않는다 — 얹지 않고 그 사실을 말한다', () => {
    expect(evaluateOverlayCondition('heal_attempts && rm -rf /', { heal_attempts: 9 }).kind).toBe('unparseable');
    // ⛔ 문자열에 대소 비교를 쓰면 «사전순»으로 몰래 답하지 않는다.
    expect(evaluateOverlayCondition('goal_type > research', { goal_type: 'x' }).kind).toBe('unparseable');
  });

  test('⛔ 표현식 엔진이 «아니다» — 문법은 「키 연산자 값」 하나뿐이다', () => {
    for (const bad of ['a >= 1 && b >= 2', '(a >= 1)', 'a.b >= 1', 'a >= 1;', '!a']) {
      expect({ source: bad, ok: parseOverlayCondition(bad).ok }).toEqual({ source: bad, ok: false });
    }
  });

  test('STOP-RECORD class and measured review repeats select only their own branches', () => {
    const state = { stop_class: 'review-repeat', review_repeat: 2, attempts: 3 };
    for (const cls of RUN_STOP_CLASSES) {
      expect(evaluateOverlayCondition(`stop_class == ${cls}`, { stop_class: cls })).toEqual({ kind: 'applies' });
      expect(evaluateOverlayCondition(`stop_class != ${cls}`, { stop_class: cls })).toEqual({ kind: 'does-not-apply' });
    }
    // gate-failed 는 RUN_STOP_CLASSES 순회로 자동 커버되고, pod-died 와 갈라져야 한다.
    expect(RUN_STOP_CLASSES).toContain('gate-failed');
    expect(evaluateOverlayCondition('stop_class == gate-failed', { stop_class: 'gate-failed' })).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('stop_class == gate-failed', { stop_class: 'pod-died' })).toEqual({ kind: 'does-not-apply' });
    expect(evaluateOverlayCondition('stop_class == review-repeat', state)).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('stop_class == main-sync', state)).toEqual({ kind: 'does-not-apply' });
    expect(evaluateOverlayCondition('review_repeat >= 2', state)).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('review_repeat > 2', state)).toEqual({ kind: 'does-not-apply' });
    expect(evaluateOverlayCondition('stop_class == review-repeat', { attempts: 0 })).toEqual({ kind: 'key-absent', key: 'stop_class' });
    expect(evaluateOverlayCondition('review_repeat >= 0', { attempts: 0 })).toEqual({ kind: 'key-absent', key: 'review_repeat' });
  });

  test('other stop branch vocabulary is measurable only when supplied; unknown is not false or zero', () => {
    const conditions = ['sibling_overlap == true', 'author_grade == full', 'main_sync_conflict == true'];
    const state = { sibling_overlap: true, author_grade: 'full', main_sync_conflict: true };
    for (const condition of conditions) {
      expect(evaluateOverlayCondition(condition, state)).toEqual({ kind: 'applies' });
      expect(evaluateOverlayCondition(condition, {})).toEqual({ kind: 'key-absent', key: condition.split(' ')[0] });
    }
    expect(evaluateOverlayCondition('main_sync_conflict == true', { main_sync_conflict: false })).toEqual({ kind: 'does-not-apply' });
    expect(evaluateOverlayCondition('goal_type == true', { goal_type: 'true' })).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('author_grade == lite', { author_grade: 'lite' })).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('author_grade == full', { author_grade: undefined })).toEqual({ kind: 'key-absent', key: 'author_grade' });
    expect(evaluateOverlayCondition('sibling_overlap == true', { sibling_overlap: null })).toEqual({ kind: 'key-absent', key: 'sibling_overlap' });
    expect(evaluateOverlayCondition('sibling_overlap == true', { sibling_overlap: 'true' })).toEqual({ kind: 'key-absent', key: 'sibling_overlap' });
    for (const [condition, value] of [['sibling_overlap == TRUE', 'TRUE'], ['main_sync_conflict == yes', 'yes'], ['sibling_overlap == 1', 1], ['main_sync_conflict != false', 'no']] as const) {
      const key = condition.split(' ')[0]!;
      expect(evaluateOverlayCondition(condition, { [key]: value })).toEqual({ kind: 'key-absent', key });
    }
    expect(evaluateOverlayCondition('main_sync_conflict == true', { main_sync_conflict: 'true' })).toEqual({ kind: 'key-absent', key: 'main_sync_conflict' });
  });

  test('buildRuntimeOverlayState carries attempts always and every other key only when known', () => {
    expect(buildRuntimeOverlayState({ attempts: 0 })).toEqual({ attempts: 0 });
    const full = buildRuntimeOverlayState({
      attempts: 2, goalId: 'g1', stopClass: 'review-repeat', reviewRepeat: 0,
      siblingOverlap: false, mainSyncConflict: true, authorGrade: 'full',
    });
    expect(full).toEqual({
      attempts: 2, goal_id: 'g1', stop_class: 'review-repeat', review_repeat: 0,
      sibling_overlap: false, main_sync_conflict: true, author_grade: 'full',
    });
    expect(Object.keys(buildRuntimeOverlayState({ attempts: 1, stopClass: 'main-sync' }))).toEqual(['attempts', 'stop_class']);
    expect(Object.keys(buildRuntimeOverlayState({ attempts: 1, reviewRepeat: 3 }))).toEqual(['attempts', 'review_repeat']);
  });

  test('buildRuntimeOverlayState leaves non-boolean sibling_overlap / main_sync_conflict and unusable author_grade key-absent', () => {
    const state = buildRuntimeOverlayState({
      attempts: 1, siblingOverlap: 'true', mainSyncConflict: 1, authorGrade: '', reviewRepeat: Number.NaN,
    });
    expect(state).toEqual({ attempts: 1 });
    for (const key of ['sibling_overlap', 'main_sync_conflict', 'author_grade', 'review_repeat']) expect(Object.hasOwn(state, key)).toBe(false);
    expect(evaluateOverlayCondition('sibling_overlap == true', state)).toEqual({ kind: 'key-absent', key: 'sibling_overlap' });
    expect(Object.hasOwn(buildRuntimeOverlayState({ attempts: 1, siblingOverlap: null, authorGrade: 7 }), 'sibling_overlap')).toBe(false);
    expect(evaluateOverlayCondition('sibling_overlap == true', buildRuntimeOverlayState({ attempts: 1, siblingOverlap: true }))).toEqual({ kind: 'applies' });
  });

  test('L1 producer readings become seven condition keys, with false and zero distinct from absent', () => {
    const state = buildRuntimeOverlayState({
      attempts: 0, substrate: 'pod', freeze: 'on', docsOnly: false,
      provider: 'openai-codex', quota: 'low', machines: 0, seats: 'steward-only',
    });
    expect(state).toEqual({
      attempts: 0, substrate: 'pod', freeze: 'on', docs_only: false,
      provider: 'openai-codex', quota: 'low', machines: 0, seats: 'steward-only',
    });
    for (const condition of [
      'substrate == pod', 'freeze == on', 'docs_only == false',
      'provider == openai-codex', 'quota == low', 'machines == 0', 'seats == steward-only',
    ]) expect(evaluateOverlayCondition(condition, state)).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('docs_only == true', state)).toEqual({ kind: 'does-not-apply' });
    expect(evaluateOverlayCondition('machines > 0', state)).toEqual({ kind: 'does-not-apply' });
  });

  test('producer observations override conflicting direct L1 inputs; missing producer keys stay absent', () => {
    const state = buildRuntimeOverlayState({
      attempts: 0, substrate: 'pod', freeze: 'on', docsOnly: true,
      provider: 'grok', quota: 'exhausted', machines: 5, seats: 'on',
      producers: {
        runContract: { substrate: 'local' }, landingFreeze: null,
        gateRoute: routeGate(GRAPH_TEMPLATES['research-loop']!, ['src/changed.ts']),
        activeProvider: { provider: 'openai-codex' },
        quotaAssessment: { exhausted: false, accountAvailability: { currentUsedPercent: 10, thresholdPercent: 95 } },
        machineResources: [], seatConfig: { mode: 'shadow' }, stewardConfig: { mode: 'live' },
      },
    });
    expect(state).toEqual({ attempts: 0, substrate: 'local', freeze: 'off', docs_only: false,
      provider: 'openai-codex', quota: 'ok', machines: 0, seats: 'steward-only' });
    expect(evaluateOverlayCondition('freeze == off', state)).toEqual({ kind: 'applies' });
    expect(evaluateOverlayCondition('freeze == on', state)).toEqual({ kind: 'does-not-apply' });
    const missing = buildRuntimeOverlayState({ attempts: 0, freeze: 'on', producers: {} });
    expect(missing).toEqual({ attempts: 0 });
    expect(evaluateOverlayCondition('freeze == on', missing)).toEqual({ kind: 'key-absent', key: 'freeze' });
  });

  test('L1 state comes from the run contract, expiry-aware freeze, gate route, provider, quota, Nexus machines and loop modes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'overlay-l1-readings-'));
    const at = new Date('2026-10-04T06:00:00Z');
    try {
      enableLandingFreeze({ until: '2026-10-04T07:00:00Z' }, root, at);
      const runContract = resolveRunContract({ launch: 'pod', env: {} });
      const gateRoute = routeGate(GRAPH_TEMPLATES['research-loop']!, ['docs/a.md']);
      const cfg = buildUserConfig(join(root, 'missing-config.json'));
      const activeProvider = inspectActiveProvider({ ...cfg, llm: { ...cfg.llm, provider: 'openai-codex' } });
      const quotaAssessment = assessQuotaExhaustion('openai-codex', { reason: 'no-candidate', candidateCount: 1, currentUsedPercent: 80, thresholdPercent: 95 });
      const ledger = new ResourceLedger(root);
      ledger.register({ id: 'machine:a', kind: 'machine', machine: 'a', name: 'a', owner: 'test', attrs: {}, observedAt: at.getTime(), ttlMs: 60_000 }, 'test');
      ledger.register({ id: 'machine:expired', kind: 'machine', machine: 'expired', name: 'expired', owner: 'test', attrs: {}, observedAt: at.getTime() - 60_000, ttlMs: 1 }, 'test');
      const machineResources = await listMachineResources({ primaryUrl: 'http://127.0.0.1:9000', queryToken: 'a'.repeat(64), root,
        fetch: async () => new Response(JSON.stringify({ resources: ledger.list({ kind: 'machine' }, at.getTime()) }), { status: 200 }) });
      const readings = {
        runContract, landingFreeze: readLandingFreeze(root, at), gateRoute, activeProvider,
        quotaAssessment, machineResources,
        seatConfig: { mode: 'shadow' as const }, stewardConfig: { mode: 'live' as const },
      };
      const state = buildRuntimeOverlayState({ attempts: 0, producers: readings });
      expect(state).toEqual({ attempts: 0, substrate: 'pod', freeze: 'on', docs_only: true,
        provider: 'openai-codex', quota: 'ok', machines: 1, seats: 'steward-only' });
      for (const condition of ['substrate == pod', 'freeze == on', 'docs_only == true',
        'provider == openai-codex', 'quota == ok', 'machines == 1', 'seats == steward-only']) {
        expect(evaluateOverlayCondition(condition, state)).toEqual({ kind: 'applies' });
      }
      expect(buildRuntimeOverlayState({ attempts: 0, producers: { ...readings,
        landingFreeze: readLandingFreeze(root, new Date('2026-10-04T07:00:00Z')),
        quotaAssessment: assessQuotaExhaustion('openai-codex', { reason: 'no-candidate', candidateCount: 1, currentUsedPercent: 96, thresholdPercent: 95 }),
        seatConfig: { mode: 'live-safe' },
      } })).toMatchObject({ freeze: 'off', quota: 'exhausted', seats: 'on' });
      expect(l1OverlayStateInput({ quotaAssessment: assessQuotaExhaustion('openai-codex', {
        reason: 'candidate-available', candidateCount: 1, currentUsedPercent: 96, thresholdPercent: 95,
      }) })).toEqual({ quota: 'low' });
      expect(l1OverlayStateInput({ quotaAssessment: assessQuotaExhaustion('grok', undefined) })).toEqual({});
      expect(buildRuntimeOverlayState({ attempts: 0, producers: {} })).toEqual({ attempts: 0 });
      expect(l1OverlayStateInput({ machineResources: [] })).toEqual({ machines: 0 });
      expect(l1OverlayStateInput({ gateRoute, seatConfig: { mode: 'shadow' }, stewardConfig: { mode: 'shadow' } }))
        .toEqual({ docsOnly: true });
      disableLandingFreeze(root);
      expect(l1OverlayStateInput({ landingFreeze: readLandingFreeze(root, at) })).toEqual({ freeze: 'off' });
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  test('L1 producer absence remains key-absent, but observed off, false and zero are values', () => {
    const unknown = buildRuntimeOverlayState({ attempts: 0, producers: {} });
    const observed = buildRuntimeOverlayState({ attempts: 0, producers: {
      landingFreeze: null,
      gateRoute: routeGate(GRAPH_TEMPLATES['research-loop']!, ['src/changed.ts']),
      machineResources: [],
    } });
    expect(observed).toEqual({ attempts: 0, freeze: 'off', docs_only: false, machines: 0 });
    for (const [key, condition] of [
      ['freeze', 'freeze == off'], ['docs_only', 'docs_only == false'], ['machines', 'machines == 0'],
    ]) {
      expect(evaluateOverlayCondition(condition, unknown)).toEqual({ kind: 'key-absent', key });
      expect(evaluateOverlayCondition(condition, observed)).toEqual({ kind: 'applies' });
    }
  });

  test('unknown or invalid L1 producer readings keep each condition key-absent', () => {
    const missing = buildRuntimeOverlayState({ attempts: 0 });
    const invalid = buildRuntimeOverlayState({
      attempts: 0, substrate: 'remote', freeze: 'expired', docsOnly: 'false',
      provider: ' ', quota: 'unknown', machines: -1, seats: 'unknown',
    });
    expect(invalid).toEqual(missing);
    for (const key of ['substrate', 'freeze', 'docs_only', 'provider', 'quota', 'machines', 'seats']) {
      const condition = `${key} == 0`;
      expect(evaluateOverlayCondition(condition, missing)).toEqual({ kind: 'key-absent', key });
      expect(evaluateOverlayCondition(condition, invalid)).toEqual({ kind: 'key-absent', key });
    }
  });

  test('조건이 «없는» 오버레이는 항상 후보다', () => {
    expect(evaluateOverlayCondition(undefined, {})).toEqual({ kind: 'applies' });
  });
});

test('runtime branch is applied by runSelfImplement, while unknown STOP-RECORD and review count stay absent', async () => {
  const root = mkdtempSync(join(tmpdir(), 'overlay-stop-vocab-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const entries: RunLedgerEntry[] = [];
    const spec = GRAPH_SPECS['self-implement']!;
    const index = spec.nodes.findIndex(node => node.nodeId === 'implement');
    const gateIndex = spec.nodes.findIndex(node => node.nodeId === 'gate');
    const overlays: GraphOverlaySpec[] = [
      { overlayId: 'stop-unclassified', target: 'self-implement', stage: 'runtime', appliesWhen: 'stop_class == unclassified', patch: [{ op: 'replace', path: `/nodes/${index}/maxVisits`, value: 11 }] },
      { overlayId: 'review-repeat', target: 'self-implement', stage: 'runtime', appliesWhen: 'review_repeat >= 2', patch: [{ op: 'replace', path: `/nodes/${gateIndex}/maxVisits`, value: 12 }] },
      { overlayId: 'review-too-many', target: 'self-implement', stage: 'runtime', appliesWhen: 'review_repeat >= 3', patch: [{ op: 'replace', path: `/nodes/${index}/maxVisits`, value: 14 }] },
      { overlayId: 'attempt', target: 'self-implement', stage: 'runtime', appliesWhen: 'attempts >= 0', patch: [{ op: 'replace', path: `/nodes/${index}/maxVisits`, value: 13 }] },
    ];
    const result = await runSelfImplement({
      feature: 'runtime overlay branch fixture', goalId: 'aabbccddaabbccdd', memory: false, completion: 'worktree-only', graphOverlays: overlays,
      seams: seams({ writeRunLedger: entry => { entries.push(entry); appendRunLedgerEntry(entry); } }),
    });
    expect(result.ok).toBe(true);
    const runtime = entries.find(entry => entry.event === 'graph-overlay-decision' && entry.data.stage === 'runtime');
    expect(runtime).toBeDefined();
    expect(runtime!.data.applied).toContain('attempt');
    expect(runtime!.data.selections).toEqual(expect.arrayContaining([
      expect.objectContaining({ overlayId: 'stop-unclassified', verdict: 'key-absent' }),
      expect.objectContaining({ overlayId: 'review-repeat', verdict: 'key-absent' }),
    ]));
    expect(runtime!.data.state).toEqual({ attempts: 0, goal_id: 'aabbccddaabbccdd' });

    const unknownRunId = 'run-22222222-2222-4222-8222-222222222222';
    appendRunLedgerEntry({ runId: unknownRunId, event: 'stop', data: {
      class: 'not-a-stop-class', cause: 'unclassified source', evidenceRef: 'fixture', nextMove: 'inspect',
    } });
    const unknownEntries: RunLedgerEntry[] = [];
    await runSelfImplement({
      runId: unknownRunId, feature: 'unknown STOP-RECORD branch fixture', memory: false, completion: 'worktree-only', graphOverlays: overlays,
      seams: seams({ writeRunLedger: entry => { unknownEntries.push(entry); appendRunLedgerEntry(entry); } }),
    });
    const unknown = unknownEntries.find(entry => entry.event === 'graph-overlay-decision' && entry.data.stage === 'runtime');
    expect(unknown!.data.selections).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'stop-unclassified', verdict: 'key-absent' })]));
    expect(unknown!.data.state).toEqual({ attempts: 0 });
    expect(unknown!.data.stateExtraKeys).toBeUndefined();

    const knownRunId = 'run-11111111-1111-4111-8111-111111111111';
    const stopped = await runSelfImplement({
      runId: knownRunId, feature: 'run-generated stop', memory: false, completion: 'worktree-only', graphOverlays: overlays,
      seams: seams({ implement: async () => ({ ok: false, summary: 'child stopped' }),
        writeRunLedger: appendRunLedgerEntry }),
    });
    expect(stopped.stage).toBe('aborted');
    expect((loadRunLedger(knownRunId) ?? []).some(entry => entry.event === 'stop' && entry.data.class === 'unclassified')).toBe(true);
    const knownEntries: RunLedgerEntry[] = [];
    const knownResult = await runSelfImplement({
      runId: knownRunId, feature: 'known STOP-RECORD branch fixture', memory: false, completion: 'worktree-only', graphOverlays: overlays,
      seams: seams({ writeRunLedger: entry => { knownEntries.push(entry); appendRunLedgerEntry(entry); } }),
    });
    expect(knownResult.ok).toBe(true);
    const known = knownEntries.find(entry => entry.event === 'graph-overlay-decision' && entry.data.stage === 'runtime');
    expect(known!.data.applied).toContain('stop-unclassified');
    expect(known!.data.appliedPatches).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'stop-unclassified', field: 'maxVisits', after: 11 })]));
    expect((loadRunLedger(knownRunId) ?? []).filter(entry => entry.event === 'graph-overlay-decision' && entry.data.stage === 'runtime' && Array.isArray(entry.data.applied) && entry.data.applied.includes('stop-unclassified')).length).toBeGreaterThanOrEqual(1);
    expect(known!.data.state).toEqual({ attempts: 0 });
    expect(known!.data.stateExtraKeys).toContain('stop_class');
    expect(known!.data.selections).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'review-repeat', verdict: 'key-absent' })]));

    const repeatEntries: RunLedgerEntry[] = [];
    let reviewCalls = 0;
    await runSelfImplement({
      feature: 'review repeat branch fixture', memory: false, completion: 'worktree-only', graphOverlays: overlays,
      maxReworkRounds: 3,
      seams: seams({ gateResults: [true, true, true, true], reviewDiff: async () => ({ verdict: 'fail', mustFix: [`fix review ${++reviewCalls}`], shouldFix: [], summary: 'must fix', reviewed: true, diffTruncated: false }),
        writeRunLedger: entry => { repeatEntries.push(entry); appendRunLedgerEntry(entry); } }),
    });
    const reviewDecisions = repeatEntries.filter(entry => entry.event === 'graph-overlay-decision' && entry.data.stage === 'runtime');
    expect(reviewDecisions.map(entry => [entry.data.round, Array.isArray(entry.data.stateExtraKeys) && entry.data.stateExtraKeys.includes('review_repeat')])).toEqual([
      [0, false], [1, true], [2, true], [3, true],
    ]);
    expect(reviewDecisions[1]!.data.selections).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'review-repeat', verdict: 'does-not-apply' })]));
    expect(reviewDecisions[2]!.data.selections).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'review-repeat', verdict: 'does-not-apply' })]));
    expect(reviewDecisions[1]!.data.selections).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'review-too-many', verdict: 'does-not-apply' })]));
    const repeated = reviewDecisions.find(entry => entry.data.round === 3);
    expect(repeated).toBeDefined();
    expect(repeated!.data.applied).toContain('review-repeat');
    expect(repeated!.data.appliedPatches).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'review-repeat', field: 'maxVisits', after: 12 })]));
    expect((loadRunLedger(repeated!.runId) ?? []).filter(entry => entry.event === 'graph-overlay-decision' && entry.data.stage === 'runtime' && Array.isArray(entry.data.applied) && entry.data.applied.includes('review-repeat')).length).toBeGreaterThanOrEqual(1);
    expect(repeated!.data.stateExtraKeys).toContain('review_repeat');
    expect(repeated!.data.state).toEqual({ attempts: 3 });
    expect(repeated!.data.selections).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'review-too-many', verdict: 'does-not-apply' })]));
    expect(reviewCalls).toBe(4);
    const reviewedIds = repeatEntries.filter(entry => entry.event === 'reviewed').map(entry => entry.data.findingIds as string[]);
    expect(reviewedIds.length).toBe(4);
    expect(reviewedIds.every((ids, index) => index === 0 || ids.every(id => !reviewedIds[index - 1]!.includes(id)))).toBe(true);
    expect(repeated!.data.selections).toEqual(expect.arrayContaining([expect.objectContaining({ overlayId: 'review-repeat', verdict: 'applies' })]));
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);

test('DEMO-GRAPH-EVENT-STREAM: runSelfImplement records accepted runtime structural changes through the production ledger seam', async () => {
  const entries: RunLedgerEntry[] = [];
  const overlay: GraphOverlaySpec = {
    overlayId: 'runtime-structural-fixture', target: 'self-implement', stage: 'runtime', appliesWhen: 'attempts >= 0',
    patch: [
      { op: 'add', path: '/nodes/-', value: {
        nodeId: 'source-audit', kind: 'judge', recipe: 'observe-only', maxVisits: 1,
        contract: { inputs: ['worktree'], tools: 'read-only', outputs: ['findings'] },
      } },
      { op: 'add', path: '/edges/-', value: { from: 'review', on: 'outcome', map: { source_missing: 'source-audit' } } },
      { op: 'add', path: '/edges/-', value: { from: 'source-audit', to: 'merge' } },
    ],
  };
  const result = await runSelfImplement({
    feature: 'runtime structural overlay fixture', memory: false, completion: 'worktree-only', graphOverlays: [overlay],
    seams: seams({ writeRunLedger: (entry) => { entries.push(entry); } }),
  });

  expect(result.ok).toBe(true);
  expect(entries.filter((entry) => entry.event === 'node-added').map((entry) => entry.data)).toEqual([
    expect.objectContaining({ node: 'source-audit', kind: 'judge', decider: 'runtime-overlay' }),
  ]);
  expect(entries.filter((entry) => entry.event === 'edge-rerouted').map((entry) => entry.data)).toEqual(expect.arrayContaining([
    expect.objectContaining({ from: 'source-audit', to: 'merge', was: '$absent', decider: 'runtime-overlay' }),
  ]));
}, 30_000);

test('runSelfImplement sends one accepted runtime structural batch through the batch ledger seam', async () => {
  const root = mkdtempSync(join(tmpdir(), 'overlay-structural-batch-'));
  const previous = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  const runId = 'run-33333333-3333-4333-8333-333333333333';
  try {
    const base = GRAPH_SPECS['self-implement']!;
    const gateFailEdge = base.edges.findIndex(edge => edge.from === 'gate' && edge.map?.fail === 'rework');
    expect(gateFailEdge).toBeGreaterThanOrEqual(0);
    const overlay: GraphOverlaySpec = {
      overlayId: 'runtime-structural-batch-fixture', target: 'self-implement', stage: 'runtime', appliesWhen: 'attempts >= 0',
      patch: [
        { op: 'add', path: '/nodes/-', value: { nodeId: 'runtime-probe', kind: 'judge', recipe: 'observe-only', maxVisits: 1,
          contract: { inputs: ['worktree'], tools: 'read-only', outputs: ['findings'] } } },
        { op: 'replace', path: `/edges/${gateFailEdge}/map/fail`, value: 'runtime-probe' },
        { op: 'add', path: '/edges/-', value: { from: 'runtime-probe', to: 'rework' } },
      ],
    };
    const batches: RunLedgerEntry[][] = [];
    const result = await runSelfImplement({
      runId, goalId: '3344556677889900', feature: 'runtime structural batch fixture',
      memory: false, completion: 'worktree-only', graphOverlays: [overlay],
      seams: seams({ writeRunLedgerBatch: entries => { batches.push([...entries]); appendRunLedgerEntries(entries); } }),
    });
    expect(result.ok).toBe(true);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.map(entry => entry.event)).toEqual(['node-added', 'edge-rerouted', 'edge-rerouted']);
    const persisted = loadRunLedger(runId) ?? [];
    expect(persisted.filter(entry => ['node-added', 'edge-rerouted'].includes(entry.event)).map(entry => entry.seq))
      .toEqual([expect.any(Number), expect.any(Number), expect.any(Number)]);
    expect(projectRunLedgerSteps(runId, persisted).steps.map(step => step.type))
      .toEqual(['node-added', 'edge-rerouted', 'edge-rerouted']);
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
