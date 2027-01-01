// GOAL-MAIN-TYPES-95E86DF7FE7B-PROOF — Typed network isolation keeps the no-local-engine scene green.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const sourceFile = 'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.ts';

const typedScene: SimWorldScenario = {
  id: 'GOAL-MAIN-TYPES-95E86DF7FE7B-TYPED-PROOF',
  title: 'Typed network isolation keeps the no-local-engine scene green',
  async run(ctx) {
    const repo = resolve(import.meta.dir, '../../../..');
    const source = await readFile(join(repo, sourceFile), 'utf8');
    assert.equal(source.includes("as typeof fetch"), false);
    assert.equal(source.includes('Object.assign('), true);
    assert.equal(source.includes('Parameters<typeof fetch.preconnect>'), true);

    const config = join(ctx.universeRoot, 'main-types.tsconfig.json');
    await Bun.write(config, JSON.stringify({
      extends: join(repo, 'tsconfig.json'),
      compilerOptions: { noEmit: true, typeRoots: [join(repo, 'node_modules/@types'), join(repo, 'node_modules')] },
      include: [join(repo, sourceFile)],
    }));
    const result = Bun.spawnSync([process.execPath, 'x', 'tsc', '-p', config, '--pretty', 'false'], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const output = `${result.stdout.toString()}${result.stderr.toString()}`;
    assert.equal(result.exitCode, 0, output);
    assert.equal(output.includes('TS2352'), false);
    ctx.recorder.event('main-types.fetch-contract', {
      compilerExit: result.exitCode,
      ts2352: false,
      sourceFile,
    });
    return { ok: true };
  },
};
import ts from 'typescript';
import { simWorldScenarios as voiceScenes } from '../desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const mainScene: SimWorldScenario = {
  id: 'GOAL-MAIN-TYPES-95E86DF7FE7B-PROOF',
  title: 'Voice scene fetch mock satisfies the real fetch contract',
  async run(ctx) {
    try {
      const path = 'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.ts';
      ctx.readProduct('apps/pwa/src/components/chat/ChatInput.tsx');
      const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
      if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
      const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
      assert.equal(parsed.errors.length, 0);
      const program = ts.createProgram([path], { ...parsed.options, noEmit: true });
      const source = program.getSourceFile(path);
      assert.ok(source, 'voice scene source is present');
      const diagnostics = ts.getPreEmitDiagnostics(program, source);
      assert.deepEqual(diagnostics.map(d => `${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`), []);
      ctx.recorder.event('voice.typecheck', { errors: diagnostics.length });
      const outcome = await voiceScenes[0]!.run(ctx);
      assert.deepEqual(outcome, { ok: true });

      const repo = resolve(import.meta.dir, '../../../..');
      const root = join(ctx.universeRoot, 'voice-fetch-types');
      mkdirSync(root, { recursive: true });
      const file = 'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.ts';
      const sourceText = readFileSync(join(repo, file), 'utf8');
      const start = sourceText.indexOf('      let requests = 0;');
      const end = sourceText.indexOf('\n      for (const [language, message]', start);
      if (start < 0 || end < 0) return simWorldFailure('voice fetch guard not found');
      const snippet = join(root, 'guard.ts');
      writeFileSync(snippet, `export {};\nconst fetch = globalThis.fetch;\n${sourceText.slice(start, end)}\n`);
      const types = spawnSync('bun', ['x', 'tsc', '--noEmit', '--skipLibCheck', '--module', 'preserve', '--moduleResolution', 'bundler', '--target', 'esnext', '--types', 'bun', '--typeRoots', join(repo, 'node_modules/@types'), snippet], { cwd: repo, encoding: 'utf8', timeout: 30000 });
      if (types.status !== 0) return simWorldFailure(`voice fetch type check failed: ${types.stdout} ${types.stderr}`);
      const test = spawnSync('bun', ['test', '--test-name-pattern', '^desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE$', 'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.sim.test.ts'], { cwd: repo, encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: root } });
    if (test.status !== 0 || !test.stderr.includes(' 1 pass') || !test.stderr.includes(' 0 fail')) return simWorldFailure(`voice scene test failed: ${test.stdout} ${test.stderr}`);
      const repeat = spawnSync('bun', ['test', '--test-name-pattern', '^desktop voice scene can run twice without leaking globals$', 'src/ux-sim/sim-world/desktop/VOICE-WITHOUT-A-LOCAL-ENGINE-SAYS-TYPE.sim.test.ts'], { cwd: repo, encoding: 'utf8', timeout: 30000, env: { ...process.env, TMPDIR: root } });
      if (repeat.status !== 0 || !repeat.stderr.includes(' 1 pass') || !repeat.stderr.includes(' 0 fail')) return simWorldFailure(`voice repeat test failed: ${repeat.stdout} ${repeat.stderr}`);
      ctx.recorder.event('voice.fetch-types', { checked: 1, failures: 0 });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(`voice scene proof failed: ${String(error)}`);
    }
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [mainScene, typedScene];
