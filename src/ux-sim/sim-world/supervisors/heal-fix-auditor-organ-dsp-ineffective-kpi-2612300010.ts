// Partial evidence: failed stopped-hand wake remains a failure, not proof of C1.
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import { tickAgent, type AgentPorts } from '../../../loop-agent/runtime.js';
import { createBody, type DspDeps } from '../../../loop-agent/bodies/hand-steward.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'HEAL-FIX-AUDITOR-ORGAN-DSP-INEFFECTIVE-KPI-2612300010',
  title: 'A failed stopped-hand wake remains visible as failure',
  async run(ctx) {
    const root = ctx.universeRoot;
    const card = loadCard('dsp');
    const memory = fileAgentMemory(root, card.id, card.supervisor);
    const hints: string[] = [];
    const deps: DspDeps = {
      readHands: () => [{ seat: 'HAND-23', state: 'working' }],
      readCells: () => ({ version: '0.4.33', cells: [{ id: 'READY-OTHER', title: 'Ready', status: 'yellow', priority: 'P0', paths: [] }] }),
      readHints: () => ({}), hint: id => { hints.push(id); }, unhint: () => false,
      modelFor: () => ({ line: '', tier: 'easy' }), post: () => 123,
      wake: () => 'wake failed (pane missing)',
      readStuck: () => ({ line: 'one stopped hand', fuel: [], tally: { count: 1, oldest: { seat: 'HAND-23', owner: 'OP', ageMs: 2400000, sources: ['hand'], why: 'no pane' }, owners: [['OP', 1]], unobserved: [], hands: [{ seat: 'HAND-23', owner: 'OP', ageMs: 2400000, sources: ['hand'], why: 'no pane' }] } }),
    };
    const ports: AgentPorts = { memory, post: () => 123, beat: () => {}, llm: null };
    const result = await tickAgent(card, createBody({ stateRoot: root, card }, deps), ports, new Date('2026-12-29T23:24:39.492Z'));
    const key = 'recover-stopped-hand:READY-OTHER@HAND-23';
    const cases = memory.cases(200);
    const evidence = { failed: result.failed.includes(key), acted: result.acted.includes(key), reason: cases.some(c => c.kind === 'act-failed' && c.why.includes('wake failed (pane missing)')), hints };
    ctx.recorder.event('stopped-hand-failed-wake', evidence);
    return evidence.failed === true && evidence.acted === false && evidence.reason === true && hints.length === 0
      ? { ok: true } : { ok: false, reason: 'failed wake was not preserved as failure', diff: JSON.stringify(evidence) };
  },
}];
