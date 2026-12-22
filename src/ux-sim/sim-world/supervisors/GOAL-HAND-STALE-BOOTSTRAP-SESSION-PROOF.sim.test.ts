import { expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { sweepHost } from '../../../kit/host-readiness/live.js';
import { holderProbe, tabDir, tabFacts } from '../../../kit/host-readiness/hand-tab.js';
import { quarantinedSeats } from '../../../kit/hand-pool-scale/index.js';
import { reapHands } from '../../../kit/stall-elan/hand-reap.js';
import { remoteInventory, replaceTab } from '../../../kit/stall-elan/tab-recovery.js';
import { liveWorkNextDeps } from '../../../steward/space/work-next-cli.js';
import { workNext } from '../../../steward/space/work-next.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { bindRemoteSeatRow } from '../../../loops/msg-wake.js';
import { readSeatRegistry, seatRegistryPath } from '../../../loops/seat-registry.js';

const policy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/run-doctor/policies.yaml'), 'utf8'));
for (const scene of ['identity', 'github-tls', 'old-login', 'fresh', 'changed holder']) test('hand-tab ' + scene, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tab-')), seat = 'HAND-SIM', host = 'worker', address = host + ':w/t/p';
  const dir = join(root, 'elanous-hq/seats', seat), bin = join(dir, '.hq-bin'), holders = join(root, 'els/holders');
  const env = { HOME: root, ELANOUS_STATE_DIR: root, PATH: bin + ':' + process.env.PATH, ELANOUS_HQ_HOLDER: 'hub' };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    for (const d of [bin, holders, join(root, 'source')]) mkdirSync(d, { recursive: true });
    symlinkSync(resolve(import.meta.dir, '../../../..'), join(root, 'source/elanous-agent'));
    const tool = (name: string, code: string) => writeFileSync(join(bin, name), '#!/bin/sh\n' + code, { mode: 0o755 });
    tool('id', scene === 'identity' ? 'exit 1' : 'echo sim');
    tool('gh', scene === 'github-tls' ? 'echo "x509 OSStatus -26276" >&2; exit 1' : 'exit 0');
    tool('ssh', 'echo claimed');
    tool('launch.sh', 'exit 0');
    const file = join(bin, 'eln');
    writeFileSync(file, remoteHandWrapper('hub', seat, '/seats'));
    const start = Date.now() - (scene === 'old-login' ? 180_000 : 1000);
    if (scene === 'old-login') {
      tool('uname', 'echo Darwin');
      tool('who', 'LC_ALL=C date "+sim console %b %e %H:%M"');
    }
    const meta = (startedAt: number) => writeFileSync(join(holders, 'p.json'), JSON.stringify({ title: seat, paneId: 'p', pid: process.pid, startedAt }));
    meta(start);
    bindRemoteSeatRow(seat, host, 'els:w/t/p', { seatStateRoot: root });
    const claim = spawnSync('bash', [file, 'work', 'next'], { env, encoding: 'utf8' });
    const failed = ['identity', 'github-tls'].includes(scene);
    expect(claim.status).toBe(failed ? 1 : 0);
    expect(claim.stdout.includes('claimed')).toBe(!failed);
    const probe = execFileSync('bash', ['-c', holderProbe], { env, encoding: 'utf8' });
    const facts = JSON.parse(probe.split('hand_tab=')[1]!);
    if (scene === 'old-login') expect(facts[3]).toBeGreaterThan(start);
    else { facts[3] = scene === 'changed holder' ? start + 1 : start; facts[5] = 'Linux'; }
    await sweepHost({ policy: loadReadinessPolicy(), hosts: [], now: () => new Date(), done: null, writeRows: () => 0,
      tabRoots: { root, seatRoot: root }, ssh: async (_, script) => {
        expect(script).toContain(holderProbe);
        return { status: 0, startMs: start, endMs: start, stderr: '', stdout: 'hand_tab=' + JSON.stringify(facts) };
      } }, { host, roles: ['hand'], paid: false, paidApproved: false, hq: false, health: 'healthy', priority: 1, ncpu: 8, note: null, source: 'policy' });
    const tabs = tabFacts(root, new Date(start)), f = tabs.get(seat)!;
    expect(tabDir(f, 'seats')).toBe(dir);
    expect(f.result).toBe(failed ? scene : scene === 'fresh' ? '' : 'old-login');
    expect(quarantinedSeats([f], Date.now(), { quarantineH: 1 }).has(seat)).toBe(scene !== 'fresh');
    const live = liveWorkNextDeps(seat, { version: '9.9.9', stateRoot: root });
    const pull = workNext(seat, { now: live.now, version: live.version, restrictionOf: live.restrictionOf,
      cells: () => [{ id: 'SIM', title: 'test', status: 'yellow', updatedAt: new Date(start).toISOString() }], scopeOf: () => 'TC', lastActiveMs: () => undefined,
      swap: () => ({ outcome: 'swapped' }) });
    expect(pull.code).toBe(scene === 'fresh' ? 0 : 3);
    if (scene === 'changed holder') meta(start + 1);
    const tree = join(dir, 'work');
    git('init', '-q', 'repo'); git('-C', 'repo', 'config', 'user.name', 'Sim'); git('-C', 'repo', 'config', 'user.email', 'test@example.invalid');
    git('-C', 'repo', 'commit', '--allow-empty', '-qm', 'base'); git('-C', 'repo', 'worktree', 'add', '-q', tree);
    writeFileSync(join(tree, 'edit'), 'uncommitted');
    const actions: string[] = [];
    const els = { newTarget: () => ({}), close: async () => {
      actions.push(git('-C', 'hand-harvest.git', 'show', 'OP/harvest/' + seat + '/' + start + ':edit'));
      return { exitCode: 0 };
    }, new: async (_: unknown, input: { cwd: string; command: string[] }) => {
      actions.push(input.command.join(' ')); return { exitCode: 0, message: JSON.stringify({ address: 'w/t/new' }) };
    } } as unknown as Parameters<typeof replaceTab>[3];
    await withPolicies(policy, () => reapHands(root, [{ seat, address, quarantined: scene !== 'fresh' }], Date.now(), {
      tabs, hub: '', mail: [], paths: () => [], release() {}, async close() {}, async nudge() {},
      post(_, to, body) { actions.push(to); if (scene !== 'changed holder') console.error(body); },
      replaceTab: t => replaceTab(root, t, (row, save) => remoteInventory(row, save,
        (_, script) => execFileSync('bash', ['-c', script], { env, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] })), els, root),
    }));
    expect(actions).toEqual(scene === 'fresh' ? [] : scene === 'changed holder' ? ['OP'] : ['uncommitted', (scene === 'old-login' ? '/bin/zsh' : '/bin/bash') + ' -l ' + dir + '/.hq-bin/launch.sh']);
    const r = readSeatRegistry(seatRegistryPath(root));
    expect(r.status === 'ready' && r.registry.seats[0]?.target).toBe(actions.length === 2 ? 'els:w/t/new' : 'els:w/t/p');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
