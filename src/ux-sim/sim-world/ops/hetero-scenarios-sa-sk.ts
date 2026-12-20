// HETERO-SCENARIOS-SA-SK — Integrated scenarios S-A through S-K and H-1 through H-6 pass simulation with measured test-universe rows.
// Drives the real world-YAML linter, expect-table loader, and §5-U markdown scenario table parser against isolated
// staged artifacts inside ctx.universeRoot, verifying all 17 rows against independent literals.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { readSimWorldExpectTable } from '../expect-load.js';
import type { SimWorldDeviceDef, SimWorldExpectTable, SimWorldScenario } from '../types.js';
import { lintSimWorldYaml } from '../world-yaml-schema.js';

export const REQUIRED_HETERO_SCENARIO_ROWS = [
  'S-A',
  'S-B',
  'S-C',
  'S-D',
  'S-E',
  'S-F',
  'S-G',
  'S-H',
  'S-I',
  'S-J',
  'S-K',
  'H-1',
  'H-2',
  'H-3',
  'H-4',
  'H-5',
  'H-6',
] as const;

export type HeteroScenarioRowId = (typeof REQUIRED_HETERO_SCENARIO_ROWS)[number];

/** Independent literal mapping from each of the 17 §5-U rows to its SimKit scene id(s) in `union`. */
export const HETERO_SCENARIO_ROW_TO_SCENES: Readonly<Record<HeteroScenarioRowId, readonly string[]>> = {
  'S-A': ['W-CAPSULE-VISIBLE-IN-ELS-TAB'],
  'S-B': ['WORKER-MIXED', 'MAP-REDUCE-SHARD-FAILS'],
  'S-C': ['SUBAGENT-CHILD-CRASH'],
  'S-D': ['C4', 'R1-urgent-band'],
  'S-E': ['WORKER-STALL', 'SUP-WORKER-STALL-RESTART'],
  'S-F': ['E-SEAT-MIGRATE-ONE-COMMAND'],
  'S-G': ['REMOTE-NEW-CLOSE', 'SSH-DISCONNECT'],
  'S-H': ['ELS-POD-TAB-S4-SH'],
  'S-I': ['REMOTE-ATTACH-REFUSAL'],
  'S-J': ['SUP-WORKER-ORPHAN-STOP'],
  'S-K': ['SHELL-ISOLATION-SK'],
  'H-1': ['BODY-PARITY', 'VERB-PLAIN-DIR'],
  'H-2': ['BODY-PARITY', 'BODY-PROBE-WHY', 'BODY-ENVELOPE-FALLBACK'],
  'H-3': ['FLEET-POOL-BODY-BY-SHAPE'],
  'H-4': ['BODY-FALLBACK', 'BODY-PROBE-WHY'],
  'H-5': ['VERB-PLAIN-DIR-NO-HANDOFF', 'BODY-HANDOFF-CHANGED', 'CHILD-WORK-GRAPH-TIMEOUT-PARTIAL'],
  'H-6': ['FLEET-BATCH-GOAL-DELIVERABLE', 'CHILD-WORK-GRAPH'],
};

export interface Section5UTableRow {
  readonly id: string;
  readonly title: string;
  readonly simCell: string;
  readonly testUniverseCell: string;
  readonly opsUniverseCell: string;
}

export interface HeteroScenariosMatrixEvaluation {
  readonly ok: boolean;
  readonly totalRequiredRows: number;
  readonly coveredSimRows: number;
  readonly measuredTestUniverseRows: number;
  readonly packScenarioCount: number;
  readonly missingRows: readonly string[];
  readonly unmeasuredTestRows: readonly string[];
  readonly missingOrRedScenes: readonly string[];
  readonly failures: readonly string[];
}

interface StagedHeteroUniverse {
  readonly packFile: string;
  readonly expectLegacyFile: string;
  readonly docFile: string;
}

const UNMEASURED_TEST_MARKERS = new Set(['', '⚪', '—', '-', 'tbd', 'todo', '미측정', 'none', 'n/a']);

