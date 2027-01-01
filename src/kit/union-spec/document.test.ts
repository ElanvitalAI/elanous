import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { chooseUnionPlan, patternPlan, runUnionDocument } from './document.js';
import { parseUnionSpec } from './schema.js';
import { buildWorkTogetherChildTools, dispatchWorkTogether, workTogetherSpec } from '../../skills/tools/work-together.js';
import { policyLines } from '../../../scripts/ratchets/policy-constants.js';

test('work-together does not reintroduce the policy-shaped depth constant', () => {
  const source = readFileSync(new URL('../../skills/tools/work-together.ts', import.meta.url), 'utf8');
  expect(policyLines(source)).toEqual([]);
  expect(policyLines('const maxDepth = 1;')).toEqual(['1: const maxDepth = 1;']);
});

test('the document door returns the same plan and record for one Union', async () => {
  const text = `apiVersion: elanous/v1\nkind: Union\nmetadata: { name: shared-door }\nspec:\n  goal: deliver\n  bodies: { maker: { needs: { verbs: [make] } } }\n  topology: { pattern: sequential, stages: [{ name: make, body: maker }] }\n  budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }\n  failure: { retry: 0, ladderUp: 0 }`;
  const parsed = parseUnionSpec(text); expect(Array.isArray(parsed)).toBe(false);
  let launches = 0;
  const ports = { now: () => 0, record() {}, async launch() { launches++; return { ok: true, output: 'done' }; } };
  const result = await runUnionDocument(text, ports);
  expect(result.plan).toEqual(patternPlan(parsed as any));
  expect(result.record.endReason).toBe('done');
  expect(launches).toBe(1);
});

test('the document door preserves a debate decision or an unresolved closing', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'debate-door' }, spec: {
    goal: 'Choose an explanation', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
    topology: { pattern: 'group-chat', members: [{ name: 'a', body: 'maker' }, { name: 'b', body: 'checker' }], chair: 'a', maxTurns: 2, decide: 'evidence' }, // 출처: 내부 문서 `UNION-SPEC` — both members speak before the closing turn
    failure: { retry: 0 },
  } });
  const run = (decide: boolean) => runUnionDocument(document, { now: () => 0, record() {}, async launch({ task }) {
    if (task.taskId === 'one-answer-synthesis') return { ok: false, output: '' };
    const turn = Number(task.taskId.split('-').at(-1));
    const decision = decide && turn === 3 ? { choice: 'A', evidence: 'A evidence', openDoubt: 'B may be right' } : undefined;
    return { ok: true, output: JSON.stringify({ answer: `position ${turn}`, newFacts: turn < 3 ? [`fact ${turn}`] : [], ...(decision ? { decision } : {}) }) };
  } });
  const decided = await run(true);
  expect(decided.record.endReason).toBe('done');
  expect(decided.record.debate?.decision).toEqual({ choice: 'A', evidence: 'A evidence', openDoubt: 'B may be right' });
  expect(decided.final?.answer).toBe('A');
  expect(decided.final?.open).toContain("The losing side's doubt: B may be right");
  const undecided = await run(false);
  expect(undecided.record.endReason).toBe('failed');
  expect(undecided.record.debate?.lastPositions).toEqual([{ member: 'a', position: 'position 3' }, { member: 'b', position: 'position 2' }]);
  expect(undecided.final?.open).toContain('The run is not finished: max-turns');
});

test('document forwards admission lifecycle to the board launcher', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'admission' }, spec: {
    goal: 'Explain', bodies: { maker: { needs: { verbs: ['make'] } } },
    topology: { pattern: 'blackboard', tasks: ['part'], workers: [{ name: 'Ada', body: 'maker' }], claimFor: '1s' },
    budgets: { wall: '2s', gbHours: 1, members: 1, pace: { maxShare: 1 } }, failure: { retry: 0, ladderUp: 0 }, // 출처: 내부 문서 `UNION-SPEC` — union spec fixture
  } });
  let now = 1000;
  const result = await runUnionDocument(document, { now: () => now, record() {}, async launch(_request, _signal, lifecycle) {
    lifecycle?.waiting(); now += 250; lifecycle?.started(); now += 100;
    return { ok: true, output: '{"answer":"done"}' };
  } });
  expect(result.record.board?.timings).toEqual({ part: { waitedSeconds: 0.25, workedSeconds: 0.1 } });
});

