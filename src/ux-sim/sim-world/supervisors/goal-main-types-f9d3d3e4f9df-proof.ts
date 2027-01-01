import assert from 'node:assert/strict';
import { desktopTestContext } from '../desktop/test-context.js';
import { simWorldScenarios as gitScenarios } from '../desktop/win-git-bundle.js';
// GOAL-MAIN-TYPES-F9D3D3E4F9DF-PROOF — all 5 desktop sim-world test fixtures provide readProduct and pass tsgo without TS2741.
import ts from 'typescript';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/win-git-bundle.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-git-worktree-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-INSTALL-OFFLINE-DOCUMENTS.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-mission-native.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-banner-badges.sim.test.ts',
] as const;
const READER_MEMBER = "readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()),";
const FORBIDDEN_ESCAPE = /\bas\s+unknown\s+as\s+SimWorldScenarioContext(?![\[.])|\bas\s+(?:any|never)\b|:\s*any\b|@ts-ignore|@ts-expect-error/u;
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|@ts-expect-error|@ts-nocheck|\bany\b/u;
const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;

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
    if (FORBIDDEN_ESCAPE.test(text)) {
      return { file, problem: 'forbidden type-escape token (any / as unknown as / @ts-ignore)' };
    }
    if (!text.includes(READER_MEMBER)) {
      return { file, problem: 'expected the real productReader on SimWorldScenarioContext' };
    }
    const readProductLines = text.split(/\r?\n/u).filter((line) => /\breadProduct\s*:/.test(line));
    if (readProductLines.length === 0) {
      return { file, problem: 'expected explicit readProduct member, observed none' };
    }
    if (readProductLines.some((line) => FORBIDDEN.test(line))) {
      return { file, problem: 'forbidden type-escape token on readProduct (any / as unknown as / @ts-ignore / @ts-expect-error / @ts-nocheck)' };
    }
    return { file, problem: null };
  });
}

const TARGET_FILES = [
  'src/ux-sim/sim-world/desktop/win-git-bundle.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-git-worktree-scene.sim.test.ts',
  'src/ux-sim/sim-world/desktop/WIN-INSTALL-OFFLINE-DOCUMENTS.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-mission-native.sim.test.ts',
  'src/ux-sim/sim-world/desktop/win-native-banner-badges.sim.test.ts',
] as const;

