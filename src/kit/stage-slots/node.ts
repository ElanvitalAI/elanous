// STAGE-SLOTS-BY-PRESSURE — the stage-slots graph node (graphs/triggers/stage-slots.yaml · recipe stage-slots-tick). One tick:
// measure (land cap ⊕ remote lane ⊕ KPI) → write the guardian's snapshot ({stateRoot}/loop-agents/guardian/stage-slots.json =
// the trigger's goal · the land graph reads it as its slot count and ratchet host order) → live stage: one incident per
// dropped lane host ⊕ one incident per silent stage (STAGE-SLOTS-AUTO). Any other stage (a manual run): the snapshot only. Prints one outcome JSON line for the graph runner.
import { appendFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { elanousStateRoot } from '../../autopilot/state-paths.js';
import { randomUUID } from 'node:crypto';
import { STAGES } from './policy.js';
import { expireFast } from './fast.js';
import { stageWaitP50Map, type StageSlotsPolicy, type StageSlotsSnapshot } from './index.js';
import { stageSlotsSnapshotPath, stageRunsPath, measureStageSlots, raiseLaneIncidents, raiseSilenceIncidents, recordAllocatorSignals, withTickReads, writeStageSlotsSnapshot } from './live.js';
import { startedHere } from '../../version/node-script.js';

function graphContext(): { input?: { stage?: string }; runId?: string } {
  try {
    const p = process.env.ELANOUS_GRAPH_CONTEXT;
    if (!p || !existsSync(p)) return {};
    return JSON.parse(readFileSync(p, 'utf8')) ?? {};
  } catch { return {}; }
}

/** Publish only final, post-knob changes. A failed append fails the tick visibly. */
export function publishStageSlots(snapshot: StageSlotsSnapshot, stage: string, actions: string[], runId: string, root?: string): boolean {
  if (!writeStageSlotsSnapshot({ ...snapshot, stage, actions }, stageSlotsSnapshotPath(root))) return false;
  if (stage !== 'live') return true;
  const rows = STAGES.flatMap(key => {
    const st = snapshot.stages[key];
    if (!('prev' in st) || st.cap === st.prev) return [];
    // Retain the decision inputs even after the rolling signal ledger trims this tick.
    return [{ at: snapshot.at, previousTickAt: snapshot.previousTickAt, stage: key,
      queueDepth: st.queueDepth, signalAgeMin: st.signalAgeMin, blocked: st.blocked,
      slotsBefore: st.prev, slotsAfter: st.cap, reason: st.why, runId }];
  });
  if (rows.length) appendFileSync(stageRunsPath(root), rows.map(row => JSON.stringify(row) + '\n').join(''));
  return true;
}

function knobGate(snapshot: StageSlotsSnapshot, policy: StageSlotsPolicy, actions: string[], root = elanousStateRoot()): StageSlotsSnapshot {
  try {
    const el = require('../elan-ledger/index.js') as typeof import('../elan-ledger/index.js');
    const { gateStageSlots } = require('./knob.js') as typeof import('./knob.js');
    const ep = el.loadElanLedgerPolicy(); const elan = 'GUARDIAN';
    const file = el.knobPath(root, elan, ep);
    const { liveStageVerification } = require('./verify-demand.js') as typeof import('./verify-demand.js');
    const now = new Date();
    const g = gateStageSlots({ snapshot, policy, ledger: el.readKnobs(file), elan, parent: ep.rx.successionTail[0]!, now, elanPolicy: ep, actions,
      verifyStage: liveStageVerification(root, now.getTime(), actions) });
    el.appendKnob(file, g.rows);
    if (g.escalations.length) el.appendRxOnce(el.rxPath(root, 'guardian', {}, ep), g.escalations);
    for (const r of g.rows) actions.push(`knob ${r.knob} ${r.from}→${r.to} ${r.status}${r.why ? ` · ${r.why}` : ''}`);
    return g.snapshot;
  } catch (e) { actions.push(`knob-gate error: ${String(e).slice(0, 160)}`); return snapshot; }
}

/** One tick. STAGE-SLOTS-TICK-TIMEOUT-BUSY: every big ledger is read once (`reads`) and the time of each step is in the outcome
 *  (`stepMs` · `totalMs`) — a tick that nears its 240 s node budget names the step that spent it. */
export function stageSlotsNodeTick(stage: string, runId: string = graphContext().runId?.trim() || randomUUID(), opts?: { stateRoot?: string; ledgerPath?: string; now?: number }): Record<string, unknown> {
  const stepMs: Record<string, number> = {};
  const t0 = Date.now();
  const root = opts?.stateRoot;
  const step = <T>(name: string, fn: () => T): T => { const s0 = Date.now(); try { return fn(); } finally { stepMs[name] = Date.now() - s0; } };
  const { value, reads } = withTickReads(() => {
    // Live: the allocator's own rows first (a carried land row while the land tick is busy · the review row it measures itself).
    const signals = stage === 'live' ? step('allocatorSignals', () => recordAllocatorSignals({ ...(root ? { stateRoot: root } : {}), ...(opts?.now ? { now: new Date(opts.now) } : {}) })) : [];
    // THROUGHPUT-FAST-MODE: a window past its end closes here (one `expired` ledger row) before the measure reads it.
    if (stage === 'live') { try { const x = step('expireFast', () => expireFast(root ?? elanousStateRoot(), new Date(opts?.now ?? Date.now()))); if (x) signals.push(x); } catch { /* the window check never stops the tick */ } }
    const measured = step('measure', () => measureStageSlots({ recordQueues: stage === 'live', ...(root ? { stateRoot: root } : {}), ...(opts?.ledgerPath ? { ledgerPath: opts.ledgerPath } : {}), ...(opts?.now ? { now: opts.now } : {}) }));
    // KNOB-LEDGER (ELAN-V2 · knob.ts): live up-steps are knob rows · a frozen stage holds its cap ⊕ one Rx to the parent
    const m = stage === 'live' ? { ...measured, snapshot: step('knobGate', () => knobGate(measured.snapshot, measured.policy, signals, root)) } : measured;
    const actions = stage === 'live' ? step('incidents', () => [...signals, ...raiseLaneIncidents(m, { ...(root ? { stateRoot: root } : {}) }), ...raiseSilenceIncidents(m.snapshot, { ...(root ? { stateRoot: root } : {}) })]) : [];
    if (stage === 'live') {
      const { reconcileFixedJudges } = require('./fixed-judge.js') as typeof import('./fixed-judge.js');
      try { actions.push(...step('fixedJudges', () => reconcileFixedJudges(root ?? elanousStateRoot(), opts?.now ?? Date.now(),
        m.snapshot.stages.judge, m.policy.snapshotMaxAgeMin))); }
      catch (error) { actions.push('Fixed judge reconciliation failed: ' + String(error)); }
    }
    const wrote = step('write', () => publishStageSlots(m.snapshot, stage, actions, runId, root));
    if (stage === 'live') {
      try {
        const dir = join(root ?? elanousStateRoot(), 'loop-agents', 'guardian');
        mkdirSync(dir, { recursive: true });
        const land = m.snapshot.stages.land as { queueDepth?: number; cap?: number } | undefined;
        appendFileSync(join(dir, 'land-demand-cap.jsonl'), JSON.stringify({ at: m.snapshot.at, demand: land?.queueDepth ?? null, cap: land?.cap ?? null, wrote }) + '\n');
      } catch (e) { actions.push(`land demand fact error: ${String(e).slice(0, 160)}`); }
    }
    return { m, actions, wrote };
  });
  const { m, actions, wrote } = value;
  const land = m.snapshot.stages.land as { cap?: number; blocked?: string | null } | undefined;
  const test = m.snapshot.stages.test as { cap?: number; blocked?: string | null } | undefined;
  const impl = m.snapshot.stages.impl as { cap?: number; blocked?: string | null } | undefined;
  const review = m.snapshot.stages.review as { cap?: number; blocked?: string | null } | undefined;
  const release = m.snapshot.stages.release as { cap?: number; blocked?: string | null } | undefined;
  return {
    outcome: wrote ? 'ok' : 'fail', stage, runId, line: m.snapshot.line,
    landCap: land?.cap ?? null, blocked: land?.blocked ?? null,
    testCap: test?.cap ?? null, implCap: impl?.cap ?? null,
    reviewCap: review?.cap ?? null, reviewBlocked: review?.blocked ?? null,
    releaseCap: release?.cap ?? null,
    waitP50: stageWaitP50Map(m.snapshot),
    open: m.open, dropped: m.dropped.length, actions,
    stepMs, totalMs: Date.now() - t0, reads,
  };
}

export async function runStageSlotsNode(
  stage: string = graphContext().input?.stage ?? 'manual',
  opts: { stateRoot?: string; now?: number; runId?: string } = {},
): Promise<Record<string, unknown>> {
  const result = stageSlotsNodeTick(stage, opts.runId, {
    ...(opts.stateRoot ? { stateRoot: opts.stateRoot } : {}),
    ...(opts.now !== undefined ? { now: opts.now } : {}),
  });
  if (stage === 'live') {
    const { reconcileStageCeilings } = await import('./ceiling-auto.js');
    const { reconcileOrganValues } = await import('./organ-tune.js');
    const stateRoot = opts.stateRoot ?? elanousStateRoot(), now = opts.now ?? Date.now();
    try {
      const ceilingActions = await reconcileStageCeilings({ stateRoot, now });
      if (Array.isArray(result.actions)) (result.actions as string[]).push(...ceilingActions);
    } catch (error) {
      if (Array.isArray(result.actions)) (result.actions as string[]).push('Ceiling reconciliation failed: ' + String(error));
    }
    try {
      const organActions = await reconcileOrganValues({ stateRoot, now });
      if (Array.isArray(result.actions)) (result.actions as string[]).push(...organActions);
    } catch (error) {
      if (Array.isArray(result.actions)) (result.actions as string[]).push('Organ tuning failed: ' + String(error));
    }
    const { capacityWaste, liveCapacityRows } = await import('../../resource-ledger/body-capacity-waste.js');
    result.capacityWaste = await capacityWaste(await liveCapacityRows(stateRoot, now), { stateRoot, now });
  }
  return result;
}

async function main(): Promise<void> {
  try {
    console.log(JSON.stringify(await runStageSlotsNode()));
  }
  catch (e) { console.log(JSON.stringify({ outcome: 'error', error: e instanceof Error ? e.message : String(e) })); process.exitCode = 1; }
}
// No top-level await: src/index.ts reaches this file through a require call.
if (startedHere(import.meta)) void main();
