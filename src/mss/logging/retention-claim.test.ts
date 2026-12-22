import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimLogCleanup } from './retention.js';

const HOUR = 3_600_000;

test('one start per six hours sweeps the log directory and the next period gets one again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-claim-'));
  try {
    writeFileSync(join(dir, 'debug-1.log'), 'x');
    expect(claimLogCleanup(dir, 600 * HOUR)).toBe(true);
    expect(claimLogCleanup(dir, 605.9 * HOUR)).toBe(false);
    expect(claimLogCleanup(dir, 606 * HOUR)).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['debug-1.log', 'retention-101.log']); // one marker, no pile
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('of many processes starting together exactly one sweeps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'log-claim-'));
  try {
    const code = `import { claimLogCleanup } from ${JSON.stringify(join(import.meta.dir, 'retention.ts'))}; console.log(claimLogCleanup(${JSON.stringify(dir)}, 1e12));`;
    const runs = Array.from({ length: 8 }, () => Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe' }));
    const said = await Promise.all(runs.map(r => new Response(r.stdout).text()));
    expect(said.filter(s => s.trim() === 'true')).toHaveLength(1);
    expect(said.filter(s => s.trim() === 'false')).toHaveLength(7);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a directory that cannot be marked is not swept on every start', () => {
  expect(claimLogCleanup('/nonexistent/log-claim')).toBe(false);
});
