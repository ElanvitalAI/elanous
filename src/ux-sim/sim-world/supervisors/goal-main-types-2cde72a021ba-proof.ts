import assert from 'node:assert/strict';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import type { SimWorldScenario } from '../types.js';
import { acquireLockSync } from '../../../storage/file-lock.js';

const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-2CDE72A021BA-PROOF',
  title: 'Windows demo CLI checks actionable UIA events',
  async run(ctx) {
    const stateRoot = process.env.ELANOUS_STATE_DIR;
    if (!stateRoot) throw new Error('SimKit state directory unavailable');
    const release = acquireLockSync(join(stateRoot, 'main-types-2cde72a021ba.lock'), { staleMs: 600000, retryBusyMs: 100, maxTries: 2700, breakDeadHolder: true });
    try {
    const config = ts.readConfigFile(join(repo, 'tsconfig.json'), ts.sys.readFile);
    if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
    const options = ts.parseJsonConfigFileContent(config.config, ts.sys, repo);
    if (options.errors.length) throw new Error(ts.flattenDiagnosticMessageText(options.errors[0]!.messageText, '\n'));
    const file = join(repo, 'src/cli/recipe-cli.ts');
    const program = ts.createProgram([file], { ...options.options, incremental: false });
    const source = program.getSourceFile(file);
    if (!source) throw new Error('Could not read recipe CLI');
    const errors = program.getSemanticDiagnostics(source);
    assert.deepEqual(errors.map(d => ts.flattenDiagnosticMessageText(d.messageText, ' ')), [], 'recipe CLI semantic diagnostics');
    const expectRow = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors/goal-main-types-2cde72a021ba-proof.json'), 'utf8'));
    assert.equal(expectRow.entries['supervisors/GOAL-MAIN-TYPES-2CDE72A021BA-PROOF'].expect, 'green');

    const input = { goal: 'Open form', targetApp: 'OfficePortal', events: [{ seq: 1, kind: 'click', target: { role: 'button', name: 'Continue' }, frame: { app: 'OfficePortal', title: 'Welcome', width: 2, height: 2, pixels: Array(16).fill(7) } }] };
    const root = join(ctx.universeRoot, 'win-demo');
    const child = spawnElanousSync(['--config-dir', root, 'recipe', 'win-demo'], {
      stateDir: root, cwd: repo, input: JSON.stringify(input), encoding: 'utf8', timeout: 60000,
      env: { PATH: process.env.PATH, HOME: ctx.universeRoot, TMPDIR: ctx.universeRoot, NODE_ENV: 'test', ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' },
    });
    assert.equal(child.status, 0, `CLI failed: ${child.error?.message ?? child.stderr}`);
    const result = JSON.parse(child.stdout.toString());
    assert.equal(result.status, 'done');
    assert.equal(result.recipeSaved, true);
    assert.equal(result.recipe.steps[0].target.name, 'Continue');
    assert.equal(result.recipe.steps[0].frameSha256, '55965d6dba36c354eb46296f1211c783369cdab5658cd05835136be2e4a6f1df');
    ctx.recorder.event('win-demo.typecheck-and-cli', { status: result.status, saved: result.recipeSaved });
    return { ok: true };
    } finally { release(); }
  },
}];
