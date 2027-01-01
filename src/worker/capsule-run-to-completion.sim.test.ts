// CAPSULE-RUN-TO-COMPLETION sim (대표 12-03 22:5x «특히 끝까지 진행하는 게 중요 · 서브에이전트도 같을까요 · 진행하는 툴이나 미션 수행에
// 제약이 없어야») — one medium cell per capsule body, end to end, with fake brains (no network · no real CLI · no git):
//   ① eln subagent: a cell that needs 40 tool calls finishes on the policy default (was cut at 20 · ceiling 50).
//   ② ACP brain: a prompt that ended on the agent's own turn cap reads as a cut-off (max_turns), never as a finished answer.
//   ③ `eln mission` headless claude: a run that hits its turn cap resumes the same session and finishes; a run that never
//      finishes ends as «incomplete · turn cap … spent» after the policy's continues — never a silent partial success.
// Expectations are literals (independent of the product constants).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentRegistry } from '../agent/registry.js';
import type { LLMProvider, LLMStreamEvent } from '../llm.js';
import { resolveAgentToolMaxTurns } from '../skills/tools/agent.js';
import { acpFinishReason } from '../llm/acp-llm/provider.js';
import { coreStopReasonFromProvider } from '../core-turn/provider-stop-reason.js';
import { claudeBackend, HEADLESS_CONTINUE_PROMPT, runAgentMission } from '../agent-mission/driver.js';
import type { ClaudeHeadlessResult } from '../agent-mission/claude-headless.js';
import { loadWorkerCapabilityPolicy, parseWorkerCapabilityPolicy } from './capability-policy.js';

describe('worker-capability.yaml — the limits are policy values', () => {
  test('shipped values', () => {
    expect(loadWorkerCapabilityPolicy()).toEqual({
      subagent: { defaultMaxTurns: Infinity, maxTurnsCeiling: Infinity, continueInsideCap: 8, budgetMinutesCeiling: 180 }, // 출처: 내부 문서 `WORKER-UNIFY` §19-3 rule 3 — the shipped graphs/policies/worker-capability.yaml
      mission: { headlessMaxTurns: Infinity, headlessContinueCap: 4, defaultMaxRounds: Infinity, stuckRounds: 49 },
      noProgress: { calls: 40, minutes: 20, waitingMinutes: 130, slowCallSec: 3, refusals: 5, lookEvery: 3 }, // 출처: #50862 follow-up — worker-capability.yaml no_progress as shipped
    });
  });
  test('a broken file throws instead of falling back to a hidden constant', () => {
    expect(() => parseWorkerCapabilityPolicy('subagent: {}\nmission: {}\n')).toThrow('subagent.default_max_turns');
    expect(() => parseWorkerCapabilityPolicy([
      'subagent: { default_max_turns: 500, max_turns_ceiling: 400, continue_inside_cap: 1, budget_minutes_ceiling: 1 }',
      'mission: { headless_max_turns: 1, headless_continue_cap: 0, default_max_rounds: 1 }',
    ].join('\n'))).toThrow('exceeds max_turns_ceiling');
  });
});

describe('① eln subagent — a 40-tool-call cell finishes on the default budget', () => {
  test('40 Edit rounds then the result → done with the result, 40 tool calls', async () => {
    const rounds: LLMStreamEvent[][] = Array.from({ length: 40 }, (_, i) => [
      { type: 'tool_call', id: `c${i + 1}`, name: 'Edit', args: { file: `src/f${i + 1}.ts`, step: i + 1 } } as LLMStreamEvent,
    ]);
    rounds.push([{ type: 'text', delta: 'PR draft ready · 40 files edited · tests 12 pass' }]);
    let call = 0;
    const provider: LLMProvider = {
      name: 'fake', defaultModel: 'fake-model', available: () => true,
      async *streamChat() { for (const ev of rounds[call++] ?? [{ type: 'text', delta: 'PR draft ready · 40 files edited · tests 12 pass' } as LLMStreamEvent]) yield ev; },
      async *chat() { /* unused */ },
    };
    const edited: string[] = [];
    const { task, events } = new AgentRegistry().spawn({
      definition: { name: 'implementer', systemPrompt: 'Implement the cell.', tools: ['Edit'] },
      prompt: 'medium cell: edit 40 files',
      tools: [{ name: 'Edit', description: 'edit a file', parameters: { type: 'object' } }],
      dispatchTool: async (_name, args) => { edited.push(String(args.file)); return 'ok'; },
      provider,
      maxTurns: resolveAgentToolMaxTurns(undefined),
    });
    for await (const _ of events) { /* drain */ }
    expect(resolveAgentToolMaxTurns(undefined)).toBe(Infinity);
    expect([task.state, task.toolCallCount, edited.length, task.result]).toEqual(['done', 40, 40, 'PR draft ready · 40 files edited · tests 12 pass']);
  });
});

