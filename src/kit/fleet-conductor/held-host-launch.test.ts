import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import { liveDeps, loadFleetConductorPolicy } from './graph-nodes.js';

const dirs: string[] = [];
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
});
