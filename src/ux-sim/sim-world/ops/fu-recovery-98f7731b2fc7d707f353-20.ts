import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { createReviewLoopBody } from '../../../loop-agent/v3/review-loop-kind.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-98F7731B2FC7D707F353-20',
  title: 'Review pressure uses local slots when the remote fleet is unavailable',
  async run(ctx) {
    const now = new Date('2026-12-18T02:00:00Z');
    const rows = [1, 2, 3].map(pr => ({ pr, head: String(pr).repeat(40),
      at: new Date(now.getTime() - 115 * 60_000).toISOString(), event: 'decision', cls: 'review-required' }));
    async function scenario() {
      const stateRoot = join(ctx.universeRoot, 'recovery');
      let hosts: string[] = [];
      const card = loadCard('review-loop');
      const starts: { pr: number; host: string | null }[] = [];
      const body = createReviewLoopBody({ stateRoot, card }, {
        fleetRoom: () => ({ review: hosts, judge: [] }), landRows: () => rows,
        decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {},
          claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: 'terra' }),
        freeSlots: () => 2, result: () => null, alive: () => true, logTail: () => '',
        start(pr, _head, _reviewer, _log, opts) { starts.push({ pr, host: opts?.fleetHost ?? null }); return { ok: true, token: `slot-${pr}`, pid: 10000 + pr }; },
        release() {}, heartbeat() {}, stop: () => true, writeTriage: () => true, post: () => null,
      });
      const ports: AgentPorts = { memory: fileAgentMemory(stateRoot, card.id, card.supervisor), post: () => null, beat() {}, speak() {}, llm: null };
      const firstReport = (await supervisorTick(card, body, ports, now)).report;
      const first = { starts: [...starts], failures: failures(stateRoot).filter(f => f.line === 'REVIEW fleet unavailable for review').length, acted: firstReport.acted };
      hosts = ['body-a'];
      const secondReport = (await supervisorTick(card, body, ports, new Date(now.getTime() + 60_000))).report;
      const second = { starts: [...starts], failures: failures(stateRoot).filter(f => f.line === 'REVIEW fleet unavailable for review').length, acted: secondReport.acted };
      return { first, second };
    }
    const { first, second } = await scenario();
    ctx.recorder.event('review-fleet-recovery', { first, second });
    if (JSON.stringify(first.starts) !== JSON.stringify([{ pr: 1, host: null }, { pr: 2, host: null }]) || first.failures !== 1 ||
        JSON.stringify(second.starts) !== JSON.stringify([{ pr: 1, host: null }, { pr: 2, host: null }, { pr: 3, host: 'body-a' }]) || second.failures !== 1)
      return simWorldFailure(JSON.stringify({ first, second }), 'Review fleet recovery mismatch');
    return { ok: true };
  },
}];
