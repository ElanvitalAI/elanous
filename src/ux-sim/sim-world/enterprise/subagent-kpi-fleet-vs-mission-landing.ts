// SUBAGENT-KPI-FLEET-VS-MISSION-LANDING — Fed KPI compares fleet landing rates by body versus hand missions
import { isDeepStrictEqual } from 'node:util';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFedKpiCli } from '../../../fed-state/fed-cli.js';
import type { FleetLandingKpi, FleetLandingWindow, HarvestBatch } from '../../../fed-state/fleet-landing-kpi.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const NOW = '2026-12-20T12:00:00.000Z';

type Seed = {
  at: string;
  message?: string;
  noEnvelope?: boolean;
  executionPath?: HarvestBatch['executionPath'];
  provenance?: { source: 'fleet' | 'hand-mission'; body: string };
  duplicate?: { executionPath: HarvestBatch['executionPath']; body: string };
};

type WindowExpectation = {
  start: string;
  end: string;
  hours: number;
  fleet: number;
  handMission: number;
  unattributed: number;
  byBody: Record<string, number>;
};

const fleetSubagent = { source: 'fleet', body: 'subagent' } as const;
const fleetChild = { source: 'fleet', body: 'child-harness' } as const;
const handMission = { source: 'hand-mission', body: 'child-harness' } as const;

