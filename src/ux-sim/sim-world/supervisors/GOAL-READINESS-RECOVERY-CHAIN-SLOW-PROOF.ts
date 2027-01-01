import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { hostObservation, recordHostObservations, liveHostHealthTick, loadHostObservationPolicy } from '../../../kit/host-liveness/observations.js';
import { readinessCurrent, readinessBlocks, loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import type { RecoveryPorts } from '../../../kit/host-readiness/recovery.js';
import { stageSlotsNodeTick } from '../../../kit/stage-slots/node.js';
import { stageSlotsSnapshotPath } from '../../../kit/stage-slots/live.js';
import { resourceFacts } from '../../../kit/resource-facts/facts.js';
import { readFileSync } from 'node:fs';
import { unmeasuredHosts, unmeasuredPath, writeJsonAtomic } from '../../../kit/job-overrun/live.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export function scene(root: string, flapDuringProbe = false) {
  const ledgerPath = resourceLedgerPath(root);
  const policy = loadReadinessPolicy();
  const health = loadHostObservationPolicy();
  const host = 'sim-returning';
  const peer = 'sim-still-held';
  const base = Date.now();
  const at = (s: number) => new Date(base + s * 1000);
  for (const name of [host, peer]) {
    writeHost({ op: 'add', host: name, by: 'GUARDIAN', reason: 'sim worker', kind: 'host', addTags: ['role:gate', 'os:linux'] }, { ledgerPath });
  }
  liveWriteRows([{ host, row: { verdict: 'ready', failed: [], kind: 'permanent', at: at(-60).toISOString(), reason: 'prior sweep' } }], ledgerPath);
  const mark = { since: at(-60).toISOString(), until: at(3600).toISOString(), why: 'ssh failed' };
  writeJsonAtomic(unmeasuredPath(root), { [host]: mark, [peer]: mark });
  const fact = () => resourceFacts({ ledgerPath, fresh: true }).hosts.find(f => f.host === host)!;
  const admitted = () => readinessCurrent(fact())?.verdict === 'ready'
    && !readinessBlocks(fact(), 'pregate', policy, null) && !unmeasuredHosts(root).has(host);
  const calls: string[] = [];
  const recoveryPorts: RecoveryPorts = {
    ssh(name) {
      calls.push('ssh ' + name);
      if (flapDuringProbe) {
        for (const next of [health.downHealth, health.readyHealth]) {
          const write = writeHost({ op: 'set', host, by: 'GUARDIAN', reason: 'sim in-flight flap', health: next }, { ledgerPath });
          calls.push(write.result + ' ' + next);
        }
      }
      const ms = Date.now();
      return { status: 0, startMs: ms, endMs: ms, stderr: '', stdout: [
        'os=Linux', 'arch=aarch64', 'bun=1.3.4', 'node=v26.0.0', 'git=git version 2.43.0', 'tailnet=ok',
        'repo=/srv/w/r', 'modules=/srv/w/r', 'native=ok', 'pty_spawn=ok', 'gate_runtime=ok', 'gate_mirror=ok', 'disk_free_kb=209715200', 'root_free_kb=209715200', 'mem_total_kb=33554432',
        'gate_mirror_main=' + 'a'.repeat(40), 'gate_mirror_main_epoch=' + Math.round(ms / 1000), 'gate_mirror_now=' + Math.round(ms / 1000),
        'epoch=' + Math.round(ms / 1000), 'head_epoch=' + Math.round(ms / 1000),
      ].join('\n') };
    },
    snapshot(h) {
      calls.push('ps ' + h.host);
      return { host: h.host, reachable: true, procs: [], registry: [] };
    },
    stage(mode, runId, opts) {
      stageSlotsNodeTick(mode, runId, opts);
      calls.push(mode + ' admitted=' + admitted());
      return { outcome: 'ok' };
    },
  };
  function tick(s: number, ok: boolean) {
    const spacing = health.probeTimeoutSec;
    const rows = (ok ? [s - 2, s - 1] : [s - 3 * spacing, s - 2 * spacing, s - spacing]).flatMap(t =>
      (ok ? ['tailnet', 'ssh'] as const : ['ssh'] as const).map(signal =>
        hostObservation({ host, signal, ok, source: 'sim', at: at(t).toISOString(), ...(!ok ? { rc: 255 } : {}) })));
    if (!recordHostObservations(rows, ledgerPath)) throw new Error('sim observation write failed');
    return liveHostHealthTick(at(s), { ledgerPath, stateRoot: root, probe: () => [], recoveryPorts });
  }
  const down = tick(40, false);
  const voidBefore = !!fact().readiness && !readinessCurrent(fact());
  const first = tick(45, true);
  const ready = admitted();
  const afterProbe = fact();
  const measured = !unmeasuredHosts(root).has(host);
  const slotCapAfterFirst = (JSON.parse(readFileSync(stageSlotsSnapshotPath(root), 'utf8')) as { stages?: { test?: { cap?: number; room?: number; lane?: { open?: Array<{ host: string; room: number }> } } } }).stages?.test;
  const bounceDown = tick(80, false);
  const bounce = tick(85, true);
  const transitions = [down, first, bounceDown, bounce].map(r => r.applied.find(t => t.host === host)?.to);
  const ordinaryFlap = transitions.join() === [health.downHealth, health.readyHealth, health.downHealth, health.readyHealth].join()
    && voidBefore && ready && measured && unmeasuredHosts(root).has(peer)
    && calls.join() === ['ssh ' + host, 'ps ' + host, 'live admitted=true'].join()
    && bounce.recoverySteps?.includes(host + ' debounced');
  // A periodic reaper pass can put the worker back on hold during the debounce window.
  const heldDown = tick(120, false);
  writeJsonAtomic(unmeasuredPath(root), { [host]: mark, [peer]: mark });
  const beforeReturn = calls.length;
  const retry = tick(125, true);
  const retryCalls = calls.slice(beforeReturn);
  const slotCapAfterRetry = (JSON.parse(readFileSync(stageSlotsSnapshotPath(root), 'utf8')) as { stages?: { test?: { cap?: number; room?: number; lane?: { open?: Array<{ host: string; room: number }> } } } }).stages?.test;
  const ok = ordinaryFlap && (slotCapAfterFirst?.cap ?? 0) > 0 && (slotCapAfterFirst?.room ?? 0) > 0
    && slotCapAfterFirst?.lane?.open?.some(o => o.host === host && o.room > 0)
    && !slotCapAfterFirst?.lane?.open?.some(o => o.host === peer)
    && heldDown.applied.some(t => t.host === host && t.to === health.downHealth)
    && retry.applied.some(t => t.host === host && t.to === health.readyHealth)
    && retryCalls.join() === ['ssh ' + host, 'ps ' + host, 'live admitted=true'].join()
    && (slotCapAfterRetry?.cap ?? 0) > 0 && slotCapAfterRetry?.lane?.open?.some(o => o.host === host && o.room > 0)
    && admitted() && unmeasuredHosts(root).has(peer);
  return { ok, slotCapAfterFirst, retry: retry.recoverySteps, currentAfterProbe: readinessCurrent(afterProbe), probeAt: afterProbe.readiness?.at, transitions, voidBefore, ready, measured, calls, first: first.recoverySteps, bounce: bounce.recoverySteps };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-READINESS-RECOVERY-CHAIN-SLOW-PROOF',
  title: 'A recovered worker is measured before the first slot evaluation and a renewed reaper hold overrides flap debounce',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'recovery-'));
    try {
      const result = scene(root);
      return result.ok ? { ok: true } : { ok: false, diff: JSON.stringify(result), reason: 'recovery chain' };
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
