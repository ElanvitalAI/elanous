// GATE-ROLE-LOST-ON-SPOT-ROTATION (0.4.23 · P0 · ratchet candidate msb1) — the gate role survives spot rotation.
//
// S: the role:gate supply was four guardian spots ⊕ one office host (minim5) whose role:gate lived only in the tag YAML
//    (resource-facts policy row). The OP ledger (world registry) had no row for minim5.
// C: the spots rotated out (retired) and the guardian's onboard of minim5 passed — but the non-spot onboard never wrote the
//    registry row, so the next registry write (an enroll «add» with no tags · ledger over policy) left minim5 «onboarding» with
//    `tags: []`: no gate host was left.
// Q: after rotation, does the guardian onboard record minim5's declared tags (role:gate) ⊕ health ready in the ledger, and does a
//    later registry write keep it a gate host?
// A: the real onboard door (src/res-graphs/onboard-door.ts onboardHost · onboardHostAsync) ⊕ the real registry (writeHost) ⊕ the
//    real facts/route readers, against a ledger · policy · RES root inside ctx.universeRoot and a fake actuator (no ssh).
//    Fix off = the registry-row seam replaced by a no-op (main's behaviour) → RED. All expectations are literals.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { onboardHost, onboardHostAsync, loadOnboardLedger } from '../../../res-graphs/onboard-door.js';
import { loadReady } from '../../../res-graphs/burst.js';
import { hostRowOf, writeHost } from '../../../resource-ledger/host-registry.js';
import { readResourceLedgerShared } from '../../../resource-ledger/resource-ledger.js';
import { foldWorld } from '../../../resource-ledger/world-registry.js';
import { resetResourceFactsCache, resourceFacts } from '../../../kit/resource-facts/facts.js';
import { hostsByTag } from '../../../kit/resource-facts/route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const NOW = new Date(Date.UTC(2026, 11, 21, 6, 0, 0));
const DETECT = JSON.stringify({ os: 'macos', cpus: 10, ramGiB: 32, container: 'none', wsl: false });
const fakeActuate = () => ({ status: 0, stdout: DETECT, stderr: '' });
const fakeActuateAsync = async () => { await new Promise(r => setTimeout(r, 1)); return fakeActuate(); };

type World = { ledger: string; policy: string; root: string };
type Mode = 'fix-on' | 'fix-off' | 'write-fails';

/** One world: `spots` guardian role:gate spots registered ready then rotated out (retired) · gate hosts tagged only in the policy. */
function world(base: string, name: string, spots: number, gateHosts: Record<string, string[]>): World {
  const dir = join(base, name);
  const w = { ledger: join(dir, 'resource-ledger.jsonl'), policy: join(dir, 'policy.json'), root: join(dir, 'res') };
  mkdirSync(w.root, { recursive: true });
  writeFileSync(w.policy, JSON.stringify({ hosts: Object.fromEntries(Object.entries(gateHosts).map(([h, tags]) => [h, { tags, health: 'healthy' }])) }));
  for (let i = 1; i <= spots; i++) {
    const r = writeHost({ op: 'add', host: `spot-gate-${i}`, kind: 'vm', by: 'GUARDIAN', reason: 'spot fleet', addTags: ['role:gate', 'billing:spot', 'cloud:aws'], health: 'ready' }, { ledgerPath: w.ledger, now: NOW });
    if (r.result !== 'applied') throw new Error(`spot add ${r.result}: ${r.why}`);
  }
  for (let i = 1; i <= spots; i++) {
    const r = writeHost({ op: 'retire', host: `spot-gate-${i}`, by: 'GUARDIAN', reason: 'spot rotation' }, { ledgerPath: w.ledger, now: NOW });
    if (r.result !== 'applied') throw new Error(`spot retire ${r.result}: ${r.why}`);
  }
  return w;
}

