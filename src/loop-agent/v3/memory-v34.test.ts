import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lintAgentYaml, type AgentMemoryConfig } from './agent-yaml.js';
import {
  emptyFiveLayerSnapshot,
  loadFiveLayerMemory,
  memoryV34Paths,
  recordLessonAndPromotePolicy,
  saveFiveLayerMemory,
  selectLadderActionWithMemory,
  type EffectRecord,
  type RoleDirectiveCard,
} from './memory-v34.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeAgentYaml(memoryBlock: string): string {
  return [
    'apiVersion: elanous/loop-agent@3',
    'manifest: { name: a1, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate], facts: [] }, provides: { agent: a1, kpis: [k1] } }',
    'identity: { id: a1, soul: soul.md }',
    'soul: { purpose: keep k1 up, values: [facts first], do_not: [never guess], voice: short, serves: [TC] }',
    'supervisor: { duty: landing }',
    'policies: { k1_min: 3 }',
    'kpis: [{ name: k1, at_least: $policies.k1_min }]',
    'wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: "{stateRoot}/sim/wake" }] } } } }',
    'body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }',
    memoryBlock,
  ].join('\n');
}

test('agent.yaml memory:{subscribe_roles, lesson_to_policy_after, effect_window} parses cleanly and rejects invalid values', () => {
  const dir = mkdtempSync(join(tmpdir(), 'la34-yaml-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'soul.md'), '# soul\n');
  writeFileSync(join(dir, 'knowhow.md'), '# knowhow\n');

  const ok = lintAgentYaml(
    makeAgentYaml('memory: { knowhow: knowhow.md, subscribe_roles: [landing, guardian], lesson_to_policy_after: 3, effect_window: 25 }'),
    dir,
  );
  expect(ok.ok).toBe(true);
  expect(ok.compiled?.memory).toEqual({
    subscribeRoles: ['landing', 'guardian'],
    lessonToPolicyAfter: 3,
    effectWindow: 25,
  });

  const badRoles = lintAgentYaml(makeAgentYaml('memory: { subscribe_roles: not-a-list }'), dir);
  expect(badRoles.ok).toBe(false);
  expect(badRoles.errors.join(' | ')).toContain('memory.subscribe_roles');

  const badWindow = lintAgentYaml(makeAgentYaml('memory: { effect_window: 0 }'), dir);
  expect(badWindow.ok).toBe(false);
  expect(badWindow.errors.join(' | ')).toContain('memory.effect_window');
});

test('5-layer memory: effect-based first action, skip ineffective (1), directive pre-act refusal (1), 3x lesson -> policy YAML candidate, restart durability', () => {
  const root = mkdtempSync(join(tmpdir(), 'la34-mem-'));
  dirs.push(root);
  const now = new Date('2026-12-01T00:00:00.000Z');
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing', 'release'], lessonToPolicyAfter: 3, effectWindow: 10 };
  const ladder = ['act-ineffective', 'act-forbidden', 'act-proven', 'act-fallback'];

  const procedural: EffectRecord[] = [
    { at: now.toISOString(), breachKind: 'queue-stall', actionId: 'act-ineffective', effective: false, kpiBefore: 2, kpiAfter: 2 },
    { at: now.toISOString(), breachKind: 'queue-stall', actionId: 'act-forbidden', effective: true, kpiBefore: 2, kpiAfter: 9 },
    { at: now.toISOString(), breachKind: 'queue-stall', actionId: 'act-proven', effective: true, kpiBefore: 2, kpiAfter: 8 },
  ];
  const directives: RoleDirectiveCard[] = [
    { id: 'DIR-LAND-01', roles: ['landing'], title: 'never run act-forbidden', forbidActions: ['act-forbidden'], active: true, issuedAt: now.toISOString() },
    { id: 'DIR-OTHER-99', roles: ['unrelated-role'], title: 'unrelated', forbidActions: ['act-proven'], active: true, issuedAt: now.toISOString() },
  ];

  // Select ladder action: skips act-ineffective (1), refuses act-forbidden by subscribed directive (1), picks act-proven via effect-memory
  const sel = selectLadderActionWithMemory(ladder, 'queue-stall', procedural, directives, cfg);
  expect(sel.directiveCheckedBeforeAct).toBe(true);
  expect(sel.skippedIneffective.map((s) => s.actionId)).toEqual(['act-ineffective']);
  expect(sel.rejectedByDirective.map((r) => `${r.actionId}:${r.directiveId}`)).toEqual(['act-forbidden:DIR-LAND-01']);
  expect(sel.chosenAction).toBe('act-proven');
  expect(sel.chosenBy).toBe('effect-memory');

  // 3x repeating lesson automatically emits 1 Policy YAML candidate cell
  let semantic = emptyFiveLayerSnapshot(now).semantic;
  const l1 = recordLessonAndPromotePolicy(root, 'shared-agent', semantic, {
    pattern: 'stale-lock-grace',
    summary: 'extend grace window when runner lock lags',
    policyKey: 'lock_grace_min',
    suggestedValue: 20,
  }, cfg, now);
  expect(l1.ok && l1.candidate === null).toBe(true);
  semantic = l1.semantic;
  const l2 = recordLessonAndPromotePolicy(root, 'shared-agent', semantic, {
    pattern: 'stale-lock-grace',
    summary: 'extend grace window when runner lock lags',
    policyKey: 'lock_grace_min',
    suggestedValue: 20,
  }, cfg, now);
  expect(l2.ok && l2.candidate === null).toBe(true);
  semantic = l2.semantic;
  const l3 = recordLessonAndPromotePolicy(root, 'shared-agent', semantic, {
    pattern: 'stale-lock-grace',
    summary: 'extend grace window when runner lock lags',
    policyKey: 'lock_grace_min',
    suggestedValue: 20,
  }, cfg, now);
  expect(l3.ok).toBe(true);
  if (!l3.ok || !l3.candidate) throw new Error('expected policy candidate on 3rd lesson');
  expect(l3.candidate.lessonCount).toBe(3);
  expect(l3.candidate.suggestedPolicyYaml).toContain('lock_grace_min: 20');
  expect(existsSync(memoryV34Paths(root, 'shared-agent').candidatesLedgerPath)).toBe(true);
  semantic = l3.semantic;

  // Save all 5 layers & simulate restart reload
  const snap = {
    working: { schema: 'loop-memory-working/v1' as const, tick: 4, updatedAt: now.toISOString(), activeBreachKind: 'queue-stall', activeSubject: 'pr-1', lastKpi: 8 },
    episodic: [],
    semantic,
    procedural,
    directive: directives,
  };
  const saved = saveFiveLayerMemory(root, 'shared-agent', snap, cfg, [
    { at: now.toISOString(), tick: 4, kind: 'select', breachKind: 'queue-stall', detail: 'chosen=act-proven' },
  ]);
  expect(saved.ok).toBe(true);

  const reloaded = loadFiveLayerMemory(root, 'shared-agent', cfg, now);
  expect(reloaded.ok).toBe(true);
  if (!reloaded.ok) throw new Error(reloaded.readError);
  expect(reloaded.memory.working.tick).toBe(4);
  expect(reloaded.memory.episodic).toHaveLength(1);
  expect(reloaded.memory.semantic.promotedPatterns).toContain('stale-lock-grace');
  expect(reloaded.memory.procedural).toHaveLength(3);
  // Only subscribed role directive loaded (unrelated-role filtered out)
  expect(reloaded.memory.directive.map((d) => d.id)).toEqual(['DIR-LAND-01']);

  const selAfterRestart = selectLadderActionWithMemory(ladder, 'queue-stall', reloaded.memory.procedural, reloaded.memory.directive, cfg);
  expect(selAfterRestart.chosenAction).toBe('act-proven');
  expect(selAfterRestart.skippedIneffective).toHaveLength(1);
  expect(selAfterRestart.rejectedByDirective).toHaveLength(1);
});

test('5-layer memory faults & boundaries: read failure, policy candidate write failure, empty memory, and large memory windowing', () => {
  const root = mkdtempSync(join(tmpdir(), 'la34-faults-'));
  dirs.push(root);
  const now = new Date('2026-12-01T01:00:00.000Z');
  const cfg: AgentMemoryConfig = { subscribeRoles: ['landing'], lessonToPolicyAfter: 3, effectWindow: 5 };

  // Injected read failure fails closed with explicit readError
  const readFail = loadFiveLayerMemory(root, 'shared-agent', cfg, now, {
    exists: () => true,
    readText: () => { throw new Error('EACCES memory disk read error'); },
  });
  expect(readFail.ok).toBe(false);
  if (!readFail.ok) expect(readFail.readError).toContain('EACCES');

  // Injected policy candidate write failure fails closed with explicit writeError
  const sem2 = { ...emptyFiveLayerSnapshot(now).semantic, lessonCounts: { 'repeat-fault': 2 } };
  const writeFail = recordLessonAndPromotePolicy(
    root,
    'shared-agent',
    sem2,
    { pattern: 'repeat-fault', summary: 'retry backoff', policyKey: 'backoff_min', suggestedValue: 10 },
    cfg,
    now,
    { writeText: () => { throw new Error('ENOSPC candidate disk full'); } },
  );
  expect(writeFail.ok).toBe(false);
  if (!writeFail.ok) expect(writeFail.writeError).toContain('ENOSPC');

  // Empty memory boundary: falls back cleanly to first ladder action
  const emptySel = selectLadderActionWithMemory(['act-1', 'act-2'], 'queue-stall', [], [], cfg);
  expect(emptySel.chosenAction).toBe('act-1');
  expect(emptySel.chosenBy).toBe('ladder-default');

  // Large memory boundary (200 records with effectWindow=5): only last 5 govern selection
  const largeProcedural: EffectRecord[] = Array.from({ length: 200 }, (_, i) => ({
    at: new Date(now.getTime() + i * 1000).toISOString(),
    breachKind: 'queue-stall',
    actionId: i < 195 ? 'act-old-winner' : 'act-recent-winner',
    effective: true,
    kpiBefore: 1,
    kpiAfter: 10,
  }));
  const largeSel = selectLadderActionWithMemory(['act-old-winner', 'act-recent-winner'], 'queue-stall', largeProcedural, [], cfg);
  expect(largeSel.chosenAction).toBe('act-recent-winner');
  expect(largeSel.chosenBy).toBe('effect-memory');
});
