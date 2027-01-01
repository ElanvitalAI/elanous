import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emptyReviewLoopState, reviewLoopStatePath, writeReviewLoopState } from '../../../kit/review-loop/index.js';
import { loadCard } from '../../../loop-agent/card.js';
import { agentHome, fileAgentMemory } from '../../../loop-agent/memory.js';
import type { AgentPorts } from '../../../loop-agent/runtime.js';
import { supervisorTick } from '../../../loop-agent/v3/supervisor.js';
import { createReviewLoopBody, type ReviewLoopDeps } from '../../../loop-agent/v3/review-loop-kind.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

/** The real review loop ticks over a real state file; only the reviewer's process and GitHub are absent. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-LOOP-BROKEN-STATE-KEPT',
  title: 'A review state file that cannot be read is never taken for an empty one',
  async run(ctx) {
    const card = loadCard('review-loop');
    const home = agentHome(ctx.universeRoot, 'review-loop'); const path = reviewLoopStatePath(home);
    const deps: ReviewLoopDeps = {
      landRows: () => [], freeSlots: () => 1, result: () => null, alive: () => true, logTail: () => '',
      decide: pr => ({ pr, primary: 'terra', reviewer: 'terra', order: ['terra'], fallback: [], blocked: {}, claudeAccount: null, env: {}, slot: 0, total: 1, fingerprint: '', line: '' }),
      start: pr => ({ ok: true, token: String(pr), pid: pr }), release() {}, heartbeat() {}, stop: () => true, writeTriage: () => false, post: () => null,
    };
    const ports: AgentPorts = { memory: fileAgentMemory(ctx.universeRoot, 'review-loop', card.supervisor), post: () => null, beat: () => {} };
    let minute = 0;
    const tick = async (name: string) => {
      const { report } = await supervisorTick(card, createReviewLoopBody({ stateRoot: ctx.universeRoot, card }, deps), ports, new Date(Date.UTC(2026, 11, 28, 0, minute += 10)));
      ctx.recorder.event('review.tick', { name, error: report.error ?? null });
      return report.error ?? '';
    };
    const verdict = { ...emptyReviewLoopState(), waived: ['123@abcdef123456'] };
    writeReviewLoopState(home, verdict);
    if (await tick('whole file')) return simWorldFailure('A readable state must not stop the tick');
    if (!readFileSync(path, 'utf8').includes('123@abcdef123456')) return simWorldFailure('A normal tick lost the state');

    // Half a file: what a full disk or a crash leaves behind.
    const half = readFileSync(path, 'utf8').slice(0, -20);
    writeFileSync(path, half);
    const why = await tick('half a file');
    const kept = readdirSync(dirname(path)).filter(f => f.startsWith('review-loop.json.broken-'));
    if (!why.includes('review-loop state is broken') || !why.includes(kept[0] ?? '-')) return simWorldFailure(`The tick must stop and name the kept file, said: ${why || 'nothing'}`);
    if (kept.length !== 1 || readFileSync(join(home, kept[0]!), 'utf8') !== half) return simWorldFailure('The broken file must be kept as it was');
    if (await tick('after it')) return simWorldFailure('The next tick must go on with a new file');

    // There, but not readable (here a folder in its place): nothing is moved, nothing is written over it.
    rmSync(path, { force: true }); mkdirSync(path);
    const closed = await tick('not readable');
    if (!closed.includes('review-loop state not read') || !existsSync(path)) return simWorldFailure(`An unreadable file must stop the tick, said: ${closed || 'nothing'}`);
    return { ok: true };
  },
}];
