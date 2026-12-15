import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { manageGraphRun, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { treeProcessStartMs, type ProcessTreeDeps } from '../../../platform/process-tree.js';
import type { SimWorldScenario } from '../types.js';

const graphYaml = `graph_id: win-edges-runners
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

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WIN-NATIVE-EDGES-1215-RUNNERS',
    title: 'windowsCreationTime honors exitTime and runGraph/manageGraphRun forward shellDeps to treeProcessStartMs',
    async run(ctx) {
      // 1) windowsCreationTime rejects exited processes (non-zero exitTime) and closes FFI handles.
      const closed: string[] = [];
      const makeKernel = (created: bigint, exited: bigint) => () => ({
        symbols: {
          OpenProcess: (_access: number, _inherit: number, pid: number) => pid === 43210 ? 77 : 0,
          GetProcessTimes: (_h: unknown, c: BigUint64Array, e: BigUint64Array) => {
            c[0] = created;
            e[0] = exited;
            return 1;
          },
          CloseHandle: () => { closed.push('handle'); return 1; },
        },
        close: () => { closed.push('lib'); },
      });
      const winEnv = { ...process.env, NODE_ENV: 'test', SystemRoot: 'C:\\Windows' };
      const liveStartMs = treeProcessStartMs(43210, {
        platform: 'win32',
        env: winEnv,
        openKernel32: makeKernel(133444736001230000n, 0n),
      });
      const exitedStartMs = treeProcessStartMs(43210, {
        platform: 'win32',
        env: winEnv,
        openKernel32: makeKernel(133444736001230000n, 133444736009990000n),
      });
      assert.equal(liveStartMs, 1700000000123);
      assert.equal(exitedStartMs, null);
      assert.deepEqual(closed, ['handle', 'lib', 'handle', 'lib']);

      // 2) runGraph + manageGraphRun forward shellDeps to treeProcessStartMs without deps.processStartMs.
      const root = mkdtempSync(join(tmpdir(), 'win-edges-runners-'));
      try {
        const graphPath = join(root, 'graph.yaml');
        writeFileSync(graphPath, graphYaml);
        writeFileSync(join(root, 'recipes.yaml'), 'echo: { command: "echo weave-win-ok" }\n');

        const childPid = 43210;
        const createdFt = 133444736001230000n;
        const exitedPids = new Set<number>();
        const probedPids: number[] = [];
        const spawned: unknown[] = [];
        const taskkills: string[][] = [];
        let holdChild: (() => void) | undefined;
        let child: ChildProcess | undefined;

        const shellDeps: ProcessTreeDeps = {
          platform: 'win32',
          env: { ...process.env, NODE_ENV: 'test', PATH: 'D:\\Portable Git\\bin', SystemRoot: 'C:\\Windows' },
          gitExecPath: () => undefined,
          existsSync: file => file === 'D:\\Portable Git\\bin\\bash.exe',
          openKernel32: () => ({
            symbols: {
              OpenProcess: (_access, _inherit, pid) => {
                probedPids.push(pid);
                return pid === process.pid || pid === childPid ? pid : 0;
              },
              GetProcessTimes: (handle, c, e) => {
                const pid = Number(handle);
                c[0] = createdFt;
                e[0] = exitedPids.has(pid) ? createdFt + 50000n : 0n;
                return 1;
              },
              CloseHandle: () => 1,
            },
            close() {},
          }),
          spawn(file, args, opts) {
            spawned.push([file, ...args, opts.detached, opts.windowsHide]);
            const stdout = new PassThrough();
            child = Object.assign(new EventEmitter(), {
              pid: childPid,
              stdout,
              stderr: new PassThrough(),
              kill() {},
            }) as unknown as ChildProcess;
            queueMicrotask(() => {
              if (holdChild) return holdChild();
              stdout.write(Buffer.from('weave-win-ok\n'));
              child!.emit('close', 0, null);
            });
            return child;
          },
          spawnSync(file, args) {
            taskkills.push([file, ...args]);
            return { status: 0 };
          },
        };

        const done = await runGraph(graphPath, { runId: 'win-ok', quiet: true, shellDeps, deps: { root } });
        assert.equal(done.status, 'done');
        assert.equal(done.pidStartedAt, '2023-11-14T22:13:20.123Z');
        assert.equal(String(done.nodes[0]?.output).trim(), 'weave-win-ok');
        assert.ok(probedPids.includes(process.pid));
        assert.ok(probedPids.includes(childPid));
        assert.deepEqual(spawned, [['D:\\Portable Git\\bin\\bash.exe', '-c', 'echo weave-win-ok', false, true]]);

        const started = Promise.withResolvers<void>();
        holdChild = started.resolve;
        const pending = runGraph(graphPath, { runId: 'win-stop', quiet: true, shellDeps, deps: { root } });
        await Promise.race([started.promise, pending.then(() => assert.fail('child never started'))]);
        exitedPids.add(process.pid);
        try {
          manageGraphRun('win-edges-runners', 'win-stop', 'stop', root, undefined, undefined, shellDeps);
        } finally {
          exitedPids.delete(process.pid);
          child!.emit('close', null, 'SIGTERM');
          await assert.rejects(pending, /stopped or ownership changed/);
        }
        const stopped = readGraphRun('win-edges-runners', 'win-stop', root);
        assert.ok(stopped.stoppedAt);
        assert.deepEqual(taskkills, [['taskkill', '/T', '/F', '/PID', '43210']]);

        ctx.recorder.event('win-native-edges.runners', {
          liveStartMs,
          exitedStartMs,
          shellArgv: ['D:\\Portable Git\\bin\\bash.exe', '-c', 'echo weave-win-ok'],
          taskkill: ['taskkill', '/T', '/F', '/PID', '43210'],
        });
        return { ok: true };
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  },
];
