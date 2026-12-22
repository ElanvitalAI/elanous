// FLEET-BATCH-GOAL-DELIVERABLE — a batch goal names what it delivers; the capsule params carry it. Expected values are literals.
import { expect, test } from 'bun:test';
import { parseGoalsText } from '../cli/fleet-cli.js';
import { loadBatchBodyKinds, resolveBatchGoalBody, batchSlots, runFleetBatch, type BatchBodyKinds, type RunFleetBatchInput } from './fleet-batch.js';
import { decomposeBatchGoals } from './fleet-decompose-batch.js';
import { loadFleetDecomposePolicy } from './fleet-decompose.js';

// a fixture shaped like the live policies (task-hand COMPLETION_KINDS · hetero-body.yaml · worker-fleet.yaml deliverable_runtime)
const KINDS: BatchBodyKinds = {
  completions: ['code-pr', 'artifact', 'research-report', 'content'],
  codeCompletions: ['code-pr'],
  deliverableCompletion: { document: 'content', data: 'artifact', media: 'artifact' },
  deliverables: { code: false, document: true, data: true, media: true },
};

test('no kind named → a code body with no params (today)', () => {
  expect(resolveBatchGoalBody({}, KINDS)).toEqual({ ok: true, code: true, params: {} });
  expect(resolveBatchGoalBody({}, null)).toEqual({ ok: true, code: true, params: {} });
});

test('a document deliverable → plain body · a completion alone picks its plain deliverable', () => {
  expect(resolveBatchGoalBody({ deliverable: 'document' }, KINDS)).toEqual({ ok: true, code: false, params: { deliverable: 'document' } });
  expect(resolveBatchGoalBody({ completion: 'artifact' }, KINDS)).toEqual({ ok: true, code: false, params: { deliverable: 'data', completion: 'artifact' } });
  expect(resolveBatchGoalBody({ completion: 'research-report' }, KINDS)).toEqual({ ok: true, code: false, params: { deliverable: 'document', completion: 'research-report' } });
  expect(resolveBatchGoalBody({ completion: 'code-pr' }, KINDS)).toEqual({ ok: true, code: true, params: { completion: 'code-pr' } });
});

test('unknown kinds and a code/plain contradiction are refused, never guessed', () => {
  const r = (g: { deliverable?: string; completion?: string }, k: BatchBodyKinds | null = KINDS) => { const b = resolveBatchGoalBody(g, k); return b.ok ? 'ok' : b.refused; };
  expect(r({ completion: 'poem' })).toContain('unknown completion poem');
  expect(r({ deliverable: 'hologram' })).toContain('unknown deliverable hologram');
  expect(r({ deliverable: 'document', completion: 'code-pr' })).toContain('contradicts');
  expect(r({ deliverable: 'code', completion: 'content' })).toContain('contradicts');
  expect(r({ deliverable: 'document' }, null)).toContain('knows no deliverable/completion kinds');
  expect(r({ deliverable: 'toString' })).toContain('unknown deliverable toString');
  expect(r({ deliverable: 'constructor', completion: 'content' })).toContain('unknown deliverable constructor');
});

test('the live kinds come from the policies: document is plain, code is not, content is a completion', async () => {
  const k = await loadBatchBodyKinds();
  expect(k.deliverables.document).toBe(true);
  expect(k.deliverables.code).toBe(false);
  expect(k.completions).toContain('content');
  expect(k.codeCompletions).toContain('code-pr');
});

test('parseGoalsText reads deliverable and completion', () => {
  expect(parseGoalsText(JSON.stringify([{ goal: 'brief', deliverable: ' document ', completion: 'content' }, { goal: 'fix' }])))
    .toEqual([{ goal: 'brief', deliverable: 'document', completion: 'content' }, { goal: 'fix' }]);
  // a named but invalid kind is refused before any claim or spawn — never silently run as a code goal
  expect(() => parseGoalsText(JSON.stringify([{ goal: 'fix', deliverable: '' }]))).toThrow('deliverable');
  expect(() => parseGoalsText(JSON.stringify([{ goal: 'fix', completion: 123 }]))).toThrow('completion');
  expect(() => parseGoalsText(JSON.stringify([{ goal: 'fix', deliverable: null }]))).toThrow('deliverable');
});

