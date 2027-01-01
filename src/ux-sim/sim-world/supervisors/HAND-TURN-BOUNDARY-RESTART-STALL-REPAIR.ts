import { join } from 'node:path';
import { LogStore } from '../../../mss/logging/log-store.js';
import { writeSeatControlHandoff } from '../../../seat/seat-control-handoff.js';
import { readHandStallPolicy } from '../../../kit/hand-stall/index.js';
import { readScreenSignatures } from '../../../kit/tab-health/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createBody, liveDeps, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = Date.parse('2026-12-13T11:00:00+09:00');
const seats = ['HAND-02', 'HAND-04', 'HAND-05', 'HAND-06'];

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'HAND-TURN-BOUNDARY-RESTART-STALL-REPAIR',
  title: 'Live RUN-DOCTOR consumes recorded hand relaunches',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'doctor');
    const store = new LogStore(join(root, 'logs', 'logs.db'));
    store.insertBatch(seats.map(seat => ({ surface: 'tui', rec: {
      ts: new Date(now - 10 * 60_000).toISOString(), category: 'turn-life', event: 'turn-life:seat-control-relaunch',
      data: { eventId: `event-${seat}`, sessionId: `session-${seat}`, outcome: 'success' },
    } })));
    store.close();
    for (const seat of seats) await writeSeatControlHandoff(join(root, 'seat-control'), `event-${seat}`, {
      seat, sessionId: `session-${seat}`, mode: 'migrate', createdAt: new Date(now - 10 * 60_000).toISOString(),
    });
    const real = liveDeps(root);
    const restarts: string[] = [];
    const card = loadCard('run-doctor');
    const deps: RunDoctorDeps = {
      redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => ['h1'], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [],
      retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {}, continueHand: async () => ({ ok: true, line: 'sent' }),
      handStall: {
        policy: () => readHandStallPolicy(),
        views: async () => seats.map((seat, i) => ({ seat, address: `h1:w1:p${i + 1}`, host: 'h1',
          pid: 4000 + i, sessionId: `session-${seat}`, etime: '4-19:00:00',
          status: { state: 'IDLE', since: now - 600_000 }, activity: 'idle', lastOutputAtMs: now - 600_000,
          screen: '⟳ 재기동 필요\n› ' })),
        recheck: async () => ({ ok: true, why: 'ok' }), approve: async () => ({ ok: true, line: 'ok' }),
        post: () => 1, record: () => {}, recordKpi: () => ({ ok: true, line: 'ok' }),
      },
      elan: { unobserved: async () => [], signatures: () => readScreenSignatures(),
        restart: async seat => { restarts.push(seat); return { ok: true, line: 'migrate accepted' }; },
        release: () => ({ ok: true, line: 'released' }), quarantine: () => true, build: () => 'build',
        ...(real.elan?.relaunchEvents ? { relaunchEvents: real.elan.relaunchEvents } : {}), account: () => {},
      },
    };
    const body = createBody({ stateRoot: root, card }, deps);
    const ports = { memory: fileAgentMemory(root, card.id, card.supervisor), post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const result = (await supervisorTick(card, body, ports, new Date(now))).report;
    if (restarts.length !== 0 || result.acted.some(a => a.startsWith('restart-hand:'))) {
      return simWorldFailure(`Fresh relaunched hands expected 0 restarts, observed ${restarts.length}. ${JSON.stringify({ restarts, acted: result.acted })}`);
    }
    if (!real.elan?.relaunchEvents) return simWorldFailure('Recorded relaunch provider expected present, observed absent.');
    return { ok: true };
  },
}];
