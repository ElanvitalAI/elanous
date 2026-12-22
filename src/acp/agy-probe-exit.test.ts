import { expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a probe still held when its starter exits does not outlive it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-probe-'));
  try {
    const pidFile = join(dir, 'pid'); const agy = join(dir, 'agy');
    writeFileSync(agy, `#!/bin/sh\necho $$ > ${pidFile}\nexec sleep 300\n`); chmodSync(agy, 0o755);
    const code = `const { probeAgyBin } = await import(${JSON.stringify(join(import.meta.dir, 'agy-bin-policy.ts'))});
      void probeAgyBin(${JSON.stringify(agy)}, 60000);
      while (!require('node:fs').existsSync(${JSON.stringify(pidFile)})) await Bun.sleep(20);
      await Bun.sleep(100); process.exit(0);`;
    expect(await Bun.spawn([process.execPath, '-e', code]).exited).toBe(0);
    expect(existsSync(pidFile)).toBe(true);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    await Bun.sleep(200);
    expect(() => process.kill(pid, 0)).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
