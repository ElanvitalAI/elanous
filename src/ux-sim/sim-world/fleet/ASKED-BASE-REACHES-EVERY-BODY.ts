// Real conductor placement, repair seeding, and git worktrees; only host transport and body launch are local stand-ins.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { liveDeps, missionLaunchScript, nodePlace, readLedger, type ConductorPorts, type GoalRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetMissionCheckoutScript } from '../../../kit/fleet-conductor/index.js';
import { liveSeedRepair } from '../../../kit/fleet-conductor/light-repair.js';
import { createChildHarnessFleetDriver, realChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { rig } from './spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ASKED-BASE-REACHES-EVERY-BODY', title: 'Every body starts at the requested base, or waits',
  async run(ctx) {
    const root = join(ctx.universeRoot, `base-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const env = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@sim', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@sim' };
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const hq = join(root, 'hq'), origin = join(root, 'origin.git'), server = join(root, 'server');
    mkdirSync(hq); git(hq, 'init', '-q', '-b', 'main'); writeFileSync(join(hq, 'main.txt'), 'main'); git(hq, 'add', '.'); git(hq, 'commit', '-qm', 'main');
    git(root, 'clone', '-q', '--bare', hq, origin); git(hq, 'remote', 'add', 'origin', origin);
    git(root, 'clone', '-q', origin, server);
    git(hq, 'checkout', '-qb', 'feature'); writeFileSync(join(hq, 'only-base.txt'), 'first'); git(hq, 'add', '.'); git(hq, 'commit', '-qm', 'base'); git(hq, 'push', '-q', 'origin', 'feature');
    const asked = git(hq, 'rev-parse', 'HEAD');
    writeFileSync(join(hq, 'only-base.txt'), `moved-${ctx.seed}`); git(hq, 'commit', '-qam', 'moved'); git(hq, 'push', '-q', 'origin', 'feature');
    const newest = git(hq, 'rev-parse', 'HEAD'); assert.notEqual(asked, newest);
    const ssh = join(root, 'ssh'); writeFileSync(ssh, '#!/bin/sh\nshift\nexec sh -c "$1"\n', { mode: 0o755 });
    const normal = rig(join(root, 'probe'), 'P', () => false).d(new Date()).policy;
    const policy = { ...normal, ship: { ...normal.ship, cwd: hq, remote: 'origin', gitSsh: ssh }, placement: { ...normal.placement, remoteRepo: server, repoUrl: origin } };
    const live = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } } as never, { policy });
    const observations: unknown[] = [];
    let capsuleBase: string | undefined;
    const run = (name: string, body: 'relay' | 'native' | 'capsule', base: string, failSeed = false, checkpoint?: string) => {
      const dir = join(root, name, 'loop-agents', 'fleet-conductor');
      let started = false;
      const folder = join(root, `work-${name}`); mkdirSync(folder);
      const make = (commit: string, mission: boolean) => {
        if (mission) {
          const script = missionLaunchScript({ pathEnv: 'true', work: JSON.stringify(folder), checkout: fleetMissionCheckoutScript(policy, null, join(root, 'no-hq'), checkpoint ? 'park/G/abcdef123456' : `capsule-base/${commit}`), command: `echo '{"id":"sim"}' > "$w/receipt.tmp"`, startCommit: commit });
          // A seeded mission must not contact origin at all after seeding.
          const hidden = `${origin}.offline`;
          if (!checkpoint) renameSync(origin, hidden);
          let r: ReturnType<typeof spawnSync>;
          try { r = spawnSync('sh', ['-c', script], { env: { ...env, HOME: root, SSH_AUTH_SOCK: '' }, encoding: 'utf8' }); }
          finally { if (!checkpoint) renameSync(hidden, origin); }
          assert.equal(r.status, 0, String(r.stderr));
          assert.equal(JSON.parse(readFileSync(join(folder, 'receipt.json'), 'utf8')).startCommit, commit);
        }
        assert.equal(git(join(folder, 'tree'), 'rev-parse', 'HEAD'), commit);
        if (checkpoint) assert.equal(readFileSync(join(folder, 'tree', 'work.txt'), 'utf8'), 'saved work');
        assert.equal(readFileSync(join(folder, 'tree', 'only-base.txt'), 'utf8'), `moved-${ctx.seed}`);
        started = true;
        if (checkpoint) git(server, 'worktree', 'remove', '--force', join(folder, 'tree'));
      };
      const ports: Partial<ConductorPorts> = {
        resolveAskedBase: live.ports.resolveAskedBase,
        seedRepair: (host, t) => failSeed ? { ok: false, detail: 'server unavailable' } : liveSeedRepair(host, t, policy, hq, server),
        githubLogin: () => false,
        missionAvailable: () => body === 'capsule' ? { door: 'none', why: 'sim' } : { door: body === 'relay' ? 'relay' : 'native', why: 'sim' },
        prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }),
        launchMission: (_host, _id, _text, _launch, _pr, _guard, resume) => { assert.equal(resume, checkpoint ? 'park/G/abcdef123456' : `capsule-base/${newest}`); make(checkpoint ?? newest, true); return { ok: true, id: name }; },
        readMission: () => ({ status: 'running', id: name }),
        launch: (_host, _batch, goals) => { assert.equal(goals[0]!.base, checkpoint ?? newest); capsuleBase = goals[0]!.base; started = true; return { ok: true, detail: 'started' }; },
      };
      const r = rig(dir, 'G', () => body === 'relay', ports); r.hosts = ['server'];
      const ledgerPath = join(dir, 'ledger.json');
      const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as { goals: Record<string, GoalRow> };
      ledger.goals.G!.base = base;
      if (checkpoint) { ledger.goals.G!.resumedFrom = { branch: 'park/G/abcdef123456', host: 'server', head: checkpoint, ref: 'park/G/abcdef123456', at: new Date().toISOString() }; ledger.goals.G!.personWait = { saved: true } as unknown as GoalRow['personWait']; }
      writeFileSync(ledgerPath, JSON.stringify(ledger));
      writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: body === 'capsule' ? 'capsule' : 'mission' }, spot: { implement: 'mission' } }, limited: {} }));
      nodePlace({ ...r.d(new Date()), policy: body === 'capsule' ? { ...policy, yield: { ...policy.yield, forcedCapsule: true, explorationShare: 1 } } : policy });
      const book = readLedger({ dir });
      observations.push({ name, started, row: book.goals.G, batches: book.batches });
      return { started, book };
    };
    for (const body of ['relay', 'native', 'capsule'] as const) {
      const r = run(body, body, 'feature'); assert.equal(r.started, true, body);
      const batch = Object.values(r.book.batches)[0]!; assert.equal(batch.askedBases?.G?.commit, newest);
      assert.equal(batch.executionPath, body === 'capsule' ? 'capsule' : 'mission'); assert.equal(batch.ship, true);
      if (body !== 'capsule') assert.equal(batch.missionDoor, body);
      assert.equal(git(server, 'rev-parse', `refs/heads/capsule-base/${newest}`), newest);
    }
    // A stopped placement has saved work on its own checkpoint branch.
    git(server, 'checkout', '-qb', 'park/G/abcdef123456', newest);
    writeFileSync(join(server, 'work.txt'), 'saved work'); git(server, 'add', '.'); git(server, 'commit', '-qm', 'checkpoint');
    const checkpoint = git(server, 'rev-parse', 'HEAD'); git(server, 'checkout', '-q', 'main');
    for (const body of ['relay', 'native', 'capsule'] as const) {
      const resumed = run(`resumed-${body}`, body, 'feature', false, checkpoint);
      assert.equal(resumed.started, true);
      assert.equal(Object.values(resumed.book.batches)[0]!.askedBases?.G?.commit, newest);
      assert.equal(resumed.book.goals.G!.resumedFrom?.head, checkpoint);
    }
    capsuleBase = newest;
    // Run the real capsule workspace driver with the launch's base, without a GitHub connection.
    let seenCapsule = false;
    const workerPolicy = loadWorkerFleetPolicy();
    const driver = createChildHarnessFleetDriver({ ...realChildHarnessHost,
      start: (_argv, cwd) => {
        assert.equal(git(cwd, 'rev-parse', 'HEAD'), newest);
        assert.equal(readFileSync(join(cwd, 'only-base.txt'), 'utf8'), `moved-${ctx.seed}`);
        seenCapsule = true;
        const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        setTimeout(() => child.emit('close', 1), 1);
        return child as unknown as ChildProcess;
      }, rssBytes: () => null,
    }, { salvagePushPolicy: null, afterDone: null });
    const hidden = `${origin}.offline`; renameSync(origin, hidden);
    try {
      const worker = workerPolicy.drivers['child-harness']!;
      const launched = await driver.spawn({ goal: 'edit', owner: 'sim', params: { repo: server, base: capsuleBase, askRunId: 'run-sim' } }, worker, () => {}, workerPolicy);
      await driver.cleanup!(launched.ref, worker);
    } finally { renameSync(hidden, origin); }
    assert.equal(seenCapsule, true);
    const missing = run('missing', 'native', 'gone'); assert.equal(missing.started, false); assert.equal(missing.book.goals.G!.status, 'failed'); assert.match(missing.book.goals.G!.why, /no longer exists/);
    const blocked = run('blocked', 'native', 'feature', true); assert.equal(blocked.started, false); assert.equal(blocked.book.goals.G!.status, 'verified'); assert.match(blocked.book.goals.G!.why, /server unavailable/);
    // A commit named by its number: HQ looks in its own store, fetches exactly that one, and only the remote's own «nobody has it» ends the goal.
    const other = join(root, 'other'); git(root, 'clone', '-q', origin, other);
    const elsewhere = (name: string): string => { git(other, 'checkout', '-qb', name); writeFileSync(join(other, name), name); git(other, 'add', '.'); git(other, 'commit', '-qm', name); return git(other, 'rev-parse', 'HEAD'); };
    const has = (commit: string): boolean => spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: hq, env: { ...env, GIT_NO_LAZY_FETCH: '1' } }).status === 0;
    const pushed = elsewhere('pushed'); git(other, 'push', '-q', 'origin', 'pushed');
    const later = elsewhere('later'); git(other, 'push', '-q', 'origin', 'later');
    const kept = elsewhere('kept');
    assert.equal(has(pushed), false);
    assert.deepEqual(live.ports.resolveAskedBase!(pushed), { ok: true, commit: pushed }); assert.equal(has(pushed), true); assert.equal(has(later), false);
    const nobody = run('nobody', 'native', kept); assert.equal(nobody.started, false); assert.equal(nobody.book.goals.G!.status, 'failed'); assert.match(nobody.book.goals.G!.why, /commit not found, here or on origin/);
    renameSync(origin, hidden);
    try { const waits = run('waits', 'native', later); assert.equal(waits.started, false); assert.equal(waits.book.goals.G!.status, 'verified'); assert.match(waits.book.goals.G!.why, /not at HQ yet and could not be fetched/); }
    finally { renameSync(hidden, origin); }
    assert.deepEqual(live.ports.resolveAskedBase!(later), { ok: true, commit: later });
    ctx.recorder.event('asked-base', { base: 'feature', commit: newest, server, observations });
    return { ok: true };
  },
}];
