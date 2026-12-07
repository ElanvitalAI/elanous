import { expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LogStore } from '../mss/logging/log-store.js';
import { runLogsCli } from './logs-cli.js';

test('the trace handler has a dynamic import edge from the logs CLI', async () => {
  const source = await Bun.file(new URL('./logs-cli.ts', import.meta.url)).text();
  const imports = new Bun.Transpiler({ loader: 'ts' }).scanImports(source);
  expect(imports.filter(({ path }) => path === './turn-life-trace.js')).toEqual([
    { path: './turn-life-trace.js', kind: 'dynamic-import' },
  ]);
});

test('ordinary logs preserve their results and output without loading the trace handler', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logs-chain-cut-'));
  const dbPath = join(dir, 'logs.db');
  const lines: string[] = [];
  type WriteCallback = (error?: Error | null) => void;
  const output = spyOn(process.stdout, 'write').mockImplementation((
    chunk: string | Uint8Array,
    encodingOrCallback?: BufferEncoding | WriteCallback,
    callback?: WriteCallback,
  ) => {
    lines.push(String(chunk));
    (typeof encodingOrCallback === 'function' ? encodingOrCallback : callback)?.();
    return true;
  });
  const errors = spyOn(console, 'error').mockImplementation(() => {});
  const loadTurnLifeTrace = mock(async () => { throw new Error('unexpected trace load'); });
  try {
    const store = new LogStore(dbPath);
    try {
      store.insertBatch([
        { surface: 'pwa', rec: { ts: '2026-01-01T00:00:00.000Z', category: 'turn-life', event: 'started', data: { callId: 'trace-1' } } },
        { surface: 'pwa', rec: { ts: '2026-01-01T00:00:01.000Z', category: 'turn-life', event: 'finished', data: { callId: 'trace-2' } } },
      ]);
    } finally {
      store.close();
    }
    const resolveTargets = () => ({ targets: [{ name: 'fixture', dbPath }] });

    expect(await runLogsCli({ event: 'started' }, { resolveTargets, loadTurnLifeTrace })).toBe(0);
    expect(lines).toEqual([expect.stringMatching(/^\d{2}:\d{2}:\d{2}\.\d{3} D \[pwa\] turn-life started \{"callId":"trace-1"\}\n$/)]);
    expect(loadTurnLifeTrace).not.toHaveBeenCalled();
  } finally {
    output.mockRestore();
    errors.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the trace branch forwards options and preserves the handler result and rejections', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logs-chain-cut-'));
  const dbPath = join(dir, 'logs.db');
  try {
    new LogStore(dbPath).close();
    const resolveTargets = () => ({ targets: [{ name: 'fixture', dbPath }] });
    const opts = { category: 'turn-life', trace: 'trace-1', since: '10m' };
    const runTurnLifeTraceCli = mock(async () => 1);
    const loadTurnLifeTrace = mock(async () => ({ runTurnLifeTraceCli }));

    expect(await runLogsCli(opts, { resolveTargets, loadTurnLifeTrace })).toBe(1);
    expect(loadTurnLifeTrace).toHaveBeenCalledTimes(1);
    expect(runTurnLifeTraceCli).toHaveBeenCalledWith(opts);

    const loadError = new Error('trace module failed to load');
    await expect(runLogsCli(opts, {
      resolveTargets,
      loadTurnLifeTrace: async () => { throw loadError; },
    })).rejects.toBe(loadError);

    const handlerError = new Error('trace query failed');
    await expect(runLogsCli(opts, {
      resolveTargets,
      loadTurnLifeTrace: async () => ({
        runTurnLifeTraceCli: async () => { throw handlerError; },
      }),
    })).rejects.toBe(handlerError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the registered logs command loads the real trace handler and prints its output', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'logs-chain-cut-'));
  const stateDir = join(dir, '.elanous-test');
  const ts = '2026-01-01T00:00:00.000Z';
  try {
    const store = new LogStore(join(stateDir, 'logs', 'logs.db'));
    try {
      store.insertBatch([
        { surface: 'pwa', rec: { ts, category: 'turn-life', event: 'turn-life:started', data: { callId: 'trace-1' } } },
      ]);
    } finally {
      store.close();
    }
    const child = Bun.spawn([process.execPath, '-e', `
      import { Command } from 'commander';
      import { registerLogsCommands } from './logs-cli.ts';
      const program = new Command();
      registerLogsCommands(program);
      process.chdir(process.env.ELANOUS_STATE_DIR + '/..');
      await program.parseAsync(['logs', '--test', '--category', 'turn-life', '--trace', 'trace-1'], { from: 'user' });
    `], {
      cwd: import.meta.dir,
      env: { HOME: dir, ELANOUS_STATE_DIR: stateDir, PATH: process.env.PATH },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect({ code, stdout, stderr }).toEqual({
      code: 0,
      stdout: `turn-life trace · id=trace-1 · 사건 1건\n  #1  ${ts}  +0ms  started  callId=trace-1\n`,
      stderr: '',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 15_000);
