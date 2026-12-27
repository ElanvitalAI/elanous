// Focused tests for ELAN-MEMORY-WRITE-HOOK-1:
//   - Records origin/main RED baseline before kit:elan-memory
//   - Verifies the real memory-write entry point (`afterOutcomeWriteHook`, `supervisorTick`, `lintAgentDir`, `bin/elanous.mjs`)
//     in an isolated temporary `--config-dir` test universe across seeds
//   - Confirms non-compliant Elans keep running + report without crashing, and non-matching events retain main behavior
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import {
  ELAN_MEMORY_WRITE_HOOK_ID,
  afterOutcomeWriteHook,
  recallOutcomeLesson,
} from '../../../kit/elan-memory/index.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { lintAgentYaml } from '../../../loop-agent/v3/agent-yaml.js';
import type { SimWorldScenarioContext } from '../types.js';
import {
  ORIGIN_MAIN_RED_BASELINE,
  runMemoryWriteHookScene,
  runRealCliHelpProbe,
  simWorldScenarios,
} from './elan-memory-write-hook.js';

const temps: string[] = [];
const fresh = (prefix = 'elan-mem-hook-'): string => {
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  const dir = mkdtempSync(join(base, prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('ELAN-MEMORY-WRITE-HOOK-1', () => {
  test('records origin/main RED baseline and now parses v2.memory.write_hook cleanly', () => {
    expect(ORIGIN_MAIN_RED_BASELINE).toEqual({
      missingKit: 'elan-memory',
      missingHook: 'kit:elan-memory.after-outcome',
      preChangeLessonsWrittenOnClosure: 0,
      preChangeNonV2TopKeyWarning: 'v2: unknown top-level key — nothing reads it (typo, or a field that is not built)',
    });

    const dir = fresh('v2-yaml-');
    const missingHookYaml = `apiVersion: elanous/loop-agent@3
manifest: { name: a1, version: 0.1.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate], facts: [] }, provides: { agent: a1, kpis: [k1] } }
identity: { id: a1, soul: soul.md }
soul: { purpose: keep k1 up, values: [facts], do_not: [never guess], voice: short, serves: [OP] }
supervisor: { seat: OP }
policies: { k1_max: 0 }
kpis: [{ name: k1, at_most: $policies.k1_max }]
wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: '{stateRoot}/wake' }] } } } }
body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }
v2: {}
`;
    const bad = lintAgentYaml(missingHookYaml, dir);
    expect(bad.ok).toBe(false);
    expect(bad.errors).toContain('v2.memory.write_hook is required when v2: is declared (e.g. kit:elan-memory.after-outcome)');
  });

  for (const seed of [1, 2, 3]) {
    test(`seed ${seed}: real processing function writes lesson row, lowers reinjection MTTR, reports non-v2 without crash, ignores open events`, async () => {
      const root = fresh(`mem-hook-s${seed}-`);
      const res = await runMemoryWriteHookScene(root, seed);

      expect(res.error).toBeUndefined();
      expect(res.lintErrors).toEqual([]);
      expect(res.lintWarnings).toEqual([]);
      expect(res.firstMttrMin).toBe(4);
      expect(res.reinjectMttrMin).toBe(2);
      expect(res.reinjectMttrMin).toBeLessThan(res.firstMttrMin);

      expect(res.rows).toEqual([
        { step: 'M1-first-close', compliant: true, status: 'recorded', lessonsCount: 1, mttrTicks: 2, mttrMin: 4 },
        { step: 'M1-reinject-recall', compliant: true, status: 'recorded', lessonsCount: 1, mttrTicks: 1, mttrMin: 2 },
        { step: 'E1-non-v2-reported', compliant: false, status: 'non-compliant-reported', lessonsCount: 0 },
        { step: 'E2-non-closed-event', compliant: true, status: 'no-closed-event', lessonsCount: 0 },
      ]);

      expect(res.nonCompliantResult).toMatchObject({
        agentId: 'elan-legacy',
        compliant: false,
        status: 'non-compliant-reported',
        reason: 'missing-v2-block',
        wrote: 0,
      });
      expect(res.nonMatchingResult).toMatchObject({
        compliant: true,
        status: 'no-closed-event',
        wrote: 0,
      });

      const mem = fileAgentMemory(join(root, 'state'), 'elan-compliant', 'OP');
      const recalled = recallOutcomeLesson(mem, 'queue-stuck');
      expect(recalled).toMatchObject({ incidentKey: 'queue-stuck', action: 'recover', target: 'car-1' });
    });
  }

  test('memory read failure keeps the elan running and says it is continuing without memory', () => {
    const message: string[] = [];
    const unavailable = {
      lessons() { throw new Error('EACCES: lessons.jsonl'); },
    } as unknown as Parameters<typeof recallOutcomeLesson>[0];

    expect(() => recallOutcomeLesson(unavailable, 'queue-stuck', text => message.push(text))).not.toThrow();
    expect(recallOutcomeLesson(unavailable, 'queue-stuck', text => message.push(text))).toBeNull();
    expect(message).toEqual([
      'Memory is unavailable; operation is continuing without it.',
      'Memory is unavailable; operation is continuing without it.',
    ]);
  });

  test('direct afterOutcomeWriteHook invocation and isolated bin/elanous.mjs --test --config-dir smoke', async () => {
    const root = fresh('mem-hook-direct-');
    const mem = fileAgentMemory(root, 'train-manager', 'OP');
    const now = new Date('2026-12-09T15:00:00.000Z');

    const nonMatch = afterOutcomeWriteHook({
      agentId: 'train-manager',
      address: 'TRAIN-MANAGER',
      memory: mem,
      hasV2Block: true,
      writeHook: ELAN_MEMORY_WRITE_HOOK_ID,
      events: [{ incidentKey: 'car-red', action: 'requeue', target: '44878', closed: false, outcome: 'open', at: now.toISOString() }],
      now,
    });
    expect(nonMatch).toMatchObject({ compliant: true, status: 'no-closed-event', wrote: 0 });
    expect(mem.lessons()).toEqual([]);

    const matched = afterOutcomeWriteHook({
      agentId: 'train-manager',
      address: 'TRAIN-MANAGER',
      memory: mem,
      hasV2Block: true,
      writeHook: ELAN_MEMORY_WRITE_HOOK_ID,
      events: [{ incidentKey: 'car-red', action: 'requeue', target: '44878', closed: true, outcome: 'healed', mttrMin: 2, at: now.toISOString() }],
      now,
    });
    expect(matched).toMatchObject({ compliant: true, status: 'recorded', wrote: 1, lessonIds: ['L-1'] });
    expect(mem.lessons()).toHaveLength(1);
    expect(recallOutcomeLesson(mem, 'car-red')).toMatchObject({ action: 'requeue', target: '44878' });

    const events: Array<{ kind: string; data: unknown }> = [];
    const ctx = {
      world: 'supervisors',
      scenarioId: 'ELAN-MEMORY-WRITE-HOOK',
      seed: 1,
      engine: 'legacy',
      universeRoot: fresh('mem-hook-sim-'),
      recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['ELAN-MEMORY-WRITE-HOOK']);
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.some((e) => e.kind === 'elan-memory-write-hook')).toBe(true);

    const cli = await runRealCliHelpProbe(root);
    expect(cli.exitCode).toBe(0);
    expect(JSON.parse(cli.stdout)).toMatchObject({ id: 'dsp' });
  }, 30_000);
});
