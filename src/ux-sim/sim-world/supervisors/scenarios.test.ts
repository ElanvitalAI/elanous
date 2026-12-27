// LOOP-AGENTS (대표 11-27 «시뮬월드에서 충분히 검증») — runs each supervisors scenario in its own universe and judges it
// against expect.json with the kernel's verdict rule (pack-local runner, like seat-mail: the kernel yaml stays empty so
// `sim world run all` pack-empty invariants are untouched). An xfail stays green only while the observed red reason
// equals the row's literal redReason. Loop agents not on main are test.skip with the PR that brings them.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifySimWorldOutcome, judgeSimWorldScenario } from '../expect.js';
import { createSimWorldRecorder } from '../recorder.js';
import type { SimWorldExpectTable, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, simWorldSkipped } from './scenarios.js';

setDefaultTimeout(60_000);
const table = JSON.parse(readFileSync(join(import.meta.dir, 'expect.json'), 'utf8')) as SimWorldExpectTable;
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function judge(id: string) {
  const scenario = simWorldScenarios.find((row) => row.id === id)!;
  const universeRoot = mkdtempSync(join(tmpdir(), `sim-supervisors-${id}-`));
  dirs.push(universeRoot);
  const base = { world: 'supervisors' as const, scenarioId: id, seed: 1, engine: 'legacy' as const, universeRoot };
  const ctx: SimWorldScenarioContext = {
    ...base,
    recorder: createSimWorldRecorder({ dir: join(universeRoot, 'record'), world: base.world, scenario: id, engine: base.engine, seed: base.seed }),
    random: () => 0.5,
    device: (deviceId) => { throw new Error(`no device ${deviceId}`); },
    readProduct: () => { throw new Error('Unexpected product read'); },
  };
  const outcome = classifySimWorldOutcome(await scenario.run(ctx));
  const row = table.entries[`supervisors/${id}`] ?? null;
  const verdict = judgeSimWorldScenario({
    expected: row?.expect ?? null, actual: outcome.actual, previouslyGreen: row?.greenSince !== undefined,
    promote: false, redReason: row?.redReason ?? null, observedReason: outcome.reason,
  });
  return { verdict, diff: outcome.diff };
}

// These expectations belong to independently executed scenario modules or focused tests,
// not to the loop-agent pack above. Keep each entry tied to its real owner, not a GOAL prefix exemption.
const standaloneOwners = [
  { id: 'GOAL-IMMUNE-FAILURE-OPEN-OVER-4H-KPI-PROOF', file: 'GOAL-IMMUNE-FAILURE-OPEN-OVER-4H-KPI-PROOF.ts', marker: "id: 'GOAL-IMMUNE-FAILURE-OPEN-OVER-4H-KPI-PROOF'" },
  { id: 'GOAL-CLOUD-SUPPLY-UNIFIED-3PROVIDER-V2-PROOF', file: 'goal-cloud-supply-unified-3provider-v2-proof.test.ts', marker: "test('supervisors/GOAL-CLOUD-SUPPLY-UNIFIED-3PROVIDER-V2-PROOF'" },
  { id: 'GOAL-BROWSER-TAB-GROUP-AGENT-SPACE-UI-PROOF', file: 'GOAL-BROWSER-TAB-GROUP-AGENT-SPACE-UI-PROOF.ts', marker: "id: 'GOAL-BROWSER-TAB-GROUP-AGENT-SPACE-UI-PROOF'" },
  { id: 'GOAL-IMMUNE-SELF-HEAL-RATE-KPI-PROOF', file: 'GOAL-IMMUNE-SELF-HEAL-RATE-KPI-PROOF.ts', marker: "id: 'GOAL-IMMUNE-SELF-HEAL-RATE-KPI-PROOF'" },
  { id: 'GOAL-BROWSER-AGENT-CURSOR-OVERLAY-PROOF', file: 'GOAL-BROWSER-AGENT-CURSOR-OVERLAY-PROOF.ts', marker: "id: 'GOAL-BROWSER-AGENT-CURSOR-OVERLAY-PROOF'" },
  { id: 'GOAL-RELEASE-NEXT-VERSION-NO-RUN-ALERT-QUIET-PROOF', file: 'GOAL-RELEASE-NEXT-VERSION-NO-RUN-ALERT-QUIET-PROOF.test.ts', marker: 'after publish is info; cut +10 min alerts once; later days cannot reset the deadline' },
  { id: 'GOAL-RELEASE-NEXT-VERSION-NO-RUN-ALERT-QUIET-PROOF-MISSING', file: 'GOAL-RELEASE-NEXT-VERSION-NO-RUN-ALERT-QUIET-PROOF.test.ts', marker: 'edge: missing schedule without a publication handoff alerts once under concurrent ticks' },
  { id: 'GOAL-RELEASE-NEXT-VERSION-NO-RUN-ALERT-QUIET-PROOF-UNREADABLE', file: 'GOAL-RELEASE-NEXT-VERSION-NO-RUN-ALERT-QUIET-PROOF.test.ts', marker: 'edge: store failure cannot masquerade as expected next-version quiet time' },
  ...['kill', 'corrupt', 'budget', 'identity'].map((edge) => ({ id: `GOAL-CHILD-HARNESS-CHECKPOINT-RESUME-PROOF/${edge}`, file: 'GOAL-CHILD-HARNESS-CHECKPOINT-RESUME-PROOF.test.ts', marker: `'${edge}'` })),
  { id: 'GOAL-CHILD-HARNESS-CHECKPOINT-RESUME-PROOF', file: 'GOAL-CHILD-HARNESS-CHECKPOINT-RESUME-PROOF.test.ts', marker: 'GOAL-CHILD-HARNESS-CHECKPOINT-RESUME-PROOF/${edge}' },
  { id: 'GOAL-IMMUNE-STUCK-HAND-REAP-PROOF', file: 'GOAL-IMMUNE-STUCK-HAND-REAP-PROOF.sim.test.ts', marker: "expectations.entries['supervisors/GOAL-IMMUNE-STUCK-HAND-REAP-PROOF']" },
] as const;

test('every scenario has exactly one expectation row', () => {
  for (const owner of standaloneOwners) expect(readFileSync(join(import.meta.dir, owner.file), 'utf8')).toContain(owner.marker);
  const scenarioKeys = Object.keys(table.entries).sort();
  const owners = [...simWorldScenarios.map((row) => row.id), ...standaloneOwners.map((row) => row.id)];
  expect(owners.map((id) => `supervisors/${id}`).sort()).toEqual(scenarioKeys);
});

test('skipped loop agents name the PR that brings their code (literal list)', () => {
  expect(simWorldSkipped.map((row) => [row.id, row.reason.match(/PR #\d+/u)?.[0] ?? null])).toEqual([
    ['LA-G1', 'PR #40362'], ['LA-G2', 'PR #40352'], ['LA-G3', 'PR #40352'], ['LA-L1', 'PR #40367'],
  ]);
});

for (const row of simWorldSkipped) test.skip(`${row.id} · ${row.title} — ${row.reason}`, () => {});

for (const scenario of simWorldScenarios) {
  test(`${scenario.id} · ${scenario.title}`, async () => {
    const { verdict, diff } = await judge(scenario.id);
    expect({ verdict, diff: verdict === 'pass' ? null : diff }).toEqual({ verdict: table.entries[`supervisors/${scenario.id}`]!.expect === 'red' ? 'xfail' : 'pass', diff: verdict === 'pass' ? null : diff });
  });
}
