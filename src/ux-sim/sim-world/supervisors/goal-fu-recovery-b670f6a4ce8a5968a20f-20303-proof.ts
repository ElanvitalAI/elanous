// A graph commits in a nested checkout; the split-proof check must inspect the same checkout HQ ships.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy } from '../../../worker/fleet.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { loadCellDoorPolicy, planCellNew, planSplitProofs } from '../../../kit/cell-door/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-B670F6A4CE8A5968A20F-20303-PROOF',
  title: 'Split child proof is checked in the checkout HQ ships',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'split-recovery-'));
    const repo = join(root, 'repo');
    const git = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      mkdirSync(repo);
      git(repo, ['init', '-q', '-b', 'main']);
      git(repo, ['config', 'user.name', 'SimKit']); git(repo, ['config', 'user.email', 'sim@example.invalid']);
      writeFileSync(join(repo, 'base.txt'), 'base\n');
      // The fake repository supplies external gate devices, not product behavior.
      mkdirSync(join(repo, 'scripts', 'ratchets'), { recursive: true }); mkdirSync(join(repo, 'test'));
      for (const f of ['scripts/ci-typecheck-changed.ts', 'scripts/ci-isolation-hardcode-gate.ts']) writeFileSync(join(repo, f), 'process.exit(0);\n');
      for (const f of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) writeFileSync(join(repo, f), "import { test } from 'bun:test'; test('fake gate', () => {});\n");
      git(repo, ['add', '-A']); git(repo, ['commit', '-qm', 'base']);
      git(root, ['clone', '-q', '--bare', repo, 'origin.git']); git(repo, ['remote', 'add', 'origin', join(root, 'origin.git')]); git(repo, ['fetch', '-q', 'origin']);
      const base = git(repo, ['rev-parse', 'HEAD']).trim();
      const door = loadCellDoorPolicy();
      const contract = planCellNew({ id: 'ELAN-ASK-REST-OPEN-LIST-PROOF', claims: ['child behavior'], edges: ['boundary'] }, door, new Map()).contract;
      const files = planSplitProofs(contract, repo, door).files;
      const ship = loadShipToHqPolicy(resolve(import.meta.dir, '../../../../graphs/policies/worker-fleet.yaml'));
      const policy = loadWorkerFleetPolicy().drivers['child-harness']!;
      async function runChild(drop: boolean, interrupted = false, resume?: string) {
        let atStart: boolean[] = [];
        const host: ChildHarnessHost = {
          git: (cwd, args) => git(cwd, args), rssBytes: () => null,
          start(argv, cwd) {
            const nested = join(`${cwd}.worktrees`, 'child');
            mkdirSync(`${cwd}.worktrees`, { recursive: true });
            const at = argv[argv.indexOf('--base') + 1]!;
            git(cwd, ['worktree', 'add', '--detach', '-q', nested, at]);
            atStart = files.map(file => existsSync(join(nested, file)));
            if (!interrupted) {
              if (drop) rmSync(join(nested, files[0]!), { force: true });
              writeFileSync(join(nested, 'product.txt'), 'finished\n');
              git(nested, ['add', '-A']); git(nested, ['commit', '-qm', 'child']);
            }
            const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
            // The driver attaches listeners after the simulated process starts.
            setTimeout(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ stage: interrupted ? 'timed-out' : 'worktree-completed', ok: !interrupted, runId: 'sim-run' }) + '\n')); child.emit('close', interrupted ? 1 : 0); }, 1);
            return child as unknown as ChildProcess;
          },
        };
        const driver = createChildHarnessFleetDriver(host, { env: { [ship.env]: ship.value }, afterDone: null, salvagePushPolicy: null, rulesGatePolicy: null, spotCheckpointPolicy: null });
        const capsule = await driver.spawn({ goal: 'implement split child', owner: 'sim', params: { repo, base, ...(resume ? { start: resume } : {}), splitChild: { contract, files } } }, policy, () => {});
        await driver.cleanup!(capsule.ref, policy);
        return { end: driver.end(capsule.ref)!, atStart };
      }
      const [goodRun, parallelRun] = await Promise.all([runChild(false), runChild(false)]);
      const badRun = await runChild(true);
      const cut = await runChild(false, true);
      const kept = /CAPSULE_KEPT \S+ branch=\S+ head=([a-f0-9]{40})/.exec(cut.end.reason);
      const resumed = kept ? await runChild(false, false, kept[1]) : null;
      const resumedHead = resumed ? /CAPSULE_SHIP \S+ branch=\S+ head=([a-f0-9]{40})/.exec(resumed.end.reply) : null;
      const resumedNames = resumedHead ? git(repo, ['ls-tree', '-r', '--name-only', resumedHead[1]!]).trim().split('\n') : [];
      const proofCommits = resumedHead ? git(repo, ['log', '--format=%s', `${base}..${resumedHead[1]}`]).split('\n').filter(s => s === 'Prepare split child proof').length : 0;
      const good = goodRun.end, bad = badRun.end;
      const match = /CAPSULE_SHIP \S+ branch=(\S+) head=([a-f0-9]{40})/.exec(good.reply);
      const names = match ? git(repo, ['ls-tree', '-r', '--name-only', match[2]!]).trim().split('\n') : [];
      const other = /CAPSULE_SHIP \S+ branch=(\S+) head=([a-f0-9]{40})/.exec(parallelRun.end.reply);
      const otherNames = other ? git(repo, ['ls-tree', '-r', '--name-only', other[2]!]).trim().split('\n') : [];
      const ok = JSON.stringify(goodRun.atStart) === '[true,true,true]' && JSON.stringify(parallelRun.atStart) === '[true,true,true]' && JSON.stringify(badRun.atStart) === '[true,true,true]' && good.state === 'done' && !!match && files.every(f => names.includes(f)) && parallelRun.end.state === 'done' && !!other && other[1] !== match[1] && files.every(f => otherNames.includes(f)) && bad.state === 'blocked' && bad.reason.includes('missing its proof shards');
      const recovered = cut.end.state === 'blocked' && !!kept && resumed?.end.state === 'done' && JSON.stringify(resumed.atStart) === '[true,true,true]' && files.every(f => resumedNames.includes(f)) && proofCommits === 1;
      ctx.recorder.event('split-recovery', { goodRun, parallelRun, badRun, cut, resumed, names, otherNames, resumedNames, proofCommits });
      return ok && recovered ? { ok: true } : simWorldFailure('shipped split proof not verified in its actual checkout', JSON.stringify({ goodRun, parallelRun, badRun, cut, resumed, names, otherNames, resumedNames, proofCommits }));
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
