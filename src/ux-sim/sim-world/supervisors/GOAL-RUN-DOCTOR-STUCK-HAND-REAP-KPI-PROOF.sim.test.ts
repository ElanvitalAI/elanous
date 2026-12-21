import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { reapHands } from '../../../kit/stall-elan/hand-reap.js';
import { gatePost, storeGateDeps } from '../../../msg/post-gate.js';
import { MsgStore } from '../../../msg/msg-store.js';
import { reapMail } from '../../../kit/stall-elan/hand-reap-live.js';
import { acquireLease, activeLease, fileLeaseStore, releaseLease } from '../../../nexus/cell-writer-lease.js';
const policy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/run-doctor/policies.yaml'), 'utf8'));
for (const scene of ['frozen', 'recovered', 'skip harvest']) test('RUN-DOCTOR ' + scene, async () => {
  const root = mkdtempSync(join(tmpdir(), 'reap-sim-'));
  const hub = join(root, 'hub'), cwd = join(root, 'checkout');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const local = (...args: string[]) => git('-C', cwd, ...args);
  const seat = 'HAND-SIM', cell = 'SIM', deadline = Date.now();
  const leases = fileLeaseStore(join(root, 'leases')), claim = { version: 'sim', cell, seat, nowMs: deadline, worktree: cwd, head: 'sim' };
  const owner = () => activeLease(leases.read(), claim.version, cell, deadline)?.seat;
  let closed = false, nudges = 0;
  try {
    expect(acquireLease(leases, claim).ok).toBe(true);
    git('init', '-q', '--bare', hub); git('init', '-q', cwd);
    local('config', 'user.name', 'Sim'); local('config', 'user.email', 'sim@example.invalid');
    local('commit', '--allow-empty', '-qm', 'base');
    local('checkout', '-qb', 'other'); local('commit', '--allow-empty', '-qm', 'local');
    const other = local('rev-parse', 'HEAD'); local('checkout', '-q', '--detach', 'HEAD~');
    writeFileSync(join(cwd, 'work'), 'staged'); local('add', 'work'); writeFileSync(join(cwd, 'work'), 'diff');
    const tick = (minutes: number) => withPolicies(policy, () => reapHands(root, [{
      seat, address: 'w/t/p', ledger: { heldCells: [cell] }, frozen: true,
      progress: scene === 'recovered' && minutes ? deadline + 1 : undefined,
    }], deadline + minutes * 60_000, {
      hub, paths: () => scene === 'skip harvest' ? [] : [cwd], mail: [{ seat, cell, deadline, at: deadline }],
      async nudge() { nudges++; }, release() { expect(git('-C', hub, 'show', 'OP/harvest/HAND-SIM/SIM:work')).toBe('diff'); releaseLease(leases, claim); },
      post(_, to) { if (to === 'DSP') acquireLease(leases, { ...claim, seat: 'HAND-NEXT' }); },
      async close() { expect(owner()).toBe('HAND-NEXT'); closed = true; },
    }));
    await tick(0); expect(nudges).toBe(1); expect(closed).toBe(false);
    const result = await tick(policy.stuck_hand_recovery_min);
    expect(nudges).toBe(1);
    expect(closed).toBe(scene === 'frozen');
    if (scene === 'frozen') {
      const branch = 'OP/harvest/HAND-SIM/SIM';
      expect(git('-C', hub, 'show', branch + '^:work')).toBe('staged');
      git('-C', hub, 'merge-base', '--is-ancestor', other, branch);
      expect(result.kpi).toEqual({ stuck_hand_reap_minutes: policy.stuck_hand_recovery_min, stuck_hands_open: 0, harvested_commit_ratio: 1, heal_success_ratio: 1 });
    } else { expect(owner()).toBe(seat); expect(result.breach).toBe(scene === 'skip harvest'); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('OP and COS requests enter the reap door and assignment deadlines survive ingestion', () => {
  const root = mkdtempSync(join(tmpdir(), 'reap-mail-')), store = new MsgStore(join(root, 'mail.db'));
  try {
    for (const from of ['OP', 'COS']) {
      const result = gatePost({ entrance: 'cli', envelope: { from, to: 'RUN-DOCTOR', kind: 'request', intent: 'request', body: 'HAND-SIM no reply' } }, storeGateDeps(store, root));
      if (result.action !== 'post') throw Error(JSON.stringify(result));
      store.post(result.envelope);
    }
    const deadline = new Date().toISOString();
    store.post({ from: 'OP', to: 'HAND-SIM', kind: 'assign', body: '[SEAT-ASSIGN] cell SIM', deadlineAt: deadline, refs: ['cell:SIM'] });
    store.post({ from: 'COS', to: 'RUN-DOCTOR', kind: 'info', body: 'HAND-OTHER rate-limited' });
    const rows = reapMail(store, '');
    expect(rows.pop()).toMatchObject({ seat: 'HAND-OTHER', body: 'HAND-OTHER rate-limited' });
    expect(rows.filter(r => r.request && r.seat === 'HAND-SIM')).toHaveLength(2);
    expect(rows.at(-1)).toMatchObject({ seat: 'HAND-SIM', cell: 'SIM', deadline: Date.parse(deadline) });
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});
