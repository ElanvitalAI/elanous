import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { ProcessTreeDeps } from '../platform/process-tree.js';
import { manageGraphRun, readGraphRun, runGraph } from './runner.js';

const graphYaml = `graph_id: win-shell-deps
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

test('runGraph and manageGraphRun forward shellDeps to treeProcessStartMs without explicit processStartMs', async () => {
  const root = mkdtempSync(join(tmpdir(), 'runner-win-deps-'));
  const graphPath = join(root, 'graph.yaml');
  writeFileSync(graphPath, graphYaml);
  writeFileSync(join(root, 'recipes.yaml'), 'echo: { command: "echo ok-from-win" }\n');

  const childPid = 43210;
  const creationFileTime = 133444736001230000n; // 1700000000123 ms = 2023-11-14T22:13:20.123Z
  const probedPids: number[] = [];
  const spawned: unknown[] = [];
  const taskkills: string[][] = [];
  let holdChild: (() => void) | undefined;
  let liveChild: ChildProcess | undefined;
  const exitedPids = new Set<number>();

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
        GetProcessTimes: (handle, created, exited) => {
          const pid = Number(handle);
          created[0] = creationFileTime;
          exited[0] = exitedPids.has(pid) ? creationFileTime + 50000n : 0n;
          return 1;
        },
        CloseHandle: () => 1,
      },
      close() {},
    }),
    spawn(file, args, opts) {
      spawned.push([file, ...args, opts.detached, opts.windowsHide]);
      const stdout = new PassThrough();
      liveChild = Object.assign(new EventEmitter(), {
        pid: childPid,
        stdout,
        stderr: new PassThrough(),
        kill() {},
      }) as unknown as ChildProcess;
      queueMicrotask(() => {
        if (holdChild) return holdChild();
        stdout.write(Buffer.from('ok-from-win\n'));
        liveChild!.emit('close', 0, null);
      });
      return liveChild;
    },
    spawnSync(file, args) {
      taskkills.push([file, ...args]);
      return { status: 0 };
    },
  };

  try {
    // 1) Normal runGraph with NO deps.processStartMs — must use shellDeps for both shell lookup AND treeProcessStartMs
    const done = await runGraph(graphPath, { runId: 'win-ok', quiet: true, shellDeps, deps: { root } });
    expect(done.status).toBe('done');
    expect(done.pidStartedAt).toBe('2023-11-14T22:13:20.123Z');
    expect(String(done.nodes[0]?.output).trim()).toBe('ok-from-win');
    expect(probedPids).toContain(process.pid);
    expect(probedPids).toContain(childPid);
    expect(spawned).toEqual([['D:\\Portable Git\\bin\\bash.exe', '-c', 'echo ok-from-win', false, true]]);

    // 2) External stop via manageGraphRun with NO processStartMs arg — must also use shellDeps!
    const started = Promise.withResolvers<void>();
    holdChild = started.resolve;
    const pending = runGraph(graphPath, { runId: 'win-stop', quiet: true, shellDeps, deps: { root } });
    await Promise.race([started.promise, pending.then(() => { throw new Error('child never started'); })]);
    // Mark runner PID as exited so manageGraphRun treats this as an external controller stopping a live child
    exitedPids.add(process.pid);
    try {
      manageGraphRun('win-shell-deps', 'win-stop', 'stop', root, undefined, undefined, shellDeps);
    } finally {
      exitedPids.delete(process.pid);
      liveChild!.emit('close', null, 'SIGTERM');
      await expect(pending).rejects.toThrow(/stopped or ownership changed/);
    }
    const stopped = readGraphRun('win-shell-deps', 'win-stop', root);
    expect(stopped.stoppedAt).toBeTruthy();
    expect(taskkills).toEqual([['taskkill', '/T', '/F', '/PID', '43210']]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
