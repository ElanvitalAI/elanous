import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { liveReadinessGate, loadReadinessPolicy, readinessBlocks } from '../../../kit/host-readiness/index.js';
import { rowFor, sweepHostSync } from '../../../kit/host-readiness/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios, verifyRecoveryChainProof } from './GOAL-FU-MAIN-716936950448004C0B7F-PROOF.js';

const id = 'GOAL-FU-MAIN-716936950448004C0B7F-PROOF';
const ref = `supervisors/${id}`;

test(`${id} is registered in supervisors world pack and expect file`, () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(`${id} passes on both engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'fu-main-71693695-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: `${id}-seed-1`,
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      [id, 'legacy', 'green', 'pass', 'pass'],
      [id, 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240_000);

test('disabling mutation: omitting role.mirrorMaxMainAgeS fails gate_mirror and blocks pregate', () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-main-71693695-mut-'));
  try {
    expect(verifyRecoveryChainProof(root).ok).toBe(true);
    const policy = loadReadinessPolicy();
    const now = new Date();
    const sec = Math.round(now.getTime() / 1000);
    const host: HostFact = {
      host: 'sim-returning',
      paid: false,
      paidApproved: false,
      hq: false,
      priority: 0,
      ncpu: null,
      note: null,
      source: 'ledger',
      roles: ['gate'],
      tags: ['role:gate', 'os:linux'],
      health: 'healthy',
      registryHealth: 'ready',
      factsAt: now.toISOString(),
    };
    const stdout = [
      'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
      'repo=/srv/w/r', 'modules=/srv/w/r', 'native=ok', 'pty_spawn=ok', 'gate_runtime=ok', 'gate_mirror=ok',
      'disk_free_kb=209715200', 'root_free_kb=209715200', 'mem_total_kb=33554432',
      'gate_mirror_main=' + 'a'.repeat(40), `gate_mirror_main_epoch=${sec}`, `gate_mirror_now=${sec}`,
      `epoch=${sec}`, `head_epoch=${sec}`,
    ].join('\n');
    const sweptWithoutRole = sweepHostSync(
      { policy, done: null, now: () => now },
      host,
      () => ({ status: 0, startMs: now.getTime(), endMs: now.getTime(), stderr: '', stdout }),
    );
    const row = rowFor(sweptWithoutRole, host, policy)!;
    expect(row.passed).toContain('disk');
    expect(row.passed).not.toContain('gate_mirror');
    const contract = liveReadinessGate().contract ?? null;
    expect(readinessBlocks({ ...host, readiness: row }, 'pregate', policy, null, contract)).toContain('gate_mirror');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
