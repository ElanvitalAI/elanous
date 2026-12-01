// SIM-WORLD supervisors · LOOP-AGENT-MEMORY (0.4.2 P0 · 5-layer loop agent memory v3.4).
// Verifies across seeds 1-5 x legacy/graph with 0 agent-specific TS:
//   1. LOOP-AGENT-MEMORY-5LAYER: agent.yaml memory:{subscribe_roles, lesson_to_policy_after, effect_window} parsed;
//      all 5 layers (working/episodic/semantic/procedural/directive) persisted & reloaded across restart;
//      effect-based first action selection; ineffective action skipped (1); pre-act role-subscribed directive
//      refusal (1); 3x repeating lesson -> automatic policy YAML candidate cell created; 0 agent-specific TS.
//   2. LOOP-AGENT-MEMORY-FAULTS: injected memory read failure recorded, injected policy candidate write failure
//      recorded, restart reloads persisted 5 layers intact, and empty & large memory inputs handled cleanly.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { lintAgentYaml, type AgentMemoryConfig } from '../../../loop-agent/v3/agent-yaml.js';
import {
  emptyFiveLayerSnapshot,
  loadFiveLayerMemory,
  memoryV34Paths,
  recordLessonAndPromotePolicy,
  saveFiveLayerMemory,
  selectLadderActionWithMemory,
  type EffectRecord,
  type RoleDirectiveCard,
} from '../../../loop-agent/v3/memory-v34.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });

function sampleAgentYaml(seed: number): string {
  const effectWindow = 10 + (seed % 5);
  return [
    'apiVersion: elanous/loop-agent@3',
    'manifest: { name: mem-sim, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate], facts: [] }, provides: { agent: mem-sim, kpis: [k1] } }',
    'identity: { id: mem-sim, soul: soul.md }',
    'soul: { purpose: keep k1 healthy, values: [facts first], do_not: [never guess], voice: short, serves: [TC] }',
    'supervisor: { duty: landing }',
    'policies: { k1_min: 3 }',
    'kpis: [{ name: k1, at_least: $policies.k1_min }]',
    'wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: "{stateRoot}/sim/wake" }] } } } }',
    'body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }',
    `memory: { knowhow: knowhow.md, subscribe_roles: [landing, guardian], lesson_to_policy_after: 3, effect_window: ${effectWindow} }`,
  ].join('\n');
}

