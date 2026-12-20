import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repairPrReader } from '../../../kit/elan-organ/repair-pr.js';
import { formLandRepairUnits } from '../../../kit/elan-organ/form-source.js';
import { loadOrgans } from '../../../kit/elan-organ/spec.js';
import { localGhAnswer } from '../../../kit/gh-proxy/local-answer.js';
import { liveDeps, loadFleetConductorPolicy, nodePass } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-ORGAN-GH-READS-PROOF',
  title: 'A landed refusal and a claimed snapshot head cost no GitHub API reads',
  async run(ctx) {
    const root = ctx.universeRoot;
    const cwd = join(root, 'repair-repo');
    mkdirSync(cwd, { recursive: true });
    // git-spawn-allow: isolated fixture, no network. The open PR head differs from the squash.
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8',
      env: { ...process.env, GIT_COMMITTER_DATE: '2026-12-18T10:00:00Z' } }).trim();
    git('init', '-q');
    git('remote', 'add', 'origin', 'https://github.com/example/repair.git');
    const commit = (subject: string) => git('-c', 'user.name=Test', '-c', 'user.email=test@example.org',
      'commit', '--no-gpg-sign', '--allow-empty', '-qm', subject);
    commit('Landed (#41)');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    commit('Repair in progress');
    const head = git('rev-parse', 'HEAD');
    const remote: string[] = [];
    const read = repairPrReader(root, { root: cwd, slug: 'example/repair' }, () => true, (args, opts) => {
      const local = localGhAnswer(args, opts.cwd ?? '', {
        git: (dir, argv) => ({ status: dir === cwd ? 0 : 1, stdout: argv[0] === 'config'
          ? 'https://github.com/example/repair.git' : head + '\trefs/pull/42/head' }),
        viewPrs: () => ({ fresh: true, rows: [{ number: 42, state: 'OPEN', isDraft: false }] }),
      });
      if (!local) remote.push(args.join(' '));
      return { ok: !!local, stdout: local?.stdout ?? Buffer.alloc(0), stderr: Buffer.from('unexpected API read') };
    });
    const spec = loadOrgans().find(o => o.name === 'land-repair')?.spec;
    if (!spec) return { ok: false, diff: 'Missing land-repair organ specification' };
    const formed = await formLandRepairUnits(spec, new Date('2026-12-18T10:05:00Z'), {
      rows: () => [41, 42].map(pr => ({ pr, head, at: '2026-12-18T10:01:00Z', cls: 'review-must-fix', why: 'failed', nextOwner: null })),
      laneTouched: () => new Set(), tried: () => new Set(), greenReceipt: () => null, pr: read,
      existingRepair: (_pr, _head, fact) => Date.parse(fact.headCommittedAt ?? '') === Date.parse('2026-12-18T10:00:00Z') ? 'active' : undefined,
    });
    const policy = loadFleetConductorPolicy();
    const fleet = liveDeps({ runId: 'repair', input: { vars: { stateRoot: root, seatState: root } } },
      { policy: { ...policy, ship: { ...policy.ship, cwd } } });
    mkdirSync(fleet.dir, { recursive: true });
    writeFileSync(join(fleet.dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: { 41: { pr: 41, state: 'pass' } } }));
    const pass = await nodePass({ ...fleet, ports: { ...fleet.ports, prView: () => { remote.push('fleet'); return null; } } });
    const actual = { skipped: formed.skipped, merged: pass.merged, remote };
    const expected = { skipped: [{ pr: 41, why: 'not open (MERGED)' }, { pr: 42, why: 'repair already owned by active' }], merged: [41], remote: [] };
    ctx.recorder.event('repair-reads', actual);
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: JSON.stringify({ expected, actual }) };
  },
}];
