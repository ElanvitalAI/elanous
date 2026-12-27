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

test('work-together reports a cancelled union as unsuccessful', async () => {
  const document = `apiVersion: elanous/v1\nkind: Union\nmetadata: { name: cancelled-door }\nspec:\n  goal: deliver\n  bodies: { maker: { needs: { verbs: [make] } } }\n  topology: { pattern: sequential, stages: [{ name: make, body: maker }] }\n  budgets: { wall: 1m, gbHours: 1, members: 1, pace: { maxShare: 1 } }\n  failure: { retry: 0, ladderUp: 0 }`;
  const controller = new AbortController();
  controller.abort();
  const result = await dispatchWorkTogether({ document }, { surface: 'chat', agentDepth: 0, signal: controller.signal } as any);
  expect(result.ok).toBe(false);
  expect((result as any).record.endReason).toBe('cancelled');
});

test('choose is an explicit plan and does not launch', () => {
  expect(chooseUnionPlan('debate competing explanations').pattern).toBe('group-chat');
  expect(chooseUnionPlan('verify the generated patch').pattern).toBe('generator-verifier');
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
