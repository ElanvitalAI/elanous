// Test universe only. No process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd).
import { expect, test } from 'bun:test';
import { missionLaunchProbe } from '../../../kit/host-readiness/resource-probes.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gatePlacement } from '../../../kit/gate-desk/placement.js';
import { capabilityView, healMeasurements } from '../../../kit/host-readiness/capability.js';
import { judgeReadiness, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { resolveFacts } from '../../../kit/resource-facts/facts.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';

const scene = 'supervisors/GOAL-SPOT-FIXED-PARITY-MATRIX-PROOF';
const routes = {
  mission: 'ta-launch', review: 'review', 'gate-pregate': 'pregate', 'test-shard': 'tsc',
  'hand-tab': 'hand-placement', 'fleet-goal': 'ta-launch', rail: 'full-gate',
} as const;
type Action = keyof typeof routes;
const actions = Object.keys(routes) as Action[];

test(scene + ' · measured VM capabilities → placement → one missing probe withdraws only its action', () => {
  const root = mkdtempSync(join(tmpdir(), 'parity-'));
  const now = Date.now(), at = new Date(now).toISOString();
  const spot = 'a-' + process.pid, fixed = 'spot-' + process.pid;
  const passed = ['base', 'repo_fresh', 'work_tree', 'git_identity', 'worker_identity', 'eln_version', 'impl_role',
    'gate_role', 'gate_mirror', 'gate_runtime', 'pty_spawn', 'data_disk', 'root_disk', 'unheld', 'tailnet_name',
    'gh', 'gh_auth', 'codex', 'codex_mirror', 'mission_launch'];
  const host = (name: string, omit?: string): HostFact => {
    const isSpot = name === spot;
    const readiness = { verdict: 'ready' as const, at, failed: [], repoLagH: 0,
      passed: [...passed, isSpot ? 'relay_status' : 'brain_login'].filter(id => id !== omit) };
    return { host: name, roles: ['hand', 'gate', 'review', 'test-shard'], paid: true, paidApproved: true,
      tags: [isSpot ? 'billing:spot' : 'billing:fixed', 'role:hand', 'role:gate', 'role:test-shard', 'role:review'],
      source: 'ledger', hq: false, health: 'healthy', registryHealth: 'ready', priority: 0, note: null,
      ncpu: 32, memAvailGb: 128, loadAt: at, load1: 0, readiness, capability: healMeasurements(readiness, null) };
  };
  try {
    const events: Record<string, unknown>[] = [];
    const run = (worker: HostFact) => {
      const facts = resolveFacts({ now: new Date(now), ledger: null, policy: {},
        actors: [host(fixed), worker].map(f => ({ id: 'host:' + f.host, host: f.host, kind: 'host',
          state: 'ready', declaredState: 'on', reason: null, meta: { ...f, factsAt: at, registryState: 'active' } })),
      }).hosts;
      const place = gatePlacement(now, { event: e => events.push(e) }, root, { facts, slots: null, evidence: facts });
      return (action: Action | 'judge') => action === 'judge'
        ? place({ purpose: 'test-run', kind: 'sim-scene', candidates: facts.map(f => ({ host: f.host, route: 'pregate' })) })
        : place({ action, purpose: routes[action], kind: action,
        candidates: facts.map(f => ({ host: f.host })) });
    };
    const green = run(host(spot));
    expect(green('judge')).toEqual([spot, fixed]);
    for (const action of actions) expect(green(action)).toEqual([spot, fixed]);
    for (const [probe, action] of [['mission_launch', 'mission'], ['codex_mirror', 'mission'],
      ['gate_runtime', 'gate-pregate']] as const) {
      const worker = host(spot, probe);
      const gaps = capabilityView(worker, now).parity.filter(r => !r.ready);
      expect(gaps).toMatchObject([{ action, missing: [[probe]], ownerCell: expect.stringMatching(/^SPOT-/) }]);
      const pick = run(worker);
      for (const other of actions) expect(pick(other)).toEqual(other === action ? [fixed] : [spot, fixed]);
    }
    // Withdraw a ledger measurement while the lane's earlier readiness still says green.
    const worker = host(spot);
    const capability = { ...worker.capability as Record<string, unknown> };
    delete capability.relay_status;
    expect(run({ ...worker, capability })('judge')).toEqual([fixed]);
    expect(run({ ...worker, capability })('gate-pregate')).toEqual([spot, fixed]);
    expect(run({ ...worker, capability })('review')).toEqual([fixed]);
    expect(events.at(-1)?.skipped).toMatchObject({ [spot]: expect.stringContaining('B-REVIEW') });
    expect(green('review')).toEqual([spot, fixed]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test(scene + ' · the launch and mirror probes require explicit success', () => {
  const probe = (output: string) => spawnSync('sh', ['-c',
    'eln() { [ "$*" = "mission run --usage" ] && printf "%s" "$SIM_OUTPUT"; }\n' + missionLaunchProbe,
  ], { encoding: 'utf8', env: { PATH: process.env.PATH, SIM_OUTPUT: output } }).stdout.trim();
  expect(probe('{"flags":["--agent example"]}')).toBe('mission_launch=ok');
  expect(probe('{"flags":[]}')).toBe('');
  expect(probe('invalid')).toBe('');
  const check = (brain_mirror: string, mission_launch: string) =>
    judgeReadiness({ brain_mirror, mission_launch }, loadReadinessPolicy(), null).passed;
  expect(check('ready', 'ok')).toEqual(expect.arrayContaining(['codex_mirror', 'mission_launch']));
  expect(check('expired', 'missing')).not.toContain('codex_mirror');
  expect(check('ready', 'missing')).not.toContain('mission_launch');
});
