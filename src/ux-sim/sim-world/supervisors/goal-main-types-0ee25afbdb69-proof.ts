// GOAL-MAIN-TYPES-0EE25AFBDB69-PROOF — the five desktop class sim test fixtures satisfy SimWorldScenarioContext
// (required readProduct) under the repository tsconfig with zero diagnostics and no forbidden type escapes.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/CLASS-CODE-BRAIN-HANDOFF-NONBLOCKING.sim.test.ts',
  'src/ux-sim/sim-world/desktop/CLASS-CODE-CLEANUP-RETRY-IDEMPOTENT.sim.test.ts',
  'src/ux-sim/sim-world/desktop/CLASS-EXPIRY-AUTO-RESTORE-CODEX.sim.test.ts',
  'src/ux-sim/sim-world/desktop/CLASS-PRACTICE-CARD-WAIT-HANG-FU.sim.test.ts',
  'src/ux-sim/sim-world/desktop/CLASS-SEAT-ONE-PER-DEVICE.sim.test.ts',
] as const;
const FORBIDDEN_ESCAPE = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-0EE25AFBDB69-PROOF',
  title: 'The five desktop class sim test fixtures provide readProduct and pass TypeScript without TS2741',
  async run(ctx) {
    // 1. Repository product type keeps readProduct required (no weaker product type).
    let typesSource: string;
    try {
      typesSource = readFileSync(join(REPO_ROOT, 'src/ux-sim/sim-world/types.ts'), 'utf8');
    } catch {
      return simWorldFailure('Could not read src/ux-sim/sim-world/types.ts', 'types-read-failed');
    }
    if (!typesSource.includes('readProduct(path: string): string;')) {
      return simWorldFailure('SimWorldScenarioContext must require readProduct(path: string): string;', 'weakened-product-type');
    }

    // 2. Repository compiler settings stay strict.
    const config = ts.readConfigFile(join(REPO_ROOT, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) return simWorldFailure('Could not read repository tsconfig.json', 'config-read-failed');
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
    if (parsed.errors.length > 0) return simWorldFailure('Could not parse repository tsconfig.json', 'config-parse-failed');
    if (parsed.options.strict !== true) return simWorldFailure('Repository tsconfig.json must keep strict: true', 'weakened-compiler-setting');

    // 3. Repository TypeScript compiler reports 0 syntactic and semantic diagnostics across all 5 fixtures.
    const absFixtures = FIXTURES.map(rel => join(REPO_ROOT, rel));
    const program = ts.createProgram(absFixtures, { ...parsed.options, noEmit: true, incremental: false, composite: false });
    const diagnostics: string[] = [];
    for (const abs of absFixtures) {
      const source = program.getSourceFile(abs);
      if (!source) {
        diagnostics.push(`${abs}: could not load source file`);
        continue;
      }
      for (const diag of [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)]) {
        diagnostics.push(`${abs}: TS${diag.code}: ${ts.flattenDiagnosticMessageText(diag.messageText, ' ')}`);
      }
    }
    ctx.recorder.event('main-types.typecheck', { fixtures: FIXTURES.length, diagnostics: diagnostics.length });
    if (diagnostics.length > 0) {
      return simWorldFailure(diagnostics.slice(0, 5).join(' | '), 'fixture-type-errors');
    }

    // 4. Each fixture provides explicit readProduct inside scenario.run({...}) with no type escapes.
    const fixtureProblems: string[] = [];
    for (const rel of FIXTURES) {
      let text: string;
      try {
        text = readFileSync(join(REPO_ROOT, rel), 'utf8');
      } catch {
        fixtureProblems.push(`${rel}: could not read fixture`);
        continue;
      }
      const start = text.indexOf('scenario.run({');
      const end = start >= 0 ? text.indexOf('});', start) : -1;
      if (start < 0 || end < 0) {
        fixtureProblems.push(`${rel}: scenario.run({ ... }) block not found`);
        continue;
      }
      const callBlock = text.slice(start, end + 3);
      if (!callBlock.includes('readProduct:')) fixtureProblems.push(`${rel}: missing explicit readProduct property`);
      if (FORBIDDEN_ESCAPE.test(callBlock)) fixtureProblems.push(`${rel}: forbidden type escape inside scenario.run context`);
    }
    ctx.recorder.event('main-types.fixtures', { count: FIXTURES.length, problems: fixtureProblems.length });
    if (fixtureProblems.length > 0) {
      return simWorldFailure(fixtureProblems.join(' | '), 'fixture-context-invalid');
    }

    // 5. Real productReader in ctx.universeRoot serves literal bytes and fails closed on missing or test paths.
    const productDir = join(ctx.universeRoot, 'product');
    mkdirSync(productDir, { recursive: true });
    writeFileSync(join(productDir, 'probe.txt'), 'literal-product-bytes');
    const seen = new Set<string>();
    const read = productReader(ctx.universeRoot, ctx.recorder, seen);
    if (read('product/probe.txt') !== 'literal-product-bytes' || !seen.has('product/probe.txt')) {
      return simWorldFailure('productReader did not return the exact product bytes or record the read', 'product-read-mismatch');
    }
    let missingThrew = false;
    try { read('product/absent.txt'); } catch (err) {
      missingThrew = err instanceof Error && err.message.includes('expected an existing file');
    }
    if (!missingThrew) return simWorldFailure('productReader must throw on a missing file', 'missing-product-not-rejected');

    return { ok: true };
  },
}];
