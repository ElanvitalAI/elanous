// FU-MAIN-SCENES-AFTER-53999-REST-REMAINING — proves C1 structural receipts (line counts, reference graph, 0 cycles),
// E1 (HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76 stays pinned), and U1 (synthetic input at the real entry point + DSP-LINT-REFUSED green).
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runElanSimFile } from '../../elan-sim/run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { brdSplitScene, splitModuleReferences, testNames } from './HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76.js';

const REPO = resolve(import.meta.dir, '../../../..');
const ELAN_SIM_DIR = join(REPO, 'src/ux-sim/elan-sim');
const SPLIT_MODULES = [
  'elan-sim.sim.test.ts',
  'elan-sim.worlds.test.ts',
  'elan-sim.cli.test.ts',
  'elan-sim.detectors.test.ts',
  'elan-sim.negative.test.ts',
] as const;

export const findReferenceCycles = (graph: Readonly<Record<string, readonly string[]>>): string[] => {
  const cycles: string[] = [];
  const seen = new Set<string>();
  const stack = new Set<string>();
  const walk = (node: string, trail: string[]): void => {
    if (stack.has(node)) {
      cycles.push([...trail, node].join(' -> '));
      return;
    }
    if (seen.has(node)) return;
    seen.add(node);
    stack.add(node);
    for (const next of graph[node] ?? []) walk(next, [...trail, node]);
    stack.delete(node);
  };
  for (const node of Object.keys(graph)) walk(node, []);
  return cycles;
};

export const measureElanSimSplitReceipts = (splitDir = ELAN_SIM_DIR) => {
  const missing = SPLIT_MODULES.filter(name => !existsSync(join(splitDir, name)));
  if (missing.length > 0) {
    return { ok: false as const, reason: `Missing split modules: ${missing.join(', ')}` };
  }
  const lineCounts: Record<string, number> = {};
  const testCounts: Record<string, number> = {};
  const referenceGraph: Record<string, string[]> = {};
  for (const file of SPLIT_MODULES) {
    const content = readFileSync(join(splitDir, file), 'utf8');
    lineCounts[file] = content.split('\n').length;
    testCounts[file] = testNames(content).length;
    referenceGraph[file] = splitModuleReferences(content);
  }
  const cycles = findReferenceCycles(referenceGraph);
  return {
    ok: cycles.length === 0,
    reason: cycles.length > 0 ? `Reference cycles detected: ${cycles.join('; ')}` : null,
    lineCounts,
    testCounts,
    referenceGraph,
    cycles,
  };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FU-MAIN-SCENES-AFTER-53999-REST-REMAINING',
    title: 'HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76 stays pinned with structural receipts (line counts, reference graph, 0 cycles) and DSP-LINT-REFUSED green',
    async run(ctx) {
      // E1: the already-delivered piece of FU-MAIN-SCENES-AFTER-53999 stays green as-is.
      const pinnedOutcome = await brdSplitScene()(ctx);
      if (!pinnedOutcome.ok) {
        return simWorldFailure(
          `Pinned HOT-FILE-SPLIT-ELAN-SIM-SIM-TEST-C09C76 failed: ${pinnedOutcome.reason ?? 'unknown'}`,
          pinnedOutcome.diff ?? 'pinned scenario failure',
        );
      }

      // C1: structural receipts — line counts, reference graph, and 0 cycles across split modules.
      const receipt = measureElanSimSplitReceipts(ELAN_SIM_DIR);
      if (!receipt.ok) {
        return simWorldFailure(receipt.reason ?? 'Structural receipt check failed', JSON.stringify(receipt));
      }
      if (Object.keys(receipt.lineCounts).length < 2) {
        return simWorldFailure('Expected at least 2 split modules', JSON.stringify(receipt.lineCounts));
      }

      // Real entry point check for the previously red DSP-LINT-REFUSED scene in elan-sim.sim.test.ts.
      const dspUniverse = join(ctx.universeRoot, 'dsp-lint-refused');
      mkdirSync(dspUniverse, { recursive: true });
      const dspFile = join(ELAN_SIM_DIR, 'scenes/dsp/DSP-LINT-REFUSED.yaml');
      const dspRun = await runElanSimFile(dspFile, 'dsp', { universeRoot: dspUniverse });
      if (dspRun.errors.length > 0 || !dspRun.receipt || dspRun.receipt.verdict !== 'pass') {
        return simWorldFailure('DSP-LINT-REFUSED must pass at the real elan-sim door', JSON.stringify(dspRun));
      }
      const expectedError = 'kpis[6].at_least: missing policy ref $policies.working_hands_ratio_min_undeclared';
      if (dspRun.receipt.lint?.ok !== false || dspRun.receipt.lint.errors[0] !== expectedError) {
        return simWorldFailure(
          `Expected DSP-LINT-REFUSED error "${expectedError}", got ${JSON.stringify(dspRun.receipt.lint)}`,
          'DSP-LINT-REFUSED lint error mismatch',
        );
      }

      // U1: synthetic cyclic reference graph input must be rejected by the cycle detector.
      const syntheticCycleGraph = {
        'elan-sim.sim.test.ts': ['elan-sim.cli.test.ts'],
        'elan-sim.cli.test.ts': ['elan-sim.sim.test.ts'],
      };
      const syntheticCycles = findReferenceCycles(syntheticCycleGraph);
      if (syntheticCycles.length === 0) {
        return simWorldFailure('Synthetic cyclic reference graph must be detected', JSON.stringify(syntheticCycleGraph));
      }

      ctx.recorder.event('hot-file-split-structural-receipt', {
        lineCounts: receipt.lineCounts,
        testCounts: receipt.testCounts,
        referenceGraph: receipt.referenceGraph,
        cycles: receipt.cycles.length,
        dspLintRefusedVerdict: dspRun.receipt.verdict,
        syntheticCyclesDetected: syntheticCycles.length,
      });
      return { ok: true };
    },
  },
];
