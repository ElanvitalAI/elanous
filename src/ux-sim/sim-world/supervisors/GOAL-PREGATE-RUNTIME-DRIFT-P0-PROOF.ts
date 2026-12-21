import { execFileSync } from 'node:child_process';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PREGATE-RUNTIME-DRIFT-P0-PROOF',
  title: 'Doctor detects stale and empty pregate copies against origin main',
  async run(ctx) {
    const origin = join(ctx.universeRoot, 'origin');
    const repo = join(ctx.universeRoot, 'hub.git');
    const runtime = join(ctx.universeRoot, 'runtime');
    const tools = join(origin, 'seat-state', 'RES', 'tools');
    mkdirSync(tools, { recursive: true });
    mkdirSync(runtime);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: origin });
    const publish = (content: string) => {
      writeFileSync(join(tools, 'pregate.py'), content);
      git('add', 'seat-state/RES/tools/pregate.py');
      git('-c', 'user.name=SimKit', '-c', 'user.email=sim@example.org', 'commit', '-qm', content);
    };
    git('init', '-q', '-b', 'main');
    publish('CORE_PROOF = 0');
    git('clone', '-q', '--bare', origin, repo);
    // Leave local main on the old hand copy. Doctor must discover and fetch the new tip.
    publish('CORE_PROOF = 1');

    const copy = join(runtime, 'pregate.py');
    const observe = async (input: string) => {
      const program = new Command().exitOverride();
      let exit = 0;
      let line = '';
      registerDoctorCommand(program, {
        out: { log: value => { line = value; } },
        setExitCode: code => { exit = code; },
      });
      await program.parseAsync(['doctor', 'pregate-runtime', '--repo', repo, '--runtime-dir', runtime], { from: 'user' });
      ctx.recorder.event('pregate-runtime', { input, exit, line });
      return [exit, line];
    };

    writeFileSync(copy, 'CORE_PROOF = 0');
    const stale = await observe('same-size stale copy');
    writeFileSync(copy, '');
    const empty = await observe('empty copy');
    unlinkSync(copy);
    const missing = await observe('missing copy');
    writeFileSync(copy, 'CORE_PROOF = 1');
    const current = await observe('current copy');
    git('-C', repo, 'remote', 'set-url', 'origin', join(ctx.universeRoot, 'offline'));
    const offline = await observe('unreachable origin');

    const actual = { stale, empty, missing, current, offline };
    const expected = {
      stale: [1, 'pregate runtime ≠ main: pregate.py drift 6880ac0d8d394664≠b7db89fc23fb65a0'],
      empty: [1, 'pregate runtime ≠ main: pregate.py drift e3b0c44298fc1c14≠b7db89fc23fb65a0'],
      missing: [1, 'pregate runtime ≠ main: pregate.py runtime-missing'],
      current: [0, 'pregate runtime = main (1 files)'],
      offline: [2, 'pregate runtime ≠ main: pregate.py unmeasured'],
    };
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      return simWorldFailure('Unexpected pregate runtime verdict', JSON.stringify({ actual, expected }));
    }
    return { ok: true };
  },
}];
