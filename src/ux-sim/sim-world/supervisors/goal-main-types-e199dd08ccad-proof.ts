// GOAL-MAIN-TYPES-E199DD08CCAD-PROOF — one exact-cased review-pick module, so Main has no TS1261.
// The shipped module, its sim test import, and the pack row must all name the same casing.
// A second file that differs only in case (the alias TRAIN-MANAGER saw) is a conflict, not a pass.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { simWorldScenarios as targetScenarios } from './TEST-BACK-SHIPPED-PLAN-REVIEW-PICK.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const SUP_DIR = join(REPO_ROOT, 'src/ux-sim/sim-world/supervisors');
const PACK_DIR = join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors');

const EXPECTED_STEM = 'TEST-BACK-SHIPPED-PLAN-REVIEW-PICK';
const EXPECTED_TS = `${EXPECTED_STEM}.ts`;
const EXPECTED_TEST = `${EXPECTED_STEM}.sim.test.ts`;
const EXPECTED_YAML = `${EXPECTED_STEM}.yaml`;
const ALIAS_STEM = 'test-back-shipped-plan-review-pick';

function sameLetters(name: string, expected: string): boolean {
  return name.toLowerCase() === expected.toLowerCase();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-E199DD08CCAD-PROOF',
    title: 'One exact-cased review-pick module so Main has no TS1261 casing conflict',
    async run(ctx) {
      let names: string[];
      let packNames: string[];
      let testSrc: string;
      let packSrc: string;
      try {
        names = readdirSync(SUP_DIR);
        packNames = readdirSync(PACK_DIR);
        testSrc = readFileSync(join(SUP_DIR, EXPECTED_TEST), 'utf8');
        packSrc = readFileSync(join(PACK_DIR, EXPECTED_YAML), 'utf8');
      } catch (err) {
        const detail = err instanceof Error && err.message.length > 0 ? err.message : 'unknown';
        return simWorldFailure('could not read review-pick files', detail);
      }

      const modules = names.filter((name) => sameLetters(name, EXPECTED_TS));
      if (modules.length !== 1 || modules[0] !== EXPECTED_TS) {
        return simWorldFailure(
          'duplicate-or-miscased-module',
          `expected [${EXPECTED_TS}], got ${JSON.stringify(modules)}`,
        );
      }
      if (names.includes(`${ALIAS_STEM}.ts`) || names.includes(`${ALIAS_STEM}.sim.test.ts`)) {
        return simWorldFailure(
          'case-only-alias-present',
          `lowercase alias of ${EXPECTED_STEM} is still on disk`,
        );
      }

      const packs = packNames.filter((name) => sameLetters(name, EXPECTED_YAML));
      if (packs.length !== 1 || packs[0] !== EXPECTED_YAML) {
        return simWorldFailure(
          'duplicate-or-miscased-pack',
          `expected [${EXPECTED_YAML}], got ${JSON.stringify(packs)}`,
        );
      }

      const importMatch = testSrc.match(/from\s+['"]\.\/([^'"]+)\.js['"]/);
      if (!importMatch || importMatch[1] !== EXPECTED_STEM) {
        return simWorldFailure(
          'test-import-casing-mismatch',
          `expected import ./${EXPECTED_STEM}.js, got ${importMatch?.[0] ?? 'missing'}`,
        );
      }

      const expectedPackModule = `src/ux-sim/sim-world/supervisors/${EXPECTED_TS}`;
      if (!packSrc.includes(`module: ${expectedPackModule}`)) {
        return simWorldFailure(
          'pack-module-casing-mismatch',
          `expected module: ${expectedPackModule}`,
        );
      }

      const isolated = join(ctx.universeRoot, 'casing');
      mkdirSync(isolated, { recursive: true });
      writeFileSync(join(isolated, EXPECTED_TEST), testSrc);
      writeFileSync(join(isolated, EXPECTED_TS), readFileSync(join(SUP_DIR, EXPECTED_TS), 'utf8'));
      const options: ts.CompilerOptions = { noLib: true, types: [], skipLibCheck: true, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, forceConsistentCasingInFileNames: true };
      const host = ts.createCompilerHost(options);
      const exists = host.fileExists.bind(host);
      host.fileExists = (file) => file.startsWith(isolated + '/') && exists(file);
      const program = ts.createProgram([join(isolated, EXPECTED_TEST), join(isolated, EXPECTED_TS)], options, host);
      const casing = ts.getPreEmitDiagnostics(program).filter((diagnostic) => diagnostic.code === 1261 || diagnostic.code === 1149);
      if (casing.length) return simWorldFailure('typescript-casing-conflict', casing.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'));

      const target = targetScenarios[0];
      if (!target) {
        return simWorldFailure('missing-target-scenario', 'targetScenarios[0] undefined');
      }
      const res = await target.run(ctx);
      if (!res.ok) return res;

      ctx.recorder.event('main-types.casing-consistent', {
        module: EXPECTED_TS,
        testImport: EXPECTED_STEM,
        pack: expectedPackModule,
        alias: false,
      });
      return { ok: true };
    },
  },
];