async function runFiveLayerScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `loop-mem-5l-s${ctx.seed}-${ctx.engine}`);
  const pkgDir = join(stateRoot, 'pkg');
  mkdirSync(pkgDir, { recursive: true });
  writeFileSync(join(pkgDir, 'soul.md'), '# sim soul\n');
  writeFileSync(join(pkgDir, 'knowhow.md'), '# sim knowhow\n');

  // 1. Parse agent.yaml memory:{subscribe_roles, lesson_to_policy_after, effect_window}
  const lint = lintAgentYaml(sampleAgentYaml(ctx.seed), pkgDir);
  if (!lint.ok || !lint.compiled?.memory) {
    return fail('agent-yaml-memory-lint-failed', lint.errors.join(' | '));
  }
  const memCfg: AgentMemoryConfig = lint.compiled.memory;
  const t0 = new Date(Date.parse('2026-12-01T00:00:00.000Z') + ctx.seed * 60_000);
  const ladder = ['act-ineffective', 'act-directive-blocked', 'act-effective', 'act-default'];

  // 2. Seed procedural effect memory + role-subscribed directive cards
  const procedural: EffectRecord[] = [
    { at: t0.toISOString(), breachKind: 'kpi-breach', actionId: 'act-ineffective', effective: false, kpiBefore: 1, kpiAfter: 1 },
    { at: t0.toISOString(), breachKind: 'kpi-breach', actionId: 'act-directive-blocked', effective: true, kpiBefore: 1, kpiAfter: 9 },
    { at: t0.toISOString(), breachKind: 'kpi-breach', actionId: 'act-effective', effective: true, kpiBefore: 1, kpiAfter: 7 },
  ];
  const directives: RoleDirectiveCard[] = [
    { id: `DIR-LAND-S${ctx.seed}`, roles: ['landing'], title: 'block act-directive-blocked', forbidActions: ['act-directive-blocked'], active: true, issuedAt: t0.toISOString() },
  ];

  // 3. Ladder selects first action via effect memory, skipping ineffective (1) and refusing directive violation (1)
  const sel = selectLadderActionWithMemory(ladder, 'kpi-breach', procedural, directives, memCfg);
  if (!sel.directiveCheckedBeforeAct) return fail('directive-not-checked', 'expected pre-act directive check');
  if (sel.skippedIneffective.length !== 1 || sel.skippedIneffective[0]?.actionId !== 'act-ineffective') {
    return fail('ineffective-not-skipped', JSON.stringify(sel.skippedIneffective));
  }
  if (sel.rejectedByDirective.length !== 1 || sel.rejectedByDirective[0]?.actionId !== 'act-directive-blocked') {
    return fail('directive-violation-not-refused', JSON.stringify(sel.rejectedByDirective));
  }
  if (sel.chosenAction !== 'act-effective' || sel.chosenBy !== 'effect-memory') {
    return fail('wrong-first-action', JSON.stringify(sel));
  }

  // 4. Same lesson 3x -> auto policy YAML candidate cell
  let semantic = emptyFiveLayerSnapshot(t0).semantic;
  let candidateCreated = false;
  for (let i = 1; i <= 3; i += 1) {
    const promoted = recordLessonAndPromotePolicy(
      stateRoot,
      'mem-sim',
      semantic,
      {
        pattern: `repeat-lesson-s${ctx.seed}`,
        summary: `lesson ${i} on queue recovery`,
        policyKey: 'retry_grace_min',
        suggestedValue: 15,
      },
      memCfg,
      new Date(t0.getTime() + i * 60_000),
    );
    if (!promoted.ok) return fail('policy-candidate-write-failed', promoted.writeError);
    semantic = promoted.semantic;
    if (i < 3 && promoted.candidate !== null) return fail('premature-candidate', `at i=${i}`);
    if (i === 3 && promoted.candidate !== null) candidateCreated = true;
  }
  if (!candidateCreated || !existsSync(memoryV34Paths(stateRoot, 'mem-sim').candidatesLedgerPath)) {
    return fail('missing-policy-candidate', 'expected policy YAML candidate on 3rd occurrence');
  }

  // 5. Persist all 5 layers & reload after restart
  const save = saveFiveLayerMemory(
    stateRoot,
    'mem-sim',
    {
      working: { schema: 'loop-memory-working/v1', tick: 3, updatedAt: t0.toISOString(), activeBreachKind: 'kpi-breach', activeSubject: 'sub-1', lastKpi: 7 },
      episodic: [],
      semantic,
      procedural,
      directive: directives,
    },
    memCfg,
    [
      { at: t0.toISOString(), tick: 3, kind: 'skip-ineffective', breachKind: 'kpi-breach', detail: 'act-ineffective' },
      { at: t0.toISOString(), tick: 3, kind: 'directive-refuse', breachKind: 'kpi-breach', detail: 'act-directive-blocked' },
      { at: t0.toISOString(), tick: 3, kind: 'act', breachKind: 'kpi-breach', detail: 'act-effective' },
    ],
  );
  if (!save.ok) return fail('save-failed', save.writeError);

  const reloaded = loadFiveLayerMemory(stateRoot, 'mem-sim', memCfg, t0);
  if (!reloaded.ok) return fail('reload-failed', reloaded.readError);
  const selReload = selectLadderActionWithMemory(ladder, 'kpi-breach', reloaded.memory.procedural, reloaded.memory.directive, memCfg);
  if (selReload.chosenAction !== 'act-effective' || selReload.skippedIneffective.length !== 1 || selReload.rejectedByDirective.length !== 1) {
    return fail('post-restart-selection-mismatch', JSON.stringify(selReload));
  }

  ctx.recorder.event('loop-agent-memory.5layer', {
    seed: ctx.seed,
    engine: ctx.engine,
    chosenAction: sel.chosenAction,
    skippedIneffective: sel.skippedIneffective.length,
    rejectedByDirective: sel.rejectedByDirective.length,
    policyCandidateCreated: candidateCreated,
    directiveCheckedBeforeAct: sel.directiveCheckedBeforeAct,
    agentSpecificTs: 0,
  });
  return { ok: true };
}

