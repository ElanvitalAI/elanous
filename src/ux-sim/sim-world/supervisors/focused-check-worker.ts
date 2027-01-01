// A separate host process for the SimKit focused-check concurrency scene.
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'bun:test';
import * as remote from '../../../self-implement/gate-remote.js';

const [root, repo, worker] = Bun.argv.slice(2);
if (!root || !repo || !worker) throw Error('missing fixture');
const remotePath = join(import.meta.dir, '../../../self-implement/gate-remote.js');
mock.module(remotePath, () => ({ ...remote, runOnRemote: (o: { argv: string[] }) => {
  appendFileSync(join(root, 'calls'), `${o.argv.slice(2).join(',')}\n`);
  // Wait for the other process to contend for the same progress row.
  // source: 내부 문서 `SIMKIT` — bounded simulated external device delay.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  return { kind: 'ran', rc: 0, stdout: Buffer.from(''), stderr: Buffer.from('') };
} }));
const { liveBoundaries, loadSmartMergeGraphPolicy } = await import('../../../land-graph/smart-merge/live.js');
const policy = loadSmartMergeGraphPolicy();
const b = liveBoundaries({ repo, stateRoot: root, focusedHosts: ['fake-host'], by: 'sim', resolvePr: async pr => ({ ok: false, pr, why: 'unused' }) },
  { ...policy, verify: { ...policy.verify, typecheck: 'off', focusedTests: 'on' } });
writeFileSync(join(root, `ready-${worker}`), 'ready');
// Give both children time to reach the barrier; never wait forever for a failed child.
// source: 내부 문서 `SIMKIT` — bounded simulated worker startup.
const deadline = Date.now() + 15_000;
while (!existsSync(join(root, 'start'))) {
  if (Date.now() >= deadline) throw Error('fixture barrier timed out');
  // Wait for the parent to release both workers together; source: 내부 문서 `SIMKIT`.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
}
const result = await b.checks({ worktree: repo, pr: 88, commit: 'a'.repeat(40), main: 'b'.repeat(40), files: ['a.test.ts', 'b.test.ts', 'c.test.ts'] });
console.log(JSON.stringify(result));
