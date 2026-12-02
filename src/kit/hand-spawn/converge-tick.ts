// HAND-SPAWN-CLI PR2 — the GUARDIAN tick of hand convergence (graphs/triggers/hand-converge.yaml · recipe hand-converge-tick).
// Live wiring only: the plan and the moves are src/kit/hand-spawn/converge.ts; spawn / stop are the kit's own spawnLive / stopHand.
// Writes {stateRoot}/loop-agents/guardian/hand-converge.json (GUARDIAN KPI hands_gap) and appends the managed ledger
// {stateRoot}/hand-spawn/managed.jsonl (the hands this door opened — the only ones it may close).
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { HAND_SPAWN_POLICY_FILE, loadHandSpawnPolicy, matchesHand, openCellOf } from './index.js';
import { parseConvergePolicy, runConverge, managedFrom, type ConvergeSnapshot } from './converge.js';

export function managedLedgerPath(stateRoot: string): string { return join(stateRoot, 'hand-spawn', 'managed.jsonl'); }
export function convergeSnapshotPath(stateRoot: string): string { return join(stateRoot, 'loop-agents', 'guardian', 'hand-converge.json'); }

function readManaged(path: string): Array<{ event: string; seat: string }> {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l) as { event: string; seat: string }]; } catch { return []; } });
}

export async function runHandConvergeTick(): Promise<ConvergeSnapshot> {
  const { elanousStateRoot } = await import('../../autopilot/state-paths.js');
  const stateRoot = elanousStateRoot();
  const doc = parse(readFileSync(HAND_SPAWN_POLICY_FILE, 'utf8'));
  const policy = parseConvergePolicy(doc);
  const spawnPolicy = loadHandSpawnPolicy();
  const live = await import('./live.js');
  const deps = await live.liveSpawnDeps({ log: () => {} });
  const ledger = managedLedgerPath(stateRoot);
  const snap = await runConverge(policy, {
    desired: () => { try { return (require('../op-phase/live.js') as typeof import('../op-phase/live.js')).phaseValue('GUARDIAN', policy.knob, policy.desiredDefault); } catch { return policy.desiredDefault; } },
    live: async () => {
      const panes = await deps.panes();
      return panes ? panes.filter((p) => matchesHand(p.seat, spawnPolicy.hostCap.match)).map((p) => ({ seat: p.seat, host: p.host, working: p.working })) : null;
    },
    managed: () => managedFrom(readManaged(ledger)),
    openCell: (seat) => openCellOf(deps.workEvents(deps.now() - 7 * 24 * 3_600_000), seat),
    hosts: () => [...live.federationHosts(deps.federation.read())],
    weights: () => { try { return (require('../resource-facts/llm-mix.js') as typeof import('../resource-facts/llm-mix.js')).liveMixWeights(policy.modelsUse as import('../resource-facts/llm-mix.js').MixUse); } catch { return null; } },
    spawn: async (host, model) => {
      try { const r = await live.spawnLive({ host, model, claimWaitMin: policy.claimWaitMin }); return { outcome: r.outcome, ...(r.seat ? { seat: r.seat } : {}), line: r.line }; }
      catch (e) { return { outcome: 'failed', line: e instanceof Error ? e.message : String(e) }; }
    },
    stop: async (seat) => { const r = await live.stopHand({ seat }, spawnPolicy, deps); return { outcome: r.outcome, line: r.line }; },
    record: (row) => { mkdirSync(dirname(ledger), { recursive: true }); appendFileSync(ledger, `${JSON.stringify({ at: new Date().toISOString(), by: 'GUARDIAN:hand-converge', ...row })}\n`); },
    now: () => new Date(),
  });
  const out = convergeSnapshotPath(stateRoot);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.tmp-${process.pid}`; writeFileSync(tmp, `${JSON.stringify(snap, null, 2)}\n`); renameSync(tmp, out);
  return snap;
}

if (import.meta.main) {
  runHandConvergeTick().then(
    (s) => console.log(JSON.stringify({ outcome: 'ok', desired: s.desired, live: s.live, gap: s.gap, spawned: s.spawned, stopped: s.stopped, refused: s.refused.length, line: s.why })),
    (e) => { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; },
  );
}
