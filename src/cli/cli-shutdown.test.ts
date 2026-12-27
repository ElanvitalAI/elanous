import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../ux-sim/in-process-cli.js';
import { needsCliWatchdog } from './cli-shutdown.js';

const entry = join(import.meta.dir, '../../bin/elanous.mjs');

test('train serve is supervised while read-only train status stays direct', () => {
  expect(needsCliWatchdog(['land', 'train', 'serve', '--json'])).toBe(true);
  expect(needsCliWatchdog(['land', 'train', 'status', '--json'])).toBe(false);
});

test('guardian pulse uses the watchdog and guardian status does not', () => {
  expect(needsCliWatchdog(['loop', 'guardian', 'pulse', '--json'])).toBe(true);
  expect(needsCliWatchdog(['loop', 'guardian', 'status', '--json'])).toBe(false);
});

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

// BATCH-STOP-SAYS-RESULT: 12-23 on a real server a stopped batch was cut at 4.5 s, before it wrote what its body had done.
test.each([['fleet', 'batch', '--json'], ['fleet', 'status']])('a stopped batch gets time to write its result, another command does not (%s %s)', async (...args) => {
  const dir = mkdtempSync(join(tmpdir(), 'batch-stop-')), file = join(dir, 'slow.ts');
  writeFileSync(file, `
    import { installCliShutdown } from ${JSON.stringify(join(import.meta.dir, 'cli-shutdown.ts'))};
    installCliShutdown(${JSON.stringify(args)});
    process.on('SIGTERM', () => setTimeout(() => { console.log('the result'); clearInterval(work); }, 6_000));
    const work = setInterval(() => {}, 1000);
    console.log('ready');
  `);
  try {
    const p = Bun.spawn([process.execPath, file], { stdout: 'pipe', stderr: 'pipe' }), reader = p.stdout.getReader();
    let out = new TextDecoder().decode((await reader.read()).value);
    p.kill('SIGTERM');
    for (let r = await reader.read(); !r.done; r = await reader.read()) out += new TextDecoder().decode(r.value);
    expect(await p.exited).toBe(143);
    expect(out.includes('the result')).toBe(args[1] === 'batch');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 30_000);
