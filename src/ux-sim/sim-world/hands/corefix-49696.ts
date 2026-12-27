import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { reapHands } from '../../../kit/stall-elan/hand-reap.js';
import { acquireLease, activeLease, fileLeaseStore, releaseLease } from '../../../nexus/cell-writer-lease.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49696', title: 'Heartbeat without work is reclaimed safely',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'corefix-49696-'));
    const hub = join(root, 'hub'), cwd = join(root, 'checkout');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '--bare', hub); git('init', '-q', cwd);
    git('-C', cwd, 'config', 'user.name', 'Sim'); git('-C', cwd, 'config', 'user.email', 'sim@example.invalid');
    writeFileSync(join(cwd, 'work'), 'base'); git('-C', cwd, 'add', 'work'); git('-C', cwd, 'commit', '-qm', 'base');
    writeFileSync(join(cwd, 'work'), 'unfinished work');
    const policy = parse(readFileSync(join(import.meta.dir, '../../../../graphs/loop-agents/run-doctor/policies.yaml'), 'utf8'));
    const start = Date.parse('2026-12-01T00:00:00Z'), minute = 60_000;
    const leases = fileLeaseStore(join(root, 'leases'));
    const claim = { version: 'sim', cell: 'SIM', seat: 'HAND-SIM', nowMs: start, worktree: cwd, head: 'sim' };
    if (!acquireLease(leases, claim).ok) throw Error('initial lease unavailable');
    const owner = () => activeLease(leases.read(), 'sim', 'SIM', start)?.seat;
    const actions: string[] = [];
    let saved = '', releaseOwner = '', closeOwner = '';
    const tick = (elapsed: number, held = true) => withPolicies(policy, () => reapHands(root, [{ seat: 'HAND-SIM', address: 'sim/work/hand', ledger: { heldCells: held ? ['SIM'] : [] }, status: { state: 'RUNNING', since: start - 180 * minute } as never, heartbeat: start + elapsed * minute }], start + elapsed * minute, {
      hub, mail: [], paths: () => [cwd], committed: () => false,
      async nudge() { actions.push('nudge'); },
      release() { saved = git('-C', hub, 'show', 'OP/harvest/HAND-SIM/SIM:work'); releaseOwner = releaseLease(leases, claim)?.seat ?? ''; actions.push('release'); },
      post(_, to) { if (to === 'DSP') { if (owner() || !acquireLease(leases, { ...claim, seat: 'HAND-NEXT' }).ok) throw Error('reassignment failed'); actions.push('reassign'); } return true; },
      async close() { closeOwner = owner() ?? ''; actions.push('close'); },
    }));
    await tick(0); const first = [...actions]; const firstOwner = owner();
    await tick(14); const beforeProgress = [...actions]; const beforeProgressOwner = owner();
    await tick(20); const before = [...actions];
    const result = await tick(30); const after = [...actions];
    await tick(40, false);
    // Ordinary stale progress: the episode starts 10 minutes before the probe,
    // so the recovery grace and 20-minute reap limit meet at elapsed minute 10.
    const ordinaryRoot = join(root, 'ordinary');
    const ordinaryLeases = fileLeaseStore(join(root, 'ordinary-leases'));
    if (!acquireLease(ordinaryLeases, claim).ok) throw Error('ordinary initial lease unavailable');
    const ordinary: string[] = [];
    const ordinaryTick = (elapsed: number) => withPolicies(policy, () => reapHands(ordinaryRoot, [{
      seat: 'HAND-SIM', address: 'sim/work/ordinary', ledger: { heldCells: ['SIM'] },
      progress: start - 25 * minute, heartbeat: start + elapsed * minute,
    }], start + elapsed * minute, {
      hub, mail: [], paths: () => [cwd], committed: () => false,
      async nudge() { ordinary.push('nudge'); },
      release() { releaseLease(ordinaryLeases, claim); ordinary.push('release'); },
      post(_, to) { if (to === 'DSP') { acquireLease(ordinaryLeases, { ...claim, seat: 'HAND-NEXT' }); ordinary.push('reassign'); } return true; },
      async close() { ordinary.push('close'); },
    }));
    await ordinaryTick(0); await ordinaryTick(9); const ordinaryBefore = [...ordinary];
    await ordinaryTick(10); const ordinaryAfter = [...ordinary];
    const ordinaryOwner = activeLease(ordinaryLeases.read(), 'sim', 'SIM', start)?.seat;
    const errors: string[] = [];
    const check = (part: string, expected: unknown, observed: unknown) => { if (JSON.stringify(expected) !== JSON.stringify(observed)) errors.push(`${part}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`); };
    check('C1', ['nudge', 'release', 'reassign', 'close'], after);
    check('C1-preservation', 'unfinished work', saved);
    check('E1-before', ['nudge'], before);
    check('E1-at', ['nudge', 'release', 'reassign', 'close'], after);
    check('E1-owner', 'HAND-NEXT', owner());
    check('E1-19-minutes', ['nudge'], ordinaryBefore);
    check('E1-20-minutes', ['nudge', 'release', 'reassign', 'close'], ordinaryAfter);
    check('E1-20-minute-owner', 'HAND-NEXT', ordinaryOwner);
    check('U1-first-probe', [], first);
    check('U1-first-owner', 'HAND-SIM', firstOwner);
    check('E1-before-progress', [], beforeProgress);
    check('E1-before-progress-owner', 'HAND-SIM', beforeProgressOwner);
    check('U1-release-owner', 'HAND-SIM', releaseOwner);
    check('U1-close-owner', 'HAND-NEXT', closeOwner);
    check('U1-once', ['nudge', 'release', 'reassign', 'close'], actions);
    check('U1-open', 0, result.kpi.stuck_hands_open);
    if (errors.length) return simWorldFailure(errors.join('\u2028'), '');
    ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: actions.length });
    return { ok: true, notes: 'heartbeat-only hand preserved, released, reassigned and closed exactly once' };
  },
}];
