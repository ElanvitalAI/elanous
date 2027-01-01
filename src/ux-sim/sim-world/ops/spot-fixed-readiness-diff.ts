// Exercise the real placement eligibility and readiness remedy against synthetic registry devices.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy, readinessRemedy, readinessReplaceOf } from '../../../kit/host-readiness/index.js';
import { eligibility } from '../../../kit/resource-facts/route.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import type { SimWorldScenario } from '../types.js';
import { spotFact } from './host-readiness-sandbox.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'OPS-SPOT-FIXED-READINESS-DIFF',
  title: 'Spot and fixed VM readiness lifecycle eligibility',
  async run(ctx) {
    const now = Date.parse('2026-12-21T10:00:00Z');
    const row = (at: string) => ({ verdict: 'ready' as const, at, failed: [], passed: ['base', 'gate_runtime', 'gate_role', 'gate_mirror', 'pty_spawn', 'root_disk', 'data_disk', 'unheld', 'tailnet_name'] });
    const old = row('2026-12-21T09:44:00Z');
    const fresh = row('2026-12-21T09:59:30Z');
    const devices = [
      spotFact('spot-old', { readiness: old }),
      spotFact('spot-fresh', { readiness: fresh }),
      spotFact('spot-boundary', { readiness: row('2026-12-21T09:45:00Z') }),
      spotFact('spot-reclaimed', { readiness: fresh, registryHealth: 'down' }),
      spotFact('fixed-old', { preemptible: false, tags: ['billing:fixed', 'role:gate'], readiness: old }),
      spotFact('fixed-expired', { preemptible: false, tags: ['billing:fixed', 'role:gate'], readiness: row('2026-12-21T03:59:59Z') }),
    ];
    const path = join(ctx.universeRoot, 'readiness-devices.json');
    writeFileSync(path, JSON.stringify(devices));
    const [spotOld, spotFresh, spotBoundary, reclaimed, fixedOld, fixedExpired] = JSON.parse(readFileSync(path, 'utf8')) as HostFact[];
    const contract = loadReadinessContract();
    const gate = { policy: loadReadinessPolicy(), done: null, contract };
    const route = (f: HostFact) => { const { ok, why } = eligibility(f, 'pregate', null, gate, now); return { ok, why }; };
    const measured = {
      old: route(spotOld!), fresh: route(spotFresh!), boundary: route(spotBoundary!), reclaimed: route(reclaimed!),
      fixed: route(fixedOld!), fixedExpired: route(fixedExpired!),
      spotRemedy: readinessRemedy(spotOld!, null, contract), fixedRemedy: readinessRemedy(fixedOld!, null, contract),
      replace: readinessReplaceOf([reclaimed!, fixedOld!], null, contract, now),
    };
    ctx.recorder.event('readiness.lifecycle', measured);
    const ok = !measured.old.ok && measured.old.why === 'readiness stale (spot-vm verdict 960s old > 900s — resource-readiness.yaml lifecycle · a fresh sweep decides)'
      && measured.fresh.ok && measured.boundary.ok && !measured.reclaimed.ok && measured.reclaimed.why === 'readiness void (spot-vm registry health down — reclaimed or going away · replace)'
      && measured.fixed.ok && !measured.fixedExpired.ok && measured.fixedExpired.why === 'readiness stale (fixed-vm verdict 21601s old > 21600s — resource-readiness.yaml lifecycle · a fresh sweep decides)'
      && JSON.stringify(measured.spotRemedy) === '{"kind":"spot-vm","remedy":"replace"}'
      && JSON.stringify(measured.fixedRemedy) === '{"kind":"fixed-vm","remedy":"repair","via":"machine-life"}'
      && JSON.stringify(measured.replace) === '{"spot-reclaimed":"spot-vm registry health down (reclaimed or going away)"}';
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
  },
}];
