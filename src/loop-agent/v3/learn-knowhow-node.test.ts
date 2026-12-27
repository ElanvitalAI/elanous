// KNOWHOW-SWEEP-INTO-LEARN-NODE (0.4.3 P2) —
//   - absorbs `knowhow/promotion-sweep` into v3 `learn-knowhow` node
//   - retires duplicate `knowhow/pack` reading (pack.ts stays as the pure selection contract ARG-KNOWHOW-PACK-WIRE uses)
//   - done-when: standalone sweep executions = 0 · sim scenario 3 lesson occurrences → 1 knowhow promotion
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { runGraph } from '../../graph-runner/runner.js';
import { clauseCount } from '../../knowhow/clauses.js';
import { KNOWHOW_PACK_DUPLICATE_RETIRED } from '../../knowhow/pack.js';
import { PROMOTION_SWEEP_ABSORBED_INTO_LEARN_NODE, sweepLessonPromotions } from '../../knowhow/promotion-sweep.js';
import { LessonLedger } from '../../lessons/lesson-ledger.js';
import {
  promoteRecurringLessons,
  readPromotedKnowhowClauses,
  runLearnKnowhowNode,
} from './learn-knowhow-node.js';
import { beginSmart, fileSmartStore, type SmartConfig } from './smart.js';

const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

const FIXED_NOW = () => new Date('2026-12-01T05:00:00.000Z');

function makeSmartConfig(learnEnabled: boolean): SmartConfig {
  return {
    agent: 'sim-steward',
    reflect: true,
    plan: true,
    learn: learnEnabled,
    retro: false,
    retroEveryH: Number.POSITIVE_INFINITY,
    soul: null,
    actions: [{ id: 'nudge', channel: 'mail', target: 'receiver', serves: ['backlog'], cost: 0.1, isDefault: true }],
    kpis: [{ name: 'backlog', from: 'backlog', unit: 'count', ref: 'sim', target: 0, dir: 'at_most', breach: 'backlog > 0' }],
    p: { graceMin: 1, repeatMin: 3, windowMin: 5, margin: 0.1, penalty: 0.5, llmPerHour: 0, lessonCap: 10, promoteMin: 2, knowhowCap: 10 },
    llmPerHour: 0,
  };
}

describe('KNOWHOW-SWEEP-INTO-LEARN-NODE', () => {
  test('sim scenario: 2 lesson occurrences → 0 promotions; 3rd occurrence → v3 learn-knowhow node promotes exactly 1 knowhow clause (idempotent)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'knowhow-learn-node-'));
    temps.push(dir);
    const ledger = new LessonLedger({ stateDir: dir, now: FIXED_NOW });
    ledger.add({ id: 'pregate-hang', incident: 'tsc hung', cause: 'host cpu saturation', remedy: 'route to backup-host', owner: 'TC', source: 'run-1' });
    ledger.recur('pregate-hang', { source: 'run-2', by: 'sim' });

    // Below threshold (2 < 3): 0 promoted.
    const before = runLearnKnowhowNode({ stateDir: dir, now: FIXED_NOW });
    expect(before.scanned).toBe(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(before.promoted).toBe(0);
    expect(clauseCount(dir)).toBe(0);

    // 3rd occurrence: v3 learn-knowhow node inside beginSmart promotes exactly 1 clause.
    ledger.recur('pregate-hang', { source: 'run-3', by: 'sim' });
    for (const rung of ['structure', 'ratchet-or-lint', 'test'] as const) {
      ledger.ruleOutPromotionCheck('pregate-hang', { rung, reason: 'Synthetic fallback fixture', by: 'sim' });
    }
    const store = fileSmartStore(join(dir, 'agent-home'));
    const session = beginSmart({
      cfg: makeSmartConfig(true),
      store,
      now: FIXED_NOW(),
      readings: [{ name: 'backlog', value: 0 }],
      l0: 'OP',
      lessonLedger: { stateDir: dir },
    });
    expect(session.learned.lessonPromotions?.scanned).toBe(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(session.learned.lessonPromotions?.promoted).toBe(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(clauseCount(dir)).toBe(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    const clauses = readPromotedKnowhowClauses(dir);
    expect(clauses).toHaveLength(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    expect(clauses[0]!.lessonId).toBe('pregate-hang');
    expect(clauses[0]!.occurrences).toBe(3); // 출처: 내부 문서 `RFC-ONE-RUNTIME`

    // Re-running via graph-runner in-process handler is idempotent (0 duplicates).
    const graphPath = join(dir, 'learn-knowhow-sim.yaml');
    writeFileSync(join(dir, 'recipes.yaml'), '{}\n', 'utf8');
    writeFileSync(graphPath, [
      'graph_id: learn-knowhow-sim',
      'version: 1',
      'entry_node: learn',
      'terminal_nodes: [done]',
      'nodes:',
      '  - { node_id: learn, kind: gate, recipe: "handler:learn-knowhow", max_visits: 1 }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }',
      'edges:',
      '  - { from: learn, on: outcome, map: { ok: done } }',
    ].join('\n'), 'utf8');

    const run = await runGraph(graphPath, { madeByUs: true,
      input: { stateDir: dir },
      deps: {
        root: join(dir, 'runs'),
      },
    });
    expect(run.status).toBe('done');
    expect(clauseCount(dir)).toBe(1); // 출처: 내부 문서 `RFC-ONE-RUNTIME`
    // Compatibility facade delegates to the same canonical function.
    expect(PROMOTION_SWEEP_ABSORBED_INTO_LEARN_NODE).toBe(true);
    expect(sweepLessonPromotions).toBe(promoteRecurringLessons);
  });

  // The duplicate *reader* is what KNOWHOW-SWEEP-INTO-LEARN-NODE retired. knowhow/pack.ts survives as the pure
  // fragment-selection contract that ARG-KNOWHOW-PACK-WIRE (#41623, a day later) feeds into the RLA supervisor, so the
  // ratchet pins «pack.ts does no I/O» and «clauses.json has exactly one reader path» instead of «pack.ts has 0 importers».
  test('ratchet: zero standalone promotion-sweep executions in graphs/ & src/, pack.ts reads nothing, one clause reader path', () => {
    expect(KNOWHOW_PACK_DUPLICATE_RETIRED).toBe(true);
    const repoRoot = join(import.meta.dir, '..', '..', '..');
    const recipes = readFileSync(join(repoRoot, 'graphs', 'memory', 'recipes.yaml'), 'utf8');
    expect(recipes).not.toContain('promotion-sweep.ts');
    expect(recipes).toContain('handler: learn-knowhow');

    const facade = readFileSync(join(repoRoot, 'src', 'knowhow', 'promotion-sweep.ts'), 'utf8');
    expect(facade).not.toContain('import.meta.main');

    const pack = readFileSync(join(repoRoot, 'src', 'knowhow', 'pack.ts'), 'utf8');
    expect(pack).not.toMatch(/from\s+['"](node:)?fs(\/promises)?['"]/u);
    expect(pack).not.toContain('readClauses');

    const srcRoot = join(repoRoot, 'src');
    const clauseReaders: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) {
          if (name === 'fixtures') continue;
          walk(full);
          continue;
        }
        if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue;
        if (/\breadClauses\(/u.test(readFileSync(full, 'utf8'))) clauseReaders.push(relative(srcRoot, full));
      }
    };
    walk(srcRoot);
    expect(clauseReaders.sort()).toEqual(['knowhow/clauses.ts', 'loop-agent/v3/learn-knowhow-node.ts']);
  });
});
