import { spawnSync } from 'node:child_process';
import { pushProposal } from './proposal-push.js';
import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../instance/test-write-guard.js';
import { join } from 'node:path';
import { readLedger, loadFleetConductorPolicy, nodePrBook, nodeReport, type ConductorPorts } from './graph-nodes.js';
import { sweepProposals } from './foreign-pr.js';
import { proposalProof } from '../../ux-sim/sim-world/fleet/fleet-proposal-adopt.js';

const testRoot = () => mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? process.cwd() : tmpdir(), 'proposal-'));

test('harvest closes an abandoned proposal and reports it', async () => {
  const root = testRoot();
  try {
    const closed: number[] = [];
    const ports = {
      proposalSnapshot: () => [{ state: 'OPEN', number: 11, headRefName: 'fleet/proposal-1-aaaaaaaaaaaa', baseRefName: 'UX/work',
        headRefOid: 'b'.repeat(40), isDraft: true, isCrossRepository: false, createdAt: '2026-12-15T00:00:00Z' }],
      endedParents: () => new Map([[1, { number: 1, state: 'CLOSED', headRefName: 'UX/work', isCrossRepository: false }]]),
      closeProposal: (pr: number) => { closed.push(pr); return true; },
    } as unknown as ConductorPorts;
    const d = { dir: join(root, 'agents', 'fleet'), now: new Date('2026-12-16T00:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(), ports };
    await nodePrBook(d);
    expect(closed).toEqual([11]);
    expect(nodeReport(d).proposals).toMatchObject({ 'closed-stale': 1, open: 0 });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('proposal guards, handoff, stale cleanup and landing across ticks', async () => {
  const root = testRoot();
  try { expect((await proposalProof(root)).filter(c => !c.ok)).toEqual([]); }
  finally { rmSync(root, { recursive: true, force: true }); }
});

test('refused adoption refreshes owner head on every review retry', () => {
  const dir = testRoot();
  try {
    const ledger = readLedger({ dir });
    const now = new Date('2026-12-16T00:00:00Z');
    const ref = 'refs/heads/UX/work';
    ledger.proposalSweep = { rows: { 11: { pr: 1, head: 'b'.repeat(40), checkedAt: now.toISOString(),
      why: 'moved-during-adopt', refusedRef: ref } } };
    const requests: string[] = [];
    let remote = 'c'.repeat(40);
    const ports = {
      proposalSnapshot: () => [],
      proposalGit: () => ({ status: 0, stdout: remote + '\t' + ref, stderr: '' }),
      deltaReview: (_pr: number, head: string) => { requests.push(head); return requests.length > 1; },
    } as unknown as ConductorPorts;
    const d = { dir, now, runId: 'test', policy: loadFleetConductorPolicy(), ports };
    sweepProposals(d, ledger, () => {}, () => {});
    remote = 'd'.repeat(40);
    sweepProposals(d, ledger, () => {}, () => {});
    expect(requests).toEqual(['c'.repeat(40), 'd'.repeat(40)]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('existing foreign pregate stays verify-only after adoption', async () => {
  const root = testRoot();
  try {
    await proposalProof(root);
    const ledger = readLedger({ dir: join(root, 'loop-agents', 'fleet-conductor') });
    expect(ledger.pregates[1]).toMatchObject({ state: 'queued', verifyOnly: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('real Git keeps both sides of a moved stack and refuses an intermediate parent push', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stack-git-'));
  try {
    const git = (args: string[], env = process.env) => spawnSync('git', args, { cwd: root, encoding: 'utf8',
      env: { ...env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
    const run = (...args: string[]) => {
      const r = git(args);
      if (r.status !== 0) throw Error(r.stderr);
      return r.stdout.trim();
    };
    run('init', '-q');
    run('config', 'user.name', 'Test');
    run('config', 'user.email', 'test@example.invalid');
    run('commit', '--allow-empty', '-qm', 'base');
    const base = run('rev-parse', 'HEAD');
    const tree = run('rev-parse', 'HEAD^{tree}');
    const parent = run('commit-tree', tree, '-p', base, '-m', 'owner');
    const draft = run('commit-tree', tree, '-p', base, '-m', 'repair');
    const branch = 'fleet/proposal-1-' + base.slice(0, 12);
    run('branch', 'work', parent);
    run('branch', branch, draft);
    const policy = loadFleetConductorPolicy();
    run('remote', 'add', policy.ship.remote, root);
    let pushes = 0;
    const ports = {
      proposalSnapshot: () => [
        { number: 1, state: 'OPEN', headRefName: 'work', headRefOid: parent, isCrossRepository: false, updatedAt: '2026-12-01' },
        { number: 2, state: 'OPEN', headRefName: branch, headRefOid: draft, baseRefName: 'work', isCrossRepository: false, isDraft: true },
      ],
      ownerBusy: () => false, hqLaneText: () => '', sealedGreen: () => true,
      proposalGit: (args: string[], expected?: string) => {
        if (!expected) return git(args);
        pushes++;
        const result = pushProposal(git, args, expected);
        return { ...result, status: null }; // child exited before reporting the successful update
      },
      closeProposal: () => true, deltaReview: () => true,
    } as unknown as ConductorPorts;
    const dir = join(root, 'conductor');
    await nodePrBook({ dir, policy, ports, now: new Date('2026-12-16'), runId: 'git' });
    expect(run('show', '-s', '--format=%P', 'work')).toBe(parent + ' ' + draft);
    expect(readLedger({ dir }).proposalSweep?.rows[2]?.why).toBe('pushing');
    await nodePrBook({ dir, policy, ports, now: new Date('2026-12-17'), runId: 'restart' });
    expect(pushes).toBe(1);
    expect(readLedger({ dir }).proposalSweep?.rows[2]?.adopted).toBe(true);
    const next = run('commit-tree', tree, '-p', 'work', '-m', 'next');
    expect(pushProposal(git, ['push', policy.ship.remote, next + ':refs/heads/work'], parent).status).not.toBe(0);
    expect(run('rev-parse', 'work')).not.toBe(next);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
