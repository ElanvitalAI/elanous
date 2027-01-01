import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildPregateLightScript } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHECK-RUNS-THE-TESTS-BESIDE',
  title: 'The landing check runs importing tests beside changed files',
  async run(ctx) {
    const errors: string[] = [];
    for (const mode of ['new-red', 'main-red', 'delta-red', 'delta-main-red'] as const) {
      const repo = join(ctx.universeRoot, mode); mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      const put = (file: string, text: string) => { const p = join(repo, file); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); };
      git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
      put('package.json', '{"private":true}');
      put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
      put('src/conductor/graph-nodes.ts', 'export const value = 1;\n');
      const testFile = mode.startsWith('delta') ? 'src/conductor/unrelated-name.spec.ts' : 'src/conductor/unrelated-name.test.ts';
      put(testFile, "import { test, expect } from 'bun:test';\nimport { value } from './graph-nodes';\ntest('neighbor checks value', () => expect(value).toBe(1));\n" + (mode.endsWith('main-red') ? "test('already red', () => expect(1).toBe(2));\n" : ''));
      // The real import-graph implementation is external to this miniature checkout.
      if (mode.startsWith('delta')) {
        const sourceRoot = process.cwd();
        const { symlinkSync } = await import('node:fs');
        symlinkSync(join(sourceRoot, 'src/self-implement'), join(repo, 'src/self-implement'), 'dir');
      }
      git('add', '-A'); git('commit', '-qm', 'main'); const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
      put('src/conductor/graph-nodes.ts', 'export const value = 1; // parent change\n');
      git('add', '-A'); git('commit', '-qm', 'parent'); const parent = git('rev-parse', 'HEAD');
      put('src/conductor/graph-nodes.ts', `export const value = ${mode === 'new-red' || mode === 'delta-red' ? 2 : 1}; // PR change\n`);
      git('add', '-A'); git('commit', '-qm', 'pr');
      const delta = mode.startsWith('delta') ? { parentHead: parent, measuredMain: main, parentLane: 'fixture', parentDigest: 'fixture', files: ['src/conductor/graph-nodes.ts'], focused: [] } : null;
      const result = spawnSync(process.execPath, ['-e', buildPregateLightScript(null, delta)], { cwd: repo, encoding: 'utf8', env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } });
      const match = /__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(result.stdout ?? '');
      if (!match?.[1]) { errors.push(`${mode}: missing receipt ${result.stderr}`); continue; }
      const receipt = JSON.parse(match[1]);
      ctx.recorder.event('neighbor.' + mode, { failure: receipt.failure, focused: receipt.focused, baseline: receipt.focusedBaseline });
      if (mode.startsWith('delta') && receipt.deltaParent !== parent) errors.push(`${mode}: delta path was not used: ${JSON.stringify(receipt)}`);
      if ((mode === 'new-red' || mode === 'delta-red') && (receipt.failure !== 'focused' || JSON.stringify(receipt.focusedBaseline?.newRed) !== JSON.stringify([`${testFile} > neighbor checks value`]))) errors.push(`${mode}: expected focused failure for the existing importing test`);
      if (mode.endsWith('main-red') && (receipt.failure !== null || JSON.stringify(receipt.focusedBaseline?.preexisting) !== JSON.stringify([`${testFile} > already red`]))) errors.push(`${mode}: expected only the preexisting failure to be subtracted`);
    }
    // A policy file is read by no import: the test that every settable value stands in its file runs with it, and never replaces the test of changed code.
    for (const mode of ['policy-red', 'policy-green', 'policy-and-untested-code'] as const) {
      const repo = join(ctx.universeRoot, mode); mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      const put = (file: string, text: string) => { const p = join(repo, file); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); };
      git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
      put('package.json', '{"private":true}'); put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n');
      put('graphs/policies/slots.yaml', 'slots: 4\n'); put('src/conductor/lonely.ts', 'export const one = 1;\n');
      put('src/kit/ops-values/ops-values.test.ts', "import { test, expect } from 'bun:test';\nimport { readFileSync } from 'node:fs';\ntest('every key exists', () => expect(readFileSync('graphs/policies/slots.yaml', 'utf8')).toContain('slots:'));\n");
      git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      put('graphs/policies/slots.yaml', mode === 'policy-red' ? 'room: 4\n' : 'slots: 5\n');
      if (mode === 'policy-and-untested-code') put('src/conductor/lonely.ts', 'export const one = 2;\n');
      git('add', '-A'); git('commit', '-qm', 'pr');
      const result = spawnSync(process.execPath, ['-e', buildPregateLightScript(null, null)], { cwd: repo, encoding: 'utf8', env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } });
      const receipt = JSON.parse(/__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(result.stdout ?? '')?.[1] ?? '{}') as { failure?: string | null; focused?: string[] };
      const want = { 'policy-red': 'focused', 'policy-green': null, 'policy-and-untested-code': 'no-focused-stage' }[mode];
      if (receipt.failure !== want || !receipt.focused?.includes('src/kit/ops-values/ops-values.test.ts')) errors.push(`${mode}: ${JSON.stringify({ failure: receipt.failure, focused: receipt.focused, want })}`);
    }
    // package.json is read by no import either: the test of what customers install runs with a change of it.
    for (const mode of ['list-red', 'list-green', 'list-and-untested-code'] as const) {
      const repo = join(ctx.universeRoot, mode); mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      const put = (file: string, text: string) => { const p = join(repo, file); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); };
      const listTest = 'src/version/customer-package-files.test.ts', list = (...files: string[]) => put('package.json', JSON.stringify({ private: true, files }));
      git('init', '-qb', 'main'); git('config', 'user.name', 'SimKit'); git('config', 'user.email', 'simkit@example.invalid');
      list('src', '!src/worlds/**'); put('scripts/ci-typecheck-changed.ts', 'process.exit(0);\n'); put('src/conductor/lonely.ts', 'export const one = 1;\n');
      put(listTest, "import { test, expect } from 'bun:test';\nimport { readFileSync } from 'node:fs';\ntest('the worlds stay out', () => expect(readFileSync('package.json', 'utf8')).toContain('!src/worlds/**'));\n");
      git('add', '-A'); git('commit', '-qm', 'main'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
      if (mode === 'list-red') list('src'); else list('src', 'bin', '!src/worlds/**');
      if (mode === 'list-and-untested-code') put('src/conductor/lonely.ts', 'export const one = 2;\n');
      git('add', '-A'); git('commit', '-qm', 'pr');
      const result = spawnSync(process.execPath, ['-e', buildPregateLightScript(null, null)], { cwd: repo, encoding: 'utf8', env: { ...process.env, CLAUDECODE: undefined, AGENT: undefined, REPL_ID: undefined } });
      const receipt = JSON.parse(/__GATE_DESK_PREGATE_BEGIN__\r?\n(.+)\r?\n__GATE_DESK_PREGATE_END__/u.exec(result.stdout ?? '')?.[1] ?? '{}') as { failure?: string | null; focused?: string[] };
      const want = { 'list-red': 'focused', 'list-green': null, 'list-and-untested-code': 'no-focused-stage' }[mode];
      if (receipt.failure !== want || !receipt.focused?.includes(listTest)) errors.push(`${mode}: ${JSON.stringify({ failure: receipt.failure, focused: receipt.focused, want })}`);
    }
    return errors.length ? { ok: false, reason: errors.join('; '), diff: errors.join('; ') } : { ok: true };
  },
}];
