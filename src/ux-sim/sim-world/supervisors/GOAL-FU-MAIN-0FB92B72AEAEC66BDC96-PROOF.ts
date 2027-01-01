import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const repo = resolve(import.meta.dir, '../../../..');
const description = 'Elanous Side (els) — workspaces, tabs and panes in one screen; the command is `els`. In a terminal, bare `els` opens the whole screen.';
const normalize = (s: string) => s.replace(/\s+/g, ' ');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0FB92B72AEAEC66BDC96-PROOF',
  title: 'The real help screens and their complete regression test agree',
  async run(ctx) {
    const state = join(ctx.universeRoot, 'help-state');
    mkdirSync(state, { recursive: true });
    for (const args of [['side', '--help'], ['--help']]) {
      const result = await simCli(args, { mode: 'spawn', allowPaths: [[], ['side']], stateRoot: state, cwd: state, env: { NODE_ENV: 'development', COLUMNS: '300' } });
      const text = normalize(result.stdout);
      ctx.recorder.event('cli.help', { args, exitCode: result.exitCode, hasDescription: text.includes(description) });
      if (result.exitCode !== 0 || !text.includes(description)) return simWorldFailure(`CLI help failed for ${args.join(' ')}: exit ${result.exitCode}, output ${JSON.stringify(result.stdout.slice(0, 300))}`);
      if (args.length === 1 && !text.includes('rtcu Realtime computer use (screen hand and supervisor KPIs)')) return simWorldFailure('Root help does not contain the literal rtcu command');
    }
    // Execute the real regression test: it owns the independent complete-screen literals.
    // Requiring a pass count prevents a renamed/filtered-out test from appearing green.
    const child = Bun.spawn([process.execPath, 'test', 'src/cli/els-cli.test.ts', '-t', 'both help screens'], {
      cwd: repo, env: { ...process.env, TMPDIR: state }, stdout: 'pipe', stderr: 'pipe',
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = stdout + '\n' + stderr;
    ctx.recorder.event('regression.test', { exitCode: code, passed: /\b1 pass\b/.test(output), failed: /\b0 fail\b/.test(output) });
    if (code !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) return simWorldFailure('Complete-screen regression test did not pass', output.slice(-3000));
    return { ok: true };
  },
}];