// 출처: 내부 문서 `WORKER-UNIFY` §19-1 (child harness 450MB measured 12-02) · same capacity values as fixtures/fleet-batch-policy.ts
const POLICY = { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true };
const HOST = { hostname: 'laptop', totalRamMb: 32768, freeRamMb: 32768, cpus: 16, load1: 0 };

test('runFleetBatch: the body params ride the spawn · a refused goal never spawns', async () => {
  const seen: Record<string, unknown>[] = [];
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) { seen.push({ goal: req.goal, ...(req.params ?? {}) }); return { ok: true, workerId: `w${seen.length}`, driver: 'child-harness', selection: null }; },
    async collect(id) { return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: { salvaged: [], removed: [], left: [] } }; },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  const selectedBrain = { name: 'fixture-route', model: 'fixture-model', billing: 'subscription' };
  const brainAttempts = [{ brain: selectedBrain.name, model: selectedBrain.model, ok: true, toolCalls: 1, reason: 'ok' }];
  const brainEnv = { ELANOUS_LLM_MODEL: selectedBrain.model };
  const leaseBrains: (string | null)[] = [];
  const code = { id: 'code', cellId: 'CELL-CODE', goal: 'fix', brainReceipt: 'receipt', brainEnv, selectedBrain, brainAttempts };
  const out = await runFleetBatch({ goals: [{ id: 'doc', goal: 'brief', deliverable: 'document' }, code, { id: 'bad', goal: 'x', completion: 'poem' }],
    cellDoor: {
      claim: (_, model) => { leaseBrains.push(model); return { ok: true }; },
      bind: (_, _worker, model) => { leaseBrains.push(model); },
      release: () => {},
    },
    kind: 'child-harness', fleet, host: HOST, policy: POLICY, params: { repo: '/r' }, bodyKinds: KINDS });
  expect(leaseBrains).toEqual(['fixture-model', 'fixture-model']);
  expect(out.envelopes.map((e) => e.state)).toEqual(['done', 'done', 'refused']);
  expect(out.envelopes[2]!.summary).toContain('unknown completion poem');
  expect(seen).toEqual([
    { goal: 'brief', repo: '/r', deliverable: 'document', goalId: 'doc', phaseCutAfterMs: null },
    { goal: 'fix', repo: '/r', goalId: 'code', phaseCutAfterMs: null, brainEnv, brainReceipt: 'receipt' },
  ]);
  const completed = JSON.parse(JSON.stringify(out)).envelopes[1];
  expect(completed).toMatchObject({ brainReceipt: 'receipt', selectedBrain, brainAttempts });
  expect(completed).not.toHaveProperty('brainEnv');
  const dry = await runFleetBatch({ goals: [{ goal: 'brief', completion: 'content' }, { goal: 'x', deliverable: 'hologram' }], kind: 'child-harness', fleet, host: HOST, policy: POLICY, bodyKinds: KINDS, dryRun: true });
  expect(dry.envelopes.map((e) => e.state)).toEqual(['planned', 'refused']);
  expect(dry.envelopes[0]!.summary).toContain('document body · completion content');
});

test('decompose: a goal asIs answers true for is launched without a walk', async () => {
  const walked: string[] = [];
  const split = decomposeBatchGoals([{ goal: 'brief', deliverable: 'document' }, { goal: 'fix' }], async (g) => {
    walked.push(g.goal);
    return { goal: g.id, terminal: 'launch', runId: 'r', path: [], size: null, plan: null, lanes: [], prs: {}, card: null, autopsy: null, summary: 'small' };
  }, (g) => { const b = resolveBatchGoalBody(g, KINDS); return !b.ok || !b.code; });
  expect((await split.launch).map((g) => g.goal)).toEqual(['brief', 'fix']);
  expect(walked).toEqual(['fix']);
  expect((await split.done).handled).toEqual([]);
});

