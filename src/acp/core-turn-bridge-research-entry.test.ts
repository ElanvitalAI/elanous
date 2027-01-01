// HANBIT-PROJECT-ACP-RESEARCH (예행 4 · 12-08) — the desktop chat's ACP path carries the research entry the host resolves:
// a project-bound prompt answers from the project first ('on-request'), the HTTP prompt path's rule. Red before: the bridge
// built the core context without it, so «이번 과제 몇 개야?» entered the structured web route («미확인» · 신문 출처).
import { afterEach, expect, mock, spyOn, test } from 'bun:test';
import * as core from '../core-turn/run-core-turn.js';
import type { CoreTurnContext } from '../core-turn/types.js';
import type { AcpTurnContext } from './server.js';
import { bridgeCoreTurnToAcp } from './core-turn-bridge.js';

afterEach(() => mock.restore());

async function entryFor(resolve?: (c: { sessionId: string; promptMeta?: Readonly<Record<string, unknown>> }) => 'on-request' | undefined) {
  let seen = 'unset' as CoreTurnContext['researchEntry'] | 'unset'; // written in the callback below, so the type must stay wide
  const metas: unknown[] = [];
  spyOn(core, 'runCoreTurn').mockImplementation(async (ctx) => { seen = ctx.researchEntry; return { stopReason: 'end_turn', finalText: '' }; });
  const runTurn = bridgeCoreTurnToAcp({
    getMessages: () => [{ role: 'user', content: '이번 과제 몇 개야?' }],
    getTools: () => [], dispatchTool: async () => ({}), onTurnComplete: () => {},
    ...(resolve ? { resolveResearchEntry: (c: { sessionId: string; promptMeta?: Readonly<Record<string, unknown>> }) => { metas.push(c.promptMeta); return resolve(c); } } : {}),
  });
  await runTurn({
    sessionId: 'hanbit-project', cwd: '/tmp', userText: '이번 과제 몇 개야?',
    promptBlocks: [{ type: 'text', text: '이번 과제 몇 개야?' }], promptMeta: { elanous: { projectId: 'fictional-project' } },
    isAborted: () => false, push: async () => {}, pushWithMeta: async () => {}, pushSessionUpdate: async () => {},
    pushToolCall: async () => {}, pushToolResult: async () => {}, pushUsage: async () => {}, requestApproval: async () => 'deny-once' as const,
  } as unknown as AcpTurnContext);
  return { seen, metas };
}

test('a project-bound ACP prompt reaches the core turn with researchEntry on-request (the prompt meta is handed to the host)', async () => {
  const { seen, metas } = await entryFor((c) => (c.promptMeta as { elanous?: { projectId?: string } } | undefined)?.elanous?.projectId ? 'on-request' : undefined);
  expect(seen).toBe('on-request');
  expect(metas).toEqual([{ elanous: { projectId: 'fictional-project' } }]);
});

test('no resolver, or a resolver that answers nothing: the structured route as before', async () => {
  expect((await entryFor()).seen).toBeUndefined();
  expect((await entryFor(() => undefined)).seen).toBeUndefined();
});
