import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeReport } from './graph-nodes.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/fleet-landing-rate-tells.js';

test('report passes the provenance belonging to the road child root', () => {
  const root = mkdtempSync(join(tmpdir(), 'road-provenance-'));
  const saved = { PATH: process.env.PATH, ELANOUS_STATE_DIR: process.env.ELANOUS_STATE_DIR, ELANOUS_STATE_DIR_SOURCE: process.env.ELANOUS_STATE_DIR_SOURCE };
  try {
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const python = join(bin, 'python3');
    writeFileSync(python, '#!/bin/sh\nprintf \'{"root":"%s","source":"%s"}\' "$ELANOUS_STATE_DIR" "$ELANOUS_STATE_DIR_SOURCE"\n');
    chmodSync(python, 0o755);
    process.env.PATH = `${bin}:${saved.PATH ?? ''}`;
    const d = { dir: join(root, 'loop-agents', 'fleet-conductor'), now: new Date('2026-12-25T06:00:00Z'), runId: 'test', policy: loadFleetConductorPolicy(undefined, root) };
    process.env.ELANOUS_STATE_DIR = join(root, 'other');
    process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
    expect(nodeReport(d).fleetRoad).toEqual({ root, source: 'explicit' });
    process.env.ELANOUS_STATE_DIR = root;
    process.env.ELANOUS_STATE_DIR_SOURCE = 'derived';
    expect(nodeReport(d).fleetRoad).toEqual({ root, source: 'derived' });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('fleet road scene preserves alerts, recovery and unreadable-ledger behaviour', async () => {
  const root = mkdtempSync(join(tmpdir(), 'road-scene-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
