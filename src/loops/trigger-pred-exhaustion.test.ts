// TRIGGER-PRED-EXHAUSTION (0.4.3 P1 · predicate C · unit 13: gh budget · disk · quota):
// Verifies declarative YAML triggers under graphs/triggers/, guardian agent.yaml supervises back-references,
// live gh-governor budget-snapshot.json updates, and 15-minute pre-exhaustion alerting.
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  budgetSnapshotPath,
  governGhRun,
  liveGhGovernorPolicy,
  type GovernorDeps,
} from '../kit/gh-governor/index.js';
import { lintSupervisor } from '../loop-agent/v3/supervisor.js';
import { cardsRoot } from '../loop-agent/card.js';
import {
  defaultConditionProbes,
  evaluatePredicate,
  parsePredicate,
  type ConditionProbes,
} from './trigger-conditions.js';

const REPO_ROOT = resolve(import.meta.dir, '../..');
const temps: string[] = [];
afterEach(() => {
  while (temps.length) rmSync(temps.pop()!, { recursive: true, force: true });
});

describe('TRIGGER-PRED-EXHAUSTION (unit 13: gh budget · disk · quota under guardian fuel)', () => {
  test('all 3 declarative forecast trigger YAMLs parse cleanly and guardian agent.yaml lint passes', () => {
    const files = [
      'graphs/triggers/gh-budget-exhaustion-forecast.yaml',
      'graphs/triggers/disk-exhaustion-forecast.yaml',
      'graphs/triggers/quota-exhaustion-forecast.yaml',
    ];
    for (const rel of files) {
      const full = join(REPO_ROOT, rel);
      expect(existsSync(full)).toBe(true);
      const doc = parseYaml(readFileSync(full, 'utf8')) as {
        graph_id?: string;
        supervisors?: Array<{ ref?: string }>;
        loop?: { trigger?: { condition?: { predicate?: Record<string, unknown> } } };
      };
      expect(doc.supervisors?.some((s) => s.ref === 'loop:guardian@1')).toBe(true);
      const pred = parsePredicate(doc.loop?.trigger?.condition?.predicate);
      expect(pred.kind).toBe('forecast');
    }

    const lint = lintSupervisor('guardian', cardsRoot(), { parity: true });
    expect(lint.errors).toEqual([]);
    expect(lint.ok).toBe(true);
  });

  test('pump burning gh GraphQL budget updates budget-snapshot.json and fires 15m before exhaustion', async () => {
    const stateRoot = mkdtempSync(join(tmpdir(), 'trigger-pred-exhaustion-'));
    temps.push(stateRoot);
    const policy = liveGhGovernorPolicy()!;
    expect(policy).toBeTruthy();

    let nowMs = Date.UTC(2026, 11, 1, 9, 0, 0);
    const deps: GovernorDeps = {
      stateRoot,
      now: () => nowMs,
      seat: 'OP',
      actor: 'graph:pump/run-1',
      policy: {
        ...policy,
        budget: {
          ...policy.budget,
          graphqlGlobalPerHour: 100,
          graphqlPerSeatPerHour: 100,
          graphqlPerActorPerHour: 100,
        },
      },
    };
    const okRun = () => ({ status: 0, stdout: Buffer.from('{}'), stderr: Buffer.alloc(0) });

    // Load declarative trigger YAML and override cap to match small test policy (100/h)
    const rawDoc = parseYaml(
      readFileSync(join(REPO_ROOT, 'graphs/triggers/gh-budget-exhaustion-forecast.yaml'), 'utf8'),
    ) as { loop: { trigger: { condition: { predicate: Record<string, unknown> } } } };
    const pred = parsePredicate({ ...rawDoc.loop.trigger.condition.predicate, cap: 100 }); // 출처: 내부 문서 `CONDUCTOR`

    const baseProbes = defaultConditionProbes();
    const probes: ConditionProbes = { ...baseProbes, now: () => new Date(nowMs) };
    const expand = (s: string) => s.replaceAll('{stateRoot}', stateRoot);
    const memo: Record<string, unknown> = {};

    // T=09:00: pump has consumed 65 GraphQL calls -> baseline sample (no fire yet)
    for (let i = 0; i < 65; i += 1) governGhRun(deps, ['pr', 'list'], okRun);
    expect(existsSync(budgetSnapshotPath(stateRoot))).toBe(true);
    const r0 = await evaluatePredicate(pred, probes, { expand, sinceIso: '', memo });
    expect(r0.met).toBe(false);

    // T=09:05: pump burns 10 more calls -> 75/100 (slope 2/min -> 12.5m remaining <= 15m horizon) -> FIRES!
    nowMs += 5 * 60_000;
    for (let i = 0; i < 10; i += 1) governGhRun(deps, ['pr', 'list'], okRun);
    const r1 = await evaluatePredicate(pred, probes, { expand, sinceIso: '', memo });
    expect(r1.met).toBe(true);
    expect(r1.evidence).toContain('gh-budget');

    // T=09:06: still burning (77/100) -> same episode key (single alert per exhaustion episode)
    nowMs += 60_000;
    for (let i = 0; i < 2; i += 1) governGhRun(deps, ['pr', 'list'], okRun);
    const r2 = await evaluatePredicate(pred, probes, { expand, sinceIso: '', memo });
    expect(r2.met).toBe(true);
    expect(r2.key).toBe(r1.key);

    // T=10:10: rolling 1h window clears (quota reset) -> 1 call -> re-baselines with met=false
    nowMs += 64 * 60_000;
    governGhRun(deps, ['pr', 'list'], okRun);
    const rReset = await evaluatePredicate(pred, probes, { expand, sinceIso: '', memo });
    expect(rReset.met).toBe(false);
  });
});