test('routes an explicit-path goal at the policy file limit to a capsule without decomposition', async () => {
  expect(loadFleetDecomposePolicy().size.asIsMaxListedFiles).toBe(3);
  const walked: string[] = [];
  const spawned: string[] = [];
  const split = decomposeBatchGoals([{ id: 'boundary', goal: 'Fix src/a.ts, src/b.ts, and src/c.ts', files: ['src/a.ts', 'src/b.ts', 'src/c.ts'] }], async (g) => {
    walked.push(g.goal);
    return { goal: g.id, terminal: 'decomposed', runId: 'r', path: [], size: null, plan: null, lanes: [], prs: {}, card: null, autopsy: null, summary: 'split' };
  });
  const fleet: RunFleetBatchInput['fleet'] = {
    async spawn(req) { spawned.push(req.goal ?? ''); return { ok: true, workerId: 'w1', driver: 'child-harness', selection: null }; },
    async collect(id) { return { workerId: id, state: 'done', final: true, result: { ok: true, summary: 'done' }, tail: null, cleanup: { salvaged: [], removed: [], left: [] } }; },
    async stop() { return { ok: true, detail: 'stopped' }; },
  };
  await runFleetBatch({ goals: await split.launch, kind: 'child-harness', fleet, host: HOST, policy: POLICY, bodyKinds: KINDS });
  expect(spawned).toEqual(['Fix src/a.ts, src/b.ts, and src/c.ts']);
  expect(walked).toEqual([]);
  expect((await split.done).handled).toEqual([]);
});

test('decompose keeps walking unlisted, oversized and decision-bearing goals', async () => {
  const walked: string[] = [];
  const split = decomposeBatchGoals([
    { goal: 'unlisted' },
    { goal: 'oversized', files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'] },
    { goal: 'Decision needed: choose a design', files: ['src/a.ts'] },
    { goal: 'Done-when: first; second; third', files: ['src/a.ts'] },
  ], async (g) => {
    walked.push(g.goal);
    return { goal: g.id, terminal: 'launch', runId: 'r', path: [], size: null, plan: null, lanes: [], prs: {}, card: null, autopsy: null, summary: 'walked' };
  });
  await split.done;
  expect(walked).toEqual(['unlisted', 'oversized', 'Decision needed: choose a design', 'Done-when: first; second; third']);
});

test('large host capacity is not capped at eight', () => {
  expect(batchSlots({ hostname: 'large', totalRamMb: 131072, freeRamMb: 120000, cpus: 32, load1: 10 }, POLICY).slots).toBe(22);
});

// CHILD-HARNESS-VERB-UNITS — a goal naming one catalog verb grows a plain body that walks that unit alone.
test('verb goals select plain or CODE bodies; unknown verbs and mixed completions are refused', () => {
  const kinds: BatchBodyKinds = { ...KINDS, verbs: ['watch', 'collect', 'research', 'make', 'verify', 'execute'] };
  expect(resolveBatchGoalBody({ verb: 'research' }, kinds)).toEqual({ ok: true, code: false, params: { deliverable: 'document', verb: 'research' } });
  expect(resolveBatchGoalBody({ verb: 'Collect', deliverable: 'data' }, kinds)).toEqual({ ok: true, code: false, params: { deliverable: 'data', verb: 'collect' } });
  const r = (g: { deliverable?: string; completion?: string; verb?: string }, k: BatchBodyKinds = kinds) => { const b = resolveBatchGoalBody(g, k); return b.ok ? 'ok' : b.refused; };
  expect(r({ verb: 'dance' })).toContain('unknown verb dance');
  expect(r({ verb: 'research', completion: 'research-report' })).toContain('both named');
  expect(resolveBatchGoalBody({ verb: 'make', deliverable: 'code' }, kinds)).toMatchObject({ ok: true, code: true, params: { verb: 'make', deliverable: 'code' } });
  expect(r({ verb: 'research' }, KINDS)).toContain('unknown verb research');
  expect(parseGoalsText(JSON.stringify([{ goal: 'g', verb: 'verify' }]))[0]).toMatchObject({ verb: 'verify' });
  expect(() => parseGoalsText(JSON.stringify([{ goal: 'g', verb: '' }]))).toThrow('verb must be a non-empty string');
});

test('the shipped kinds know the catalog verbs', async () => {
  expect((await loadBatchBodyKinds()).verbs).toEqual(expect.arrayContaining(['research', 'make', 'verify', 'execute', 'collect']));
});
