// The nightly desk replaced clear-sweep in #62957; keep this proof on its real submission and dispatch paths.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, type RoomHost } from '../../../kit/gate-desk/index.js';
import { mainSuitePass, parseMainSuitePolicy } from '../../../kit/gate-desk/main-suite.js';
import { readPiece } from '../../../land-graph/train/piece-report.js';
import { decodeRemoteRun } from '../../../self-implement/gate-remote.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CLEAR-SUITE-LARGE-HOST',
  title: 'Suite shards use large hosts and retain interrupted test filenames',
  async run(ctx) {
    const heading = 'src/first.test.ts:\n(pass) first\ntest/current.test.tsx:\n';
    const timeout = readPiece(decodeRemoteRun({ rc: 97, stdout: '', stderr: heading + '\n__GATE_REMOTE_INFRA=run-timeout\n' }, 'abc', 'large-server', 1));
    const memory = readPiece(decodeRemoteRun({ rc: 125, stdout: '', stderr: heading + '\nCHECK_BOX_MEMORY limit exceeded\n' }, 'abc', 'large-server', 1));
    const missing = readPiece(decodeRemoteRun({ rc: 97, stdout: '', stderr: 'test/incomplete.test.ts: trailing text\n__GATE_REMOTE_INFRA=run-timeout\n' }, 'abc', 'large-server', 1));
    ctx.recorder.event('interrupted-files', { timeout, memory, missing });
    if (timeout.state !== 'unknown' || timeout.why !== 'remote-run-timeout; test file: test/current.test.tsx')
      return simWorldFailure(`timeout did not retain the active file: ${JSON.stringify(timeout)}`);
    if (memory.state !== 'unknown' || !memory.why?.includes('test file: test/current.test.tsx'))
      return simWorldFailure(`memory interruption did not retain the active file: ${JSON.stringify(memory)}`);
    if (missing.state !== 'unknown' || missing.why !== 'remote-run-timeout; test file: unknown')
      return simWorldFailure(`broken heading guessed a filename: ${JSON.stringify(missing)}`);

    const policies = resolve(import.meta.dir, '../../../../graphs/policies');
    const kinds = parseJobKinds(readFileSync(join(policies, 'job-kinds.yaml'), 'utf8'));
    // source: #55479 — three shards on mixed hosts, and wait without a large host.
    const policy = { ...parseMainSuitePolicy(readFileSync(join(policies, 'main-suite.yaml'), 'utf8')), pieces: 3 };
    const now = Date.parse('2026-12-30T13:00:00.000Z');
    const ports = { main: () => 'a'.repeat(40), files: () => [], landed: () => new Set<number>(), board: () => { throw Error('unexpected board read'); }, unfinished: () => {} };
    const exercise = (name: string, room: RoomHost[]) => {
      const root = join(ctx.universeRoot, name), store = fileDeskStore(join(root, 'gate-desk'), () => now);
      mainSuitePass(store, kinds, policy, ports, root, now);
      mainSuitePass(store, kinds, policy, ports, root, now);
      const submitted = store.list().filter(job => job.kind === 'main-suite');
      const dispatched = dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim', alive: () => true, kill: () => {}, launch: () => 7,
        room: () => room, registryHosts: () => new Set(room.map(host => host.host)) });
      return { submitted: submitted.length, launched: dispatched.launched.map(job => job.host), queued: store.list().filter(job => job.kind === 'main-suite' && job.status === 'queued').length };
    };
    // source: #55479 — a 32GB Mac with 30GB currently free must still be ineligible.
    const mac = { host: 'small-mac', free: 1, memAvailGb: 30, memTotalGb: 32 };
    const waiting = exercise('wait', [mac, { host: 'unknown-host', free: 1, memAvailGb: 100 }]);
    const mixed = exercise('mixed', [mac, { host: 'large-server-a', free: 1, memAvailGb: 100, memTotalGb: 128 }, { host: 'large-server-b', free: 1, memAvailGb: 100, memTotalGb: 128 }, { host: 'spot-64gb', free: 1, memAvailGb: 50, memTotalGb: 64 }]);
    ctx.recorder.event('placements', { waiting, mixed });
    if (waiting.submitted !== 3 || waiting.launched.length !== 0 || waiting.queued !== 3 || mixed.submitted !== 3 || mixed.queued !== 0 ||
        JSON.stringify([...mixed.launched].sort()) !== JSON.stringify(['large-server-a', 'large-server-b', 'spot-64gb']))
      return simWorldFailure(`small Mac must not run a suite shard: ${JSON.stringify({ waiting, mixed })}`, 'small Mac must not run a suite shard');
    return { ok: true };
  },
}];
