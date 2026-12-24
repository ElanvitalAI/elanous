import { expect, test } from 'bun:test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { handWorktreeAgeGc } from '../hand-workspace/cli.js';
import { liveHandWtAgeDeps } from './hand-wt-age.js';

// This test uses the real ps and /proc, but limits cleanup to the two children it starts.
test.skipIf(process.platform !== 'linux')('next host pass reports a real process after its cwd is removed, without stopping either process', async () => {
  const home = mkdtempSync(join(tmpdir(), 'removed-cwd-live-'));
  const root = join(home, 'hands'), gone = join(home, 'gone'), live = join(home, 'live');
  for (const path of [root, gone, live]) mkdirSync(path);
  const children: ChildProcess[] = [];
  const start = async (cwd: string) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd, stdio: 'ignore' });
    children.push(child);
    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    return child;
  };
  try {
    const removed = await start(gone), kept = await start(live);
    const at = { home, root, host: 'proof-host', deps: { ...liveHandWtAgeDeps, busyPaths: () => [] } };
    const pass = async () => {
      let output = '';
      const original = process.stdout.write;
      process.stdout.write = ((chunk: string | Uint8Array) => { output += String(chunk); return true; }) as typeof process.stdout.write;
      try { await handWorktreeAgeGc({ json: true, hqHost: 'hq' }, at); } finally { process.stdout.write = original; }
      return JSON.parse(output).removedCwd as { processes: Array<{ host: string; pid: number; owner: string; ageSeconds: number }> };
    };
    const before = await pass();
    expect(before.processes.some(p => p.pid === removed.pid || p.pid === kept.pid)).toBe(false);
    rmSync(gone, { recursive: true });
    const after = await pass();
    const found = after.processes.filter(p => p.pid === removed.pid);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ host: 'proof-host', pid: removed.pid, owner: userInfo().username });
    expect(Number.isInteger(found[0]!.ageSeconds)).toBe(true);
    expect(Math.sign(found[0]!.ageSeconds)).not.toBe(-1);
    expect(after.processes.some(p => p.pid === kept.pid)).toBe(false);
    expect(removed.exitCode).toBeNull();
    expect(removed.signalCode).toBeNull();
    expect(kept.exitCode).toBeNull();
    expect(kept.signalCode).toBeNull();
    process.kill(removed.pid!, 0);
    process.kill(kept.pid!, 0);
  } finally {
    await Promise.all(children.map(child => new Promise<void>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) { resolve(); return; }
      child.once('exit', () => resolve());
      if (!child.kill()) resolve();
    })));
    rmSync(home, { recursive: true, force: true });
  }
}, 30_000);
