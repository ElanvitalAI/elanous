import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldEngine, SimWorldPack, SimWorldSummary, SimWorldVerdict } from '../../ux-sim/sim-world/types.js';
import {
  assessLandSimEvidence,
  attributeMainRedScenes,
  collectSimSummariesFromDirs,
  formatLandSimReceiptLine,
  loadSimAtLandPolicy,
  parseLastPrFromSubject,
  selectChangedLandSimScenes,
  touchesSimAtLandPaths,
} from './index.js';

const HEAD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const OTHER_HEAD = '9999999999999999999999999999999999999999';
const PR = 41099;

const dirs: string[] = [];
const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'sim-at-land-'));
  dirs.push(d);
  return d;
};

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeSummary(input: {
  pr?: number;
  head?: string;
  world: SimWorldPack['world'];
  scenario: string;
  seed: number;
  engines: readonly SimWorldEngine[];
  verdict?: SimWorldVerdict;
  ok?: boolean;
  reason?: string;
}): SimWorldSummary {
  const pr = input.pr ?? PR;
  const head = input.head ?? HEAD;
  const verdict = input.verdict ?? 'pass';
  const ok = input.ok ?? (verdict === 'pass' || verdict === 'promoted');
  return {
    schema: 'sim-world.summary/1',
    runId: `${pr}-${head.slice(0, 12)}-s${input.seed}-${input.scenario}`,
    seed: input.seed,
    engine: input.engines.length > 1 ? 'both' : input.engines[0]!,
    only: input.scenario,
    worlds: [input.world],
    mainSha: '0'.repeat(40),
    sourceHead: head,
    expectBase: null,
    counts: {
      pass: ok ? input.engines.length : 0,
      xfail: verdict === 'xfail' ? input.engines.length : 0,
      promoted: verdict === 'promoted' ? input.engines.length : 0,
      'promote-required': 0,
      regression: verdict === 'regression' ? input.engines.length : 0,
      'ratchet-violation': 0,
      'infra-error': 0,
      unlisted: 0,
      'wrong-reason-red': 0,
      unmeasured: 0,
      malformed: 0,
      'contract-violation': 0,
    },
    scenarios: input.engines.map(engine => ({
      world: input.world,
      scenario: input.scenario,
      engine,
      seed: input.seed,
      expected: 'green',
      actual: ok ? 'pass' : 'fail',
      verdict,
      diffFirstLine: ok ? null : (input.reason ?? 'failed'),
      observedReason: input.reason ?? null,
      dir: `${input.world}/${input.scenario}/${engine}`,
      wallMs: 5,
    })),
    worldWallMs: { [input.world]: 5 },
    replay: null,
    events: [],
    ok,
  };
}

