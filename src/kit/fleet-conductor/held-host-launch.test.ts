import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { GIT_LOCATION_ENV_KEYS } from '../../git-fs/location-env.js';
import { changeOperatorHostHold, liveDeps, loadFleetConductorPolicy } from './graph-nodes.js';

const dirs: string[] = [];
const gitEnv = () => { const env = { ...process.env }; for (const key of GIT_LOCATION_ENV_KEYS) delete env[key]; return env; };
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setupHostSandbox() {
  const root = mkdtempSync(join(tmpdir(), 'fleet-held-gate-'));
  dirs.push(root);
  const hop = join(root, 'fake-ssh');
  const scp = join(root, 'fake-scp');
  const log = join(root, 'remote.log');
  writeFileSync(hop, `#!/bin/bash\necho "ssh:$*" >> '${log}'\nexit 0\n`);
  writeFileSync(scp, `#!/bin/bash\necho "scp:$*" >> '${log}'\nexit 0\n`);
  chmodSync(hop, 0o755);
  chmodSync(scp, 0o755);
  const base = loadFleetConductorPolicy();
  const policy = {
    ...base,
    placement: {
      ...base.placement,
      sshArgv: [hop],
      scpArgv: [scp],
      remoteWork: join(root, 'remote-work'),
    },
  };
  return { root, log, policy };
}

describe('RESERVED-R2-CAPSULE-GATE-1: held hosts refuse new capsule launches', () => {
  test('host marked reserved in resource-facts makes both launch and launchMission return notStarted with a reason without calling ssh', () => {
    const { root, log, policy } = setupHostSandbox();
    mkdirSync(join(root, 'resource-facts'), { recursive: true });
    writeFileSync(join(root, 'resource-facts', 'policy.json'), JSON.stringify({
      hosts: {
        'hand-a': { roles: ['test', 'gate'], health: 'reserved', note: 'disk pressure hold' },
        'hand-b': { roles: ['test', 'gate'], health: 'healthy' },
      },
    }));

    const { ports } = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never, { policy });
    const l = ports.launch('hand-a', 'b-held-1', [{ id: 'G1', goal: 'do G1', files: [] }], {});
    expect(l).toMatchObject({ ok: false, notStarted: true });
    expect(l.detail).toContain('held');
    expect(l.detail).toContain('reserved');
    expect(l.detail).toContain('disk pressure hold');

    const m = ports.launchMission!('hand-a', 'm-held-1', 'run G1', { agent: 'codex' }, null);
    expect(m).toMatchObject({ ok: false, notStarted: true });
    if (m.ok) throw new Error('expected launchMission to refuse held host');
    expect(m.detail).toContain('held');
    expect(m.detail).toContain('disk pressure hold');

    expect(() => readFileSync(log, 'utf8')).toThrow();

    // Unheld host proceeds past the hold gate into remote launchMission execution.
    const okM = ports.launchMission!('hand-b', 'm-ok-1', 'run G1', { agent: 'codex' }, null);
    expect(okM).toEqual({ ok: true });
    expect(readFileSync(log, 'utf8')).toContain('ssh:hand-b');
  });

  test('active hostHold in fleet-conductor ledger makes both launch and launchMission return notStarted with a reason', () => {
    const { root, log, policy } = setupHostSandbox();
    const fcDir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(fcDir, { recursive: true });
    const future = new Date(Date.now() + 3600 * 1000).toISOString();
    writeFileSync(join(fcDir, 'ledger.json'), JSON.stringify({
      goals: {},
      batches: {},
      pregates: {},
      hostHolds: {
        'hand-c': { until: future, why: 'infra: ENOSPC', at: new Date().toISOString() },
      },
    }));

    const { ports } = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never, { policy });
    const l = ports.launch('hand-c', 'b-held-2', [{ id: 'G2', goal: 'do G2', files: [] }], {});
    expect(l).toMatchObject({ ok: false, notStarted: true });
    expect(l.detail).toContain('held until');
    expect(l.detail).toContain('infra: ENOSPC');

    const m = ports.launchMission!('hand-c', 'm-held-2', 'run G2', { agent: 'codex' }, null);
    expect(m).toMatchObject({ ok: false, notStarted: true });
    if (m.ok) throw new Error('expected launchMission to refuse ledger-held host');
    expect(m.detail).toContain('held until');
    expect(m.detail).toContain('infra: ENOSPC');
    expect(() => readFileSync(log, 'utf8')).toThrow();
  });

  test('operator hold closes both launch doors without touching existing work', () => {
    const { root, log, policy } = setupHostSandbox();
    const d = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never, { policy });
    const until = new Date(+d.now + policy.infraFailure.hostCooldownMin * 60_000).toISOString();
    changeOperatorHostHold(d, 'hand-c', 'OP', { until, why: 'maintenance' });
    const capsule = d.ports.launch('hand-c', 'b-held', [{ id: 'G1', goal: 'do G1', files: [] }], {});
    const mission = d.ports.launchMission!('hand-c', 'm-held', 'run G1', { agent: 'codex' }, null);
    expect(capsule).toMatchObject({ ok: false, notStarted: true });
    expect(capsule.detail).toContain(until);
    expect(mission).toMatchObject({ ok: false, notStarted: true });
    if (mission.ok) throw new Error('expected operator hold to refuse the mission');
    expect(mission.detail).toContain('maintenance');
    expect(() => readFileSync(log, 'utf8')).toThrow();
  });
});

// 12-23 #52617: a name declared further down hid the seat path, so every launch to a pull spot threw before it read the repository.
test('a launch to a pull spot reads the repository and reaches the spot bucket check', () => {
  const { root, log, policy } = setupHostSandbox();
  const repo = join(root, 'repo'), workers = join(root, 'RES', 'graph-state', 'spot-workers');
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { env: gitEnv(), stdio: 'pipe' });
  mkdirSync(repo); git('init', '-q');
  git('-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'main');
  git('update-ref', `refs/remotes/${policy.ship.remote}/${policy.ship.base}`, 'HEAD');
  mkdirSync(workers, { recursive: true });
  writeFileSync(join(workers, 'fleet.json'), JSON.stringify({ workers: [{ host: 'spot-a', market: 'spot', transport: 'gateway', instanceId: 'i-1', state: 'ready' }] }));
  const { ports } = liveDeps({ input: { vars: { seatState: root, stateRoot: root } } } as never,
    { policy: { ...policy, ship: { ...policy.ship, cwd: '{seatState}/repo' } } });
  const bucket = process.env.ELANOUS_SPOT_GCS_BUCKET;
  delete process.env.ELANOUS_SPOT_GCS_BUCKET;
  try {
    expect(() => ports.launch('spot-a', 'b-pull-1', [{ id: 'G1', goal: 'do G1', files: ['a.ts'] }], {})).toThrow(/private spot bucket|spot relay admin host/);
  } finally { if (bucket !== undefined) process.env.ELANOUS_SPOT_GCS_BUCKET = bucket; }
  expect(() => readFileSync(log, 'utf8')).toThrow();
});