const ledgerRow = (w: World, host: string) => hostRowOf(foldWorld(readResourceLedgerShared(w.ledger), NOW).actors, host);
const gateHosts = (w: World) => { resetResourceFactsCache(); return hostsByTag('role:gate', { facts: resourceFacts({ ledgerPath: w.ledger, policyFile: w.policy, fresh: true, now: NOW }) }); };
const deps = (w: World, mode: Mode) => ({
  actuate: fakeActuate, now: () => NOW, registryLedgerPath: w.ledger, policyFile: w.policy,
  ...(mode === 'fix-off' ? { registryRow: () => { /* main: the non-spot onboard writes no registry row */ } } : {}),
  ...(mode === 'write-fails' ? { registryRow: () => { throw new Error('injected: ledger append EIO'); } } : {}),
});
/** The cell verdict: the ledger row records role:gate ⊕ ready, and a later registry write (enroll add · no tags) keeps the host a gate. */
function verdict(w: World, host: string): { color: 'GREEN' | 'RED'; row: string; after: string[] } {
  const row = ledgerRow(w, host);
  const recorded = !!row && row.tags.includes('role:gate') && row.health === 'ready';
  const r = writeHost({ op: 'add', host, kind: 'host', by: 'GUARDIAN', reason: 'enroll (host-change)' }, { ledgerPath: w.ledger, now: NOW });
  if (r.result === 'refused' || r.result === 'proposed') throw new Error(`enroll ${r.result}: ${r.why}`);
  const after = gateHosts(w);
  return { color: recorded && after.includes(host) ? 'GREEN' : 'RED', row: row ? `${row.tags.join(',')}|${row.health}` : 'none', after };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GATE-ROLE-LOST-ON-SPOT-ROTATION',
    title: "Guardian onboard writes the YAML-only role:gate host's tags into the ledger after spot rotation",
    async run(ctx) {
      const base = join(ctx.universeRoot, `gate-role-${ctx.engine}`);
      const YAML = { minim5: ['role:gate', 'os:macos'] };

      // ── main scene · fix on ──
      ctx.recorder.step('rotation-fix-on');
      const on = world(base, 'fix-on', 4, YAML);
      const retired = (resourceFacts({ ledgerPath: on.ledger, policyFile: on.policy, fresh: true, now: NOW }).retiredHosts ?? []).map(h => h.host).sort();
      if (retired.join(',') !== 'spot-gate-1,spot-gate-2,spot-gate-3,spot-gate-4') return simWorldFailure('rotation', `retired ${retired.join(',')}`);
      if (ledgerRow(on, 'minim5') !== null) return simWorldFailure('op-ledger-unwritten', 'minim5 must start with no OP ledger row');
      if (gateHosts(on).join(',') !== 'minim5') return simWorldFailure('yaml-only', `gate hosts before onboard: ${gateHosts(on).join(',')}`);
      const r1 = await onboardHost(on.root, 'minim5', { requester: 'guardian', reason: 'gate supply after spot rotation' }, deps(on, 'fix-on'));
      if (r1.outcome !== 'registered') return simWorldFailure('onboard-fix-on', JSON.stringify(r1));
      const okRow = loadOnboardLedger(on.root).filter(r => r.host === 'minim5' && r.outcome === 'registered').length;
      const v1 = verdict(on, 'minim5');
      ctx.recorder.event('gate.verdict', { mode: 'fix-on', color: v1.color, ledgerRow: v1.row, gateAfter: v1.after, onboardRows: okRow });
      if (v1.color !== 'GREEN' || v1.row !== 'os:macos,role:gate|ready' || v1.after.join(',') !== 'minim5' || okRow !== 1) {
        return simWorldFailure('fix-on-green', `expected GREEN os:macos,role:gate|ready [minim5] 1 · got ${v1.color} ${v1.row} [${v1.after.join(',')}] ${okRow}`);
      }

      // ── failure path · fix off → RED ──
      ctx.recorder.step('rotation-fix-off');
      const off = world(base, 'fix-off', 4, YAML);
      const r2 = await onboardHost(off.root, 'minim5', { requester: 'guardian', reason: 'gate supply after spot rotation' }, deps(off, 'fix-off'));
      const v2 = verdict(off, 'minim5');
      ctx.recorder.event('gate.verdict', { mode: 'fix-off', color: v2.color, ledgerRow: v2.row, gateAfter: v2.after, outcome: r2.outcome });
      if (v2.color !== 'RED' || v2.row !== 'none' || v2.after.length !== 0) return simWorldFailure('fix-off-red', `expected RED none [] · got ${v2.color} ${v2.row} [${v2.after.join(',')}]`);

      // ── failure path · onboard ledger write fails → failure result, no success record ──
      ctx.recorder.step('ledger-write-fails');
      const bad = world(base, 'write-fails', 4, YAML);
      const r3 = await onboardHost(bad.root, 'minim5', { requester: 'guardian', reason: 'gate supply after spot rotation' }, deps(bad, 'write-fails'));
      const rows3 = loadOnboardLedger(bad.root);
      ctx.recorder.event('gate.write-fail', { outcome: r3.outcome, rows: rows3.map(r => r.outcome), ready: loadReady(bad.root).minim5?.state ?? null });
      if (r3.outcome !== 'incident' || r3.step !== 'register' || !r3.reason.includes('injected: ledger append EIO')) return simWorldFailure('write-fail-result', JSON.stringify(r3));
      if (rows3.some(r => r.outcome === 'registered') || rows3.map(r => r.outcome).join(',') !== 'incident') return simWorldFailure('write-fail-no-success', JSON.stringify(rows3));
      if (loadReady(bad.root).minim5?.state !== 'failed' || ledgerRow(bad, 'minim5') !== null) return simWorldFailure('write-fail-state', `ready ${loadReady(bad.root).minim5?.state} · row ${JSON.stringify(ledgerRow(bad, 'minim5'))}`);

      // ── edge · independent input size: 1 and 12 rotated spots · a 1-tag and a 7-tag YAML row ──
      ctx.recorder.step('input-size');
      for (const [name, spots, tags, row] of [
        ['size-1', 1, ['role:gate'], 'role:gate|ready'],
        ['size-12', 12, ['role:gate', 'role:test', 'os:macos', 'arch:arm64', 'brain:claude', 'brain:codex', 'experiment:allowed'],
          'arch:arm64,brain:claude,brain:codex,experiment:allowed,os:macos,role:gate,role:test|ready'],
      ] as const) {
        const w = world(base, name, spots, { minim5: [...tags] });
        const r = await onboardHost(w.root, 'minim5', { requester: 'guardian', reason: name }, deps(w, 'fix-on'));
        const v = verdict(w, 'minim5');
        const retiredN = (resourceFacts({ ledgerPath: w.ledger, policyFile: w.policy, fresh: true, now: NOW }).retiredHosts ?? []).length;
        ctx.recorder.event('gate.size', { name, spots, tags: tags.length, outcome: r.outcome, color: v.color, ledgerRow: v.row, retired: retiredN });
        if (r.outcome !== 'registered' || v.color !== 'GREEN' || v.row !== row || retiredN !== spots) return simWorldFailure('input-size', `${name}: ${r.outcome} ${v.color} ${v.row} retired ${retiredN}`);
      }

      // ── edge · concurrent onboard (two gate hosts interleaved on one ledger) ⊕ restart (the same host onboarded again) ──
      ctx.recorder.step('concurrent-restart');
      const cc = world(base, 'concurrent', 4, { minim5: ['role:gate', 'os:macos'], minih: ['role:gate', 'os:macos'] });
      const both = await Promise.all(['minim5', 'minih'].map(h => onboardHostAsync(cc.root, h, { requester: 'guardian', reason: 'concurrent' },
        { actuate: fakeActuateAsync, now: NOW, smokePr: '', spot: false, registryLedgerPath: cc.ledger, policyFile: cc.policy })));
      resetResourceFactsCache(); // restart: a new process reads the ledger again
      const again = await onboardHost(cc.root, 'minim5', { requester: 'guardian', reason: 'restart' }, deps(cc, 'fix-on'));
      const regs = loadOnboardLedger(cc.root).filter(r => r.outcome === 'registered').map(r => r.host).sort();
      const gates = gateHosts(cc).sort();
      const rows = ['minim5', 'minih'].map(h => { const r = ledgerRow(cc, h); return r ? `${r.tags.join(',')}|${r.health}` : 'none'; });
      ctx.recorder.event('gate.concurrent', { outcomes: [...both.map(b => b.outcome), again.outcome], registered: regs, gateHosts: gates, ledgerRows: rows });
      if (both.some(b => b.outcome !== 'registered') || again.outcome !== 'registered') return simWorldFailure('concurrent-outcome', JSON.stringify([...both, again]));
      if (regs.join(',') !== 'minih,minim5,minim5' || gates.join(',') !== 'minih,minim5' || rows.join(' ') !== 'os:macos,role:gate|ready os:macos,role:gate|ready') {
        return simWorldFailure('concurrent-ledger', `registered ${regs.join(',')} · gates ${gates.join(',')} · rows ${rows.join(' ')}`);
      }
      ctx.recorder.event('simkit.metric', { tasks: 6, completed: 6 });
      return { ok: true };
    },
  },
];
