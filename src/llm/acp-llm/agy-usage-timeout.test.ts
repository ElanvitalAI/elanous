import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readAcpSubscriptionUsage } from './provider.js';

test('usage timeout kills and reaps the child', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-usage-'));
  const bin = join(dir, 'agy'); const pidfile = join(dir, 'pid');
  writeFileSync(bin, `#!/bin/sh\necho $$ > '${pidfile}'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    // 출처: #43184 — a 1s probe timeout keeps the hung fake child short
    await expect(readAcpSubscriptionUsage('agy', { command: bin, timeoutMs: 1000 })).rejects.toThrow();
    const pid = Number(readFileSync(pidfile, 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
  } finally { try { process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); }
});

test('a timed-out usage probe with partial output still fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-usage-partial-'));
  const bin = join(dir, 'agy'); const pidfile = join(dir, 'pid');
  writeFileSync(bin, `#!/bin/sh\necho $$ > '${pidfile}'\necho 'pool\tWeekly Limit Remaining\t50%'\nexec /bin/sleep 30\n`, { mode: 0o755 });
  try {
    // 출처: #43184 — a 1s probe timeout keeps the hung fake child short
    await expect(readAcpSubscriptionUsage('agy', { command: bin, timeoutMs: 1000 })).rejects.toThrow();
    expect(() => process.kill(Number(readFileSync(pidfile, 'utf8')), 0)).toThrow();
  } finally { try { process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'); } catch {} rmSync(dir, { recursive: true, force: true }); }
});
