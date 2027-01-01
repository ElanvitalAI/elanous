// HANBIT-PROJECT-ACP-RESEARCH (예행 4 · 12-08) — the real daemon turn (createDaemonRunTurn → ACP bridge) gives the core turn
// researchEntry 'on-request' for a project-bound conversation and nothing for a plain one. Only the core turn (the LLM side)
// is stubbed. Red before: the daemon never set it, so «이번 과제 몇 개야?» entered the structured web route.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AcpTurnContext } from '../acp/server.js';
import * as coreTurn from '../core-turn/run-core-turn.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { createProject } from '../project/project-store.js';
import { createSession } from '../session/index.js';
import { DaemonSessionHistory, createDaemonRunTurn } from './daemon-runtime.js';
import { debug } from '../debug/log.js';
import { RESEARCH_ROUTE_CATEGORY, RESEARCH_ROUTE_DEFAULT_OFF_EVENT } from '../core-turn/research-route.js';

afterEach(() => { spyOn(coreTurn, 'runCoreTurn').mockRestore(); });
const noop = async () => {};
const turn = (sessionId: string, cwd: string, userText: string, promptMeta: Record<string, unknown> = {}): AcpTurnContext => ({
  sessionId, cwd, codexArgs: [], userText, promptBlocks: [{ type: 'text', text: userText }], promptMeta,
  isAborted: () => false, push: noop, pushWithMeta: noop, pushToolCall: noop, pushToolResult: noop, pushSessionUpdate: noop, pushUsage: noop,
  requestApproval: async () => 'allow-once',
} as AcpTurnContext);

test('daemon turn: project-bound → researchEntry on-request (by session · by requested project) · plain → structured route', async () => {
  const root = mkdtempSync(join(tmpdir(), 'daemon-research-entry-'));
  const oldSession = process.env.ELANOUS_SESSION_ROOT;
  try {
    setElanousConfigDir(join(root, 'config'));
    process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
    const folder = join(root, 'fictional-rnd');
    mkdirSync(folder, { recursive: true });
    const project = createProject({ name: '가상 R&D', primaryFolder: folder });
    const seen: Array<string | undefined> = [];
    spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (ctx) => { seen.push(ctx.researchEntry); return { stopReason: 'end_turn', finalText: 'ok' }; });
    const run = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'readonly', toolCwd: folder, systemPrompt: 'Base' });
    await run(turn(createSession({ projectId: project.id }).id, folder, '이번 과제 몇 개야?'));
    await run(turn(createSession({}).id, folder, '이번 과제 몇 개야?', { elanous: { projectId: project.id } }));
    await run(turn(createSession({}).id, folder, '오늘 환율 알려줘'));
    expect(seen).toEqual(['on-request', 'on-request', undefined]);
  } finally {
    resetElanousConfigDir();
    if (oldSession === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = oldSession;
    rmSync(root, { recursive: true, force: true });
  }
});

// Terra #44202 r2 — the REAL core turn (only the LLM is the fake test provider): the project-bound turn takes the
// «research off by default» branch; the plain turn does not (it goes to the structured route).
test('real core turn behind the daemon: project-bound → research-off-by-default branch · plain → not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'daemon-research-core-'));
  const saved = { session: process.env.ELANOUS_SESSION_ROOT, fake: process.env.ELANOUS_TEST_FAKE_LLM, reply: process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE };
  const logSpy = spyOn(debug, 'log');
  try {
    setElanousConfigDir(join(root, 'config'));
    process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions');
    process.env.ELANOUS_TEST_FAKE_LLM = '1';
    process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = '로봇사업부 과제는 4개입니다.';
    const folder = join(root, 'fictional-rnd');
    mkdirSync(folder, { recursive: true });
    const project = createProject({ name: '가상 R&D', primaryFolder: folder });
    const run = createDaemonRunTurn(new DaemonSessionHistory(), { tools: 'readonly', toolCwd: folder, systemPrompt: 'Base' });
    const offFor = (sessionId: string) => logSpy.mock.calls.some(([category, event, data]) =>
      category === RESEARCH_ROUTE_CATEGORY && event === RESEARCH_ROUTE_DEFAULT_OFF_EVENT && (data as { sessionId?: string } | undefined)?.sessionId === sessionId);
    const bound = createSession({ projectId: project.id }).id;
    const plain = createSession({}).id;
    await run(turn(bound, folder, '이번 과제 몇 개야?'));
    await run(turn(plain, folder, '이번 과제 몇 개야?'));
    expect([offFor(bound), offFor(plain)]).toEqual([true, false]);
  } finally {
    resetElanousConfigDir();
    for (const [key, value] of [['ELANOUS_SESSION_ROOT', saved.session], ['ELANOUS_TEST_FAKE_LLM', saved.fake], ['ELANOUS_TEST_FAKE_LLM_RESPONSE', saved.reply]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  }
});
