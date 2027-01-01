import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pullRailForLanding, railLedgerRun } from '../../../cli/rail-ledger-cli.js';
import { runGitCommand } from '../../../git-fs/runner.js';
import { decideGreenIntake } from '../../../land-graph/train/green-intake.js';
import { installingHosts, canaryLedger } from '../../../worker/fleet-canary-ledger.js';

test('a confirmed urgent landing fences the shell and hands its exact pin to the graph canary', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rail-landing-'));
  try {
    const git = (...args: string[]) => {
      const r = runGitCommand(root, ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', ...args]);
      if (r.status !== 0) throw Error(r.stderr);
      return r.stdout.trim();
    };
    git('init', '-qb', 'main');
    git('commit', '--allow-empty', '-qm', 'installed');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'runtime.ts'), 'export const version = 2;\n');
    git('add', 'runtime.ts');
    git('commit', '-qm', 'urgent');
    const sha = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', sha);
    const output: string[] = [];
    const pins: string[] = [];
    const run = () => railLedgerRun(['sh', 'install.sh'], {
      stateRoot: root, installedCommit: () => base, out: line => output.push(line),
      env: { OPS_GRAPH: 'rail', ELANOUS_ACTOR: 'pr.land', OPS_IN_URGENT_SHA: sha },
      spawn: (_, env) => {
        expect(installingHosts(root).size).toBe(1);
        pins.push(env.RAIL_PINNED_SHA!);
        return 0;
      },
    }, { pinRepo: root });
    expect(await run()).toBe(78);
    expect(pins).toEqual([]);
    expect(await pullRailForLanding(48787, {
      title: '[CEO-urgent] landing', baseRefName: 'main', mergedAt: '2026-12-21T00:00:00Z', mergeCommit: { oid: sha },
    }, root, { stateRoot: root, emit: args => { expect(args).toContain('urgent_sha=' + sha); return true; } })).toBe(true);
    expect(await run()).toBe(78);
    expect(pins).toEqual([]);
    mkdirSync(join(root, 'land-rail'), { recursive: true });
    writeFileSync(join(root, 'land-rail', 'installable-main.json'), JSON.stringify({ head: sha, passed: [sha] }));
    expect(await run()).toBe(0);
    expect(pins).toEqual([sha]);
    const db = canaryLedger(root);
    try {
      const rows = db.query('SELECT events.request, installSha, fact FROM events JOIN installs USING (installSha)').values();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.slice(1)).toEqual([sha, 'fleet-canary-pending']);
      expect(output).toContain('rail-request=' + rows[0]![0]);
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('green intake admits the repaired head only after draft clearance and a matching receipt', () => {
  const pr = { state: 'OPEN', head: 'a'.repeat(40), draft: false, roundCap: false };
  const receipt = { pr: 48787, head: 'a'.repeat(40), at: 2, receipt: 'GREEN' };
  const old = 'b29ac78eec601fda084b5928fe3b71bf45350818';
  const history = { departedHead: old, departed: 1 };
  expect(decideGreenIntake({ ...receipt, head: old }, pr, undefined, history, 3)).toBe('stale-head');
  expect(decideGreenIntake(receipt, { ...pr, draft: true }, undefined, history, 3)).toBe('draft');
  expect(decideGreenIntake(receipt, pr, undefined, history, 3)).toBe('admit');
});