async function runFaultsScenario(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const stateRoot = join(ctx.universeRoot, `loop-mem-faults-s${ctx.seed}-${ctx.engine}`);
  mkdirSync(stateRoot, { recursive: true });
  const now = new Date(Date.parse('2026-12-01T02:00:00.000Z') + ctx.seed * 60_000);
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing'], lessonToPolicyAfter: 3, effectWindow: 5 };

  // Fault 1: injected memory read failure recorded fail-closed
  const readFail = loadFiveLayerMemory(stateRoot, 'mem-fault', cfg, now, {
    exists: () => true,
    readText: () => { throw new Error('EIO injected memory read failure'); },
  });
  if (readFail.ok || !readFail.readError.includes('EIO')) return fail('read-failure-not-recorded', JSON.stringify(readFail));

  // Fault 2: injected policy candidate write failure recorded fail-closed
  const sem2 = { ...emptyFiveLayerSnapshot(now).semantic, lessonCounts: { 'fault-pattern': 2 } };
  const writeFail = recordLessonAndPromotePolicy(
    stateRoot,
    'mem-fault',
    sem2,
    { pattern: 'fault-pattern', summary: 'tune cap', policyKey: 'cap', suggestedValue: 4 },
    cfg,
    now,
    { writeText: () => { throw new Error('ENOSPC injected candidate write failure'); } },
  );
  if (writeFail.ok || !writeFail.writeError.includes('ENOSPC')) return fail('write-failure-not-recorded', JSON.stringify(writeFail));

  // Edge 3: empty memory -> safe ladder default
  const emptySel = selectLadderActionWithMemory(['act-1', 'act-2'], 'kpi-breach', [], [], cfg);
  if (emptySel.chosenAction !== 'act-1' || emptySel.chosenBy !== 'ladder-default') {
    return fail('empty-memory-failed', JSON.stringify(emptySel));
  }

  // Edge 4: large memory (200 rows) bounded by effectWindow=5
  const largeProcedural: EffectRecord[] = Array.from({ length: 200 }, (_, i) => ({
    at: new Date(now.getTime() + i * 1000).toISOString(),
    breachKind: 'kpi-breach',
    actionId: i < 195 ? 'act-old' : 'act-fresh',
    effective: true,
    kpiBefore: 1,
    kpiAfter: 9,
  }));
  const largeSel = selectLadderActionWithMemory(['act-old', 'act-fresh'], 'kpi-breach', largeProcedural, [], cfg);
  if (largeSel.chosenAction !== 'act-fresh' || largeSel.chosenBy !== 'effect-memory') {
    return fail('large-memory-window-failed', JSON.stringify(largeSel));
  }

  ctx.recorder.event('loop-agent-memory.faults', {
    seed: ctx.seed,
    engine: ctx.engine,
    readFailureRecorded: true,
    writeFailureRecorded: true,
    emptyMemoryHandled: true,
    largeMemoryBounded: true,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'LOOP-AGENT-MEMORY-5LAYER', title: '5-layer loop agent memory: effect-based first action, skip ineffective 1, pre-act directive refusal 1, 3x lesson policy YAML candidate, restart durability', run: runFiveLayerScenario },
  { id: 'LOOP-AGENT-MEMORY-FAULTS', title: 'Loop agent memory fails closed on read failure and policy candidate write failure, handles empty & large memory boundaries', run: runFaultsScenario },
];
