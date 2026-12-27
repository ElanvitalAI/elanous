import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { implementHome, runElanImplementTick, type BodyDoorPort, type ElanImplementWorld } from '../../../kit/elan-implement/live.js';
import { loadElanImplementPolicy, type Lease } from '../../../kit/elan-implement/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ELAN-LEASE-KEEPS-WORKING-BODY',
  title: 'A working body keeps its lease; a replacement waits for the old body to stop',
  async run(ctx) {
    const root = mkdtempSync(join(tmpdir(), 'elan-lease-proof-'));
    try {
      const now = new Date('2026-12-19T15:30:00Z');
      const head = 'a'.repeat(40);
      const lease: Lease = { cell: 'LAND-REPAIR-1', pr: 1, kind: 'repair', body: 'harness-child', door: 'harness-child', run: 'old', startHead: head,
        startedAt: new Date(now.getTime() - 150 * 60_000).toISOString(), n: 1, tried: ['main-thread', 'harness-child'], quietTicks: 0 };
      const home = implementHome(root, 'DSP');
      mkdirSync(home, { recursive: true });
      writeFileSync(join(home, 'state.json'), JSON.stringify({ leases: [lease], closed: [] }));
      const events: string[] = [];
      let state: 'working' | 'ended' = 'working';
      let rejectStop = false;
      let remainsRunning = false;
      const door: BodyDoorPort = {
        async start() { events.push('start'); return { run: 'new' }; },
        async observe() { events.push(`observe:${state}`); return { state }; },
        async stop() { events.push('stop'); if (rejectStop) throw new Error('stop refused'); if (remainsRunning) state = 'working'; else state = 'ended'; },
      };
      const world: ElanImplementWorld = {
        now: () => now,
        board: () => ({ version: 'test', cells: [{ id: lease.cell, status: 'yellow', updatedAt: now.toISOString() }] }),
        openPrs: () => new Map([[1, { number: 1, head, branch: 'test' }]]),
        commitsSince: () => 0, weights: () => ({ codex: 1 }), prescriptions: () => [],
        doors: { 'main-thread': door, 'harness-child': door, subagent: door },
      };
      const tick = () => { now.setTime(now.getTime() + 1); return runElanImplementTick(root, 'DSP', world, loadElanImplementPolicy()); };
      const working = await tick();
      const keep = working.state.leases[0]?.run === 'old' && !events.includes('stop') && !events.includes('start');
      state = 'ended'; rejectStop = true; events.length = 0;
      const refused = await tick();
      const pinnedRefusal = refused.state.leases[0]?.run === 'old' && !events.includes('start');
      rejectStop = false; remainsRunning = true; state = 'ended'; events.length = 0;
      const unconfirmed = await tick();
      const pinnedRunning = unconfirmed.state.leases[0]?.run === 'old' && !events.includes('start');
      remainsRunning = false; state = 'ended'; events.length = 0;
      const replaced = await tick();
      const order = events.join(',');
      const handoff = replaced.state.leases[0]?.run === 'new' && order.includes('stop,observe:ended,start');
      ctx.recorder.event('elan.lease.proof', { keep, pinnedRefusal, pinnedRunning, handoff, order });
      return keep && pinnedRefusal && pinnedRunning && handoff ? { ok: true }
        : { ok: false, reason: 'lease liveness or stop confirmation violated', diff: JSON.stringify({ keep, pinnedRefusal, pinnedRunning, handoff, order, working, refused, unconfirmed, replaced }) };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