test('blackboard forwards the named member and live progress together', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'combined-progress' }, spec: {
    goal: 'Explain', bodies: { maker: { needs: { verbs: ['make'] } } },
    topology: { pattern: 'blackboard', tasks: ['first'], workers: [{ name: 'Ada', body: 'maker' }], claimFor: '1s' }, failure: { retry: 0 },
  } });
  const calls: unknown[] = [];
  const said: any[] = [];
  const result = await runUnionDocument(document, { now: () => 0, record() {}, said: event => { said.push(event); }, async launch(_request, _signal, progress, member, part) {
    calls.push([member, part]);
    progress?.waiting(2); progress?.started(); progress?.text?.('{"answer":"hello"}');
    return { ok: true, output: '{"answer":"hello","shared":[]}' };
  } });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(result.record.endReason).toBe('done');
  expect(calls).toEqual([['Ada', 'first']]);
  expect(said.map(event => event.state)).toEqual(['waiting', 'started', 'said', 'ended']);
  expect(said[0].seconds).toBe(2);
  expect(said[2].text).toBe('hello');
});

test('a verifier result keeps its text and names an unmeasured check', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'one-answer' }, spec: {
    goal: 'Explain', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
    topology: { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 }, failure: { retry: 0 }, // 출처: 내부 문서 `UNION-SPEC` — verifier fixture with two rounds
  } });
  const result = await runUnionDocument(document, { now: () => 0, record() {}, async launch() { return { ok: true, output: 'The original answer.' }; } });
  expect(result.record.endReason).toBe('failed');
  expect((result as any).final).toEqual({ answer: 'The original answer.', open: ['tests: measurement unavailable', 'The run is not finished: not checked'], from: ['maker'] });
});

test('work-together returns the member answer through the chat door', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'chat-answer' }, spec: {
    goal: 'Explain', bodies: { maker: { needs: { verbs: ['make'] } } },
    topology: { pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }] }, failure: { retry: 0 },
  } });
  const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0 } as any,
    { async launch() { return { ok: true, output: 'The original answer.' }; } });
  expect(result.ok).toBe(true);
  expect((result as any).final).toEqual({ answer: 'The original answer.', open: [], from: ['maker'] });
});

test('work-together forwards live member admission and speech through the chat door', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'live-chat-door' }, spec: {
    goal: 'Explain', bodies: { maker: { needs: { verbs: ['make'] } } },
    topology: { pattern: 'sequential', stages: [{ name: 'make', body: 'maker' }] }, failure: { retry: 0 },
  } });
  const events: any[] = [];
  const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0, sessionId: 'live-test', emitFeedback: (event: unknown) => events.push(event) } as any,
    { async launch(_request, _signal, progress) { progress?.waiting(2); progress?.started(); progress?.text?.('{"answer":"live words"}'); return { ok: true, output: '{"answer":"live words"}' }; } });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(result.ok).toBe(true);
  expect(events.map(event => event.payload.status)).toEqual(['queued', 'running', 'running', 'done']);
  expect(events[0].payload.lastEvent).toContain('waiting 2s');
  expect(events[2].payload.lastEvent).toContain('live words');
});

test('work-together returns a debate card using the actual member and final results', async () => {
  const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'phone-debate' }, spec: {
    goal: 'Explain', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
    topology: { pattern: 'group-chat', members: [{ name: 'Mina', body: 'maker' }, { name: 'Joon', body: 'checker' }], chair: 'Mina', maxTurns: 6, decide: 'evidence' }, failure: { retry: 0 }, // 출처: #64096 — fixture allows two members and a chair to finish
  } });
  let turn = 0;
  const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0 } as any, {
    async launch() {
      turn++;
      return { ok: true, output: JSON.stringify(turn === 3 ? { answer: 'Final position', newFacts: [], decision: { choice: 'Final answer', evidence: 'Evidence', openDoubt: 'Open doubt' } } : { answer: turn === 1 ? 'Mina position' : 'Joon position', newFacts: ['Evidence ' + turn] }) };
    },
  });
  expect(result.ok).toBe(true);
  const card = (result as any).together;
  expect(card.answer).toBe('Final answer');
  expect(card.open).toContain('Open doubt');
  expect(card.members.map((m: any) => [m.name, m.status])).toEqual([['Mina', 'done'], ['Joon', 'done']]);
  expect(card.members[0].words).toContain('Mina position');
  expect(card.members[1].words).toContain('Joon position');
});

