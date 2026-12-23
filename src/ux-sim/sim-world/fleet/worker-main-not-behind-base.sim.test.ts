// WORKER-MAIN-NOT-BEHIND-BASE (12-23 12:33): the server's origin/main was 109 commits behind the commit HQ sent. The body's gate took
// those commits for its own work: 598 files, 120 test files, 15 minutes a round, and the canary could not end green.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadIncidentPolicy } from '../../../kit/incident/index.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { gateChangedFiles, resolveGateComparisonBase } from '../../../self-implement/seams.js';
import { harvestCanary } from '../../../worker/fleet-canary.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { capsule, type CapsuleDevice } from './capsule-e2e-chain.js';
import { git } from './spot-edge-conductor.js';

async function run(ahead: boolean, copied = false) {
  const root = mkdtempSync(join(tmpdir(), 'worker-main-'));
  try {
    let d!: CapsuleDevice;
    await capsule(root, 'implement', 'bash', '', { spot: false, ready: r => { d = r; } });
    const repo = d.seams.policy!.placement.remoteRepo, main = 'refs/remotes/origin/main';
    git(d.hq, ['config', 'user.name', 'SimKit']); git(d.hq, ['config', 'user.email', 'sim@example.invalid']);
    // main moved on, and HQ knows it. The server still has the older one.
    for (const n of [1, 2, 3]) { writeFileSync(join(d.hq, `landed-${n}.test.ts`), 'x\n'); git(d.hq, ['add', '.']); git(d.hq, ['commit', '-qm', 'landed ' + n]); }
    git(d.hq, ['push', 'origin', 'main']);
    const sha = git(d.hq, ['rev-parse', 'HEAD']).trim();
    git(d.hq, ['fetch', '-q', 'origin']);
    git(repo, ['fetch', '-q', '--no-tags', '--no-write-fetch-head', '--refmap=', 'origin', 'main']);
    const own = () => {
      const at = join(root, 'body'); git(repo, ['worktree', 'add', '-q', '--detach', at, sha]);
      writeFileSync(join(at, 'probe.test.ts'), 'x\n'); // the one file of the goal
      try { return gateChangedFiles(at, resolveGateComparisonBase(at).ref).files; } finally { git(repo, ['worktree', 'remove', '--force', at]); }
    };
    const before = own();
    // A spot reads origin from a copy on its own disk. HQ sent the commit there under another name; the copy's main stayed.
    const copy = join(root, 'copy.git');
    if (copied) {
      git(root, ['clone', '-q', '--bare', d.origin, copy]);
      git(copy, ['update-ref', 'refs/checks/1', sha]); git(copy, ['update-ref', 'refs/heads/main', sha + '~3']);
      git(repo, ['config', `url.${copy}.insteadOf`, git(repo, ['config', '--get', 'remote.origin.url']).trim()]);
    }
    let newest = sha;
    if (ahead) { // another body on this server has already moved it further
      git(repo, ['checkout', '-q', '--detach', sha]); git(repo, ['commit', '-q', '--allow-empty', '-m', 'landed later']);
      newest = git(repo, ['rev-parse', 'HEAD']).trim(); git(repo, ['update-ref', main, newest]);
      if (copied) git(copy, ['fetch', '-q', repo, newest + ':refs/heads/main']);
    }
    const names = () => copied ? git(copy, ['for-each-ref', '--format=%(refname) %(objectname)']).trim().split('\n') : [], were = names();
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    expect(closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha })).toBe(true);
    await harvestCanary(root, open.id, { sleep: async () => {},
      facts: { ...resourceFacts({ ledgerPath: join(root, 'world'), policyFile: join(root, 'policy') }), hosts: [{ host: d.host, preemptible: false, source: 'ledger', roles: ['hand'],
        readiness: { verdict: 'ready', failed: [], passed: ['base', 'work_tree', 'git_identity', 'eln_version', 'gh', 'codex'], at: new Date().toISOString() },
        hq: false, paid: false, paidApproved: false, health: 'healthy', priority: 0, ncpu: 24, load1: 1, loadAt: new Date().toISOString(), note: null }] } as never,
      incident: { stateRoot: root, policy: loadIncidentPolicy().policy!, fanout: () => {} },
      device: () => ({ repo: d.hq, seams: d.seams, gh: args => args[1] === 'create' ? 'https://sim.invalid/pull/1' : '' }) });
    const db = canaryLedger(root);
    try {
      const row = JSON.parse(db.query<{ row: string }, []>("SELECT row FROM results WHERE goal LIKE 'implement-%'").get()!.row);
      if (row.reason !== 'ok') throw Error(JSON.stringify(row));
    } finally { db.close(); }
    if (copied) git(repo, ['fetch', '-q', 'origin', '+refs/heads/main:' + main]); // what the body does before it starts
    const moved = names().filter(row => !were.includes(row)).map(row => row.split(' ')[0]);
    return { before, moved, after: own(), at: git(repo, ['rev-parse', main]).trim(), sha, newest };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('a server whose main is behind the commit HQ sent judges only the body\'s own files', async () => {
  const r = await run(false);
  expect(r.before).toEqual(['landed-1.test.ts', 'landed-2.test.ts', 'landed-3.test.ts', 'probe.test.ts']); // what the gate saw on 12-23
  expect(r.after).toEqual(['probe.test.ts']);
  expect(r.at).toBe(r.sha);
}, 240_000);

test('a server whose main is already newer keeps it', async () => {
  const r = await run(true);
  expect([r.at, r.after]).toEqual([r.newest, ['probe.test.ts']]);
}, 240_000);

test('a fetch from the copy on the server\'s own disk does not put its main back', async () => {
  const r = await run(false, true);
  expect([r.before.length, r.at, r.after]).toEqual([4, r.sha, ['probe.test.ts']]);
  expect(r.moved).toEqual(['refs/heads/main']); // no other name in the copy
}, 240_000);

test('a copy whose main is already newer keeps it', async () => {
  const r = await run(true, true);
  expect([r.at, r.after, r.moved]).toEqual([r.newest, ['probe.test.ts'], []]);
}, 240_000);
