// SCENE-NEEDS-A-DATABASE: the whole list of scenes that may say «not measured here: needs a database». A new name is added here by hand, with the test that measures the same.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from './kernel.js';
import { loadSimWorldPack } from './pack-loader.js';
import { declaredNeedsMissing, NEEDS_DATABASE, onlyToolsMissing, sceneNeedsField, TOOL_MISSING_EXIT, toolMissingWhy, UNMEASURED } from './scene-tools.js';
import { SIM_WORLD_IDS } from './types.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from './world-registry.js';

/** What each of them shows is measured on a real PostgreSQL by proprietary/members/pg/*.test.ts. */
const MAY_SAY_IT = [
  'nexus/MEMBER-FILE-LEFTOVERS-GO-BY-THE-CLOCK',
  'supervisors/MEMBER-DB-COMPANIES',
  'supervisors/MEMBER-DB-HANDLES-AND-APPS',
  'supervisors/MEMBER-DB-PEOPLE-AND-SIGN-IN',
  'supervisors/MEMBER-DB-PLANS-AND-PERKS',
  'supervisors/MEMBER-DB-VAULT-AND-FILES',
  'supervisors/GOAL-LAND-REPAIR-64393-PROOF',
  'supervisors/MEMBER-WEB-PUBLISH-C1',
  'supervisors/MEMBER-WEB-PUBLISH-C2',
  'supervisors/MEMBER-WEB-PUBLISH-C3',
  'supervisors/MEMBER-WEB-PUBLISH-E1',
  'supervisors/MEMBER-WEB-PUBLISH-E2',
  'supervisors/MEMBER-WEB-PUBLISH-E3',
  'supervisors/MEMBER-WEB-PUBLISH-E4',
  'supervisors/MEMBER-WEB-PUBLISH-MONTHLY-LIMIT',
  'supervisors/MEMBER-WEB-ROLLBACK-C1',
  'supervisors/MEMBER-WEB-ROLLBACK-C2',
  'supervisors/MEMBER-WEB-ROLLBACK-E1',
  'supervisors/MEMBER-WEB-ROLLBACK-E2',
  'supervisors/MEMBER-WEB-SAFETY-C1',
  'supervisors/MEMBER-WEB-SAFETY-C2',
  'supervisors/MEMBER-WEB-SAFETY-C3',
  'supervisors/MEMBER-WEB-SAFETY-E1',
  'supervisors/MEMBER-WEB-SAFETY-E2',
  'supervisors/MEMBER-WEB-SAFETY-E3',
  'supervisors/OWNER-HANDLE-FREE',
];

test('only these scenes may say that they need a database', () => {
  const said = SIM_WORLD_IDS.flatMap(world => loadSimWorldPack(world, DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.needs).map(row => `${world}/${row.id}`)).sort();
  expect(said).toEqual([...MAY_SAY_IT].sort());
}, 60_000);

test('the need is read from the pack row alone, and a given database makes the scene run', () => {
  expect([undefined, ['database'], [], 'database', ['network'], ['database', 'database']].map(sceneNeedsField)).toEqual([[], ['database'], null, null, null, null]);
  expect(declaredNeedsMissing(['database'], {})).toBe(NEEDS_DATABASE);
  expect(declaredNeedsMissing(['database'], { MEMBER_DB_TEST_URL: 'postgres://127.0.0.1:1/x' })).toBeNull();
  expect(declaredNeedsMissing(undefined, {})).toBeNull();
});

test('a scene that only says or throws the words, or fails on a database, is not counted as unmeasured; the declared one is neither green nor red and is not sent to another server', async () => {
  const root = mkdtempSync(join(tmpdir(), 'scene-needs-')), prior = process.env.MEMBER_DB_TEST_URL; delete process.env.MEMBER_DB_TEST_URL;
  try {
    mkdirSync(join(root, 'worlds'));
    const row = (id: string, needs: boolean) => `  - id: ${id}\n    module: src/ux-sim/sim-world/scene-needs-fixtures.ts\n${needs ? '    needs: [database]\n' : ''}`;
    writeFileSync(join(root, 'worlds', 'sim-world-supervisors.yaml'), `schema: 1\nworld: supervisors\nscenarios:\n${row('NEEDS', true)}${row('SAYS-IT', false)}${row('THROWS-IT', false)}${row('NO-ANSWER', false)}`);
    writeFileSync(join(root, 'expect.json'), JSON.stringify({ schema: 1, entries: Object.fromEntries(['NEEDS', 'SAYS-IT', 'THROWS-IT', 'NO-ANSWER'].map(id => [`supervisors/${id}`, { expect: 'green', greenSince: '2026-12-30', reason: 'fixture' }])) }));
    const run = async (only: string) => {
      const { rows } = await runSimWorldPackInProcess({ world: 'supervisors', seed: 1, engine: 'graph', only, runDir: join(root, only), packRoot: join(root, 'worlds'), expectFile: join(root, 'expect.json'), expectBaseFile: null });
      const mine = rows.map(r => ({ status: r.verdict === 'pass' ? 'pass' : 'fail', verdicts: { graph: r.verdict }, firstDiff: r.diffFirstLine }));
      return [mine[0]!.verdicts.graph, onlyToolsMissing(mine), UNMEASURED.test(mine[0]!.firstDiff ?? '')];
    };
    expect(await run('NEEDS')).toEqual(['infra-error', NEEDS_DATABASE, true]);
    expect(await run('SAYS-IT')).toEqual(['regression', null, false]);
    expect(await run('THROWS-IT')).toEqual(['infra-error', null, false]);
    expect(await run('NO-ANSWER')).toEqual(['infra-error', null, false]);
    process.env.MEMBER_DB_TEST_URL = 'postgres://127.0.0.1:1/x';
    expect(await run('NEEDS')).toEqual(['regression', null, false]);
    expect(toolMissingWhy(TOOL_MISSING_EXIT, `UNMEASURED: ${NEEDS_DATABASE} · x`)).toBe(NEEDS_DATABASE);
    expect(toolMissingWhy(1, `UNMEASURED: ${NEEDS_DATABASE} · x`)).toBeNull();
  } finally { if (prior === undefined) delete process.env.MEMBER_DB_TEST_URL; else process.env.MEMBER_DB_TEST_URL = prior; rmSync(root, { recursive: true, force: true }); }
}, 60_000);
