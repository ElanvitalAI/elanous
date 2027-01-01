import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotWorld } from '../ux-sim/sim-world/fleet/guardian-spot-workers.js';
import { nodeFacts, nodeGuard, nodeLaunch, nodePrepare, type SpotDeps } from './spot-workers.js';

test('preparation sees a host handed over as the last running host finishes', async () => {
  const universe = mkdtempSync(join(tmpdir(), 'spot-prepare-handover-'));
  const w = spotWorld(universe, { gateMinutes: 9, firstTries: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 42 } } } }) }); // 출처: #52187 simulated demand supplies several hosts
  let releaseLaunch!: () => void, releaseJoin!: () => void, joined!: () => void;
  const launchGate = new Promise<void>(resolve => { releaseLaunch = resolve; });
  const joinGate = new Promise<void>(resolve => { releaseJoin = resolve; });
  const joining = new Promise<void>(resolve => { joined = resolve; });
  try {
    w.setPressure(true);
    const base = w.deps(), plain = base.spotAsync!.bind(base);
    const first = 'spot-aws-sim-1';
    const d: SpotDeps = { ...base, spotAsync: async (step, host, offer) => {
      if (step === 'launch' && host !== first) await launchGate;
      if (step === 'join' && host === first) { joined(); await joinGate; }
      return plain(step, host, offer);
    } };
    await nodeFacts(d); nodeGuard(d);
    const launching = nodeLaunch(d);
    for (let i = 0; i < 400 && !w.fleet().workers.some(row => row.host === first && row.state === 'joining'); i++) await Bun.sleep(10);
    expect(w.fleet().workers.find(row => row.host === first)?.state).toBe('joining');
    const preparing = nodePrepare(d, 10_000);
    await joining;
    releaseLaunch();
    expect((await launching).outcome).toBe('ok');
    const handed = w.fleet().workers.filter(row => row.host !== first && row.state === 'joining');
    expect(handed.length).toBeGreaterThan(0); // 출처: #52187 the race requires another host
    releaseJoin();
    expect((await preparing).outcome).toBe('ok');
    expect(w.fleet().workers.map(row => [row.host, row.state])).toEqual([
      ['spot-aws-sim-1', 'ready'], ['spot-aws-sim-2', 'ready'],
      ['spot-aws-sim-3', 'ready'], ['spot-aws-sim-4', 'ready'],
    ]);
  } finally {
    releaseLaunch(); releaseJoin(); w.restoreEnv(); rmSync(universe, { recursive: true, force: true });
  }
});