describe('SIM-AT-LAND-NOT-RAIL kit', () => {
  test('loads graphs/policies/sim-at-land.yaml with seed 1..5, both engines, no duplicate run, and no rail hold', () => {
    const policy = loadSimAtLandPolicy();
    expect(policy.error).toBeNull();
    expect(policy.seeds).toEqual([1, 2, 3, 4, 5]);
    expect(policy.engines).toEqual(['legacy', 'graph']);
    expect(policy.noDuplicateRun).toBe(true);
    expect(policy.dailyHoldRail).toBe(false);
    expect(policy.triggerPrefixes).toContain('src/loop-agent/');
    expect(policy.triggerPrefixes).toContain('src/ux-sim/worlds/');

    // Non-trigger PRs (docs, UI, unrelated modules) never trigger sim
    expect(touchesSimAtLandPaths(['docs/readme.md', 'apps/pwa/src/App.tsx'], policy)).toBe(false);
    expect(touchesSimAtLandPaths(['src/judge-butler/body.ts'], policy)).toBe(true);
    expect(touchesSimAtLandPaths(['graphs/policies/judging.yaml'], policy)).toBe(true);
    expect(touchesSimAtLandPaths(['src/ux-sim/worlds/sim-world-supervisors.yaml'], policy)).toBe(true);
  });

  test('selects only changed/added scenes for trigger PRs, skips non-trigger PRs, and flags removed scenes', () => {
    const policy = loadSimAtLandPolicy();
    const pack = (rows: { id: string; module: string }[]): SimWorldPack => ({ schema: 1, world: 'supervisors', scenarios: rows });
    const base = [pack([
      { id: 'SUP-A', module: 'src/ux-sim/sim-world/supervisors/a.ts' },
      { id: 'SUP-B', module: 'src/ux-sim/sim-world/supervisors/b.ts' },
      { id: 'SUP-DEL', module: 'src/ux-sim/sim-world/supervisors/del.ts' },
    ])];
    const head = [pack([
      { id: 'SUP-A', module: 'src/ux-sim/sim-world/supervisors/a.ts' },
      { id: 'SUP-B', module: 'src/ux-sim/sim-world/supervisors/b-moved.ts' },
      { id: 'SUP-NEW', module: 'src/ux-sim/sim-world/supervisors/new.ts' },
    ])];

    // Non-trigger PR → triggered=false, zero scenes
    expect(selectChangedLandSimScenes(['docs/guide.md'], base, head, policy)).toEqual({ triggered: false, scenes: [], removed: [] });

    // Trigger PR → only changed module (SUP-A), moved pack row (SUP-B), added row (SUP-NEW); removed (SUP-DEL) flagged
    const selected = selectChangedLandSimScenes(['src/ux-sim/sim-world/supervisors/a.ts'], base, head, policy);
    expect(selected.triggered).toBe(true);
    expect(selected.scenes.map(s => s.scenario)).toEqual(['SUP-A', 'SUP-B', 'SUP-NEW']);
    expect(selected.removed.map(s => s.scenario)).toEqual(['SUP-DEL']);
  });

  test('validates strict PR-head seed 1..5 both-engine receipts, reuses existing receipts (zero duplicate run), and rejects stale/incomplete receipts', () => {
    const policy = loadSimAtLandPolicy();
    const selection = { triggered: true, scenes: [{ world: 'supervisors', scenario: 'SUP-A' }], removed: [] };

    // Full seed 1..5 × both engines at exact PR head → PASS + reusedExisting=true + verbatim runIds
    const completeSummaries = [1, 2, 3, 4, 5].map(seed => makeSummary({ world: 'supervisors', scenario: 'SUP-A', seed, engines: ['legacy', 'graph'] }));
    const pass = assessLandSimEvidence({ pr: PR, head: HEAD, selection, summaries: completeSummaries, policy });
    expect(pass.ok).toBe(true);
    expect(pass.reusedExisting).toBe(true);
    expect(pass.matchedReceipts).toHaveLength(10);
    const line = formatLandSimReceiptLine(PR, HEAD, pass);
    expect(line).toContain('[sim-at-land] PASS');
    expect(line).toContain('reusedExisting=true');
    expect(line).toContain(`${PR}-${HEAD.slice(0, 12)}-s1-SUP-A`);

    // Missing seed 5 graph engine → FAIL closed
    const incomplete = [
      ...[1, 2, 3, 4].map(seed => makeSummary({ world: 'supervisors', scenario: 'SUP-A', seed, engines: ['legacy', 'graph'] })),
      makeSummary({ world: 'supervisors', scenario: 'SUP-A', seed: 5, engines: ['legacy'] }),
    ];
    const miss = assessLandSimEvidence({ pr: PR, head: HEAD, selection, summaries: incomplete, policy });
    expect(miss.ok).toBe(false);
    expect(miss.missing).toEqual(['supervisors/SUP-A seed=5 engine=graph']);

    // Stale/different sourceHead is rejected (no old-head carry)
    const wrongHead = [1, 2, 3, 4, 5].map(seed => makeSummary({ head: OTHER_HEAD, world: 'supervisors', scenario: 'SUP-A', seed, engines: ['legacy', 'graph'] }));
    expect(assessLandSimEvidence({ pr: PR, head: HEAD, selection, summaries: wrongHead, policy }).ok).toBe(false);

    // Collects summaries cleanly from disk receipt directory
    const root = tempDir();
    const runDir = join(root, 'sim-world', completeSummaries[0]!.runId);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'summary.json'), JSON.stringify(completeSummaries[0]));
    expect(collectSimSummariesFromDirs([root])).toHaveLength(1);
  });

  test('attributes daily main full-sweep reds to the last PR author without holding the rail', () => {
    expect(parseLastPrFromSubject('feat(judge): improve sign loop (#40812)')).toBe(40812);
    expect(parseLastPrFromSubject('chore: no pr number')).toBeNull();

    const packs: SimWorldPack[] = [{
      schema: 1,
      world: 'supervisors',
      scenarios: [
        { id: 'SUP-RED', module: 'src/ux-sim/sim-world/supervisors/flow.ts' },
        { id: 'SUP-XFAIL', module: 'src/ux-sim/sim-world/supervisors/hygiene.ts' },
        { id: 'SUP-OK', module: 'src/ux-sim/sim-world/supervisors/delegates.ts' },
      ],
    }];
    const summaries: SimWorldSummary[] = [
      makeSummary({ world: 'supervisors', scenario: 'SUP-RED', seed: 1, engines: ['graph'], verdict: 'regression', ok: false, reason: 'unexpected escalate' }),
      makeSummary({ world: 'supervisors', scenario: 'SUP-XFAIL', seed: 1, engines: ['graph'], verdict: 'xfail', ok: true }),
      makeSummary({ world: 'supervisors', scenario: 'SUP-OK', seed: 1, engines: ['graph'], verdict: 'pass', ok: true }),
    ];

    const seenPaths: string[][] = [];
    const report = attributeMainRedScenes({
      summaries,
      packs,
      date: '2026-11-30',
      resolveLastChange: (paths) => {
        seenPaths.push([...paths]);
        return { sha: HEAD, author: 'alice', subject: 'fix(flow): route hand wake (#40999)' };
      },
    });

    expect(report.railHold).toBe(false);
    expect(report.incidents).toHaveLength(1);
    expect(report.incidents[0]).toMatchObject({
      date: '2026-11-30',
      world: 'supervisors',
      scenario: 'SUP-RED',
      verdict: 'regression',
      pr: 40999,
      commitSha: HEAD,
      author: 'alice',
      railHold: false,
    });
    expect(seenPaths).toEqual([['src/ux-sim/sim-world/supervisors/flow.ts', 'src/ux-sim/worlds/sim-world-supervisors.yaml']]);
  });
});
