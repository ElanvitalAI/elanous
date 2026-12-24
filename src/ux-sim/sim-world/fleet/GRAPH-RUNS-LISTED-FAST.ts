import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { Command } from 'commander';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { listGraphRunRows, listGraphRuns, readGraphRun } from '../../../graph-runner/runner.js';
import { graphRunPath, listGraphRunRowsWithReader, persistGraphRun } from '../../../graph-runner/runner/state-store.js';
import type { GraphRunState } from '../../../graph-runner/runner-types.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GRAPH-RUNS-LISTED-FAST',
  title: 'Only new or changed graph runs are read again',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'listed-fast');
    const fixtureGraphIds = ['demo', 'other'] as const;
    const fixtureNodeIds = ['first'] as const;
    const make = (id: string, status: GraphRunState['status'] = 'done'): GraphRunState => ({
      graphId: fixtureGraphIds[0], runId: id, status, dryRun: false, startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: status === 'done' ? '2026-01-01T00:01:00.000Z' : undefined,
      path: ['first'], nodes: [{ nodeId: fixtureNodeIds[0], ok: true, executed: true, exit: 0 }], executed: 1,
      statePath: graphRunPath('demo', id, root),
    });
    const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4);
    let reads = 0;
    const reader = (g: string, r: string, rt: string, raw?: string) => { reads++; return readGraphRun(g, r, rt, raw); };
    const list = () => listGraphRunRowsWithReader(reader, root);
    const expected = () => {
      const { runs, unreadable } = listGraphRuns(root);
      return { unreadable, runs: runs.map(s => ({ graphId: s.graphId, runId: s.runId, status: s.status, startedAt: s.startedAt,
        finishedAt: s.finishedAt, pid: s.pid, pidStartedAt: s.pidStartedAt, dryRun: s.dryRun,
        path: s.path.length ? [s.path.at(-1)!] : [], receipts: [] })) };
    };
    const normalize = (value: unknown) => JSON.parse(JSON.stringify(value));
    const equal = () => assert.deepEqual(normalize(list()), normalize(expected()));
    persistGraphRun(make('one')); wait(); equal();
    reads = 0; wait(); equal(); assert.equal(reads, 0, 'unchanged finished run was reread');
    assert.deepEqual(normalize(listGraphRunRows(root)), normalize(expected()), 'real list caller');
    persistGraphRun(make('two')); wait(); equal();
    // Atomic replacement changes the file identity while preserving its name: without the identity test this is red.
    const resumed = make('one', 'running'); resumed.path = ['resumed'];
    persistGraphRun(resumed); wait(); equal();
    unlinkSync(graphRunPath('demo', 'two', root)); wait(); equal();
    const broken = graphRunPath('demo', 'broken', root);
    writeFileSync(broken + '.tmp', '{'); renameSync(broken + '.tmp', broken); wait(); equal();
    const index = join(root, 'graph-runs', '.list-index', 'demo');
    mkdirSync(join(root, 'graph-runs', '.list-index'), { recursive: true });
    writeFileSync(index, '{'); wait(); equal();
    const savePayload = (payload: object) => {
      const text = JSON.stringify(payload);
      writeFileSync(index, JSON.stringify({ payload: text, digest: createHash('sha256').update(text).digest('hex') }));
    };
    let saved = JSON.parse(JSON.parse(readFileSync(index, 'utf8')).payload);
    savePayload({ ...saved, version: 999 }); wait(); reads = 0; equal(); assert.ok(reads > 0, 'other index version must scan');
    persistGraphRun(make('three')); wait(); equal();
    saved = JSON.parse(JSON.parse(readFileSync(index, 'utf8')).payload);
    persistGraphRun(make('three', 'running'));
    const sameTick = statSync(join(root, 'graph-runs', 'demo')).mtimeMs;
    savePayload({ ...saved, dirMtime: sameTick, writtenAt: Math.floor(sameTick) });
    reads = 0; equal(); assert.ok(reads > 0, 'same-tick changed run must be read');
    chmodSync(join(root, 'graph-runs', '.list-index'), 0o555);
    try { reads = 0; equal(); assert.ok(reads > 0, 'unwritable index must scan'); }
    finally { chmodSync(join(root, 'graph-runs', '.list-index'), 0o755); }
    unlinkSync(index); wait();
    const script = `const m = await import(process.cwd() + '/src/graph-runner/runner.ts'); const r = m.listGraphRunRows(process.argv[1]); if (r.runs.length !== 2 || r.unreadable !== 1) process.exit(1);`;
    const children = [0, 1].map(() => Bun.spawn([process.execPath, '-e', script, root], { stdout: 'pipe', stderr: 'pipe' }));
    assert.deepEqual(await Promise.all(children.map(c => c.exited)), [0, 0], 'concurrent readers');
    equal();
    const otherPath = graphRunPath(fixtureGraphIds[1], 'other-run', root);
    persistGraphRun({ ...make('other-run'), graphId: fixtureGraphIds[1], statePath: otherPath });
    assert.equal(existsSync(otherPath), true, 'other ledger exists in its own graph');
    const readGraphs: string[] = [];
    listGraphRunRowsWithReader((g, r, rt, raw) => { readGraphs.push(g); return readGraphRun(g, r, rt, raw); }, root, 'demo');
    assert.ok(readGraphs.every(g => g === 'demo'), '--graph must not read another graph');
    const output: string[] = [];
    const originalWrite = process.stdout.write, originalError = console.error;
    try {
      process.stdout.write = ((chunk: string | Uint8Array, callback?: (error?: Error | null) => void) => { output.push(String(chunk)); callback?.(); return true; }) as typeof process.stdout.write;
      console.error = () => {};
      const program = new Command().exitOverride();
      registerGraphCommands(program, { root });
      await program.parseAsync(['node', 'elanous', 'graph', 'runs', 'list', '--graph', 'demo', '--json']);
    } finally { process.stdout.write = originalWrite; console.error = originalError; }
    assert.deepEqual(JSON.parse(output.join('')).map((r: { runId: string }) => r.runId).sort(), ['one', 'three']);
    assert.equal(existsSync(join(root, 'graph-runs', '.list-index', 'other')), false, '--graph must not scan other graph');
    ctx.recorder.event('listed', { equal: true, resumed: true, broken: true, concurrent: true, caller: true });
    return { ok: true };
  },
}];
