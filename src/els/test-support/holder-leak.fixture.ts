// Not a test of its own: test-holder-cleanup.test.ts runs this file as a separate test process. It starts a real els server and one pane,
// leaves the server, the pane holder and the program in the pane running on purpose, and then passes, fails or hangs.
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { simCli } from '../../ux-sim/in-process-cli.js';
import { holderMetaPath } from '../holder.js';

test('leaves a holder behind', async () => {
  const state = process.env.HOLDER_LEAK_STATE!, mode = process.env.HOLDER_LEAK_MODE;
  let text = '';
  const cli = (args: string[], more: object = {}) => simCli(['side', ...args], { mode: 'spawn', allowPaths: [['side']], stateRoot: state, cwd: state,
    env: { NODE_ENV: 'development', HERDR_ENV: '' }, ...more });
  void cli(['serve'], { timeoutMs: 600_000, onStdout: (chunk: string) => { text += chunk; } });
  for (let i = 0; i < 400 && !text.includes('listening on'); i += 1) await Bun.sleep(50); // the server says in its own output when it takes calls; 20 s at most
  const made = await cli(['new', '--ws', 'HQ', '--cwd', state, '--', 'cat']);
  expect(made.exitCode, made.stderr).toBe(0);
  const pane = (JSON.parse(made.stdout) as { pane: string }).pane;
  let program = 0;
  for (let i = 0; i < 200 && !program; i += 1) {
    try { program = (JSON.parse(readFileSync(holderMetaPath(state, pane), 'utf8')) as { pid: number }).pid; } catch { await Bun.sleep(50); } // the holder writes its file after the pane is open: the file is the signal
  }
  // The ledger names the program in the pane; the holder is its parent.
  const ps = (field: string, pid: number) => Bun.spawnSync(['ps', '-ww', '-o', `${field}=`, '-p', String(pid)]).stdout.toString().trim();
  const holder = Number(ps('ppid', program));
  expect(ps('args', holder)).toContain('holder-main.ts');
  const left = { holder, program, server: Number(/\(pid (\d+)\)/.exec(text)?.[1]) };
  writeFileSync(`${state}/left.json`, JSON.stringify(left));
  if (mode === 'hang') await new Promise(() => {});
  for (const pid of Object.values(left)) process.kill(pid, 0); // nobody stopped them: this process ends while all three run
  expect(mode).toBe('pass');
}, 600_000);
