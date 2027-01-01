import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { endAfterRepair, repairPushBack, type RepairPushOps } from '../../../worker/capsule-repair-target.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-11D75BBE84E5687D0B7C-4283-PROOF',
  title: 'Repair compares with the main it was built on',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot!, 'repair-base-'));
    try {
      const repo = join(root, 'repo'); mkdirSync(repo);
      const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
      git('init', '-q'); git('config', 'user.name', 'sim'); git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(repo, 'target.txt'), 'original\n'); git('add', '.'); git('commit', '-qm', 'common');
      const common = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'main.txt'), 'new main\n'); git('add', '.'); git('commit', '-qm', 'main moved');
      const main = git('rev-parse', 'HEAD'); git('update-ref', 'refs/remotes/origin/main', main);
      git('checkout', '-q', '--detach', common);
      writeFileSync(join(repo, 'target.txt'), 'PR\n'); git('add', '.'); git('commit', '-qm', 'PR');
      const target = git('rev-parse', 'HEAD');
      writeFileSync(join(repo, 'target.txt'), 'repaired\n'); git('add', '.'); git('commit', '-qm', 'repair');
      const head = git('rev-parse', 'HEAD');
      let count = 0;
      const run = (pin: string, tip: string, pr: string = target, input?: string) => {
        const hook = join(root, `hook-${count++}`); mkdirSync(hook);
        copyFileSync(resolve('src/worker/pre-push-hook.ts'), join(hook, 'check.ts'));
        writeFileSync(join(hook, 'settings.json'), JSON.stringify({ fileCap: 60, extraFiles: 0, errors: 10, repairs: 2, ratchetGuides: {}, repairRemote: 'origin', repoUrl: '', fetchTimeoutS: 1, installTimeoutS: 1, pushTypecheckTimeoutS: 1 }));
        writeFileSync(join(hook, 'repair-head'), pr); writeFileSync(join(hook, 'repair-base'), pin);
        const result = spawnSync('bun', [join(hook, 'check.ts')], { cwd: repo, input: input ?? `refs/heads/repair ${tip} refs/heads/repair ${'0'.repeat(40)}\n`, encoding: 'utf8' });
        return { status: result.status, stderr: result.stderr, refusal: result.status === 0 ? '' : readFileSync(join(hook, 'diff-refused'), 'utf8') };
      };
      const accepted = run(main, head);
      assert.equal(accepted.status, 0, `diverged main must not refuse the repair: ${accepted.stderr}`);
      const retry = run(main, head, target, '');
      assert.equal(retry.status, 0, `up-to-date retry must use the same repair base: ${retry.stderr}`);
      const twoRefs = run(main, head, target, `refs/heads/one ${head} refs/heads/one ${'0'.repeat(40)}\nrefs/heads/two ${head} refs/heads/two ${'0'.repeat(40)}\n`);
      assert.equal(twoRefs.status, 0, `multiple refs must use the same repair base: ${twoRefs.stderr}`);

      // The fleet's real delivery and outcome paths; only the remote is simulated. No git push is executed.
      const repairTarget = { pr: 4283, branch: 'repair/proof', head: target };
      let remoteHead = target; let attempts = 0; let acceptedWrites = 0;
      let mode: 'offline' | 'normal' | 'uncertain' = 'offline';
      let unreadable = 0; let prState: string | null = 'OPEN';
      const ops: RepairPushOps = {
        prState: () => prState,
        git(cwd, args) {
          if (args[0] === 'ls-remote') {
            if (unreadable > 0) { unreadable--; throw new Error('simulated remote read timeout'); }
            return `${remoteHead}\trefs/heads/repair/proof\n`;
          }
          if (args[0] === 'push') {
            attempts++;
            assert.equal(args[3], `${head}:refs/heads/repair/proof`);
            assert.equal(args[4], `--force-with-lease=refs/heads/repair/proof:${target}`);
            const hook = run(main, head);
            if (hook.status !== 0) throw new Error(hook.stderr);
            if (mode === 'offline') throw new Error('simulated network failure');
            if (remoteHead !== target) throw new Error('lease refused');
            remoteHead = head; acceptedWrites++;
            if (mode === 'uncertain') { unreadable = 2; throw new Error('simulated timeout after delivery'); }
            return '';
          }
          return execFileSync('git', [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
        },
      };
      const deliver = () => repairPushBack({ target: repairTarget, checkouts: [repo], remote: 'origin', repo, push: true, ops });
      const childEnd = { state: 'done' as const, turns: 1, sessionId: 'proof', reply: '', reason: 'terminal worktree-completed (done)' };
      const failed = deliver();
      assert.equal(failed.reached, false); assert.equal(remoteHead, target);
      assert.equal(endAfterRepair(childEnd, repairTarget, failed, 'proof').state, 'blocked');
      mode = 'normal';
      const retried = deliver();
      assert.equal(retried.reached, true); assert.equal(retried.pushed, head); assert.equal(remoteHead, head);
      assert.equal(endAfterRepair(childEnd, repairTarget, retried, 'proof').state, 'done');
      const repeated = deliver();
      assert.equal(repeated.reached, true); assert.equal(acceptedWrites, 1); assert.equal(attempts, 3);
      // A cut after the remote accepted the write is not a success until its head can be read again.
      remoteHead = target; attempts = 0; acceptedWrites = 0; mode = 'uncertain';
      const cut = deliver();
      assert.equal(cut.reached, false); assert.equal(cut.remoteHead, null); assert.equal(remoteHead, head);
      assert.equal(endAfterRepair(childEnd, repairTarget, cut, 'proof').state, 'blocked');
      mode = 'normal';
      const resumed = deliver();
      assert.equal(resumed.reached, true); assert.equal(acceptedWrites, 1); assert.equal(attempts, 2);
      remoteHead = target; attempts = 0; prState = null;
      const unknown = deliver();
      assert.equal(unknown.reached, false); assert.equal(attempts, 0);
      assert.equal(endAfterRepair(childEnd, repairTarget, unknown, 'proof').state, 'blocked');

      // Two separate senders race against a fake remote's atomic expected-head update.
      const remoteRef = 'refs/elanous/sim-remote';
      git('update-ref', remoteRef, target);
      const writes = join(root, 'writes'); const sender = join(root, 'sender.ts');
      writeFileSync(sender, `
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { repairPushBack } from ${JSON.stringify(resolve('src/worker/capsule-repair-target.ts'))};
const repo = ${JSON.stringify(repo)}, target = ${JSON.stringify(target)}, head = ${JSON.stringify(head)};
const remoteRef = ${JSON.stringify(remoteRef)}, writes = ${JSON.stringify(writes)}, hook = process.argv[2];
const git = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
const ops = { prState: () => 'OPEN', git(cwd, args) {
  if (args[0] === 'ls-remote') return git(['rev-parse', remoteRef]) + '\\trefs/heads/repair/proof\\n';
  if (args[0] === 'push') {
    if (args[3] !== head + ':refs/heads/repair/proof' || args[4] !== '--force-with-lease=refs/heads/repair/proof:' + target) throw Error('wrong lease');
    const check = spawnSync('bun', [hook + '/check.ts'], { cwd: repo, input: 'refs/heads/repair ' + head + ' refs/heads/repair ' + '0'.repeat(40) + '\\n', encoding: 'utf8' });
    if (check.status !== 0) throw Error(check.stderr);
    git(['update-ref', remoteRef, head, target]);
    appendFileSync(writes, 'accepted\\n');
    return '';
  }
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] });
}};
const result = repairPushBack({ target: { pr: 4283, branch: 'repair/proof', head: target }, checkouts: [repo], remote: 'origin', repo, push: true, ops });
console.log(JSON.stringify({ reached: result.reached, remoteHead: result.remoteHead }));
`);
      const runSender = (n: number) => new Promise<{ code: number | null; out: string; err: string }>((resolveSender, reject) => {
        const hook = join(root, `race-hook-${n}`); mkdirSync(hook);
        for (const file of ['check.ts', 'settings.json', 'repair-head', 'repair-base']) copyFileSync(join(root, 'hook-0', file), join(hook, file));
        const child = spawn('bun', [sender, hook], { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] });
        let out = ''; let err = '';
        child.stdout.on('data', (data) => { out += String(data); }); child.stderr.on('data', (data) => { err += String(data); });
        child.on('error', reject); child.on('close', (code) => resolveSender({ code, out, err }));
      });
      const concurrent = await Promise.all([runSender(1), runSender(2)]);
      for (const result of concurrent) {
        assert.equal(result.code, 0, result.err);
        assert.deepEqual(JSON.parse(result.out), { reached: true, remoteHead: head });
      }
      assert.equal(readFileSync(writes, 'utf8'), 'accepted\n');
      assert.equal(git('rev-parse', remoteRef), head);

      // Enter through the fleet driver's real spawn/cleanup/end, faking only its external host and child.
      let fleetRemote = target; let fleetWrites = 0; let reads = 0;
      const host: ChildHarnessHost = {
        git(cwd, args) {
          if (args[0] === 'fetch') return '';
          if (args[0] === 'worktree' && args[1] === 'add') { mkdirSync(args.at(-2)!, { recursive: true }); return ''; }
          if (args[0] === 'worktree' && args[1] === 'remove') { rmSync(args.at(-1)!, { recursive: true, force: true }); return ''; }
          if (args[0] === 'worktree' && args[1] === 'list') return `worktree ${repo}\nHEAD ${target}\n\nworktree ${root}/capsule/${basename(cwd)}.worktrees/self-impl-proof\nHEAD ${head}\n`;
          if (args[0] === 'rev-parse' && args[1] === '--git-common-dir') return repo;
          if (args[0] === 'rev-parse') return `${cwd.includes('.worktrees') ? head : target}\n`;
          if (args[0] === 'merge-base') return '';
          if (args[0] === 'push') {
            assert.equal(args[3], `${head}:refs/heads/repair/proof`);
            assert.equal(args[4], `--force-with-lease=refs/heads/repair/proof:${target}`);
            const hook = run(main, head);
            if (hook.status !== 0) throw new Error(hook.stderr);
            if (fleetRemote !== target) throw new Error('lease refused');
            fleetRemote = head; fleetWrites++;
            return '';
          }
          if (args[0] === 'ls-remote') return `${fleetRemote}\trefs/heads/repair/proof\n`;
          return '';
        },
        start() {
          const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
          child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kill = () => true;
          setTimeout(() => { child.stdout.emit('data', Buffer.from(`${JSON.stringify({ stage: 'worktree-completed', ok: true, runId: 'proof' })}\n`)); child.emit('close', 0); }, 2);
          return child as unknown as ChildProcess;
        },
        rssBytes: () => null,
        prExists: () => true,
        openDraftPr: () => { throw new Error('repair must not open a PR'); },
        prHead: (pr) => pr === 4283 && ++reads > 1 ? { base: main, branch: 'repair/proof', head: target, state: 'OPEN', crossRepository: false } : null,
      };
      const driver = createChildHarnessFleetDriver(host, { afterDone: null, env: {} });
      const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
      const spawned = await driver.spawn({ goal: 'LAND-REPAIR-4283 — repair the PR', owner: 'sim', params: { repo, repairPr: 4283, goalId: 'LAND-REPAIR-4283' } }, policy, () => {});
      await driver.cleanup!(spawned.ref, policy);
      const fleetEnd = driver.end(spawned.ref)!;
      assert.equal(fleetWrites, 1); assert.equal(fleetRemote, head); assert.equal(fleetEnd.state, 'done');
      assert.match(fleetEnd.reply, /CHILD_RESULT LAND-REPAIR-4283 pr=4283 head=/);

      writeFileSync(join(repo, 'outside.txt'), 'outside\n'); git('add', '.'); git('commit', '-qm', 'outside');
      const outsideHead = git('rev-parse', 'HEAD');
      const outside = run(main, outsideHead);
      assert.equal(outside.status, 1); assert.match(outside.refusal, /outside target 1\/0/);
      const mixedRefs = run(main, head, target, `refs/heads/one ${head} refs/heads/one ${'0'.repeat(40)}\nrefs/heads/two ${outsideHead} refs/heads/two ${'0'.repeat(40)}\n`);
      assert.equal(mixedRefs.status, 1); assert.match(mixedRefs.refusal, /outside target 1\/0/);
      const missing = run('f'.repeat(40), head);
      assert.equal(missing.status, 1); assert.match(missing.refusal, /could not|failed|not a valid/i);
      const wrongTarget = run(main, head, main);
      assert.equal(wrongTarget.status, 1); assert.match(wrongTarget.refusal, /repair target is not an ancestor/);
      ctx.recorder.event('repair.comparison', { accepted: accepted.status, outside: outside.status, missing: missing.status, wrongTarget: wrongTarget.status });
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.message : String(error)); }
    finally { rmSync(root, { recursive: true, force: true }); }
  },
}];