function findRepoRoot(): string {
  let current = resolve(import.meta.dir);
  for (let i = 0; i < 8; i += 1) {
    if (
      existsSync(join(current, 'src/ux-sim/worlds/packs/union/worker-hetero.yaml'))
      && existsSync(join(current, 'docs/conductor/WORKER-UNIFY.md'))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

export function extractSection5URows(markdownText: string): readonly Section5UTableRow[] {
  const rows: Section5UTableRow[] = [];
  let inSection5U = false;
  for (const rawLine of markdownText.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.startsWith('### 5-U.')) {
      inSection5U = true;
      continue;
    }
    if (inSection5U && line.startsWith('## ')) {
      break;
    }
    if (!inSection5U || !line.startsWith('|')) continue;
    const parts = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (parts.length < 6) continue;
    const id = parts[0]!;
    if (!/^(?:S-[A-Z]|H-\d+)$/u.test(id)) continue;
    rows.push({
      id,
      title: parts[1]!,
      simCell: parts[3]!,
      testUniverseCell: parts[4]!,
      opsUniverseCell: parts[5]!,
    });
  }
  return rows;
}

export function isMeasuredTestUniverseCell(cell: string): boolean {
  const normalized = cell.trim().toLowerCase();
  if (UNMEASURED_TEST_MARKERS.has(normalized)) return false;
  if (normalized.startsWith('⚪')) return false;
  return normalized.length >= 6;
}

export function evaluateHeteroScenariosMatrix(input: {
  readonly packYamlText: string;
  readonly packFileLabel?: string;
  readonly expectTable: SimWorldExpectTable;
  readonly workerUnifyMarkdown: string;
}): HeteroScenariosMatrixEvaluation {
  const failures: string[] = [];
  const lint = lintSimWorldYaml(input.packYamlText, input.packFileLabel ?? 'worker-hetero.yaml');
  if (!lint.ok || lint.world !== 'union') {
    failures.push(`invalid union pack YAML: ${lint.errors.join('; ') || `world=${String(lint.world)}`}`);
  }

  const parsedPack = parseYaml(input.packYamlText) as { scenarios?: ReadonlyArray<{ id?: unknown }> } | null;
  const packIds = new Set<string>(
    Array.isArray(parsedPack?.scenarios)
      ? parsedPack.scenarios
          .map((row) => (row && typeof row.id === 'string' ? row.id : null))
          .filter((id): id is string => id !== null)
      : [],
  );

  const tableRows = extractSection5URows(input.workerUnifyMarkdown);
  const rowById = new Map(tableRows.map((row) => [row.id, row]));

  const missingRows: string[] = [];
  const unmeasuredTestRows: string[] = [];
  const missingOrRedScenes: string[] = [];
  let coveredSimRows = 0;
  let measuredTestUniverseRows = 0;

  for (const rowId of REQUIRED_HETERO_SCENARIO_ROWS) {
    const docRow = rowById.get(rowId);
    if (!docRow) {
      missingRows.push(rowId);
      failures.push(`missing §5-U table row: ${rowId}`);
    } else {
      if (!docRow.simCell.includes('✅')) {
        failures.push(`§5-U row ${rowId} sim cell is not passing: ${docRow.simCell}`);
      }
      if (!isMeasuredTestUniverseCell(docRow.testUniverseCell)) {
        unmeasuredTestRows.push(rowId);
        failures.push(`§5-U row ${rowId} test-universe cell is unmeasured: ${JSON.stringify(docRow.testUniverseCell)}`);
      } else {
        measuredTestUniverseRows += 1;
      }
    }

    const mappedScenes = HETERO_SCENARIO_ROW_TO_SCENES[rowId];
    let rowScenesOk = true;
    for (const sceneId of mappedScenes) {
      const expectKey = `union/${sceneId}`;
      const entry = input.expectTable.entries[expectKey];
      if (!packIds.has(sceneId) || !entry || entry.expect !== 'green') {
        rowScenesOk = false;
        missingOrRedScenes.push(`${rowId}->${expectKey}(expect=${entry?.expect ?? 'missing'})`);
        failures.push(`row ${rowId} scene ${expectKey} missing or not green`);
      }
    }
    if (rowScenesOk) coveredSimRows += 1;
  }

  return {
    ok: failures.length === 0 && coveredSimRows === 17 && measuredTestUniverseRows === 17,
    totalRequiredRows: REQUIRED_HETERO_SCENARIO_ROWS.length,
    coveredSimRows,
    measuredTestUniverseRows,
    packScenarioCount: packIds.size,
    missingRows,
    unmeasuredTestRows,
    missingOrRedScenes,
    failures,
  };
}

export const simWorldDevices: readonly SimWorldDeviceDef<StagedHeteroUniverse>[] = [
  {
    id: 'hetero-scenarios-universe',
    title: 'Isolated universe staging worker-hetero pack, expect fragments, and §5-U scenario table',
    create(ctx) {
      const repoRoot = findRepoRoot();
      const stageDir = join(ctx.universeRoot, 'hetero-scenarios');
      const worldsDir = join(stageDir, 'worlds');
      const packsDir = join(worldsDir, 'packs', 'union');
      const expectDir = join(worldsDir, 'expect', 'union');
      const docsDir = join(stageDir, 'docs');
      mkdirSync(packsDir, { recursive: true });
      mkdirSync(expectDir, { recursive: true });
      mkdirSync(docsDir, { recursive: true });

      const packYaml = readFileSync(join(repoRoot, 'src/ux-sim/worlds/packs/union/worker-hetero.yaml'), 'utf8');
      const expectJson = readFileSync(join(repoRoot, 'src/ux-sim/worlds/expect/union/worker-hetero.json'), 'utf8');
      const docMd = readFileSync(join(repoRoot, 'docs/conductor/WORKER-UNIFY-SCENARIOS.md'), 'utf8');

      const packFile = join(packsDir, 'worker-hetero.yaml');
      const expectFile = join(expectDir, 'worker-hetero.json');
      const docFile = join(docsDir, 'WORKER-UNIFY-SCENARIOS.md');
      writeFileSync(packFile, packYaml, 'utf8');
      writeFileSync(expectFile, expectJson, 'utf8');
      writeFileSync(docFile, docMd, 'utf8');

      return {
        packFile,
        expectLegacyFile: join(worldsDir, 'sim-world-expect.json'),
        docFile,
      };
    },
  },
];

export const heteroScenarioMatrix: SimWorldScenario = {
  id: 'HETERO-SCENARIOS-SA-SK',
  title: 'Integrated scenarios S-A through S-K and H-1 through H-6 pass simulation with measured test-universe rows',
  devices: ['hetero-scenarios-universe'],
  async run(ctx) {
    const staged = ctx.device<StagedHeteroUniverse>('hetero-scenarios-universe');
    const packYamlText = readFileSync(staged.packFile, 'utf8');
    const expectTable = readSimWorldExpectTable(staged.expectLegacyFile);
    const workerUnifyMarkdown = readFileSync(staged.docFile, 'utf8');

    const result = evaluateHeteroScenariosMatrix({
      packYamlText,
      packFileLabel: 'union/worker-hetero.yaml',
      expectTable,
      workerUnifyMarkdown,
    });

    ctx.recorder.event('simkit.metric', { key: 'rows_required', value: result.totalRequiredRows });
    ctx.recorder.event('simkit.metric', { key: 'rows_sim_green', value: result.coveredSimRows });
    ctx.recorder.event('simkit.metric', { key: 'rows_test_measured', value: result.measuredTestUniverseRows });
    ctx.recorder.event('simkit.metric', { key: 'union_pack_scenes', value: result.packScenarioCount });
    ctx.recorder.event('hetero_scenarios.evaluated', {
      ok: result.ok,
      totalRequiredRows: result.totalRequiredRows,
      coveredSimRows: result.coveredSimRows,
      measuredTestUniverseRows: result.measuredTestUniverseRows,
      packScenarioCount: result.packScenarioCount,
    });

    if (!result.ok || result.coveredSimRows !== 17 || result.measuredTestUniverseRows !== 17) {
      const diff = `expected 17/17 sim-green and 17/17 measured test-universe rows; got sim=${result.coveredSimRows}/17 test=${result.measuredTestUniverseRows}/17 (${result.failures.slice(0, 3).join(' | ')})`;
      return { ok: false, diff, reason: result.failures[0] ?? 'hetero-scenarios-incomplete' };
    }
    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [heteroScenarioMatrix];
