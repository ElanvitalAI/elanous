import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { productReader } from '../product-files.js';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { realRunBash } from '../../../graph-runner/runner.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './win-shell-migrate-runners.js';

test('WIN-SHELL-MIGRATE-RUNNERS scenes run real graph commands', async () => {
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  for (const scenario of simWorldScenarios) {
    const res = await scenario.run({ world: 'desktop', scenarioId: scenario.id, engine: 'legacy', seed: 1, universeRoot: '', random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder });
    expect(res).toEqual({ ok: true });
  }
  expect(events).toEqual(['shell.graph.stop', 'shell.graph.posix', 'shell.graph.posix']);
});

test('in-process abort does not arm a second Windows kill after grace', async () => {
  const controller = new AbortController();
  const child = Object.assign(new EventEmitter(), { pid: 43210 });
  const calls: string[][] = [];
  const run = realRunBash(() => true, 0, {
    platform: 'win32', env: { PATH: 'D:\\Git\\bin' }, existsSync: p => p === 'D:\\Git\\bin\\bash.exe',
    gitExecPath: () => undefined, spawn: () => child as unknown as ChildProcess,
    spawnSync(file, args) {
      calls.push([file, ...args]);
      queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
      return { status: 0 };
    },
  });
  const pending = run('echo hi', { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toThrow('aborted');
  await Bun.sleep(1);
  expect(calls).toEqual([['taskkill', '/T', '/F', '/PID', '43210']]);
});
