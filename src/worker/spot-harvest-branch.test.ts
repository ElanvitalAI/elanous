import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hqBranchRefusal } from '../autopilot/mission-run-lock.js';
import { loadMissionHarvestPolicy, registerSupervisorMission } from '../kit/fleet-conductor/mission-harvest.js';
import { startSpotHarvestMission } from './spot-harvest-mission.js';
import { parseGoalsText } from '../cli/fleet-cli.js';

const row = { missionId: '11111111-1111-4111-8111-111111111111', host: 'server-a', cell: 'CELL-A', version: '0.4.32', priority: 'P1', title: 'other', branch: 'fleet/shared', checkout: '/work', base: 'main', seat: 'TC', claim: false };

test('HQ registered branch blocks a different server before the spot worktree is created', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-branch-'));
  try {
    const policy = loadMissionHarvestPolicy();
    expect(hqBranchRefusal(join(dir, 'missing'), 'fleet/shared', 'server-b')).toBeNull(); // the first mission of a new HQ
    expect(registerSupervisorMission(dir, policy, row, new Date()).ok).toBe(true);
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBe('Branch fleet/shared is already registered on server-a');
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b', '  ')).toBe('A duplicate override requires a nonblank reason');
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b', 'parallel repair')).toBeNull();
    expect(hqBranchRefusal(dir, 'fleet/other', 'server-b')).toBeNull();
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-a')).toBeNull();
    await expect(startSpotHarvestMission({ repo: '/does-not-exist', dir, branch: row.branch, base: row.base, prompt: 'work', registration: { ...row, host: 'server-b' } })).rejects.toThrow('Branch fleet/shared is already registered on server-a');
    appendFileSync(join(dir, policy.inbox), '{broken');
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBe('Branch fleet/shared is already registered on server-a');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: { b1: { id: 'b1', missionId: row.missionId, host: row.host, state: 'placed' } } }));
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBe('Branch fleet/shared is already registered on server-a');
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: { b1: { id: 'b1', missionId: row.missionId, host: row.host, state: 'merged' } } }));
    writeFileSync(join(dir, policy.inbox), readFileSync(join(dir, policy.inbox), 'utf8').replace('{broken', ''));
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBeNull(); // its mission is over
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a mission that died without an end record frees its branch after three hours; one that HQ still follows keeps it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-dead-'));
  try {
    const policy = loadMissionHarvestPolicy();
    const ledger = (batches: object) => writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches }));
    const register = (hours: number) => { rmSync(join(dir, policy.inbox), { force: true }); expect(registerSupervisorMission(dir, policy, row, new Date(Date.now() - hours * 3_600_000)).ok).toBe(true); };
    const taken = 'Branch fleet/shared is already registered on server-a';
    register(1); ledger({});
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBe(taken); // HQ may not have seen it yet
    register(4);
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBeNull(); // no batch ever followed it
    ledger({ b1: { id: 'b1', missionId: row.missionId, host: row.host, state: 'placed' } });
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBe(taken); // still at work after four hours
    ledger({ b1: { id: 'b1', missionId: row.missionId, host: row.host, state: 'lost' } });
    expect(hqBranchRefusal(dir, 'fleet/shared', 'server-b')).toBeNull(); // its server is gone
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('spot mission starts through the real mission door only with a reasoned duplicate override', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hq-spot-entry-'));
  const repo = join(dir, 'repo');
  const git = (...args: string[]) => execFileSync('git', args, { stdio: 'pipe' });
  const oldExit = process.exitCode;
  try {
    git('init', '-q', '-b', 'main', repo);
    git('-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'fixture');
    const hq = join(dir, 'hq');
    expect(registerSupervisorMission(hq, loadMissionHarvestPolicy(), row, new Date()).ok).toBe(true);
    let starts = 0;
    const deps = { stateRoot: () => join(dir, 'state'), resolveNexusUrl: () => null, startWorker: () => { starts++; return process.pid; } };
    const prompt = `Repair the branch\n\n## CONTRACT\n\`\`\`yaml\ncontract: goal-contract@1\ngoal: test-spot-override\nsim: {device: supervisors, status: exists}\ncore:\n  - {id: C1, claim: Repair the branch, security4: none, proof: {kind: sim, ref: supervisors/TEST, status: new}}\nedges:\n  - {id: E1, case: Existing runs remain, expect: pinned, proof: {kind: sim, ref: supervisors/TEST, status: new}}\nuniverse:\n  - {id: U1, universe: test, event: Launch the mission, proof: {kind: sim, ref: supervisors/TEST, status: new}}\n\`\`\``;
    const input = { repo, dir: hq, branch: row.branch, base: 'main', prompt, registration: { ...row, host: 'server-b' } };
    await expect(startSpotHarvestMission(input, deps)).rejects.toThrow('Branch fleet/shared is already registered on server-a');
    await expect(startSpotHarvestMission({ ...input, registration: { ...input.registration, duplicateOverrideReason: '   ' } }, deps)).rejects.toThrow('duplicate override requires a nonblank reason');
    expect(starts).toBe(0);
    const accepted = await startSpotHarvestMission({ ...input, registration: { ...input.registration, duplicateOverrideReason: 'parallel repair' } }, deps);
    expect(accepted.missionId).toMatch(/^[a-f0-9-]{36}$/);
    expect(starts).toBe(1);
    expect(git('-C', accepted.checkout, 'branch', '--show-current').toString().trim()).toBe('fleet/shared');
  } finally { process.exitCode = oldExit ?? 0; rmSync(dir, { recursive: true, force: true }); }
});

test('goals input preserves a nonblank reason and rejects a blank one', () => {
  expect(parseGoalsText('[{"goal":"repair","branch":"fleet/shared","duplicateOverrideReason":"parallel repair"}]')[0]?.duplicateOverrideReason).toBe('parallel repair');
  expect(() => parseGoalsText('[{"goal":"repair","duplicateOverrideReason":"  "}]')).toThrow('duplicateOverrideReason must be a non-empty string');
});
