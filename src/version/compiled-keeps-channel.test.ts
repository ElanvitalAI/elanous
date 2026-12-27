// The real switch in a real process: a child that a parent talks to stays in the source, the same command without a parent goes on in the compiled file.
import { expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { COMPILED, COMPILED_READY } from './directory-lease.js';

test('a pulse started by its watchdog keeps the message channel of the watchdog', async () => {
  const version = mkdtempSync(join(tmpdir(), 'compiled-channel-'));
  try {
    const bin = join(version, 'node_modules/elanous/bin'), entry = join(bin, 'elanous.mjs');
    mkdirSync(bin, { recursive: true });
    mkdirSync(join(version, 'compiled/bin'), { recursive: true });
    writeFileSync(entry, `import { enterCompiledCli } from ${JSON.stringify(join(import.meta.dir, 'directory-lease.ts'))};
enterCompiledCli(import.meta.dir);
console.log('source');
process.send?.('watched');
process.disconnect?.();
`);
    // Not a program: a process that goes on in it ends without a word from the source.
    const file = 'not a program';
    writeFileSync(join(version, COMPILED), file);
    writeFileSync(join(version, COMPILED_READY), JSON.stringify({ bun: Bun.version, platform: `${process.platform}-${process.arch}`, roots: ['loop'], bytes: file.length }));
    const run = (watched: boolean) => new Promise<{ said: string; heard: unknown[] }>((resolve, reject) => {
      const heard: unknown[] = [];
      let said = '';
      const { NODE_ENV: _test, ELANOUS_COMPILED_CLI: _off, BUN_OPTIONS: _flags, ...env } = process.env;
      const child = spawn(process.execPath, [entry, 'loop', 'guardian', 'pulse'], { env, stdio: ['ignore', 'pipe', 'ignore', ...(watched ? ['ipc' as const] : [])] });
      child.on('message', m => heard.push(m));
      child.stdout!.on('data', d => { said += String(d); });
      child.once('error', reject);
      child.once('close', () => resolve({ said: said.trim(), heard }));
    });
    expect(await run(true)).toEqual({ said: 'source', heard: ['watched'] });
    expect((await run(false)).said).not.toBe('source');
  } finally { rmSync(version, { recursive: true, force: true }); }
});
