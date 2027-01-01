import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { productReader } from '../product-files.js';
import { simWorldScenarios as gitBundleScenarios } from '../desktop/win-git-bundle.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');
const files = ['win-git-bundle', 'win-git-worktree-scene', 'WIN-INSTALL-OFFLINE-DOCUMENTS', 'win-mission-native', 'win-native-banner-badges'].map(name => join(root, `src/ux-sim/sim-world/desktop/${name}.sim.test.ts`));

const productReaderScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-700C8FBF0FD1-PROOF',
  title: 'Desktop scenario fixtures supply the real product reader',
  async run(ctx) {
    try {
      const config = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
      assert.equal(config.error, undefined, 'configuration must be readable');
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
      assert.equal(parsed.errors.length, 0, 'configuration must parse');
      const program = ts.createProgram(files, { ...parsed.options, noEmit: true, incremental: false, composite: false });
      for (const file of files) {
        const source = program.getSourceFile(file);
        assert.ok(source, `fixture must load: ${file}`);
        const diagnostics = program.getSemanticDiagnostics(source);
        assert.deepEqual(diagnostics.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')), [], `fixture must typecheck: ${file}`);
      }
      assert.match(ctx.readProduct('apps/desktop/src/first-run-win-native.ts'), /createNativeHost/, 'kernel product reader returns real source');
      assert.throws(() => ctx.readProduct('apps/desktop/src/definitely-missing-product-700c8fbf0fd1.ts'), /expected an existing file/, 'kernel reader must reject missing product');
      const gitBundle = gitBundleScenarios.find(scenario => scenario.id === 'WIN-GIT-BUNDLE');
      assert.ok(gitBundle, 'native Git bundle scene must exist');
      assert.deepEqual(await gitBundle.run(ctx), { ok: true }, 'real native Git host works against fake spawn and filesystem');
      mkdirSync(join(ctx.universeRoot, 'src'), { recursive: true });
      writeFileSync(join(ctx.universeRoot, 'src', 'product.ts'), 'export const value = 17;\n');
      const seen = new Set<string>();
      const read = productReader(ctx.universeRoot, ctx.recorder, seen);
      assert.equal(read('src/product.ts'), 'export const value = 17;\n', 'reader returns product contents');
      assert.throws(() => read('src/missing.ts'), /expected an existing file/, 'missing product read must fail');
      assert.deepEqual([...seen], ['src/product.ts'], 'failed product read must not be recorded');
      ctx.recorder.event('fixtures.typecheck', { count: 5 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`fixture proof failed: ${String(error)}`, String(error));
    }
  },
}];
// GOAL-MAIN-TYPES-700C8FBF0FD1-PROOF — the five desktop sim test fixtures provide readProduct and pass TypeScript without TS2741.

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/win-git-bundle.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-git-worktree-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-INSTALL-OFFLINE-DOCUMENTS.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-mission-native.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-banner-badges.sim.test.ts',
] as const;
const READER_LINE = "readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()),";
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|\bany\b/u;
const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;

const nodeModulesSourceCache = new Map<string, ts.SourceFile | undefined>();

function checkRequiredProductType(): string | null {
  let text: string;
  try {
    text = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
  } catch {
    return `could not read ${TYPES_FILE}`;
  }
  if (!REQUIRED_CONTEXT_MEMBER.test(text)) {
    return `${TYPES_FILE} must keep required readProduct(path: string): string on SimWorldScenarioContext`;
  }
  return null;
}

function checkFixtures(): { file: string; problem: string | null }[] {
  return FIXTURES.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    if (!text.includes(READER_LINE)) {
      return { file, problem: 'expected the explicit readProduct member, observed none' };
    }
    const runAt = text.indexOf('scenario.run({');
    const readerAt = text.indexOf(READER_LINE);
    if (runAt < 0 || readerAt < 0 || readerAt < runAt) {
      return { file, problem: 'expected readProduct inside the scenario.run context object' };
    }
    const close = text.slice(readerAt + READER_LINE.length).indexOf('})');
    if (close < 0) {
      return { file, problem: 'expected the scenario.run context object to close' };
    }
    const runBlock = text.slice(runAt, readerAt + READER_LINE.length + close + 2);
    if (FORBIDDEN.test(runBlock)) {
      return { file, problem: 'forbidden type-escape token in scenario.run context' };
    }
    return { file, problem: null };
  });
}

