import { loadHandSpawnPolicy, seatFiles } from '../../../kit/hand-spawn/index.js';
import { readHandStallPolicy, type HandView } from '../../../kit/hand-stall/index.js';
import { createBody, type RunDoctorDeps } from '../../../loop-agent/bodies/run-doctor.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CODEX-HAND-TURN-STOP',
  title: 'Codex hand continuation, reassignment and hand instructions',
  async run(ctx) {
    const now = Date.parse('2026-12-02T16:47:00Z');
    const card = loadCard('run-doctor');
    const memory = fileAgentMemory(ctx.universeRoot, card.id, card.supervisor);
    const ports: AgentPorts = { memory, post: () => 1, beat: () => {}, speak: () => {}, llm: null };
    const views: HandView[] = [{ seat: 'HAND-T1', address: 'sim:w/t/codex', activity: 'idle', status: { state: 'IDLE', since: now - 600_000 }, ledger: { heldCells: ['CELL-A'] } }];
    const sends: Array<{ address: string; text: string }> = [];
    const cards: Array<{ to: string; body: string }> = [];
    const deps: RunDoctorDeps = {
      redGates: () => [], greens: () => new Map(), failedRuns: () => [], hosts: () => [], inflight: () => false,
      diagnoses: () => [], writeDiagnosis: () => {}, recordRunVisit: () => {}, retries: () => [], retry: () => ({ ok: false, line: 'none' }), recordRetry: () => {},
      continueHand: async (address, text) => { sends.push({ address, text }); return { ok: false, line: 'simulated delivery failure' }; },
      handStall: {
        policy: readHandStallPolicy, views: async () => views,
        recheck: async () => ({ ok: false, why: 'unexpected approval' }),
        approve: async () => ({ ok: false, line: 'unexpected approval' }),
        post: (_key, to, body) => { cards.push({ to, body }); return cards.length; },
        record: row => { ctx.recorder.event('hand-stall-receipt', { ...row }); },
      },
    };
    const spawnPolicy = loadHandSpawnPolicy();
    const brief = seatFiles('HAND-T1', 'codex', spawnPolicy)[0]?.text ?? '';
    const prompt = spawnPolicy.prompt;
    const instructionChecks = [
      ['prompt completion', ['PR', 'pregate', '영수'].every(word => prompt.includes(word))],
      ['brief completion', ['PR', 'pregate', '영수'].every(word => brief.includes(word))],
      ['prompt retry instruction', prompt.includes('work next 가 무응답이면') && prompt.includes('재시도')],
      ['brief retry instruction', brief.includes('work next') && brief.includes('무응답') && brief.includes('재시도')],
      ['prompt tab model instruction', prompt.includes('탭 모델을 유지')],
      ['brief tab model instruction', brief.includes('탭 모델을 유지')],
    ] as const;
    ctx.recorder.event('spawn-instructions', { prompt, brief, checks: instructionChecks });
    const body = createBody({ stateRoot: ctx.universeRoot, card }, deps);
    for (const minutes of [0, 10, 20]) await tickAgent(card, body, ports, new Date(now + minutes * 60_000));
    ctx.recorder.event('codex-continuations', { sends, cards });
    if (instructionChecks.some(([, ok]) => !ok)) {
      return { ok: false, reason: 'spawn instructions incomplete', diff: `expected all spawn instruction checks true; observed ${JSON.stringify(instructionChecks)}` };
    }
    if (sends.length !== 3 || sends.some(s => s.address !== 'sim:w/t/codex' || !s.text.includes('CELL-A'))) {
      return { ok: false, reason: 'codex idle continuation missing', diff: `expected 3 continuation attempts for CELL-A; observed ${JSON.stringify(sends)}` };
    }
    if (!cards.some(c => c.to === 'DSP' && c.body.includes('HAND-T1'))) {
      return { ok: false, reason: 'three failed continuations do not trigger DSP reassignment', diff: `expected DSP reassignment after 3 failed sends; observed ${JSON.stringify(cards)}` };
    }
    return { ok: true };
  },
}];
