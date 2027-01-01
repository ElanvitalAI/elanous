// MAIN-TYPES-AA1C2B9F8080-REST-REMAINING — All five desktop sim-world fixtures provide readProduct without type escapes
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { productReader } from '../product-files.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

import * as ts from 'typescript';
import { simWorldScenarios as practiceScenes } from '../desktop/practice-pc-fallback.js';

const fixtures = [
  'office-helpdesk-driver-reinstall.sim.test.ts',
  'onboard-elevate-wsl.sim.test.ts',
  'practice-pc-fallback.sim.test.ts',
  'release-sign-notarize-receipt.sim.test.ts',
  'rtcu-chat-voice-screen-repair-entry.sim.test.ts',
] as const;


const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const FIXTURES = [
  'src/ux-sim/sim-world/desktop/office-helpdesk-driver-reinstall.sim.test.ts',
  'src/ux-sim/sim-world/desktop/onboard-elevate-wsl.sim.test.ts',
  'src/ux-sim/sim-world/desktop/practice-pc-fallback.sim.test.ts',
  'src/ux-sim/sim-world/desktop/release-sign-notarize-receipt.sim.test.ts',
  'src/ux-sim/sim-world/desktop/rtcu-chat-voice-screen-repair-entry.sim.test.ts',
] as const;

const TYPES_FILE = 'src/ux-sim/sim-world/types.ts';
const REQUIRED_CONTEXT_MEMBER = /export\s+interface\s+SimWorldScenarioContext\b[\s\S]*?\breadProduct\s*\(\s*path\s*:\s*string\s*\)\s*:\s*string\s*;/u;
const FORBIDDEN = /\bas\s+unknown\s+as\b|@ts-ignore|\bany\b/u;

