import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { failures, recordFailure } from '../../../kit/failure-inbox/index.js';
import { liveGoalFactPorts } from '../../../kit/fleet-conductor/goal-facts.js';
import { loadFleetConductorPolicy, nodeWrite, nodeVerify, nodePlace, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { mainRedGoalContract } from '../../../kit/fleet-conductor/external-goal.js';
import { acquireLease, cellWriterLeasePath, fileLeaseStore } from '../../../nexus/cell-writer-lease.js';
import { fileDeskStore, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds, offloadOutPaths } from '../../../kit/gate-desk/live.js';
import { addItem, listChecklist, setItem } from '../../../release-loop/checklist.js';
import { tickGoneDesk } from '../../../release-loop/gone-fault-desk.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-TEST-STILL-RED-IS-WORKED-ON-AGAIN', title: 'A landed repair whose test is still red returns once',
  async run(ctx) {
    const root = ctx.universeRoot, previous = getElanousConfigDirOverride(), source = getElanousConfigDirOverrideSource();
    setElanousConfigDir(root);
    try {
      const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args], { encoding: 'utf8' }).trim();
      git('init', '-q', '-b', 'main');
      const names = ['red', 'single', 'cut', 'timeout', 'missing', 'old', 'busy', 'secret', 'hand', 'different', 'alias'];
      for (const name of names) writeFileSync(join(repo, `${name}.test.ts`), "test('case', () => {});\n");
      git('add', '.'); git('commit', '-qm', 'tests'); const old = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'product.ts'), 'export const repaired = true;\n'); git('add', '.'); git('commit', '-qm', 'land repair');
      const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
      const version = '9.9.9', dir = join(root, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      const ids: Record<string, string> = {};
      const goals: Record<string, unknown> = {};
      for (const name of names) {
        const failure = recordFailure(`${name}.test.ts > case`, { kind: 'main-red', ref: old, by: 'sim', evidence: 'the test failed on main' }, root, Date.now() - 1000);
        const id = ids[name] = `FU-MAIN-${failure}`;
        addItem(version, { id, title: name === 'secret' ? 'secret repair' : `failure ${name}`, body: `${name}.test.ts > case`, doneCriterion: 'case passes' });
        goals[id] = { id, version, kind: 'main-red', world: 'ops', priority: 'P1', title: name, done: 'passes', route: 'goal', why: 'landed', status: name === 'busy' ? 'placed' : 'done', attempts: 1, at: '2026-12-01T00:00:00Z', triedHosts: [], pr: 80001,
          contract: mainRedGoalContract(id, 'The recorded test passes.', { edge: 'Other tests remain intact', event: 'The test fails after repair' }, `${name}.test.ts > case`, `${name}.test.ts`) };
        const original = failures(root).find(row => row.id === failure)!;
        appendFileSync(join(root, 'failure-inbox.jsonl'), JSON.stringify({ ...original, goalId: id, status: 'closed', closed: Date.now(), proof: 'PR merged #80001', repairPrs: name === 'red' ? [80000, 80001] : [80001] }) + '\n');
      }
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {} }));
      mkdirSync(join(root, 'nexus'), { recursive: true });
      writeFileSync(join(root, 'nexus', 'host-registry.json'), JSON.stringify({ version: 1, hosts: { 'server-0': { host: 'server-0', aliases: ['server-alias'], channel: 'unknown', installedSha: '', lastHeartbeatMs: 0 } } }));
      const store = fileDeskStore(join(root, 'gate-desk')), now = new Date();
      const lease = acquireLease(fileLeaseStore(cellWriterLeasePath(root)), { version, cell: ids.hand!, seat: 'OP', worktree: '/sim/hand', head: main, nowMs: +now });
      assert.equal(lease.ok, true);
      const p = { version, repo, main, now, policy: { filesPerRound: names.length, retryHours: 24, runsPerDay: 40, writeSeconds: 60 }, stateRoot: root, store, kinds: loadJobKinds(), readPr: () => ({ state: 'MERGED', mergeCommit: main, files: ['product.ts'] }), prText: () => '' };
      assert.equal(tickGoneDesk(p).submitted, names.length);
      const finish = (j: Job, server: number) => {
        const name = j.params.file!.replace('.test.ts', ''), path = offloadOutPaths(root, j.key).stdout;
        mkdirSync(dirname(path), { recursive: true });
        const missing = name === 'missing', text = name === 'timeout' ? 'test timed out' : 'expected true';
        const suite = name === 'different' ? ` classname="suite-${server}"` : '';
        writeFileSync(path, `<testsuites tests="1" failures="1"><testsuite file="${j.params.file}" tests="1" failures="1"><testcase name="${missing ? 'other' : 'case'}" file="${j.params.file}"${suite}><failure message="${text}"/></testcase></testsuite></testsuites>`);
        store.write({ ...j, status: name === 'cut' && server === 1 ? 'cancelled' : 'done', host: name === 'alias' && server === 1 ? 'server-alias' : `server-${server}`, params: { ...j.params, ...(name === 'old' ? { snapshot: old } : {}) }, result: { rc: name === 'single' && server === 1 ? null : 1 } });
      };
      for (const j of store.open().filter(j => j.by === 'gone-faults')) finish(j, 0);
      assert.equal(tickGoneDesk(p).submitted, names.length);
      for (const j of store.open().filter(j => j.by === 'gone-faults')) finish(j, 1);
      tickGoneDesk(p);
      const record = (name: string) => failures(root).find(r => r.goalId === ids[name])!;
      assert.equal(record('red').status, 'new');
      assert.equal(record('red').closed, undefined);
      assert.equal(record('red').stillRed?.test, 'red.test.ts > case');
      assert.equal(record('red').stillRed?.pr, 80001); assert.equal(record('red').stillRed?.commit, main);
      assert.deepEqual(record('red').stillRed?.hosts, ['server-0', 'server-1']);
      assert.equal(record('red').stillRed?.main, main); assert.equal(record('red').stillRed?.line, 'expected true');
      for (const name of names.slice(1)) assert.equal(record(name).status, 'closed', name);
      assert.equal(readLedger({ dir }).goals[ids.red!]?.status, 'routed');
      assert.equal(readLedger({ dir }).goals[ids.busy!]?.status, 'placed');
      assert.match(listChecklist(version).items.find(c => c.id === ids.secret)?.evidence ?? '', /person reads it/);
      // Replay the exact same two receipts, including after the desk's board write was lost.
      // The reopened goal is not another repair and its first record is not appended again.
      const before = record('red');
      setItem(version, ids.red!, { evidence: '' }, 'SIM');
      const revisions = () => readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8').split('\n').filter(line => line && JSON.parse(line).goalId === ids.red).length;
      const count = revisions();
      tickGoneDesk(p);
      assert.deepEqual(record('red'), before);
      assert.equal(revisions(), count, 'replaying a receipt appended a second reopening');
      assert.equal(readLedger({ dir }).goals[ids.red!]?.status, 'routed');
      assert.equal(failures(root).filter(r => r.status !== 'closed').length, 1);

      // Follow the existing fleet queue into the real writer, verifier and placement door.
      // The launch port captures exactly what the next body receives.
      const sent: Array<{ id: string; goal: string }> = [];
      const ports = { ...liveGoalFactPorts(root), customerNames: () => [], boards: () => [version], boardList: () => listChecklist(version).items,
        cellBodies: () => new Map(listChecklist(version).items.map(c => [c.id, c.body ?? ''])), cellVersions: () => [version],
        throughput: () => ({ lands: 0, target: 30 }), hosts: () => ['worker-a'], preemptible: () => false,
        batchHost: (hostname: string) => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32, load1: 0.1 }),
        accountPin: () => ({ account: null, why: 'sim' }), brain: async () => null, prView: () => null, openPrs: () => [], openRepairs: () => [],
        launch: (_host: string, _batch: string, goals: readonly { id: string; goal: string }[]) => { sent.push(...goals); return { ok: true, detail: 'started' }; },
        readBatch: () => null, pregateStart: () => ({ ok: true, detail: 'sim' }), pregatePoll: () => null, prReady: () => false, mail: () => true,
      } as unknown as ConductorPorts;
      const policy = loadFleetConductorPolicy();
      const d: ConductorDeps = { dir, runId: 'still-red-sim', now, policy, ports };
      await nodeWrite(d); nodeVerify(d);
      for (let i = 0; i < 3; i++) nodePlace({ ...d, now: new Date(+now + i * 60_000) });
      assert.equal(sent.filter(g => g.id === ids.red).length, 1, JSON.stringify(readLedger({ dir }).goals[ids.red!]));
      const body = sent.find(g => g.id === ids.red)!.goal;
      assert.match(body, /landed repair #80001/); assert.match(body, /did not end/);
      assert.match(body, /server-0/); assert.match(body, /server-1/); assert.match(body, /expected true/);
      return { ok: true };
    } finally { if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir(); }
  },
}];
