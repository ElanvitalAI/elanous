import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { facts } from './workdir-contract.sim.fixtures.js';
import { loadElanWorkdirPolicy, resolveElanWorkdirContract } from './workdir-contract.js';
import { startChildHarnessProcess, stopChildHarnessProcess } from './child-harness-process.js';

// This is intentionally a native receipt, never counted as Windows proof on Linux.
test.skipIf(process.platform !== 'win32')('native Job: literal argv, child exit code, abort kills a grandchild', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'capsule space 한글-'));
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const args = ['', '"quoted"', '$x; & echo literal', 'trailing\\'];
  try {
    const script = join(cwd, 'short cell.cjs');
    writeFileSync(script, 'console.log(JSON.stringify(process.argv.slice(2))); process.exitCode=7;');
    const child = startChildHarnessProcess([process.execPath, script, ...args], cwd, env);
    let out = '';
    child.stdout!.on('data', data => { out += data; });
    const code = await new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
    expect(code).toBe(7);
    expect(JSON.parse(out)).toEqual(args);
    writeFileSync(script, `const {spawn}=require('node:child_process');
const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
console.log(child.pid); setInterval(()=>{},1000);`);
    const owner = startChildHarnessProcess([process.execPath, script], cwd, env);
    const closed = new Promise(resolve => owner.once('close', resolve));
    let pid = 0;
    try {
      pid = await new Promise<number>((resolve, reject) => {
        let text = '';
        owner.stdout!.on('data', data => { text += data; if (text.includes('\n')) resolve(Number(text.trim())); });
        owner.once('error', reject);
        owner.once('close', () => reject(new Error('Job owner exited before grandchild readiness')));
      });
      await stopChildHarnessProcess(owner);
      await closed;
      // Job termination is asynchronous: wait for OS existence probes, never infer death from kill() alone.
      const deadline = Date.now() + 5000; // 출처: native readiness/probe bound; not a performance assertion.
      let alive = true;
      while (alive && Date.now() < deadline) {
        try { process.kill(pid, 0); await Bun.sleep(20); } catch { alive = false; }
      }
      expect(alive).toBe(false);
    } finally {
      await stopChildHarnessProcess(owner);
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
    }
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}, 30_000);

test('workdir policy preserves private PS7 discovery without inheriting unrelated environment', () => {
  const root = mkdtempSync(join(tmpdir(), 'capsule-win-env-'));
  try {
    const windows = { LOCALAPPDATA: 'C:\\Users\\fixture\\AppData\\Local', SystemRoot: 'C:\\Windows',
      ELANOUS_BUNDLED_PWSH_DIR: 'C:\\Elanous runtime\\pwsh', PROCESSOR_ARCHITECTURE: 'ARM64' };
    const contract = resolveElanWorkdirContract(facts({ stateRoot: root, parentEnv: { ...windows, UNRELATED_SECRET: 'drop-me' } }), loadElanWorkdirPolicy());
    expect(contract.env).toMatchObject(windows);
    expect(contract.env.UNRELATED_SECRET).toBeUndefined();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