async function runCase(
  ctx: SimWorldScenarioContext,
  caseName: string,
  seeds: readonly Seed[],
  options: {
    writeLedger?: boolean;
    expectedProvenance: 'available' | 'unavailable';
    expected: readonly [WindowExpectation, WindowExpectation];
    expectedTextLine?: string;
    focusWindow?: 0 | 1;
  },
): Promise<{ ok: true; kpi: FleetLandingKpi } | { ok: false; diff: string }> {
  const root = join(ctx.universeRoot, caseName);
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  const git = (args: string[], at = NOW): string => {
    const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_AUTHOR_DATE: at,
        GIT_COMMITTER_DATE: at,
      },
    });
    if (result.status !== 0) throw new Error(result.stderr || `git ${args[0]} failed`);
    return result.stdout.trim();
  };
  git(['init', '-b', 'main']);

  const batches: Record<string, HarvestBatch> = {};
  for (const [index, seed] of seeds.entries()) {
    const pr = index + 1;
    const msg = seed.message ?? `Synthetic landing (#${pr})`;
    git(['-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', msg], seed.at);
    if (!seed.noEnvelope) {
      batches[String(pr)] = {
        at: seed.at,
        finishedAt: seed.at,
        executionPath: seed.executionPath ?? (seed.provenance?.source === 'hand-mission' ? 'mission' : 'capsule'),
        produced: { goal: `pr:${pr}` },
        ...(seed.provenance ? { outcomes: [{ goal: 'goal', class: 'pr', body: seed.provenance.body }] } : {}),
      };
    }
    if (seed.duplicate) {
      batches[`${pr}-dup`] = {
        at: seed.at,
        finishedAt: seed.at,
        executionPath: seed.duplicate.executionPath,
        produced: { goal: `pr:${pr}` },
        outcomes: [{ goal: 'goal', class: 'pr', body: seed.duplicate.body }],
      };
    }
  }
  if (options.writeLedger !== false) {
    const dir = join(root, 'loop-agents/fleet-conductor');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches }));
  }
  git(['update-ref', 'refs/remotes/origin/main', 'HEAD']);

  const oldGit = process.env.ELANOUS_FED_GIT_DIR;
  const oldRoot = process.env.ELANOUS_STATE_DIR;
  const oldRootSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  const log = console.log;
  try {
    process.env.ELANOUS_FED_GIT_DIR = repo;
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
    const output: string[] = [];
    console.log = (...parts: unknown[]) => output.push(parts.join(' '));
    const deps = { now: () => new Date(NOW), observeIdle: async () => null };

    const jsonCode = await runFedKpiCli({ json: true }, deps);
    const kpi = JSON.parse(output.at(-1)!).fleetLandings as FleetLandingKpi | null;
    if (jsonCode !== 0 || !kpi) {
      return { ok: false, diff: `${caseName}: expected a fleet landing KPI with exit code 0, observed KPI ${JSON.stringify(kpi ?? null)} and exit code ${jsonCode}` };
    }
    if (kpi.source !== 'git:first-parent+harvest-outcomes' || kpi.provenance !== options.expectedProvenance) {
      return { ok: false, diff: `${caseName}: expected source git:first-parent+harvest-outcomes and provenance ${options.expectedProvenance}, observed source ${kpi.source} and provenance ${kpi.provenance}` };
    }

    const windows: readonly FleetLandingWindow[] = [kpi.hourly, kpi.daily];
    for (const [idx, row] of windows.entries()) {
      if (options.focusWindow !== undefined && idx !== options.focusWindow) continue;
      const exp = options.expected[idx]!;
      if (row.hours !== exp.hours || row.start !== exp.start || row.end !== exp.end) {
        return { ok: false, diff: `${caseName}: expected window ${exp.hours}h [${exp.start}, ${exp.end}), observed ${row.hours}h [${row.start}, ${row.end})` };
      }
      const actualBodies = Object.fromEntries(
        Object.entries(row.byBody).map(([body, rate]) => [body, rate.landed]),
      );
      if (
        row.fleet.landed !== exp.fleet ||
        row.handMission.landed !== exp.handMission ||
        row.unattributed.landed !== exp.unattributed ||
        !isDeepStrictEqual(actualBodies, exp.byBody)
      ) {
        return {
          ok: false,
          diff: `${caseName}: expected ${exp.hours}h counts ${JSON.stringify({ fleet: exp.fleet, handMission: exp.handMission, unattributed: exp.unattributed, byBody: exp.byBody })}, observed ${JSON.stringify({ fleet: row.fleet.landed, handMission: row.handMission.landed, unattributed: row.unattributed.landed, byBody: actualBodies })}`,
        };
      }
      if (
        row.fleet.perHour !== exp.fleet / exp.hours ||
        row.handMission.perHour !== exp.handMission / exp.hours ||
        row.unattributed.perHour !== exp.unattributed / exp.hours ||
        Object.entries(exp.byBody).some(([body, count]) => row.byBody[body]?.perHour !== count / exp.hours)
      ) {
        return { ok: false, diff: `${caseName}: expected ${exp.hours}h rates ${JSON.stringify({ fleet: exp.fleet / exp.hours, handMission: exp.handMission / exp.hours, unattributed: exp.unattributed / exp.hours, byBody: Object.fromEntries(Object.entries(exp.byBody).map(([body, count]) => [body, count / exp.hours])) })}, observed ${JSON.stringify({ fleet: row.fleet.perHour, handMission: row.handMission.perHour, unattributed: row.unattributed.perHour, byBody: Object.fromEntries(Object.entries(row.byBody).map(([body, value]) => [body, value.perHour])) })}` };
      }
    }

    const textCode = await runFedKpiCli({}, deps);
    const textOutput = output.at(-1) ?? '';
    if (textCode !== 0) return { ok: false, diff: `${caseName}: fed kpi text exit code ${textCode}` };
    if (options.expectedTextLine && !textOutput.includes(options.expectedTextLine)) {
      const actualLine = textOutput.split('\n').find(line => line.startsWith('Fleet vs hand-mission landings/h:')) ?? '(missing KPI row)';
      return { ok: false, diff: `${caseName}: expected KPI row containing ${JSON.stringify(options.expectedTextLine)}, observed ${JSON.stringify(actualLine)}` };
    }
    if (!textOutput.includes(`provenance=${options.expectedProvenance}`)) {
      return { ok: false, diff: `${caseName}: text output missing provenance=${options.expectedProvenance}` };
    }

    ctx.recorder.event('fed.kpi.fleet-landings', { caseName, ...kpi });
    return { ok: true, kpi };
  } finally {
    console.log = log;
    if (oldGit === undefined) delete process.env.ELANOUS_FED_GIT_DIR; else process.env.ELANOUS_FED_GIT_DIR = oldGit;
    if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot;
    if (oldRootSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldRootSource;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SUBAGENT-KPI-FLEET-VS-MISSION-LANDING',
    title: 'Fed KPI compares fleet landing rates by body versus hand missions',
    async run(ctx) {
      const hourStart = '2026-12-20T11:00:00.000Z';
      const dayStart = '2026-12-19T12:00:00.000Z';

      const window = (hours: number, fleet: number, hand: number, missing: number, byBody: Record<string, number>): WindowExpectation => ({
        start: hours === 1 ? hourStart : dayStart, end: NOW, hours, fleet, handMission: hand, unattributed: missing, byBody,
      });
      const none = (hours: number) => window(hours, 0, 0, 0, {});
      // Each sealed part has its own facts and literal expected outcomes, through the shipped CLI.
      const cases: { part: string; event: Seed[]; expect: [WindowExpectation, WindowExpectation] }[] = [
        { part: 'C1.1', event: [{ at: '2026-12-20T11:10:00Z', provenance: fleetSubagent }], expect: [window(1, 1, 0, 0, { subagent: 1 }), window(24, 1, 0, 0, { subagent: 1 })] },
        { part: 'C1.2', event: [{ at: '2026-12-20T11:10:00Z', provenance: handMission }], expect: [window(1, 0, 1, 0, {}), window(24, 0, 1, 0, {})] },
        { part: 'C1.3', event: [{ at: '2026-12-20T10:10:00Z', provenance: fleetChild }], expect: [none(1), window(24, 1, 0, 0, { 'child-harness': 1 })] },
        { part: 'C1.4', event: [{ at: '2026-12-20T10:10:00Z', provenance: handMission }], expect: [none(1), window(24, 0, 1, 0, {})] },
        { part: 'E1.1', event: [{ at: '2026-12-20T11:10:00Z', noEnvelope: true }], expect: [window(1, 0, 0, 1, {}), window(24, 0, 0, 1, {})] },
        { part: 'E2.2', event: [{ at: '2026-12-19T11:59:59Z', provenance: handMission }, { at: '2026-12-19T12:00:00Z', provenance: fleetChild }, { at: NOW, provenance: handMission }], expect: [none(1), window(24, 1, 0, 0, { 'child-harness': 1 })] },
        { part: 'E2.1', event: [{ at: '2026-12-20T10:59:59Z', provenance: handMission }, { at: '2026-12-20T11:00:00Z', provenance: fleetSubagent }, { at: NOW, provenance: handMission }], expect: [window(1, 1, 0, 0, { subagent: 1 }), window(24, 1, 1, 0, { subagent: 1 })] },
        { part: 'U1.1', event: [{ at: '2026-12-20T10:10:00Z', provenance: fleetChild }, { at: '2026-12-20T11:10:00Z', provenance: fleetSubagent }, { at: '2026-12-20T11:20:00Z', provenance: handMission }], expect: [window(1, 1, 1, 0, { subagent: 1 }), window(24, 2, 1, 0, { subagent: 1, 'child-harness': 1 })] },
      ];
      for (const { part, event, expect } of cases) {
        const focusWindow = ['C1.1', 'C1.2'].includes(part) ? 0 : ['C1.3', 'C1.4', 'E2.2'].includes(part) ? 1 : undefined;
        const expectedTextLine = part === 'C1.4' ? 'hand-mission=0.042 (1)' : part === 'U1.1' ? '[child-harness=0.042 (1), subagent=0.042 (1)]' : undefined;
        const result = await runCase(ctx, part, event, { expectedProvenance: 'available', expected: expect, focusWindow, expectedTextLine });
        if (!result.ok) return result;
      }

      const comparison = await runCase(ctx, 'body-comparison', [
        { at: '2026-12-20T10:00:00Z', executionPath: 'subagent', provenance: fleetSubagent },
        { at: '2026-12-20T11:10:00Z', executionPath: 'capsule', provenance: fleetSubagent },
        { at: '2026-12-20T11:20:00Z', executionPath: 'capsule', provenance: fleetChild },
        { at: '2026-12-20T11:30:00Z', executionPath: 'mission', provenance: handMission },
        {
          at: '2026-12-20T11:40:00Z',
          executionPath: 'subagent',
          provenance: fleetSubagent,
          duplicate: { executionPath: 'capsule', body: 'subagent' },
        },
      ], {
        expectedProvenance: 'available',
        expected: [
          { start: hourStart, end: NOW, hours: 1, fleet: 3, handMission: 1, unattributed: 0, byBody: { subagent: 2, 'child-harness': 1 } },
          { start: dayStart, end: NOW, hours: 24, fleet: 4, handMission: 1, unattributed: 0, byBody: { subagent: 3, 'child-harness': 1 } },
        ],
        expectedTextLine:
          'Fleet vs hand-mission landings/h: 1h [2026-12-20T11:00:00.000Z, 2026-12-20T12:00:00.000Z): fleet=3 (3) [child-harness=1 (1), subagent=2 (2)] · hand-mission=1 (1) · unattributed=0 (0); 24h [2026-12-19T12:00:00.000Z, 2026-12-20T12:00:00.000Z): fleet=0.167 (4) [child-harness=0.042 (1), subagent=0.125 (3)] · hand-mission=0.042 (1) · unattributed=0 (0); provenance=available',
      });
      if (!comparison.ok) return comparison;

      const missingProvenance = await runCase(ctx, 'missing-provenance', [
        { at: '2026-12-20T11:00:00Z', executionPath: 'subagent', provenance: fleetSubagent },
        { at: '2026-12-20T11:05:00Z', noEnvelope: true },
        { at: '2026-12-20T11:10:00Z', executionPath: 'subagent' },
        {
          at: '2026-12-20T11:15:00Z',
          executionPath: 'subagent',
          provenance: fleetSubagent,
          duplicate: { executionPath: 'mission', body: 'child-harness' },
        },
        { at: '2026-12-20T11:20:00Z', message: 'Manual housekeeping', noEnvelope: true },
      ], {
        expectedProvenance: 'available',
        expected: [
          { start: hourStart, end: NOW, hours: 1, fleet: 1, handMission: 0, unattributed: 4, byBody: { subagent: 1 } },
          { start: dayStart, end: NOW, hours: 24, fleet: 1, handMission: 0, unattributed: 4, byBody: { subagent: 1 } },
        ],
      });
      if (!missingProvenance.ok) return missingProvenance;

      const windowBoundary = await runCase(ctx, 'window-boundary', [
        { at: '2026-12-19T11:59:59Z', provenance: handMission },
        { at: '2026-12-19T12:00:00Z', executionPath: 'subagent', provenance: fleetSubagent },
        { at: '2026-12-20T10:59:59Z', provenance: handMission },
        { at: '2026-12-20T11:00:00Z', executionPath: 'subagent', provenance: fleetSubagent },
        { at: '2026-12-20T11:59:59Z', provenance: handMission },
        { at: '2026-12-20T12:00:00Z', executionPath: 'subagent', provenance: fleetSubagent },
      ], {
        expectedProvenance: 'available',
        expected: [
          { start: hourStart, end: NOW, hours: 1, fleet: 1, handMission: 1, unattributed: 0, byBody: { subagent: 1 } },
          { start: dayStart, end: NOW, hours: 24, fleet: 2, handMission: 2, unattributed: 0, byBody: { subagent: 2 } },
        ],
      });
      if (!windowBoundary.ok) return windowBoundary;

      const unavailableLedger = await runCase(ctx, 'unavailable-ledger', [
        { at: '2026-12-20T11:30:00Z', noEnvelope: true },
      ], {
        writeLedger: false,
        expectedProvenance: 'unavailable',
        expected: [
          { start: hourStart, end: NOW, hours: 1, fleet: 0, handMission: 0, unattributed: 1, byBody: {} },
          { start: dayStart, end: NOW, hours: 24, fleet: 0, handMission: 0, unattributed: 1, byBody: {} },
        ],
      });
      if (!unavailableLedger.ok) return unavailableLedger;

      ctx.recorder.event('simkit.metric', { tasks: 4, completed: 4, hints: 0, calls: 8 });
      return { ok: true };
    },
  },
];
