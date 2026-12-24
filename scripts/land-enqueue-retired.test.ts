import { test, expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('legacy enqueue never reports success or modifies queued records', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-retired-'));
  try {
    const queue = join(dir, 'queue.tsv');
    writeFileSync(queue, '48052\thead\tbranch\tevidence\n');
    const run = () => spawnSync('zsh', [resolve('land-enqueue.sh'), '48051', dir], {
      env: { ...process.env, LAND_Q: queue }, encoding: 'utf8', timeout: 5000, // 출처: #53477 test's original 5s bound, matching Bun's default per-test timeout; stop a stalled invocation.
    });
    for (const result of [run(), run()]) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('REFUSE legacy-queue-retired:');
      expect(result.stderr).toContain('pregate-light');
    }
    expect(readFileSync(queue, 'utf8')).toBe('48052\thead\tbranch\tevidence\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('concurrent legacy enqueue attempts both refuse without changing the queue', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'land-retired-concurrent-'));
  try {
    const queue = join(dir, 'queue.tsv');
    writeFileSync(queue, '48052\thead\tbranch\tevidence\n');
    const run = () => Bun.spawn(['zsh', resolve('land-enqueue.sh'), '48051', dir], {
      env: { ...process.env, LAND_Q: queue }, stdout: 'pipe', stderr: 'pipe',
    });
    const first = run();
    const second = run();
    const results = await Promise.all([first, second].map(async (child) => ({
      status: await child.exited,
      stderr: await new Response(child.stderr).text(),
    })));
    for (const result of results) {
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('REFUSE legacy-queue-retired:');
    }
    expect(readFileSync(queue, 'utf8')).toBe('48052\thead\tbranch\tevidence\n');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
