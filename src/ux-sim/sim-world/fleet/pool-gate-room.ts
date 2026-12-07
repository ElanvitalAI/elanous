// Ten queued PRs pass through the real conductor node on three synthetic gate hosts.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePregate, type ConductorDeps, type ConductorPorts, type PregateRow } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'POOL-GATE-ROOM', title: 'Gate pool room drains ten queued PRs',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'pool-gate-room');
    mkdirSync(dir, { recursive: true });
    const rows = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), { pr: i + 1, cell: null, world: null, version: null, state: 'queued', tried: [], requeues: 0, at: '2026-01-01T00:00:00Z' }]));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
    const { rssMb } = loadFleetPoolPolicy().bodies.gate;
    const facts: Record<string, { cpus: number; load1: number; ramFreeMb: number }> = {
      main: { cpus: 32, load1: 10, ramFreeMb: 5 * rssMb },
      spot: { cpus: 18, load1: 6, ramFreeMb: 3 * rssMb },
      busy: { cpus: 8, load1: 8, ramFreeMb: 32768 },
    };
    const started: string[] = [];
    let complete = false;
    const ports = { hosts: () => ['main', 'spot', 'busy'], pregateFacts: (h: string) => facts[h] ?? null,
      pregatePoll: () => complete ? { rc: 0, lastLine: '{"status":"LIGHT_PASS_NOT_FULL_GATE","head":"abcdef123456"}' } : null, pregateStart: (_pr: number, h: string) => { started.push(h); return { ok: true, detail: 'sim' }; } } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, runId: 'sim', now: new Date('2026-01-01T00:00:00Z'), policy: loadFleetConductorPolicy(), ports };
    nodePregate(deps);
    const ledger = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { pregates: Record<string, PregateRow> };
    const waiting = Object.values(ledger.pregates).filter(r => r.state === 'queued');
    const firstStarted = [...started];
    complete = true;
    nodePregate({ ...deps, now: new Date('2026-01-01T00:01:00Z') });
    const after = JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as { pregates: Record<string, PregateRow> };
    const queueAfterOneMinute = Object.values(after.pregates).filter(r => r.state === 'queued').length;
    const passed = Object.values(after.pregates).filter(r => r.state === 'pass').length;
    const running = Object.values(after.pregates).filter(r => r.state === 'running').length;
    const roomQueueMinutes = waiting.length;
    const baselineDir = join(ctx.universeRoot, 'pool-gate-room-baseline');
    mkdirSync(baselineDir, { recursive: true });
    writeFileSync(join(baselineDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: rows }));
    const baselinePorts = { ...ports, pregateFacts: () => null } as ConductorPorts;
    let fixedQueueMinutes = 0;
    for (let minute = 0; minute < 4; minute++) {
      nodePregate({ ...deps, dir: baselineDir, ports: baselinePorts, now: new Date(deps.now.getTime() + minute * 60000) });
      const baseline = JSON.parse(readFileSync(join(baselineDir, 'ledger.json'), 'utf8')) as { pregates: Record<string, PregateRow> };
      fixedQueueMinutes += Object.values(baseline.pregates).filter(r => r.state === 'queued').length;
    }
    const ok = fixedQueueMinutes === 12 && passed === 8 && running === 2 && roomQueueMinutes < fixedQueueMinutes && firstStarted.filter(h => h === 'main').length === 5 && firstStarted.filter(h => h === 'spot').length === 3
      && !firstStarted.includes('busy') && waiting.length === 2 && queueAfterOneMinute === 0 && waiting.every(r => r.why?.includes('room 0'));
    ctx.recorder.event('conductor.check', { ok, started: firstStarted, waiting: waiting.length, roomQueueMinutes, fixedThreeHostQueueMinutes: fixedQueueMinutes, queueAfterOneMinute, passed, running });
    return ok ? { ok: true } : { ok: false, reason: 'gate room allocation mismatch', diff: JSON.stringify({ started, waiting }) };
  },
}];
