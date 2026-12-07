import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';

const entry = join(import.meta.dir, '../../bin/elanous.mjs');

test('one-shot CLI flushes signal handlers and exits 143 with a live handle', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-shutdown-'));
  const wrapper = join(dir, 'hold.ts');
  const receipt = join(dir, 'cleaned');
  writeFileSync(wrapper, `
    const { writeFileSync } = require('node:fs');
    process.on('SIGTERM', () => writeFileSync(${JSON.stringify(receipt)}, 'flushed'));
    setInterval(() => {}, 1000);
    await import(${JSON.stringify(entry)});
  `);
  const controller = new AbortController();
  let stoppedAt: number | undefined;
  try {
    const result = await simCli(['config', 'get'], {
      mode: 'spawn', entrypoint: wrapper, allowPaths: [['config', 'get']],
      injectTestFlag: false, stateRoot: dir, signal: controller.signal,
      timeoutMs: 30_000, // 출처: CLI readiness budget for the shutdown test.
      onStdout: () => {
        stoppedAt ??= performance.now();
        controller.abort();
      },
    });
    expect(stoppedAt).toBeDefined();
    expect(performance.now() - stoppedAt!).toBeLessThan(5_000); // 출처: SIGTERM exit contract.
    expect(result.exitCode).toBe(143); // 출처: SIGTERM exit contract.
    expect(await Bun.file(receipt).text()).toBe('flushed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 36_000);
