import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { closeRequest, loadRailPolicy, openRequest } from '../../../kit/stage-ledger/rail.js';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import { SWEEP } from '../../../worker/fleet-canary.js';
import { railCanaryNode } from '../../../worker/rail-canary-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANARY-DRAFTS-SWEEP', title: 'Old completed canary drafts and branches are swept',
  async run(ctx) {
    const root = ctx.universeRoot, repo = join(root, 'repo'), origin = join(root, 'origin.git');
    mkdirSync(repo, { recursive: true });
    const git = (cwd: string, args: string[], extra: Record<string, string> = {}) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 'Sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'Sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid', ...extra } }).trim();
    git(root, ['init', '--bare', origin]); git(repo, ['init']); git(repo, ['remote', 'add', 'origin', origin]);
    writeFileSync(join(repo, 'file'), 'probe'); git(repo, ['add', 'file']);
    const old = new Date(Date.now() - 48 * 3600_000).toISOString();
    git(repo, ['commit', '-m', 'old'], { GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old });
    const sha = git(repo, ['rev-parse', 'HEAD']), other = 'a'.repeat(40), missing = 'b'.repeat(40), recent = 'c'.repeat(40), orphan = 'd'.repeat(40), orphanRecent = 'e'.repeat(40), orphanMissing = 'f'.repeat(40);
    const b1 = `canary/${sha.slice(0, 12)}-1`, b2 = `canary/${other.slice(0, 12)}-2`, b3 = `canary/${missing.slice(0, 12)}-1`, b4 = `canary/${recent.slice(0, 12)}-1`;
    for (const b of [b1, b2, b3]) git(repo, ['push', 'origin', `HEAD:refs/heads/${b}`]);
    git(repo, ['commit', '--allow-empty', '-m', 'new']); git(repo, ['push', 'origin', `HEAD:refs/heads/${b4}`]);
    const newHead = git(repo, ['rev-parse', 'HEAD']);
    const prs = [
      { number: 11, title: `Fleet canary implement-${sha.slice(0,12)}-1`, isDraft: true, isCrossRepository: false, headRefName: b1, headRefOid: sha, createdAt: old },
      { number: 12, title: `Fleet canary repair-${other.slice(0,12)}-2`, isDraft: true, isCrossRepository: false, headRefName: b2, headRefOid: sha, createdAt: old },
      { number: 13, title: `Fleet canary implement-${missing.slice(0,12)}-1`, isDraft: true, isCrossRepository: false, headRefName: b3, headRefOid: sha, createdAt: old },
      { number: 14, title: `Fleet canary implement-${recent.slice(0,12)}-1`, isDraft: true, isCrossRepository: false, headRefName: b4, headRefOid: newHead, createdAt: new Date().toISOString() },
      { number: 15, title: `Fleet canary implement-${orphan.slice(0,12)}-1`, isDraft: true, isCrossRepository: false, headRefName: `canary/${orphan.slice(0,12)}-1`, headRefOid: sha, createdAt: old },
      { number: 16, title: `Fleet canary implement-${orphanRecent.slice(0,12)}-1`, isDraft: true, isCrossRepository: false, headRefName: `canary/${orphanRecent.slice(0,12)}-1`, headRefOid: sha, createdAt: new Date().toISOString() },
      { number: 17, title: `Fleet canary implement-${orphanMissing.slice(0,12)}-1`, isDraft: true, isCrossRepository: false, headRefName: `canary/${orphanMissing.slice(0,12)}-1`, headRefOid: sha, createdAt: old },
    ];
    const io = { stateRoot: root, policy: loadRailPolicy().policy!, host: 'controller' }, req = { kind: 'rail', door: 'rail run', actor: 'graph:rail' };
    const open = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!open.ok) throw Error(open.reason);
    closeRequest(io, { ...req, id: open.id }, { rc: 0, target: sha });
    const db = canaryLedger(root);
    try {
      for (const [install, goal, pr] of [[sha, `implement-${sha.slice(0,12)}-1`, 11], [other, `repair-${other.slice(0,12)}-2`, 12], [recent, `implement-${recent.slice(0,12)}-1`, 14], [orphan, `implement-${orphan.slice(0,12)}-1`, 15], [orphanRecent, `implement-${orphanRecent.slice(0,12)}-1`, 16]] as const)
        db.query('INSERT INTO results VALUES (?,?,?)').run(install, goal, JSON.stringify({ installSha: install, goal, pr, stage: 'S10', reason: 'ok', sha: install }));
    } finally { db.close(); }
    // The rail's own node: what GRAPH rail-canary runs after every install.
    const harvest = async (ports: Parameters<typeof railCanaryNode>[1]) => {
      const r = await railCanaryNode(root, ports)({ nodeInput: { action: 'harvest' }, input: { receipt: `rail-request=${open.id}` }, outputs: {} } as never);
      assert.equal(r.outcome, 'ok', JSON.stringify(r));
    };
    let failOnce = true;
    const ports = { sweepDevice: { repo, gh: (args: string[]) => {
      if (args[1] === 'list') return JSON.stringify(prs.filter(p => p.headRefName === args[args.indexOf('--head') + 1]));
      if (args[1] === 'close') { if (args[2] === '12' && failOnce) { failOnce = false; throw Error('network timeout'); } const i = prs.findIndex(p => String(p.number) === args[2]); if (i < 0) throw Error('missing PR'); prs.splice(i, 1); return ''; }
      throw Error('unexpected call');
    } } };
    await harvest(ports);
    assert.ok(git(origin, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).includes(b1), 'a build installed today keeps its draft');
    const aged = canaryLedger(root);
    try { aged.query('UPDATE installs SET at=? WHERE installSha=?').run(old, sha); } finally { aged.close(); }
    await harvest(ports);
    await harvest(ports);
    const refs = git(origin, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').filter(Boolean).sort();
    assert.deepEqual(refs, [b3, b4].sort(), 'old completed branches must be gone, others preserved');
    assert.deepEqual(prs.map(p => p.number).sort(), [13, 14, 16, 17], 'old completed draft PRs including orphans must be gone, others preserved');
    // Drive the same harvest with an orphan exactly at expiry, a foreign account, and bad GitHub answers.
    const edge = '1'.repeat(40), foreign = '2'.repeat(40), broken = '3'.repeat(40), boundary = Date.now();
    const edgeGoal = `implement-${edge.slice(0,12)}-1`, foreignGoal = `implement-${foreign.slice(0,12)}-1`, brokenGoal = `implement-${broken.slice(0,12)}-1`;
    prs.push(
      { number: 18, title: `Fleet canary ${edgeGoal}`, isDraft: true, isCrossRepository: false, headRefName: `canary/${edge.slice(0,12)}-1`, headRefOid: sha, createdAt: new Date(boundary - 86_400_000).toISOString() },
      { number: 19, title: `Fleet canary ${foreignGoal}`, isDraft: true, isCrossRepository: true, headRefName: `canary/${foreign.slice(0,12)}-1`, headRefOid: sha, createdAt: old },
      { number: 20, title: `Fleet canary ${brokenGoal}`, isDraft: true, isCrossRepository: false, headRefName: `canary/${broken.slice(0,12)}-1`, headRefOid: sha, createdAt: old },
    );
    const edgeDb = canaryLedger(root);
    try {
      for (const [install, goal, pr] of [[edge, edgeGoal, 18], [foreign, foreignGoal, 19], [broken, brokenGoal, 20]] as const)
        edgeDb.query('INSERT INTO results VALUES (?,?,?)').run(install, goal, JSON.stringify({ installSha: install, goal, pr }));
    } finally { edgeDb.close(); }
    let answer = '';
    const edgePorts = { sweepDevice: { repo, gh: (args: string[]) => {
      if (args[1] === 'list' && args[args.indexOf('--head') + 1] === `canary/${broken.slice(0,12)}-1` && answer !== 'valid') return answer;
      return ports.sweepDevice.gh(args);
    } } };
    const realNow = Date.now;
    try {
      Date.now = () => boundary;
      for (answer of ['', 'unknown', '{broken', '{}']) {
        await harvest(edgePorts);
        assert.deepEqual(prs.map(p => p.number).sort((a, b) => a-b), [13,14,16,17,18,19,20], 'unknown answers and expiry boundary preserve drafts');
      }
      answer = 'valid';
      await harvest(edgePorts);
      assert.deepEqual(prs.map(p => p.number).sort((a, b) => a-b), [13,14,16,17,18,19], 'old valid draft closes, exact boundary and foreign account remain');
      Date.now = () => boundary + 1;
      await harvest(edgePorts);
      assert.deepEqual(prs.map(p => p.number).sort((a, b) => a-b), [13,14,16,17,19], 'one millisecond past expiry closes the draft');
    } finally { Date.now = realNow; }
    // Two independent harvest processes, representing different hosts/accounts, race the same outside device.
    const race = '4'.repeat(40), raceGoal = `implement-${race.slice(0,12)}-1`, marker = join(root, 'concurrent-pr');
    const raceDb = canaryLedger(root);
    try { raceDb.query('INSERT INTO results VALUES (?,?,?)').run(race, raceGoal, JSON.stringify({ installSha: race, goal: raceGoal, pr: 21 })); }
    finally { raceDb.close(); }
    writeFileSync(marker, 'open');
    const child = join(import.meta.dir, 'canary-drafts-sweep-child.ts');
    const launch = (actor: string) => Bun.spawn([process.execPath, child, root, repo, open.id, actor], { stdout: 'ignore', stderr: 'pipe' });
    const first = launch('host-a/account-a');
    const entered = join(root, 'sweep-entered');
    for (let i = 0; i < 200 && !existsSync(entered); i++) await Bun.sleep(25);
    assert.ok(existsSync(entered), 'first process entered the external read');
    const second = launch('host-b/account-b');
    assert.equal(await second.exited, 0, await new Response(second.stderr).text());
    writeFileSync(join(root, 'sweep-release'), 'release');
    assert.equal(await first.exited, 0, await new Response(first.stderr).text());
    assert.equal(readFileSync(join(root, 'sweep-calls'), 'utf8'), 'host-a/account-a\n', 'two processes close only once');
    assert.equal(existsSync(marker), false, 'concurrent sweep completed');
    // Simulate a dead owner by expiring its lease, then retry the real entry.
    writeFileSync(marker, 'open'); rmSync(entered, { force: true }); rmSync(join(root, 'sweep-calls'));
    const recovery = canaryLedger(root);
    try { recovery.query('INSERT OR REPLACE INTO canary_sweep_owner VALUES (?,?,?)').run('canary-drafts-sweep', 'dead-host', Date.now() - 1); }
    finally { recovery.close(); }
    const resumed = launch('host-b/account-b');
    assert.equal(await resumed.exited, 0, await new Response(resumed.stderr).text());
    assert.equal(readFileSync(join(root, 'sweep-calls'), 'utf8'), 'host-b/account-b\n', 'expired owner can be recovered');
    // CANARY-SWEEP-AFTER-THE-ANSWER: 60 old drafts wait when a build that has no answer yet is measured. The answer comes first; one sweep takes at most
    // 20 of them, asks for the branches once, deletes them with one push, and stops when its time is over.
    const many = Array.from({ length: 60 }, (_, i) => ('70' + (i + 16).toString(16)).repeat(10));
    const name = (s: string) => `canary/${s.slice(0, 12)}-1`, left = () => git(origin, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']).split('\n').filter(b => many.some(s => name(s) === b)).length;
    git(repo, ['push', 'origin', ...many.map(s => `${sha}:refs/heads/${name(s)}`)]);
    const fresh = '6'.repeat(40), request = openRequest(io, { ...req, actor: { actor: req.actor, basis: 'sim' } });
    if (!request.ok) throw Error(request.reason);
    closeRequest(io, { ...req, id: request.id }, { rc: 0, target: fresh });
    const manyDb = canaryLedger(root);
    try { for (const s of many) manyDb.query('INSERT INTO results VALUES (?,?,?)').run(s, `implement-${s.slice(0,12)}-1`, JSON.stringify({ installSha: s, goal: `implement-${s.slice(0,12)}-1`, pr: null })); }
    finally { manyDb.close(); }
    const answers: number[] = [], pushes = join(root, 'pushes');
    writeFileSync(join(origin, 'hooks', 'post-receive'), `#!/bin/sh\necho push >> '${pushes}'\n`, { mode: 0o755 });
    const answered = () => { const db = canaryLedger(root); try { return db.query('SELECT 1 FROM results WHERE installSha=?').all(fresh).length; } finally { db.close(); } };
    const one = (slowMs = 0) => railCanaryNode(root, { facts: { hosts: [] } as never, sweepDevice: { repo, gh: () => { answers.push(answered()); clock += slowMs; return '[]'; } } })(
      { nodeInput: { action: 'harvest' }, input: { receipt: `rail-request=${request.id}` }, outputs: {} } as never);
    let clock = 0;
    try {
      Date.now = () => realNow() + clock;
      await one();
      const asked = answers.length; // the one recent branch may take a place
      assert.ok(asked === SWEEP.branches || asked === SWEEP.branches - 1, `one sweep asks about at most 20 drafts: ${asked}`);
      assert.ok(answers.every(n => n > 0), 'the answer of the new build is recorded before the first old draft is looked at');
      assert.equal(left(), 60 - asked, 'every old branch it asked about is gone');
      assert.equal(readFileSync(pushes, 'utf8'), 'push\n', 'one push for all of them');
      answers.length = 0;
      await one(20_000);
      assert.equal(answers.length, 2, 'a slow GitHub ends the sweep before its minute is over');
      assert.equal(left(), 58 - asked, 'what it finished is still deleted');
      clock = 0; await one(); await one(); await one();
      assert.equal(left(), 0, 'the next installs take the rest');
    } finally { Date.now = realNow; }
    ctx.recorder.event('sweep', { refs, prs: prs.map(p => p.number) });
    return { ok: true };
  },
}];
