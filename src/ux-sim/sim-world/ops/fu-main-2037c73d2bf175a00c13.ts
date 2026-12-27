// Reproduce the recovered failure against the real CLI registration and its focused test.
import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTasksCommands } from '../../../cli/tasks-cli.js';
import { stateDirSourceForChild } from '../../../instance/state-dir-source.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-2037C73D2BF175A00C13',
  title: 'Recovery tasks CLI registration test reproduction',
  async run(ctx) {
    const source = readFileSync(join(repo, 'src/index.ts'), 'utf8');
    const program = new Command().name('elanous');
    registerTasksCommands(program, { taskStatePath: join(ctx.universeRoot, 'tasks.json') });
    const tasks = program.commands.find(c => c.name() === 'tasks');
    const names = tasks?.commands.map(c => c.name());
    const expected = ['parent-host-contract', 'work-order', 'preflight', 'green-sweep', 'cover', 'repair-outcomes', 'outcomes', 'doctor', 'list', 'map', 'hand', 'tag', 'hand-move', 'live-verified', 'close', 'parents', 'land-count', 'adopt-pr', 'adopt-runs', 'board', 'advance', 'show', 'rejudge', 'regate-run', 'repair-run', 'approve'];
    if (!source.includes('registerTasksCommands(program);') || source.includes(".command('task [args...]')") || !source.includes(".command('scheduler [args...]')") || !tasks?.aliases().includes('task') || JSON.stringify(names) !== JSON.stringify(expected) || tasks.commands.find(c => c.name() === 'map')?.commands[0]?.name() !== 'dry-run' || tasks.commands.find(c => c.name() === 'work-order')?.commands[0]?.name() !== 'build')
      return simWorldFailure('CLI registration differs from the literal contract', 'registration regression');
    const result = spawnSync(process.execPath, ['test', 'src/cli/tasks-cli.test.ts', '-t', 'index wires tasks instead of the retirement stub, and scheduler stays retired'], { cwd: repo, encoding: 'utf8', env: { ...process.env, HOME: ctx.universeRoot, ELANOUS_STATE_DIR: ctx.universeRoot, ELANOUS_STATE_DIR_SOURCE: stateDirSourceForChild(ctx.universeRoot) }, timeout: 60000 });
    ctx.recorder.event('focused-test', { status: result.status, output: (result.stdout + result.stderr).slice(-3000) });
    if (result.status !== 0 || !(result.stdout + result.stderr).includes('1 pass')) return simWorldFailure('focused recovery test did not pass', 'test regression');
    return { ok: true };
  },
}];
