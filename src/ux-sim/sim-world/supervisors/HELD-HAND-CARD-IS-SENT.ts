import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { createTurnHoldObserver, readTurnHold, writeTurnHold } from '../../../kit/hand-stall/turn-hold.js';
import { ageHandTui } from '../../../kit/stall-elan/relaunch-age.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { createSeatControl } from '../../../seat/seat-control.js';
import { createSeatStopDriver, requestSeatStop, setSeatStopHandler } from '../../../tui/seat-stop-port.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { buildWorkerCensus, loadCensusPolicy } from '../../../worker/census.js';
import { loadWorkerProfilePolicy } from '../../../worker/profile.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(ctx.universeRoot, 'held-hand-'));
  const card = loadCard('run-doctor');
  const deadline = Number(card.policies?.turn_boundary_deadline_min);
  let now = Date.parse('2026-12-31T00:00:00Z');
  let busy = true, queued = 2, aborts = 0, migrations = 0;
  const cards: { key: string; to: string; body: string }[] = [];
  const control = createSeatControl({ checkpoint: async () => {}, exit: () => {}, migrate: () => { migrations++; }, abort: () => { aborts++; } });
  const driver = createSeatStopDriver({ control, busy: () => busy, now: () => now });
  const off = setSeatStopHandler(req => driver.request(req, 'session-current'));
  const observer = createTurnHoldObserver(() => writeTurnHold(root, 'HAND-02', driver.queueHold(now, queued)), () => now);
  const sample = () => observer.sampleNow();
  const deps: RunDoctorDeps = {
    redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['h1'], inflight: () => false,
    diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: '' }), recordRetry: () => {},
    continueHand: async () => ({ ok: true, line: '' }),
    handStall: {
      policy: () => readHandStallPolicy(),
      views: async () => [{ seat: 'HAND-02', address: 'h1:w1:p1', host: 'h1', status: { state: 'WORKING', since: now }, activity: 'working', lastOutputAtMs: now, ...readTurnHold(root, 'HAND-02', now) }],
      recheck: async () => ({ ok: true, why: '' }), approve: async () => ({ ok: true, line: '' }),
      post: (key, to, body) => { cards.push({ key, to, body }); return cards.length; }, record: () => {}, recordKpi: () => ({ ok: true, line: '' }),
    },
    elan: { unobserved: async () => [], signatures: () => readScreenSignatures(), restart: async () => ({ ok: false, line: '' }), release: () => ({ ok: false, line: '' }), quarantine: () => false, build: () => null, relaunchEvents: () => [], account: () => {} },
  };
  const body = createBody({ stateRoot: root, card }, deps);
  const ports = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 1, beat: () => {}, speak: () => {}, llm: null };
  const unexpected = async () => { throw new Error('unexpected worker action'); };
  const worker = { census: async (now: number) => buildWorkerCensus({ hands: [], registry: [], discovery: null, policy: loadWorkerProfilePolicy(), census: loadCensusPolicy(), now }), doors: { restart: unexpected, stop: unexpected, card: unexpected } };
  const tick = () => supervisorTick(card, body, ports, new Date(now), undefined, undefined, undefined, worker);
  const fail = (reason: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify({ cards, aborts, migrations }) });
  try {
    // Internal wake alone does not create a queue hold.
    if (await requestSeatStop({ requestId: 'move', mode: 'migrate' }) !== 'waiting') return fail('move did not wait');
    queued = 0; sample(); await tick();
    if (cards.length) return fail('internal hold sent a card');
    queued = 2; sample(); now += (deadline - 1) * 60_000; sample(); await tick();
    if (cards.length) return fail('early hold sent a card');
    queued = 0; sample(); now += 60_000; await tick();
    if (cards.length) return fail('ended hold sent a card');
    queued = 2; sample(); now += (deadline + 1) * 60_000; sample(); await tick();
    const held = cards.filter(c => c.key.startsWith('turn-boundary-held:'));
    if (held.length !== 1 || held[0]?.to !== 'RUN-DOCTOR' || !held[0].body.includes('HAND-02') || !held[0].body.includes(`${deadline + 1}m`) || aborts || migrations) return fail('deadline card missing or turn interrupted');
    now += 60_000; sample(); await tick();
    if (cards.filter(c => c.key.startsWith('turn-boundary-held:')).length !== 1) return fail('duplicate card');
    const base = { seat: 'HAND-02', sessionId: 'session-current', pid: 42, etimeMs: 180 * 60_000, nowMs: now, policyMaxAgeMin: 30 };
    for (const event of [{ seat: 'HAND-02', sessionId: 'session-current', outcome: 'failed' }, { seat: 'HAND-02', sessionId: 'old', outcome: 'success' }, { seat: 'HAND-02' }]) {
      const aged = ageHandTui({ ...base, relaunchEvents: [{ ...event, atMs: now - 60_000 }] });
      if (aged.ageSource !== 'ps-etime' || aged.effectiveAgeMs !== base.etimeMs) return fail('invalid relaunch reset age');
    }
    if (!ageHandTui({ ...base, relaunchEvents: [{ seat: 'HAND-02', sessionId: 'session-current', outcome: 'success', atMs: now - 60_000 }] }).freshRelaunch) return fail('successful relaunch not fresh');
    ctx.recorder.event('held-hand-card', { cards: held.length, queued, aborts });
    return { ok: true };
  } finally { off(); }
}
export const simWorldScenarios: SimWorldScenario[] = [{ id: 'HELD-HAND-CARD-IS-SENT', title: 'Held hand sends one deadline card', run }];
