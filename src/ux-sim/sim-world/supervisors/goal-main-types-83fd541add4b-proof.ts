// GOAL-MAIN-TYPES-83FD541ADD4B-PROOF — Verify single exact-cased TEST-BACK-SHIPPED-PLAN-REVIEW-PICK module and green sim test
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldScenarios as targetScenarios } from './TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SUP_DIR = join(REPO_ROOT, 'src/ux-sim/sim-world/supervisors');
const PACK_DIR = join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors');
const EXPECT_DIR = join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors');

const EXPECTED_STEM = 'TEST-BACK-SHIPPED-PLAN-REVIEW-PICK';
const EXPECTED_TS = `${EXPECTED_STEM}.ts`;
const EXPECTED_YAML = `${EXPECTED_STEM}.yaml`;
const EXPECTED_JSON = `${EXPECTED_STEM}.json`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-83FD541ADD4B-PROOF',
    title: 'Verify single exact-cased TEST-BACK-SHIPPED-PLAN-REVIEW-PICK module and green sim test',
    async run(ctx) {
      // C1 + W1: exactly one cased module file on disk, matching import specifier and pack YAML
      const tsMatches = readdirSync(SUP_DIR).filter(
        (name) => name.toLowerCase() === EXPECTED_TS.toLowerCase(),
      );
      if (tsMatches.length !== 1 || tsMatches[0] !== EXPECTED_TS) {
        return simWorldFailure(
          'duplicate-or-miscased-module',
          `expected [${EXPECTED_TS}], got ${JSON.stringify(tsMatches)}`,
        );
      }

      const yamlMatches = readdirSync(PACK_DIR).filter(
        (name) => name.toLowerCase() === EXPECTED_YAML.toLowerCase(),
      );
      if (yamlMatches.length !== 1 || yamlMatches[0] !== EXPECTED_YAML) {
        return simWorldFailure(
          'duplicate-or-miscased-pack',
          `expected [${EXPECTED_YAML}], got ${JSON.stringify(yamlMatches)}`,
        );
      }

      const expectMatches = readdirSync(EXPECT_DIR).filter(
        (name) => name.toLowerCase() === EXPECTED_JSON.toLowerCase(),
      );
      if (expectMatches.length !== 1 || expectMatches[0] !== EXPECTED_JSON) {
        return simWorldFailure(
          'duplicate-or-miscased-expect',
          `expected [${EXPECTED_JSON}], got ${JSON.stringify(expectMatches)}`,
        );
      }

      const testSrc = readFileSync(join(SUP_DIR, `${EXPECTED_STEM}.sim.test.ts`), 'utf8');
      const importMatch = testSrc.match(/from\s+['"]\.\/([^'"]+)\.js['"]/);
      if (!importMatch || importMatch[1] !== EXPECTED_STEM) {
        return simWorldFailure(
          'test-import-casing-mismatch',
          `expected import ./${EXPECTED_STEM}.js, got ${importMatch?.[0] ?? 'missing'}`,
        );
      }

      const packSrc = readFileSync(join(PACK_DIR, EXPECTED_YAML), 'utf8');
      const expectedPackModule = `src/ux-sim/sim-world/supervisors/${EXPECTED_TS}`;
      if (!packSrc.includes(`module: ${expectedPackModule}`)) {
        return simWorldFailure(
          'pack-module-casing-mismatch',
          `expected module: ${expectedPackModule} in ${EXPECTED_YAML}`,
        );
      }

      // W2: run the real scenario from the single resolved module against ctx.universeRoot
      const target = targetScenarios[0];
      if (!target) {
        return simWorldFailure('missing-target-scenario', 'targetScenarios[0] undefined');
      }
      const res = await target.run(ctx);
      if (!res.ok) {
        return res;
      }

      ctx.recorder.event('main-types.casing-verified', {
        module: EXPECTED_TS,
        pack: EXPECTED_YAML,
        expect: EXPECTED_JSON,
      });

      return { ok: true };
    },
  },
];
