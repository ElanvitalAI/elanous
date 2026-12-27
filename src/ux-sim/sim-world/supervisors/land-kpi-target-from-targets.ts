// SCENE-WRITE-LAND-KPI-TARGET-FROM-TARGETS — proof scene for LAND-KPI-TARGET-FROM-TARGETS (#52987).
// Exercises shipped entry points (lintAgentYaml, lintAgentDir, standingThroughputDropTarget, syncKpiDrop, kpiHeadLine)
// against synthetic universeRoot state, with all resources cleaned up in finally.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { kpiHeadLine, type TpRow } from '../../../kit/kpi-drop/index.js';
import { kpiDropIncidentIo, kpiDropOpen, syncKpiDrop } from '../../../kit/kpi-drop/live.js';
import { lintAgentDir, lintAgentYaml, standingThroughputDropTarget } from '../../../loop-agent/v3/agent-yaml.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const MAIN_BROKEN_REASON = 'main breaks C1/C2: land-graph literal 10, lint accepts literal 10, land_refusal_top1_cleared_1h tier=info';

function minimalAgentYaml(landsPerHourMin: string): string {
  return [
    'apiVersion: elanous/loop-agent@3',
    'manifest: { name: test-land, version: 1.0.0, requires: { executor: loop-agent@3, kits: [kpi], node_kinds: [gate], facts: [] }, provides: { agent: test-land, kpis: [lands_per_hour] } }',
    'identity: { id: test-land, soul: soul.md }',
    'soul: { purpose: keep lands up, values: [facts first], do_not: [never guess], voice: short, serves: [TC] }',
    'supervisor: { duty: landing }',
    `policies: { lands_per_hour_min: ${landsPerHourMin} }`,
    'kpis: [{ name: lands_per_hour, tier: primary, at_least: $policies.lands_per_hour_min, unit: "/h" }]',
    'wake: { trigger: { condition: { predicate: { kind: state-changed, parts: [{ file: "{stateRoot}/sim/wake" }] } } } }',
    'body: { entry_node: s, terminal_nodes: [done], nodes: [{ node_id: s, kind: gate }, { node_id: done, kind: gate }], edges: [{ from: s, map: { ok: done } }] }',
    '',
  ].join('\n');
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-KPI-TARGET-FROM-TARGETS',
    title: 'LAND-KPI-TARGET-FROM-TARGETS: landing KPI target from throughput-targets.yaml & refusal top1 primary KPI',
    async run(ctx) {
      const root = join(ctx.universeRoot, `land-kpi-${ctx.engine}-s${ctx.seed}`);
      const soulDir = join(root, 'agent-pkg');
      const e1StateRoot = join(root, 'e1-state');
      const u1StateRoot = join(root, 'u1-state');
      mkdirSync(soulDir, { recursive: true });
      mkdirSync(join(e1StateRoot, 'loops'), { recursive: true });
      mkdirSync(join(u1StateRoot, 'loops'), { recursive: true });
      writeFileSync(join(soulDir, 'soul.md'), '# test\n');
      writeFileSync(join(soulDir, 'knowhow.md'), '# test\n');

      try {
        // 1. #52987 mechanism (C1 part 1): $targets.lands_per_hour * $targets.drop.below_ratio resolves to 50 * 0.5 = 25.
        const dropTarget = standingThroughputDropTarget('lands_per_hour');
        const dropLint = lintAgentYaml(
          minimalAgentYaml('"$targets.lands_per_hour * $targets.drop.below_ratio"'),
          soulDir,
        );
        if (dropTarget !== 25 || !dropLint.ok || dropLint.compiled?.policies.lands_per_hour_min !== 25) {
          return simWorldFailure(
            JSON.stringify({ dropTarget, ok: dropLint.ok, errors: dropLint.errors, resolved: dropLint.compiled?.policies.lands_per_hour_min }),
            'cut: #52987 $targets drop-ratio policy failed',
          );
        }

        // 2. E1: targets file read failure -> unknown measurement (null / '?'), not a violation, incident state untouched (pinned).
        const missingDrop = standingThroughputDropTarget('lands_per_hour', join(root, 'missing-targets.yaml'));
        const malformedPath = join(root, 'malformed-targets.yaml');
        writeFileSync(malformedPath, 'targets: { lands_per_hour: "bad" }\ndrop: { below_ratio: 0 }\n');
        const malformedDrop = standingThroughputDropTarget('lands_per_hour', malformedPath);
        const e1Rows: TpRow[] = [
          { at: '2026-12-12T22:00:00Z', lands: 4, greens: 10, verdict: 'hot-file-churn', lever: 'L-HOT', actor: 'machine', owner: 'TRAIN-MANAGER', signal: 'test' },
          { at: '2026-12-12T22:30:00Z', lands: 5, greens: 10, verdict: 'hot-file-churn', lever: 'L-HOT', actor: 'machine', owner: 'TRAIN-MANAGER', signal: 'test' },
        ];
        const e1Now = new Date('2026-12-12T22:35:00Z');
        const e1Outcome = syncKpiDrop(e1StateRoot, { slots: 4, idleHands: 0 }, e1Now, {
          targets: null,
          rows: e1Rows,
          io: kpiDropIncidentIo(e1StateRoot, 1, () => 1),
        });
        const e1Open = kpiDropOpen(e1StateRoot);
        const e1Head = kpiHeadLine(e1Rows, null, false);
        if (missingDrop !== null || malformedDrop !== null || e1Outcome !== 'none' || e1Open?.open !== false || !e1Head.includes('?')) {
          return simWorldFailure(
            JSON.stringify({ missingDrop, malformedDrop, e1Outcome, e1Open, e1Head }),
            'E1: targets read failure did not stay unknown/non-violation',
          );
        }

        // 3. U1: 12-12 night replay (2–8 lands/h against target 50 -> drop floor 25) opens kpi-drop incident.
        const landA = 2 + (ctx.seed % 3); // 2..4 /h
        const landB = 5 + (ctx.seed % 4); // 5..8 /h
        const u1Rows: TpRow[] = [
          { at: '2026-12-12T23:00:00Z', lands: landA, greens: 10, verdict: 'hot-file-churn', lever: 'L-HOT', actor: 'machine', owner: 'TRAIN-MANAGER', signal: '12-12 night replay' },
          { at: '2026-12-12T23:30:00Z', lands: landB, greens: 10, verdict: 'hot-file-churn', lever: 'L-HOT', actor: 'machine', owner: 'TRAIN-MANAGER', signal: '12-12 night replay' },
        ];
        writeFileSync(join(u1StateRoot, 'loops', 'throughput-controller.jsonl'), u1Rows.map(r => JSON.stringify(r)).join('\n') + '\n');
        const u1Now = new Date('2026-12-12T23:35:00Z');
        const u1Outcome = syncKpiDrop(u1StateRoot, { slots: 4, idleHands: 0 }, u1Now, {
          io: kpiDropIncidentIo(u1StateRoot, 1, () => 1),
        });
        const u1Open = kpiDropOpen(u1StateRoot);
        if (u1Outcome !== 'opened' || u1Open?.open !== true) {
          return simWorldFailure(
            JSON.stringify({ landA, landB, u1Outcome, u1Open }),
            'U1: 12-12 night 2-8/h replay against target 50 did not open kpi-drop',
          );
        }

        // 4. C1 & C2 checks against shipped main files (retained as expected checks even where main breaks them).
        const broken: string[] = [];

        const landGraphDir = join(REPO_ROOT, 'graphs', 'loop-agents', 'train-manager', 'land-graph');
        const landGraphLint = lintAgentDir(landGraphDir, { triggersDir: join(REPO_ROOT, 'graphs', 'triggers'), overlayPath: false });
        if (landGraphLint.compiled?.policies.lands_per_hour_min !== 25) {
          broken.push(`graphs/loop-agents/train-manager/land-graph/agent.yaml:32 lands_per_hour_min=${landGraphLint.compiled?.policies.lands_per_hour_min ?? 'uncompiled'} (expected 25 from $targets.lands_per_hour * $targets.drop.below_ratio)`);
        }

        const literalLint = lintAgentYaml(minimalAgentYaml('10'), soulDir);
        if (literalLint.ok) {
          broken.push('src/loop-agent/v3/agent-yaml.ts:467 literal lands_per_hour_min=10 passed lint (expected lint red)');
        }

        const tmYaml = parse(readFileSync(join(REPO_ROOT, 'graphs', 'loop-agents', 'train-manager', 'agent.yaml'), 'utf8')) as {
          kpis?: Array<{ name?: string; tier?: string }>;
        };
        const refusalKpi = tmYaml.kpis?.find(k => k.name === 'land_refusal_top1_cleared_1h');
        if (refusalKpi?.tier !== 'primary') {
          broken.push(`graphs/loop-agents/train-manager/agent.yaml:170 land_refusal_top1_cleared_1h tier=${refusalKpi?.tier ?? 'missing'} (expected primary)`);
        }

        ctx.recorder.event('land-kpi-target-from-targets', {
          seed: ctx.seed,
          dropTarget,
          e1Outcome,
          e1Head,
          u1Lands: [landA, landB],
          u1Outcome,
          broken,
        });

        if (broken.length > 0) return simWorldFailure(broken.join('; '), 'LAND-KPI core checks failed');
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