function fixtureRows(): { file: string; problem: string | null }[] {
  return FIXTURES.map((file) => {
    let text: string;
    try {
      text = readFileSync(join(REPO_ROOT, file), 'utf8');
    } catch {
      return { file, problem: 'could not read the fixture file' };
    }
    const runAt = text.search(/(?:scenario|simWorldScenarios\[0\]!|scene)\.run\(\{/u);
    if (runAt < 0) return { file, problem: 'expected scenario.run({ ... }) call' };
    const closeAt = text.indexOf('})', runAt);
    if (closeAt < 0) return { file, problem: 'expected scenario.run({ ... }) context object to close' };
    const runBlock = text.slice(runAt, closeAt + 2);
    if (!/\breadProduct\s*:/.test(runBlock)) return { file, problem: 'expected readProduct inside scenario.run context' };
    if (FORBIDDEN.test(runBlock)) return { file, problem: 'forbidden type-escape token in scenario.run context' };
    return { file, problem: null };
  });
}

type TypecheckOutcome =
  | { ok: true; status: number; ours: number; theirs: number; output: string }
  | { ok: false; reason: string; diff: string; status?: number; ours?: number; theirs?: number; output?: string };

let cachedTypecheck: TypecheckOutcome | null = null;

function runFixtureTypecheck(universeRoot: string): TypecheckOutcome {
  if (cachedTypecheck !== null) return cachedTypecheck;
  mkdirSync(universeRoot, { recursive: true });
  const project = join(universeRoot, 'tsconfig.main-types-aa1c2b9f8080-rest-remaining.json');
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
    cachedTypecheck = { ok: false, reason: `the repository compiler is missing: ${tsgo}`, diff: 'compiler-missing' };
    return cachedTypecheck;
  }
  const result = spawnSync(tsgo, ['--project', project, '--noEmit', '--pretty', 'false'], {
    cwd: REPO_ROOT, encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.signal || result.status === null) {
    cachedTypecheck = {
      ok: false,
      reason: `compiler did not complete: ${result.error?.message ?? result.signal ?? 'unknown'}`,
      diff: 'compiler-did-not-complete',
    };
    return cachedTypecheck;
  }
  const output = String(result.stdout ?? '') + String(result.stderr ?? '');
  const lines = output.split(/\r?\n/u).filter((line) => line.includes('error TS'));
  const ours = lines.filter((line) => FIXTURES.some((file) => line.startsWith(`${file}(`)));
  const theirs = lines.filter((line) => !FIXTURES.some((file) => line.startsWith(`${file}(`)));
  const summary = lines.slice(0, 8).join(' | ').slice(0, 2000);
  if (ours.length > 0) {
    cachedTypecheck = {
      ok: false,
      reason: `repository compiler reported diagnostics for the five fixtures: ${ours.slice(0, 3).join(' | ')}`,
      diff: 'compiler-reported-diagnostics-in-fixtures',
      status: result.status,
      ours: ours.length,
      theirs: theirs.length,
      output: summary,
    };
    return cachedTypecheck;
  }
  cachedTypecheck = { ok: true, status: result.status, ours: ours.length, theirs: theirs.length, output: summary };
  return cachedTypecheck;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MAIN-TYPES-AA1C2B9F8080-REST-REMAINING',
    title: 'All five desktop sim-world fixtures provide readProduct without type escapes',
    async run(ctx) {
    const root = resolve(import.meta.dir, '../../../..');
    for (const fixture of fixtures) {
      const path = join(root, 'src/ux-sim/sim-world/desktop', fixture);
      const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
      const argumentsFound: ts.ObjectLiteralExpression[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'run' && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
          argumentsFound.push(node.arguments[0]);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      assert.ok(argumentsFound.length > 0, `${fixture}: expected at least one literal scene context`);
      for (const context of argumentsFound) {
      const argumentsFound = [context];
      assert.equal(argumentsFound.length, 1, `${fixture}: expected one literal scene context`);
      const argument = argumentsFound[0];
      assert.ok(argument);
      const read = argument.properties.find(property => ts.isPropertyAssignment(property)
        && ts.isIdentifier(property.name) && property.name.text === 'readProduct');
      assert.ok(read && ts.isPropertyAssignment(read) && ts.isCallExpression(read.initializer)
        && ts.isIdentifier(read.initializer.expression) && read.initializer.expression.text === 'productReader',
      `${fixture}: scene context must use productReader`);
      }
    }
    ctx.recorder.event('fixture-readers-wired', { count: fixtures.length });

    const typesPath = join(root, 'src/ux-sim/sim-world/types.ts');
    const types = ts.createSourceFile(typesPath, readFileSync(typesPath, 'utf8'), ts.ScriptTarget.Latest, true);
    const contract = types.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === 'SimWorldScenarioContext');
    assert.ok(contract && ts.isInterfaceDeclaration(contract));
    const readMethod = contract.members.find(member => ts.isMethodSignature(member)
      && ts.isIdentifier(member.name) && member.name.text === 'readProduct');
    assert.ok(readMethod && ts.isMethodSignature(readMethod) && !readMethod.questionToken,
      'the context still requires readProduct');

    const checkout = join(ctx.universeRoot, 'synthetic-checkout');
    mkdirSync(checkout, { recursive: true });
    writeFileSync(join(checkout, 'product.json'), '{"name":"synthetic"}\n');
    const seen = new Set<string>();
    const readProduct = productReader(checkout, ctx.recorder, seen);
    assert.equal(readProduct('product.json'), '{"name":"synthetic"}\n');
    assert.deepEqual([...seen], ['product.json']);
    assert.throws(() => readProduct('missing.json'), /product file expected an existing file/);
    assert.throws(() => readProduct('../outside'), /product file expected a checkout-relative path/);
    const practice = practiceScenes[0];
    assert.ok(practice);
    const outcome = await practice.run({ ...ctx, world: 'desktop', scenarioId: practice.id, readProduct });
    assert.deepEqual(outcome, { ok: true });
    ctx.recorder.event('synthetic-reader-and-existing-scene', { files: seen.size });
      let typesText: string;
      try {
        typesText = readFileSync(join(REPO_ROOT, TYPES_FILE), 'utf8');
      } catch {
        return simWorldFailure(`could not read ${TYPES_FILE}`, 'weakened-product-type');
      }
      if (!REQUIRED_CONTEXT_MEMBER.test(typesText)) {
        return simWorldFailure(`${TYPES_FILE} must keep required readProduct(path: string): string on SimWorldScenarioContext`, 'weakened-product-type');
      }

      const reader = productReader(REPO_ROOT, ctx.recorder, new Set());
      const packageJson = reader('package.json');
      assert.equal(packageJson.includes('"name"'), true, 'productReader reads package.json');
      assert.throws(
        () => reader('product-file-that-does-not-exist.json'),
        /product file expected an existing file/,
        'a failed product read must throw instead of returning empty success',
      );

      const rows = fixtureRows();
      const failed = rows.filter((row) => row.problem !== null);
      for (const row of failed) ctx.recorder.event('main-types.fixture', { file: row.file, problem: row.problem });
      if (failed.length > 0) {
        return simWorldFailure(
          failed.map((row) => `${row.file}: ${row.problem}`).join(' · '),
          'missing readProduct in desktop sim fixtures',
        );
      }

      const tc = runFixtureTypecheck(ctx.universeRoot);
      if (tc.status !== undefined) {
        ctx.recorder.event('main-types.typecheck', {
          status: tc.status, ours: tc.ours, theirs: tc.theirs, output: tc.output,
        });
      }
      if (!tc.ok) return simWorldFailure(tc.reason, tc.diff);
      return { ok: true };
    },
  },
];
