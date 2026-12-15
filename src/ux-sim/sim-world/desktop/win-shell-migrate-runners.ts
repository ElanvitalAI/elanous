import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { manageGraphRun, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { hostScheduleRun } from '../../../loops/host-schedule-run.js';
import type { ProcessTreeDeps } from '../../../platform/process-tree.js';
import type { SimWorldScenario } from '../types.js';

const graph = `graph_id: shell-run
version: 1
entry_node: echo
terminal_nodes: [done, failed]
nodes:
  - { node_id: echo, kind: agent, recipe: 'cmd:echo', max_visits: 1 }
  - { node_id: done, kind: gate, max_visits: 1 }
  - { node_id: failed, kind: gate, max_visits: 1 }
edges:
  - { from: echo, on: outcome, map: { ok: done, fail: failed, error: failed } }
`;

function fixture(platform: NodeJS.Platform, missing = false) {
  const root = mkdtempSync(join(tmpdir(), 'shell-run-'));
  const path = join(root, 'graph.yaml');
  writeFileSync(path, graph);
  writeFileSync(join(root, 'recipes.yaml'), 'echo: { command: "echo hi" }\n');
  const calls: unknown[] = [];
  const started = Date.now();
  let onStart: (() => void) | undefined;
  let child: ChildProcess;
  const shellDeps: ProcessTreeDeps = {
    platform, env: { PATH: 'D:\\Portable Git\\bin' }, gitExecPath: () => undefined,
    existsSync: file => !missing && ['D:\\Portable Git\\bin\\bash.exe', '/bin/bash', '/bin/sh'].includes(file),
    spawn(file, args, opts) {
      calls.push([file, ...args, opts.detached, opts.windowsHide]);
      const stdout = new PassThrough();
      child = Object.assign(new EventEmitter(), { pid: 43210, stdout, stderr: new PassThrough() }) as unknown as ChildProcess;
      queueMicrotask(() => {
        if (onStart) return onStart();
        stdout.write(Buffer.from('hi\n'));
        child.emit('close', 0, null);
      });
      return child;
    },
    spawnSync(file, args) { calls.push([file, ...args]); return { status: 0 }; },
    kill(pid, signal) { calls.push([pid, signal]); },
  };
  const run = (runId: string) => runGraph(path, { runId, quiet: true, shellDeps, deps: { root, processStartMs: () => started } });
  return {
    calls, run,
    schedule: () => hostScheduleRun({ input: { vars: { stateRoot: root, seatState: root } }, nodeInput: { command: 'echo hi' } }, { home: root, shellDeps }),
    async stop() {
      // Simulate a separate controller seeing only the live node. The runner
      // observes the durable stop when its child closes and cannot overwrite it.
      const ready = Promise.withResolvers<void>();
      onStart = ready.resolve;
      const pending = run('stop');
      await Promise.race([ready.promise, pending.then(() => assert.fail('node never started'))]);
      try {
        manageGraphRun('shell-run', 'stop', 'stop', root, pid => pid === 43210 ? started : null, undefined, shellDeps);
      } finally {
        child.emit('close', null, 'SIGTERM');
        await assert.rejects(pending, /stopped or ownership changed/);
      }
      const state = readGraphRun('shell-run', 'stop', root);
      assert.ok(state.stoppedAt);
      assert.equal(state.nodes[0]?.error, 'stopped before node completed');
      assert.equal(state.nodes[0]?.ok, false);
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-SHELL-MIGRATE-RUNNERS',
    title: 'Git Bash returns a graph result and stop terminates its process tree once',
    async run(ctx) {
      const f = fixture('win32');
      try {
        const result = await f.run('echo');
        assert.equal(result.status, 'done', JSON.stringify(result.nodes));
        assert.equal(result.nodes[0]?.exit, 0);
        assert.equal(String(result.nodes[0]?.output).trim(), 'hi');
        await f.stop();
        assert.deepEqual(f.calls, [
          ['D:\\Portable Git\\bin\\bash.exe', '-c', 'echo hi', false, true],
          ['D:\\Portable Git\\bin\\bash.exe', '-c', 'echo hi', false, true],
          ['taskkill', '/T', '/F', '/PID', '43210'],
        ]);
        ctx.recorder.event('shell.graph.stop', { calls: f.calls, stdout: result.nodes[0]?.output });
        return { ok: true };
      } finally { f.dispose(); }
    },
  },
  {
    id: 'WIN-SHELL-MIGRATE-RUNNERS-EDGES',
    title: 'Missing sh fails closed and POSIX retains interpreter and group semantics',
    async run(ctx) {
      const missing = fixture('win32', true);
      try {
        const result = await missing.run('missing');
        assert.equal(result.status, 'failed');
        assert.equal(result.nodes[0]?.ok, false);
        assert.match(result.nodes[0]?.error ?? '', /^needs-sh: .+/);
        const row = await missing.schedule();
        assert.equal(row.outcome, 'error');
        assert.equal(row.error, 'needs-sh');
        assert.deepEqual(missing.calls, []);
      } finally { missing.dispose(); }
      for (const platform of ['darwin', 'linux'] as const) {
        const f = fixture(platform);
        try {
          assert.equal((await f.run('echo')).status, 'done');
          assert.equal((await f.schedule()).outcome, 'ok');
          await f.stop();
          assert.deepEqual(f.calls, [
            ['/bin/bash', '-c', 'echo hi', true, undefined],
            ['/bin/sh', '-c', 'echo hi', true, undefined],
            ['/bin/bash', '-c', 'echo hi', true, undefined],
            [-43210, 'SIGTERM'],
          ]);
          ctx.recorder.event('shell.graph.posix', { platform, calls: f.calls });
        } finally { f.dispose(); }
      }
      return { ok: true };
    },
  },
];