test('work-together reports a cancelled union as unsuccessful', async () => {
  const document = `apiVersion: elanous/v1\nkind: Union\nmetadata: { name: cancelled-door }\nspec:\n  goal: deliver\n  bodies: { maker: { needs: { verbs: [make] } } }\n  topology: { pattern: sequential, stages: [{ name: make, body: maker }] }\n  budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }\n  failure: { retry: 0, ladderUp: 0 }`;
  const controller = new AbortController();
  controller.abort();
  const result = await dispatchWorkTogether({ document, why: 'person-chose' }, { surface: 'chat', agentDepth: 0, signal: controller.signal } as any);
  expect(result.ok).toBe(false);
  expect((result as any).record.endReason).toBe('cancelled');
});

test('choose is an explicit plan and does not launch', () => {
  expect(chooseUnionPlan('debate competing explanations').pattern).toBe('group-chat');
  expect(chooseUnionPlan('verify the generated patch').pattern).toBe('generator-verifier');
});

test('a question that one reading answers is done alone', () => {
  for (const job of ['Summarize the latest notes', 'Check why the lamp is off, then tell me', 'compare 12 files']) expect(chooseUnionPlan(job).pattern).toBe('alone');
  expect(chooseUnionPlan('compare 47 source files').pattern).toBe('alone');
  expect(chooseUnionPlan('compare 300 source files').pattern).toBe('in-turn');
  expect(['compare 300 source files fast', 'compare 300 source files'].map(j => chooseUnionPlan(j, () => 3).pattern)).toEqual(['orchestrator-workers', 'in-turn']);
  expect(chooseUnionPlan('compare 300 source files fast', () => 2).pattern).toBe('in-turn');
  // People say it in Korean. Nothing translates the job before it comes here.
  for (const job of ['파일 300개를 빨리 비교해 줘', '급해, 300개 파일을 정리해', '모든 파일을 한꺼번에 읽어 줘', '전체 파일을 동시에 봐 줘', '파일 300개 나눠서 해']) expect([job, chooseUnionPlan(job, () => 3).pattern, chooseUnionPlan(job, () => 2).pattern]).toEqual([job, 'orchestrator-workers', 'in-turn']);
  expect(['파일 300개를 비교해 줘', '파일 300개를 나눠서 차례로 해 줘', '파일 12개를 빨리 비교해 줘', '이 메모를 요약해 줘'].map(j => chooseUnionPlan(j, () => 9).pattern)).toEqual(['in-turn', 'in-turn', 'alone', 'alone']);
});

test('chooseUnionPlan matches whole words and plain inflections, not substrings', () => {
  const none = {
    fixedOrder: false,
    clearPassTest: false,
    independentParts: false,
    needsExpert: false,
    competingExplanations: false,
    sharedBoard: false,
  };

  expect(chooseUnionPlan('Summarize the latest notes').facts).toEqual(none);
  expect(chooseUnionPlan('the department plan').facts).toEqual(none);
  expect(chooseUnionPlan('reach the keyboard and bypass hereafter').facts).toEqual(none);
  expect(chooseUnionPlan('departs and imparts').facts).toEqual(none);

  expect(chooseUnionPlan('run pipelines in sequence').pattern).toBe('sequential');
  expect(chooseUnionPlan('sequencing after review').facts.fixedOrder).toBe(true);
  expect(chooseUnionPlan('verifying and testing checks').pattern).toBe('generator-verifier');
  expect(chooseUnionPlan('tests passed and green').facts.clearPassTest).toBe(true);
  expect(chooseUnionPlan('split into independent parts').pattern).toBe('orchestrator-workers');
  expect(chooseUnionPlan('fan-out each parallel item').facts.independentParts).toBe(true);
  expect(chooseUnionPlan('handoff to specialists taking over').pattern).toBe('handoff');
  expect(chooseUnionPlan('debating discussed alternatives and opinions').pattern).toBe('group-chat');
  expect(chooseUnionPlan('coordinating shared tasks on the blackboard').pattern).toBe('blackboard');
});

