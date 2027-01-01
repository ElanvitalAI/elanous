// Exercise the real ELS entry points with fake devices rooted in the SimKit universe.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runElanSimFile } from '../../elan-sim/run.js';
import type { SimWorldScenario } from '../types.js';

const root = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-SIM-ELS-KEY',
  title: 'Selected Elan simulation, remote title fallback and side UI lint',
  async run(ctx) {
    const fail = (diff: string) => ({ ok: false as const, diff });
    const tmp = join(ctx.universeRoot, 'tmp');
    mkdirSync(tmp, { recursive: true });
    const test = (file: string, expected: string) => {
      const result = spawnSync(process.execPath, ['test', file], {
        cwd: root, env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8', timeout: 20000,
      });
      const output = result.stderr + result.stdout;
      return result.status === 0 && output.includes(expected) && output.includes('0 fail')
        ? null : `${file}: exit ${result.status}, expected ${expected} / 0 fail: ${output.slice(-900)}`;
    };

    ctx.recorder.step('selected-seat-and-remote');
    // This file drives Ctrl+B I through the actual attach app and sim door. Its
    // fake local/remote devices, seat/title literals and zero-input assertions
    // live in the test and its temporary files are rooted under this universe.
    const attach = test('src/els/right-panel-attach.test.ts', '11 pass');
    if (attach) return fail(attach);
    ctx.recorder.event('attach.selected-and-remote', { exitCode: 0, tests: 11 });

    ctx.recorder.step('side-ui-lint-cli');
    // The CLI test spawns the real Commander path and checks literal 0/1 codes.
    const lint = test('src/cli/els-ui-lint.test.ts', '1 pass');
    if (lint) return fail(lint);
    ctx.recorder.event('lint.cli', { success: 0, failure: 1 });

    ctx.recorder.step('elan-engine');
    const result = await runElanSimFile(resolve(root, 'src/ux-sim/elan-sim/scenes/brd/BRD-RATE-VS-STOCK.yaml'), 'brd');
    if (result.receipt?.verdict !== 'pass') return fail(`BRD engine verdict: ${result.receipt?.verdict ?? result.errors.join('; ')}`);
    ctx.recorder.event('elan.engine', { seat: 'brd', verdict: 'pass' });

    ctx.recorder.step('focused-suites');
    for (const file of ['src/els/attach-app.test.ts', 'src/els/key-bindings.test.ts', 'src/cli/els-cli.test.ts', 'src/els/boundary.test.ts']) {
      const result = spawnSync(process.execPath, ['test', file], {
        cwd: root, env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8', timeout: 20000,
      });
      if (result.status !== 0 || !(result.stderr + result.stdout).includes('0 fail')) return fail(`${file}: exit ${result.status}: ${(result.stderr + result.stdout).slice(-900)}`);
    }
    ctx.recorder.event('focused.suites', { exitCode: 0 });
    return { ok: true };
  },
}];