function typecheckFixtures(): { ok: true; counts: { file: string; diagnostics: number }[] } | { ok: false; diff: string; reason: string } {
  const config = ts.readConfigFile(join(REPO_ROOT, 'tsconfig.json'), ts.sys.readFile);
  if (config.error) {
    return { ok: false, diff: 'Cannot read TypeScript configuration', reason: 'config-read-failed' };
  }
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, REPO_ROOT);
  if (parsed.errors.length !== 0) {
    return { ok: false, diff: 'Cannot parse TypeScript configuration', reason: 'config-parse-failed' };
  }
  const options: ts.CompilerOptions = { ...parsed.options, noEmit: true, incremental: false, composite: false };
  const baseHost = ts.createCompilerHost(options);
  const host: ts.CompilerHost = {
    ...baseHost,
    getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile) {
      if (fileName.includes('/node_modules/') && !shouldCreateNewSourceFile && nodeModulesSourceCache.has(fileName)) {
        return nodeModulesSourceCache.get(fileName);
      }
      const sf = baseHost.getSourceFile(fileName, languageVersion, onError, shouldCreateNewSourceFile);
      if (fileName.includes('/node_modules/')) {
        nodeModulesSourceCache.set(fileName, sf);
      }
      return sf;
    },
  };
  const program = ts.createProgram(
    FIXTURES.map((file) => join(REPO_ROOT, file)),
    options,
    host,
  );
  const counts: { file: string; diagnostics: number }[] = [];
  const errors: string[] = [];
  for (const file of FIXTURES) {
    const source = program.getSourceFile(join(REPO_ROOT, file));
    if (!source) {
      return { ok: false, diff: `Cannot read source file: ${file}`, reason: 'source-missing' };
    }
    const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
    counts.push({ file, diagnostics: diagnostics.length });
    for (const d of diagnostics) {
      errors.push(`${file}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    }
  }
  if (errors.length !== 0) {
    return {
      ok: false,
      diff: `TypeScript reported diagnostics for the five fixtures: ${errors.slice(0, 3).join(' | ')}`,
      reason: 'compiler-reported-diagnostics-in-fixtures',
    };
  }
  return { ok: true, counts };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-700C8FBF0FD1-PROOF',
    title: 'Five desktop sim test fixtures provide readProduct and pass TypeScript without TS2741',
    async run(ctx) {
      const readerProof = await productReaderScenarios[0]!.run(ctx);
      if (!readerProof.ok) return readerProof;

      // 1 · Verify the product contract was not weakened (readProduct remains required on SimWorldScenarioContext).
      const typeProblem = checkRequiredProductType();
      ctx.recorder.event('main-types.product-type', { file: TYPES_FILE, ok: typeProblem === null });
      if (typeProblem !== null) {
        return simWorldFailure(typeProblem, 'weakened-product-type');
      }

      // 2 · Run TypeScript with the repository tsconfig over all five fixtures and confirm zero diagnostics.
      const checked = typecheckFixtures();
      if (!checked.ok) {
        ctx.recorder.event('main-types.typecheck', { ok: false, reason: checked.reason });
        return simWorldFailure(checked.diff, checked.reason);
      }
      for (const row of checked.counts) {
        ctx.recorder.event('main-types.typecheck', row);
      }

      // 3 · Verify all five fixtures declare explicit readProduct inside scenario.run without forbidden type escapes.
      const rows = checkFixtures();
      const failed = rows.filter((row) => row.problem !== null);
      for (const row of failed) {
        ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
      }
      if (failed.length !== 0) {
        return simWorldFailure(
          failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
          'missing-read-product-in-fixtures',
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 1 });
      return { ok: true };
    },
  },
];
