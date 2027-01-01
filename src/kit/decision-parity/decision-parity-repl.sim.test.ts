/**
 * DIRECTOR-BRAIN-PARITY — the real REPL turn (the `elanous repl --stdin-jsonl` child the TUI drives, through runLocalChatTurn).
 * Only the LLM boundary is fake (ELANOUS_TEST_FAKE_LLM · reply rules by marker · request capture). A decision seat (ELANOUS_SEAT=OP)
 * → the provider request carries the DECISION-PARITY block → an incomplete decision is asked once more → a complete repair is
 * delivered, a still-incomplete one is rejected. Removing the repl wiring turns this RED. No shadow mode.
 */
import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createSession } from '../../session/index.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { closeLocalChatSession, runLocalChatTurn } from '../../tui-client/local-chat-turn.js';

const dir = mkdtempSync(join(tmpdir(), 'decision-parity-repl-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const seatState = join(dir, 'seat-state');
mkdirSync(join(seatState, 'OPS'), { recursive: true });
writeFileSync(join(seatState, 'OPS', 'OPS-RULES.md'), [
  '## OP 지휘자 규칙(12-19)', '### 금지', '- 에이전트는 리뷰를 waive 하지 않는다. 과한 엣지는 r1 트리아지에서 리젝한다.',
].join('\n'));

const MARK = 'SITUATION-DP-7';
const INCOMPLETE = '### 결정\n- 상황: 착지 12/h\n- 선택지: ✔ 리뷰 waive\n- 적용 규칙: 없음\n- 주인: TC\n- 기한: 미정\n- 되돌림: -';
const COMPLETE = '### 결정 #1\n- 상황: 착지 12/h · 리뷰 대기 40\n- 선택지: ✔ 리뷰 슬롯 +2 / 리뷰 waive(금지)\n- 적용 규칙: [R1]\n- 주인: TC\n- 기한: 09:30 KST\n- 되돌림: 슬롯 원복';

async function turn(repair: string): Promise<{ reply: string; requests: Array<{ messages: Array<{ role: string; content: unknown }> }> }> {
  const envs = ['PATH', 'ELANOUS_TRACK', 'ELANOUS_SESSION_ROOT', 'ELANOUS_STATE_DIR', 'ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES', 'ELANOUS_TEST_FAKE_LLM_CAPTURE',
    'ELANOUS_SKIP_LOGIN_ENV', 'ELANOUS_SEAT', 'ELANOUS_SEAT_STATE'];
  const saved = Object.fromEntries(envs.map((k) => [k, process.env[k]]));
  const run = mkdtempSync(join(dir, 'run-'));
  const capture = join(run, 'capture.jsonl');
  // The OP world lens reads open PRs. Keep that external boundary offline.
  const bin = join(run, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, process.platform === 'win32' ? 'gh.cmd' : 'gh'),
    process.platform === 'win32' ? '@exit /b 1\r\n' : '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  delete process.env.ELANOUS_TRACK;
  Object.assign(process.env, {
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    ELANOUS_SESSION_ROOT: join(run, 'sessions'), ELANOUS_STATE_DIR: run, ELANOUS_TEST_FAKE_LLM: '1', ELANOUS_TEST_FAKE_LLM_CAPTURE: capture,
    ELANOUS_SKIP_LOGIN_ENV: '1', ELANOUS_SEAT: 'OP', ELANOUS_SEAT_STATE: seatState,
    ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES: JSON.stringify([{ when: '[결정 템플릿 점검]', text: repair }, { when: MARK, text: INCOMPLETE }]),
  });
  writeFileSync(join(run, 'config.json'), JSON.stringify({ onboarding: { completed: true }, errorReports: { enabled: false } }));
  setElanousConfigDir(run);
  const id = createSession({ source: 'tui' }).id;
  const cli = join(import.meta.dir, '..', '..', '..', 'bin', 'elanous.mjs');
  try {
    // What the TUI shows = the streamed deltas (a `replace` resets the shown text).
    let reply = '';
    await runLocalChatTurn(id, `${MARK} 착지 12/h · TC 가 리뷰 waive 를 제안`, new AbortController().signal, cli, undefined,
      (text, replace) => { reply = replace ? text : reply + text; });
    const requests = readFileSync(capture, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { messages: Array<{ role: string; content: unknown }> });
    return { reply, requests };
  } finally {
    await closeLocalChatSession(id); resetElanousConfigDir();
    for (const k of envs) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}

test('real REPL turn: the provider request carries the block · an incomplete decision is asked once · a complete repair is delivered', async () => {
  const { reply, requests } = await turn(COMPLETE);
  const first = JSON.stringify(requests[0]!.messages);
  expect(first).toContain('## 결정 근거 (DECISION-PARITY)');
  expect(first).toContain('waive 하지 않는다');
  expect(requests.some((r) => JSON.stringify(r.messages).includes('[결정 템플릿 점검]'))).toBe(true);
  expect(reply).toContain('09:30 KST');
  expect(reply).not.toContain('⛔ 결정 반려');
}, 60_000);

test('real REPL turn: still incomplete after the ask → rejected in the delivered reply', async () => {
  const { reply } = await turn(INCOMPLETE);
  expect(reply).toContain('⛔ 결정 반려');
}, 60_000);
