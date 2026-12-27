import { join } from 'node:path';
import { mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { remoteHandWrapper } from '../../../kit/remote-hand/index.js';
import { liveHqMailClient } from '../../../kit/remote-hand/hq-mail-client.js';
import { hostPath, hostPathAbsolute } from '../../../worker/host-layout.js';
import { simkitPorts } from '../../simkit/isolation.js';
import { runHandWtAge, liveHandWtAgeDeps, sweepHandDisk } from '../../../kit/reap/hand-wt-age.js';
import { readResourceLedger, recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, livePhasePolicy, liveCaps, standingTargets } from '../../../kit/op-phase/live.js';
import { loadDoctor, observe } from '../../../kit/bottleneck-doctor/live.js';
import { decide } from '../../../kit/bottleneck-doctor/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CORE-FINDINGS-KIT-BOTTLENECK-DOCTOR',
  title: 'Doctor target, disk ownership, and HQ gate ledger',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'doctor');
    const now = Date.parse('2026-12-17T04:05:00Z');
    const policy = livePhasePolicy();
    const set = decideSet({ phase: 'ACCEL', land: 30, budgets: {}, by: 'OP', why: 'phase target' }, policy, standingTargets(), liveCaps(policy), new Date(now - 60_000));
    if (!set.ok) return { ok: false, reason: 'phase setup refused', diff: JSON.stringify(set) };
    appendRow(root, set.row);
    const config = loadDoctor();
    const stdout = Array.from({ length: 30 }, (_, i) => `${new Date(now - 120_000).toISOString()}\0${i.toString(16).padStart(40, '0')}\0land\0\0`).join('');
    const observed = await observe(root, now, config, { idle: async () => null, jobKindZeroSuccess: async () => [], env: { NODE_ENV: 'test' }, gitLog: () => ({ status: 0, stdout }) });
    const decision = decide(observed, config.policy, config.risk, config.targets, config.owners);
    const land = observed.capacity?.stages.find(s => s.id === 'land');
    ctx.recorder.event('doctor-phase-target', { land, decision });
    if (config.targets.landsPerHour !== 50 || observed.metrics['target:lands_per_hour'] !== 30 || observed.metrics.lands_per_hour !== 30 || land?.target !== 30 || decision.candidates.some(c => c.cause_key === 'stage-capacity:land'))
      return { ok: false, reason: 'phase target mismatch', diff: JSON.stringify({ land, decision }) };
    const home = join(ctx.universeRoot, 'disk');
    const path = join(home, 'ledger.jsonl');
    const at = new Date(now);
    const actor = { id: 'vm:worker', kind: 'vm' as const, mode: 'owner' as const, registered: true, host: 'worker' };
    const last = runHandWtAge({ root: join(home, 'hands'), homeDir: home, apply: true }, { ...liveHandWtAgeDeps, now: () => at, freeMb: () => 1000, busyPaths: () => [] });
    const patch = (meta: Record<string, unknown>) => recordWorldEvents([{ event: 'world-actor', at: at.toISOString(), by: 'test', actor: { ...actor, meta } }], path);
    const meta = () => foldWorld(readResourceLedger(path), at).actors.find(a => a.id === actor.id)?.meta;
    const sweep = (freeMbNow: number) => sweepHandDisk(['worker'], { path, now: at, actorOf: () => actor, isLocal: () => true,
      ask: () => ({ schema: 'hand-wt-age-answer/1', root: home, last, freeMbNow, running: false, started: true }) })?.[0]?.change;
    const fail = (why: string) => ({ ok: false as const, reason: why, diff: JSON.stringify(meta()) });
    patch({ health: 'reserved', healthNote: 'operator', maintenance: { phase: 'maintenance' } });
    if (sweep(1000) !== 'held' || meta()?.healthNote !== 'operator') return fail('operator hold');
    patch({ maintenance: null });
    if (sweep(64000) !== 'released' || meta()?.health !== 'reserved' || meta()?.healthNote !== 'operator') return fail('operator release');
    patch({ health: 'healthy', healthNote: null });
    if (sweep(1000) !== 'held' || meta()?.health !== 'reserved') return fail('disk hold');
    patch({ maintenance: { phase: 'maintenance' } });
    if (sweep(64000) !== 'released' || !meta()?.diskHold || meta()?.health !== 'reserved') return fail('deferred release');
    patch({ maintenance: null });
    if (sweep(64000) !== 'released' || meta()?.diskHold !== null || meta()?.health !== 'healthy') return fail('maintenance release');
    patch({ maintenance: { phase: 'maintenance' } });
    if (sweep(1000) !== 'held' || meta()?.health !== 'healthy') return fail('maintenance hold');
    patch({ maintenance: null });
    if (sweep(1000) !== 'kept' || meta()?.health !== 'reserved') return fail('reserve after maintenance');
    if (sweep(64000) !== 'released' || meta()?.health !== 'healthy') return fail('disk release');
    const gateHome = join(ctx.universeRoot, 'gate-home');
    const bin = join(gateHome, '.local/share/elanous/bin');
    mkdirSync(bin, { recursive: true });
    const ledger = join(gateHome, 'lease.json');
    writeFileSync(join(bin, 'eln'), '#!/bin/sh\ncat "$HOME/lease.json"\n', { mode: 0o755 });
    const wrapper = join(gateHome, 'wrapper');
    writeFileSync(wrapper, remoteHandWrapper('fixture', 'HAND-SIM', gateHome, { gateDomain: 'gate.example' }), { mode: 0o755 });
    const ports = simkitPorts();
    const seen: string[] = [];
    const servers = [0, 1].map(i => Bun.serve({ hostname: '127.0.0.1', port: ports[i]!, fetch(req) {
      const route = new URL(req.url).pathname;
      seen.push(`${i}:${route}`);
      if (route === '/hq/mail/stream') return new Response('event: inbox\ndata: {"messages":[],"unreadTotal":0,"latestId":0}\n\n', { headers: { 'content-type': 'text/event-stream' } });
      return new Response(`gate-${i}`, { headers: { 'x-eln-exit': '0' } });
    } }));
    const oldHome = process.env.HOME;
    const holderCache = hostPathAbsolute(hostPath('hq', { id: 'holder' }), gateHome);
    try {
      process.env.HOME = gateHome;
      const client = liveHqMailClient('HAND-SIM', wrapper);
      const runGate = async (i: number) => {
        writeFileSync(ledger, JSON.stringify({ ok: true, expired: false, record: { holder: 'fixture', hqGateUrl: `http://127.0.0.1:${ports[i]}` } }));
        if (i) utimesSync(holderCache, 0, 0);
        const proc = Bun.spawn(['bash', wrapper, 'work', 'next'], { env: { ...process.env, HOME: gateHome, ELANOUS_HQ_WAIT_SECONDS: '0' }, stdout: 'pipe', stderr: 'pipe' });
        const out = await new Response(proc.stdout).text();
        const rc = await proc.exited;
        if (rc !== 0 || out !== `gate-${i}`) return false;
        if (i === 0) client.start();
        for (let n = 0; n < 300 && !seen.includes(`${i}:/hq/mail/stream`); n++) await Bun.sleep(20);
        return seen.includes(`${i}:/hq/q`) && seen.includes(`${i}:/hq/mail/stream`);
      };
      try {
        if (!await runGate(0) || !await runGate(1)) return { ok: false, reason: 'gate ledger routing', diff: JSON.stringify(seen) };
      } finally { client.stop(); }
    } finally {
      if (oldHome === undefined) delete process.env.HOME; else process.env.HOME = oldHome;
      servers.forEach(server => server.stop(true));
    }
    return { ok: true };
  },
}];
