import { strict as assert } from 'node:assert';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spyOn } from 'bun:test';
import { Command } from 'commander';
import { registerDoctorCommand } from '../../../cli/doctor-cli.js';
import type { WindowsPythonRun } from '../../../platform/windows-uv.js';

/** External Windows filesystem and uv process; the doctor CLI and the rest of the filesystem are real. */
async function firstInstall(code: 'EPERM' | 'EXDEV') {
  const home = fs.mkdtempSync(join(tmpdir(), 'arm-python-'));
  const root = join(home, '.local', 'share', 'elanous', 'python');
  const venv = join(root, 'venv');
  const uv = join(root, 'uv', '0.12.18', 'uv.exe');
  fs.mkdirSync(dirname(uv), { recursive: true });
  fs.writeFileSync(uv, 'uv');
  let moves = 0, heldAt = 0, stage = '';
  const run: WindowsPythonRun = (cmd, args) => {
    if (cmd === uv) {
      if (args[0] === '--version') return { code: 0, stdout: 'uv 0.12.18' };
      if (args[0] === 'venv') {
        fs.mkdirSync(join(args.at(-2)!, 'Scripts'), { recursive: true });
        fs.writeFileSync(join(args.at(-2)!, 'Scripts', 'python.exe'), 'new');
      }
      return { code: 0, stdout: '' };
    }
    return args[0] === '--version' ? { code: 0, stdout: 'Python 3.12.12' } : { code: 0, stdout: join(root, 'cpython') };
  };
  const realRename = fs.renameSync;
  const rename = spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (String(from).includes('.venv-staging-') && String(to) === venv) {
      stage = String(from);
      if (!heldAt) heldAt = performance.now();
      moves++;
      // The 120ms hold is independent of attempts; the original three refusals remain checked.
      if (code === 'EXDEV' || moves <= 3 || performance.now() - heldAt < 120)
        throw Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
    }
    return realRename(from, to);
  });
  const logs: string[] = [];
  try {
    assert.equal(fs.existsSync(venv), false);
    const program = new Command().exitOverride();
    registerDoctorCommand(program, {
      home, env: { NODE_ENV: 'test', LANG: 'ko', PATH: '' }, exists: fs.existsSync,
      platform: 'win32', arch: 'arm64', readiness: { platform: 'win32' },
      repositoryRoot: process.cwd(), readdir: () => [], runWindowsPython: run,
      userConfig: { registry: { discovery: { firecrawl: {} } } } as never,
      commandExists: () => true, discoverChromeBinary: () => null, loadNativeModule: () => false,
      localLlmInventory: async () => ({ nodes: [], models: [], at: 0, cached: false, warnings: [] }),
      out: { log: line => logs.push(line) }, setExitCode: () => {},
    });
    await program.parseAsync(['doctor', '--fix', '--yes', '--json'], { from: 'user' });
    const result = JSON.parse(logs.at(-1)!);
    const item = result.results.items.find((i: { id: string }) => i.id === 'python-managed');
    assert.ok(item, 'doctor did not run the Python repair');
    if (code === 'EPERM') {
      assert.equal(item.result, 'fixed');
      assert.equal(moves, 4);
      assert.equal(fs.readFileSync(join(venv, '.elanous-managed'), 'utf8'), '3.12.12');
    } else {
      assert.equal(moves, 1);
      assert.equal(item.result, 'failed');
      assert.match(item.reason, /^uv venv · \S+\.venv-staging-\S+ 를 제자리로 옮기지 못함 \(EXDEV\)/);
      assert.ok(item.reason.includes(stage));
      assert.equal(fs.existsSync(venv), false);
    }
  } finally {
    rename.mockRestore();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
export const heldFirstInstall = () => firstInstall('EPERM');
export const refusedFirstInstall = () => firstInstall('EXDEV');
