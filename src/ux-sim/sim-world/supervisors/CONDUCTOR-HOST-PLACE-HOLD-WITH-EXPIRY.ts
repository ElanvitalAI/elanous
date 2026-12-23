import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { world } from './goal-fleet-host-multi-batch-proof.js';
import { idleFixture } from './guardian-idle-while-queued.js';
import { captainReadyRoom } from '../../../kit/elan-organ/captain-readiness.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { PROBES } from '../../../kit/host-readiness/contract.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'CONDUCTOR-HOST-PLACE-HOLD-WITH-EXPIRY', title: 'Operator placement hold expires',
  run: async ctx => {
    const fail = (reason: string, detail: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(detail) });
    const w = world(ctx, 'operator-hold', { goals: 1 });
    const host = w.d.ports.hosts(w.d.policy.placement.purpose)[0]!;
    const now = new Date();
    const until = new Date(now.getTime() + w.d.policy.infraFailure.hostCooldownMin * 60_000).toISOString();
    const root = join(ctx.universeRoot, 'operator-state');
    const target = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(dirname(target), { recursive: true }); symlinkSync(w.d.dir, target, 'dir');
    const command = (...args: string[]) => spawnElanousSync(['--config-dir', root, 'autopilot', 'host', ...args], { stateDir: root, encoding: 'utf8', env: { ...process.env, ELANOUS_TRACK: 'OP' } });
    const missing = command('hold', host, '--why', 'maintenance');
    if (missing.status === 0) return fail('hold without expiry succeeded', missing.stdout);
    const set = command('hold', host, '--until', until, '--why', 'maintenance');
    if (set.status !== 0) return fail('operator could not set the hold', { code: set.status, stderr: set.stderr });
    const readiness = { verdict: 'ready' as const, at: now.toISOString(), failed: [], passed: [...Object.keys(PROBES), 'work_tree', 'git_identity', 'impl_role', 'worker_identity', 'eln_version', 'root_disk', 'gh', 'gh_auth', 'tsc_slot'], repoLagH: 0 };
    const fact = { ...idleFixture().hosts[0]!, host, roles: ['hand'] as const, tags: ['role:hand'], registeredAt: new Date(0).toISOString(), readiness, capability: healMeasurements(readiness, null) };
    const brain = { host, provider: 'codex', account: 'sim', factAccount: 'sim', signedIn: true, signinAt: now.toISOString(), lastOkAt: now.toISOString(), lastFail: null, hold: null };
    const federation = captainReadyRoom({ slots: { [host]: 1 }, skipped: [] }, { hosts: [fact] }, 'fleet-goal', { rows: [brain], maxAgeS: w.d.policy.infraFailure.hostCooldownMin * 60, skewS: 0 }, now.getTime());
    if (!federation.slots[host]) return fail('federation lost the eligible host', federation);
    const d = { ...w.d, now };
    const held = nodePlace(d);
    const events = readFileSync(join(d.dir, 'events.jsonl'), 'utf8');
    if (w.capsules.length || held.outcome === 'placed' || !events.includes('maintenance') || !events.includes(until)) return fail('held placement did not explain why and until', { held, events });
    const later = nodePlace({ ...d, now: new Date(until) });
    if (later.outcome !== 'placed' || !w.capsules.length || !Object.values(readLedger(d).batches).some(b => b.host === host)) return fail('expiry did not restore placement', later);
    const running = JSON.stringify(readLedger(d).batches);
    const again = command('hold', host, '--until', until, '--why', 'maintenance');
    const release = command('release', host);
    if (again.status !== 0 || release.status !== 0 || readLedger(d).operatorHostHolds?.[host] || JSON.stringify(readLedger(d).batches) !== running)
      return fail('release or running work changed', { again: again.stderr, release: release.stderr });
    return { ok: true };
  },
}];