const FORBIDDEN_ESCAPES = [
  /\bas\s+any\b/,
  /:\s*any\b/,
  /\bas\s+unknown\s+as\s+SimWorldScenarioContext\b(?!\[)/,
  /@ts-ignore/,
  /@ts-expect-error/,
  /\bas\s+never\b/,
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-MAIN-TYPES-F9D3D3E4F9DF-PROOF',
    title: 'All 5 desktop sim-world test fixtures provide readProduct and pass tsgo without TS2741',
    engines: ['legacy'],
    async run(ctx) {
      // 1 · Verify the product contract was not weakened (readProduct remains required on SimWorldScenarioContext).
      const typeProblem = checkRequiredProductType();
      ctx.recorder.event('main-types.product-type', { file: TYPES_FILE, ok: typeProblem === null });
      if (typeProblem !== null) {
        return simWorldFailure(typeProblem, 'weakened-product-type');
      }

      // 2 · Run the repository compiler (tsgo) with the repository tsconfig over the five fixtures.
      mkdirSync(ctx.universeRoot, { recursive: true });
      const project = join(ctx.universeRoot, 'tsconfig.goal-main-types-f9d3d3e4f9df.json');
      const config = {
        extends: join(REPO_ROOT, 'tsconfig.json'),
        compilerOptions: {
          typeRoots: [join(REPO_ROOT, 'node_modules/@types'), join(REPO_ROOT, 'node_modules')],
        },
        include: [],
        files: FIXTURES.map((file) => join(REPO_ROOT, file)),
      };
      writeFileSync(project, JSON.stringify(config));
      const tsgo = join(REPO_ROOT, 'node_modules', '.bin', 'tsgo');
      if (!existsSync(tsgo)) {
        return simWorldFailure(`the repository compiler is missing: ${tsgo}`, 'compiler-missing');
      }
      const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 120000,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (result.error || result.signal || result.status === null) {
        return simWorldFailure(
          `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
          'compiler-did-not-complete',
        );
      }
      const output = String(result.stdout ?? '') + String(result.stderr ?? '');
      const lines = output.split(/\r?\n/u).filter((line) => line.includes('error TS'));
      if (result.status !== 0 && lines.length === 0) {
        return simWorldFailure(
          `compiler exited with status ${result.status} without TS diagnostics: ${output.trim().slice(0, 300) || 'no output'}`,
          'compiler-exited-nonzero-without-diagnostics',
        );
      }
      const ours = lines.filter((line) => FIXTURES.some((file) => line.startsWith(`${file}(`)));
      const theirs = lines.filter((line) => !FIXTURES.some((file) => line.startsWith(`${file}(`)));
      ctx.recorder.event('main-types.typecheck', {
        status: result.status,
        ours: ours.length,
        theirs: theirs.length,
        output: ours.slice(0, 5).join(' | ').slice(0, 2000),
      });
      if (ours.length !== 0) {
        return simWorldFailure(
          `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
          'compiler-reported-diagnostics-in-fixtures',
        );
      }

      // 3 · Verify all five fixtures declare explicit readProduct without forbidden type escapes.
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

      {
      const repo = resolve(import.meta.dir, '../../../..');
      const tsconfigPath = join(repo, 'tsconfig.json');
      const config = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
      if (config.error) {
        return simWorldFailure(`tsconfig unreadable: ${ts.flattenDiagnosticMessageText(config.error.messageText, ' ')}`, 'tsconfig unreadable');
      }
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
      if (parsed.errors.length > 0) {
        return simWorldFailure(`tsconfig invalid: ${parsed.errors.map(e => ts.flattenDiagnosticMessageText(e.messageText, ' ')).join('; ')}`, 'tsconfig invalid');
      }
      if (parsed.options.strict !== true) {
        return simWorldFailure(`tsconfig strict=${String(parsed.options.strict)} !== true`, 'compiler settings weakened');
      }

      const typesText = readFileSync(join(repo, 'src/ux-sim/sim-world/types.ts'), 'utf8');
      if (!typesText.includes('readProduct(path: string): string;')) {
        return simWorldFailure('SimWorldScenarioContext.readProduct signature missing or weakened', 'product type weakened');
      }

      for (const rel of TARGET_FILES) {
        const text = readFileSync(join(repo, rel), 'utf8');
        for (const pattern of FORBIDDEN_ESCAPES) {
          if (pattern.test(text)) {
            return simWorldFailure(`${rel} matched forbidden escape ${pattern.source}`, 'type escape used');
          }
        }
      }

      const absFiles = TARGET_FILES.map(rel => resolve(repo, rel));
      const program = ts.createProgram(absFiles, { ...parsed.options, noEmit: true });
      const errors: string[] = [];
      for (let i = 0; i < absFiles.length; i++) {
        const file = absFiles[i]!;
        const rel = TARGET_FILES[i]!;
        const source = program.getSourceFile(file);
        if (!source) {
          errors.push(`${rel}: missing from TypeScript program`);
          continue;
        }
        const diagnostics = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
        for (const d of diagnostics) {
          errors.push(`${rel}: TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
        }
      }
      if (errors.length > 0) {
        ctx.recorder.event('typecheck-failed', { count: errors.length, first: errors[0] });
        return simWorldFailure(errors.join('\n'), errors[0]);
      }

      ctx.recorder.event('typecheck-passed', { files: TARGET_FILES.length, strict: true });
      }
    const scenario = gitScenarios.find(item => item.id === 'WIN-GIT-BUNDLE');
    assert.ok(scenario, 'bundled Git scene must exist');
    const context = desktopTestContext(scenario.id, ctx.recorder);
    const path = 'apps/desktop/src/first-run-win-native.ts';
    const source = ctx.readProduct(path);
    assert.ok(source.includes('createNativeHost'), 'real desktop product file must be read');
    assert.equal(context.readProduct(path), source, 'test context must read the real product file');
    assert.throws(
      () => context.readProduct('missing-product-MAIN-TYPES-F9D3D3E4F9DF'),
      /product file expected an existing file/,
      'a failed product read must not be reported as success',
    );
    assert.deepEqual(await scenario.run(context), { ok: true });
    ctx.recorder.event('desktop.context.proved', { scenario: scenario.id });
      return { ok: true };
    },
  },
];