test('shared desktop registries do not import the work-together dependency graph', () => {
  const scan = (source: string) => new Bun.Transpiler({ loader: 'ts' }).scanImports(source).map(entry => entry.path);
  const runner = readFileSync(new URL('../../skills/runner.ts', import.meta.url), 'utf8');
  const registry = readFileSync(new URL('../../tool-runtime/index.ts', import.meta.url), 'utf8');
  expect(scan(runner)).not.toContain('./tools/work-together.js');
  expect(scan(registry)).not.toContain('../skills/tools/work-together.js');
  expect(scan(`${runner}\nimport './tools/work-together.js';`)).toContain('./tools/work-together.js');
  expect(scan(`${registry}\nimport '../skills/tools/work-together.js';`)).toContain('../skills/tools/work-together.js');
});

test('work-together refuses a nested launch before it can execute a child', async () => {
  const result = await dispatchWorkTogether({ document: 'not launched' }, { agentDepth: 1 } as any);
  expect(result.ok).toBe(false);
  expect((result as { error?: string }).error).toBe('work_together refused before launch: depth 1 reaches nesting.max_depth 1');
});

test('work-together rejects a fractional nesting depth before parsing or launching', async () => {
  const result = await dispatchWorkTogether({ document: 'not launched' }, { agentDepth: 0.5 } as any);
  expect(result.ok).toBe(false);
  expect((result as { error?: string }).error).toBe('work_together refused before launch: invalid nesting depth');
});

test('work-together refuses invalid nesting depth and invalid or over-cap budgets before launch', async () => {
  const previous = process.env.ELANOUS_SUBAGENT_DEPTH;
  try {
    process.env.ELANOUS_SUBAGENT_DEPTH = 'not-a-number';
    const badEnv = await dispatchWorkTogether({ document: 'not launched' }, {} as any);
    expect(badEnv.ok).toBe(false);
    expect((badEnv as { error?: string }).error).toBe('work_together refused before launch: invalid nesting depth');

    process.env.ELANOUS_SUBAGENT_DEPTH = '';
    const emptyEnv = await dispatchWorkTogether({ document: 'not launched' }, {} as any);
    expect(emptyEnv.ok).toBe(false);
    expect((emptyEnv as { error?: string }).error).toBe('work_together refused before launch: invalid nesting depth');
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_SUBAGENT_DEPTH;
    else process.env.ELANOUS_SUBAGENT_DEPTH = previous;
  }

  // source: 내부 문서 `UNION-SPEC` — work_together rejects non-positive budget_minutes
  const zeroBudget = await dispatchWorkTogether({ document: 'not launched', budget_minutes: 0 }, { agentDepth: 0 } as any);
  expect(zeroBudget.ok).toBe(false);
  expect((zeroBudget as { error?: string }).error).toBe('work_together refused before launch: budget_minutes must be at least 1');

  // source: 내부 문서 `UNION-SPEC` — work_together rejects budget exceeding parent budget
  const overBudget = await dispatchWorkTogether({ document: 'not launched', budget_minutes: 10 }, { agentDepth: 0, agentBudgetMinutes: 5 } as any);
  expect(overBudget.ok).toBe(false);
  expect((overBudget as { error?: string }).error).toBe('work_together refused before launch: budget 10m exceeds parent budget 5m');

  const zeroParentBudget = await dispatchWorkTogether({ document: 'not launched' }, { agentDepth: 0, agentBudgetMinutes: 0 } as any);
  expect(zeroParentBudget.ok).toBe(false);
  expect((zeroParentBudget as { error?: string }).error).toBe('work_together refused before launch: invalid parent budget');
});

test('work-together strips itself from child hostTools and refuses nested child dispatch', async () => {
  const otherSpec = { name: 'Read', description: 'Read a file', parameters: { type: 'object', properties: {} } } as any;
  let forwarded = 0;
  const child = buildWorkTogetherChildTools({
    surface: 'chat',
    agentHostTools: [workTogetherSpec, otherSpec],
    agentDispatchTool: async (name) => {
      forwarded++;
      return { ok: true, name };
    },
  }, 0);

  expect(child.hostTools?.map((tool) => tool.name)).toEqual(['Read']);
  const nested = await child.dispatchTool!('work_together', { document: 'not launched' }) as { ok: boolean; error?: string };
  expect(nested.ok).toBe(false);
  expect((nested as { error?: string }).error).toBe('work_together refused before launch: depth 1 reaches nesting.max_depth 1');
  expect(forwarded).toBe(0);

  const allowed = await child.dispatchTool!('Read', { path: 'README.md' });
  expect(allowed).toEqual({ ok: true, name: 'Read' });
  expect(forwarded).toBe(1);
});
