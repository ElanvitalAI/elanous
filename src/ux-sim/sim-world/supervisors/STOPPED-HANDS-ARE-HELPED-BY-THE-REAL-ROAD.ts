// The simulated boundary is the hand observation and terminal, not the steward's decision or stage reading.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import { loadCard } from '../../../loop-agent/card.js';
import { emptyAgentState, fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent } from '../../../loop-agent/runtime.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { agentHome } from '../../../loop-agent/memory.js';
import { buildWorkerCensus } from '../../../worker/census.js';
import { handReadings, loadStageCapacity, stageCapacityTick } from '../../../kit/stage-capacity/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const now = new Date('2026-12-31T10:00:00Z');
const policy = { brains: [{ match: 'gpt', family: 'codex', billing: 'subscription' as const, pacedBy: 'own-window' as const }], unknownBrain: { billing: 'metered' as const, pacedBy: 'active-pool' as const }, heartbeatStaleMin: 15, assignable: [{ body: 'hand' as const, familyPrefix: null }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'STOPPED-HANDS-ARE-HELPED-BY-THE-REAL-ROAD', title: 'The steward helps stopped hands and the stage reads the next observation',
  async run({ universeRoot, recorder }) {
    const exercise = async (name: string, refused = false, missing = false) => {
      const root = join(universeRoot, name); mkdirSync(root, { recursive: true });
      // Historical throughput observations let the stage derive its unchanged target.
      const putRows = (path: string, rows: object[]) => { const file = join(root, path); mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n'); };
      const at = now.toISOString(); const prs = Array.from({ length: 10 }, (_, i) => i + 1);
      putRows('land-graph/train.jsonl', [{ at, event: 'train.take', prs }, ...prs.map(pr => ({ at, event: 'train.landed', pr }))]);
      putRows('stage-ledger/review.jsonl', prs.map(pr => ({ at, subject: `${pr}@head`, meta: { state: 'result', reviewed: true, verdict: 'pass', disposition: 'clear' } })));
      putRows('gate-desk/events.jsonl', Array.from({ length: 54 }, (_, i) => [{ at, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'submitted' }, { at, kind: 'pregate-light', by: 'HAND-01', key: `k-${i}`, ev: 'done', rc: 0 }]).flat());
      const card = loadCard('dsp'); const memory = fileAgentMemory(root, card.id, card.supervisor);
      const seats = Array.from({ length: 12 }, (_, i) => `HAND-${String(i + 1).padStart(2, '0')}`);
      const stopped = new Set(seats.slice(0, 3)); const sent: string[] = []; const wakes: string[] = [];
      const deps: DspDeps = {
        readHands: () => missing ? null : seats.map(seat => ({ seat, state: 'working' as const })),
        readCells: () => ({ version: 'test', cells: [] }), readHints: () => ({}), hint: () => {}, unhint: () => false,
        modelFor: () => ({ line: '', tier: '' }),
        post: (_key, seat) => { sent.push(seat); return sent.length; },
        wake: seat => { wakes.push(seat); if (refused && seat === 'HAND-02') return 'wake failed: terminal refused'; stopped.delete(seat); return 'wake typed'; },
        readStuck: () => {
          const hands = [...stopped].map(seat => ({ seat, owner: 'OP', ageMs: 62 * 60_000, sources: ['hand' as const], why: 'blocked' }));
          return { line: `blocked ${hands.length}`, fuel: [], tally: { count: hands.length, oldest: hands[0] ?? null, owners: [['OP', hands.length]], unobserved: [], hands } };
        },
        readCensus: () => buildWorkerCensus({ hands: seats.map(seat => ({ seat, home: 'OP', state: 'working' as const, model: 'gpt-fixture', stalled: stopped.has(seat) })), discovery: null, registry: [], policy, census: null, now: now.getTime() }),
        writeWorkingHands: row => { const dir = agentHome(root, 'dsp'); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'working-hands.json'), JSON.stringify(row)); },
      };
      const body = createBody({ stateRoot: root, card }, deps);
      const observe = (at: Date) => withPolicies(card.policies, () => Promise.resolve(body.observe({ card, state: emptyAgentState(), now: at, recall: null, level: 'L1' })));
      const ports = { memory, post: () => null, beat: () => {}, speak: () => {}, llm: null };
      const observation = await observe(now);
      const read = (at: Date) => handReadings(root, at.getTime(), loadStageCapacity(undefined, undefined, root));
      const stage = (at: Date) => stageCapacityTick(root, at.getTime(), 12, { idleWithWork: 0, pregateWaiting: 0, pregateRoom: 4, landsPerHour: 10, trainQueue: 0, output: { pulls: () => [], closed: () => Array.from({ length: 10 }, () => ({ closed_at: at.toISOString(), merged_at: at.toISOString() })), git: () => null } }).stages.find(s => s.id === 'hands');
      const before = missing ? null : read(now);
      const stageBefore = missing ? null : stage(now);
      const tick = await tickAgent(card, body, ports, now);
      const later = new Date(now.getTime() + 60_000); await observe(later);
      const after = missing ? null : read(later);
      const stageAfter = missing ? null : stage(later);
      return { stopped: [...stopped], sent, wakes, before, after, stageBefore, stageAfter, tick, observation, cases: memory.cases(200) };
    };
    const ok = await exercise('success'); const refusal = await exercise('refusal', true); const missing = await exercise('missing', false, true);
    recorder.event('stopped-hands-real-road', { ok, refusal, missing });
    const failures = [
      ok.stageBefore?.value === 9 && ok.stageBefore.target === 12 && ok.stageBefore.below === true && ok.stageBefore.causes?.top.some(c => c.id === 'hands-stalled' && c.n === 3) && ok.stageAfter?.value === 12 && ok.stageAfter.targetPerHour === 12 && ok.before?.handsWorking === 9 && ok.before.handsLive === 12 && ok.after?.handsWorking === 12 && ok.after.handsLive === 12 && ok.stopped.length === 0 && ok.wakes.length === 3 && ok.tick.acted.filter(a => a.startsWith('recover-stopped-hand:')).length === 3,
      refusal.stageAfter?.causes?.top.some(c => c.id === 'hands-stalled' && c.n === 1) && refusal.after?.handsWorking === 11 && refusal.after.handsLive === 12 && refusal.stopped.join() === 'HAND-02' && refusal.wakes.length === 3 && refusal.tick.failed.some(a => a.includes('HAND-02')) && refusal.cases.some(c => c.kind === 'act-failed' && c.why.includes('terminal refused')),
      missing.sent.length === 0 && missing.wakes.length === 0 && JSON.stringify(missing.observation).includes('hand pool unreadable'),
    ];
    return failures.every(Boolean) ? { ok: true } : simWorldFailure(JSON.stringify({ failures, ok, refusal, missing }), 'stopped hand recovery or observation failed');
  },
}];