describe('② ACP brain — the agent\'s own turn cap is a cut-off, not an answer', () => {
  test('max_turn_requests → length → max_turns; end_turn stays a finished answer', () => {
    expect(['max_turn_requests', 'max_tokens', 'end_turn', 'refusal', 'cancelled', null].map(acpFinishReason))
      .toEqual(['length', 'length', 'stop', 'stop', 'stop', 'stop']);
    expect(coreStopReasonFromProvider(false, acpFinishReason('max_turn_requests'))).toBe('max_turns');
    expect(coreStopReasonFromProvider(false, acpFinishReason('end_turn'))).toBe('end_turn');
  });
});

const headless = (over: Partial<ClaudeHeadlessResult>): ClaudeHeadlessResult => ({
  ok: true, reason: 'success', exitCode: 0, result: 'done', subtype: 'success', sessionId: 'sess-40',
  isError: false, numTurns: 10, durationMs: 100, durationApiMs: 80, totalCostUsd: 0, usage: {}, toolEvents: 10, malformedLines: 0,
  ...over,
});
const capHit = (turns: number): ClaudeHeadlessResult => headless({
  ok: false, reason: 'result-error', exitCode: 0, result: null, subtype: 'error_max_turns', isError: true, numTurns: turns, toolEvents: turns,
});

async function runHeadlessMission(replies: ClaudeHeadlessResult[]) {
  const dir = mkdtempSync(join(tmpdir(), 'run-to-completion-'));
  mkdirSync(join(dir, 'docs'));
  writeFileSync(join(dir, 'docs', 'PLAN-cell.md'), 'evidence');
  const runs: { prompt: string; resumeSessionId?: string; maxTurns?: number }[] = [];
  try {
    const result = await runAgentMission({
      mission: 'medium cell — 40 tool calls', repo: dir, branch: 'cell', agent: claudeBackend, headless: true,
      evidence: { kind: 'doc', dirRel: 'docs', glob: /^PLAN-cell\.md$/ }, entry: 'external-verbatim', memory: false, commit: false,
      screensDir: join(dir, 'screens'),
    }, {
      createWorktree: (() => ({ path: dir, branch: 'cell', base: 'HEAD' })) as never,
      recordWorktreeProvenance: () => {},
      checkClaudeSubscription: () => ({ ok: true, reason: 'subscription', authMethod: 'claude.ai', apiProvider: 'firstParty' }),
      startPty: (() => { throw new Error('PTY must not start'); }) as never,
      runClaudeHeadless: async (args) => {
        runs.push({ prompt: args.prompt, ...(args.resumeSessionId ? { resumeSessionId: args.resumeSessionId } : {}), ...(args.maxTurns ? { maxTurns: args.maxTurns } : {}) });
        return replies[Math.min(runs.length - 1, replies.length - 1)]!;
      },
      checkEvidence: () => ({ ok: true, path: join(dir, 'docs', 'PLAN-cell.md') }),
    });
    return { result, runs };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('③ eln mission (headless claude) — the turn cap resumes the same session', () => {
  test('cap hit once → resumed with the continue prompt → evidence passes → ok', async () => {
    const { result, runs } = await runHeadlessMission([capHit(200), headless({ numTurns: 40 })]);
    expect(runs).toEqual([
      { prompt: 'medium cell — 40 tool calls' },
      { prompt: HEADLESS_CONTINUE_PROMPT, resumeSessionId: 'sess-40' },
    ]);
    expect(result).toMatchObject({ ok: true, rounds: 240 });
  });

  test('never finishes → 1 + 4 runs → incomplete with the reason, never a partial success', async () => {
    const { result, runs } = await runHeadlessMission([capHit(200)]);
    expect(runs.length).toBe(5);
    expect(result.ok).toBe(false);
    expect(result.detail).toContain('incomplete · turn cap of the CLI spent after 4 same-session continues');
  });
});
