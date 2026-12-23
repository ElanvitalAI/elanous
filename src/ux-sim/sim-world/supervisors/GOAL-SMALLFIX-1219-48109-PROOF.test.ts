import { afterEach, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { SimWorldScenarioContext } from '../types.js';
import {
  getLiaisonMapPath48109,
  resetLiaisonCache48109ForTest,
  simWorldScenarios,
  verifyLiaisonMerge48109,
} from './GOAL-SMALLFIX-1219-48109-PROOF.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const PACK_PATH = resolve(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/GOAL-SMALLFIX-1219-48109-PROOF.yaml');
const EXPECT_PATH = resolve(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/GOAL-SMALLFIX-1219-48109-PROOF.json');

afterEach(async () => {
  await resetLiaisonCache48109ForTest();
});

test('supervisors/GOAL-SMALLFIX-1219-48109-PROOF passes on the repaired liaison-map.yaml', async () => {
  const ctx = {
    universeRoot: isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(),
    recorder: { event() {} },
  } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});

test('pins E1 regressions: ceo-mark leak, missing DIRECTOR split, and dropped #48109 clause all fail', async () => {
  const liaisonMapPath = await getLiaisonMapPath48109();
  const raw = readFileSync(liaisonMapPath, 'utf8');

  const withCrown = raw.replace('지시 12-19 06:1x', '\u{1F451} 12-19 06:1x');
  const crownCheck = await verifyLiaisonMerge48109(withCrown, liaisonMapPath);
  expect(crownCheck.ok).toBe(false);
  expect(crownCheck.failures).toContain('ceo-mark-in-actor-area:OP');

  const withoutDirectorSide = raw.replace('side: [DIRECTOR, CLAUDE-OP]', 'side: [CLAUDE-OP]');
  const directorCheck = await verifyLiaisonMerge48109(withoutDirectorSide, liaisonMapPath);
  expect(directorCheck.ok).toBe(false);
  expect(directorCheck.failures).toContain('missing-48126:OP-side-DIRECTOR');

  const withoutRetro = raw.replace('관조·회고 A', '회고 없음');
  const retroCheck = await verifyLiaisonMerge48109(withoutRetro, liaisonMapPath);
  expect(retroCheck.ok).toBe(false);
  expect(retroCheck.failures).toContain('missing-48109:OP-retro');

  const wrongOwner = raw.replace('owner: RUN-DOCTOR, kpi: open_pr_inventory', 'owner: DSP, kpi: open_pr_inventory');
  expect(wrongOwner).not.toBe(raw);
  const ownerCheck = await verifyLiaisonMerge48109(wrongOwner, liaisonMapPath);
  expect(ownerCheck.failures).toContain('missing-48237:kpi-tree-open_pr_inventory');

  const missingKpi = raw.replace('pr_age_p90_h: at_most,', '');
  expect(missingKpi).not.toBe(raw);
  const kpiCheck = await verifyLiaisonMerge48109(missingKpi, liaisonMapPath);
  expect(kpiCheck.failures).toContain('missing-48237:RUN-DOCTOR-kpi-pr_age_p90_h');
});

test('pack YAML and expect JSON register supervisors/GOAL-SMALLFIX-1219-48109-PROOF cleanly', () => {
  const pack = parseYaml(readFileSync(PACK_PATH, 'utf8')) as {
    schema: number;
    world: string;
    scenarios: Array<{ id: string; module: string }>;
  };
  expect(pack.world).toBe('supervisors');
  expect(pack.scenarios).toEqual([
    {
      id: 'GOAL-SMALLFIX-1219-48109-PROOF',
      module: 'src/ux-sim/sim-world/supervisors/GOAL-SMALLFIX-1219-48109-PROOF.ts',
    },
  ]);
  expect(existsSync(resolve(REPO_ROOT, pack.scenarios[0]!.module))).toBe(true);

  const expectDoc = JSON.parse(readFileSync(EXPECT_PATH, 'utf8')) as {
    schema: number;
    entries: Record<string, { expect: string; greenSince: string; reason: string }>;
  };
  const entry = expectDoc.entries['supervisors/GOAL-SMALLFIX-1219-48109-PROOF'];
  expect(entry?.expect).toBe('green');
  expect(entry?.greenSince).toContain('SMALLFIX-1219-48109');
});
