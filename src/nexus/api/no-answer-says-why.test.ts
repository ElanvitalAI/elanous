// NO-ANSWER-SAYS-WHY — the road of the share sheet and «Ask» (`/v1/prompt/stream`): a refused sign-in comes back from the turn engine as
// a result. The conversation held only the question then, and nobody was told that no answer would come.
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../../boot/daemon-runtime.js';
import * as coreTurn from '../../core-turn/run-core-turn.js';
import { createSession, loadSession } from '../../session/index.js';
import { handlePromptStreamPost } from './meta-api.js';
import { wireDaemonHistoryToStore } from './session-history-mirror.js';

let root: string;
const before = process.env.ELANOUS_SESSION_ROOT;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'no-answer-')); process.env.ELANOUS_SESSION_ROOT = join(root, 'sessions'); });
afterEach(() => { mock.restore(); if (before === undefined) delete process.env.ELANOUS_SESSION_ROOT; else process.env.ELANOUS_SESSION_ROOT = before; rmSync(root, { recursive: true, force: true }); });

async function ask(result: object): Promise<{ wire: string; said: unknown[]; atError: number }> {
  spyOn(coreTurn, 'runCoreTurn').mockImplementation(async () => result as never);
  const sessionId = createSession().id, history = new DaemonSessionHistory();
  const unwire = wireDaemonHistoryToStore(history); // as the service does: what is said goes into the stored conversation
  const res = await handlePromptStreamPost(new Request('http://test/v1/prompt/stream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId, userText: 'hello' }) }),
    { noAuth: true, history, toolCwd: root, toolSurface: { kind: 'chat' as const, specs: [], dispatch: async () => ({ ok: true }) } });
  const reader = res.body!.getReader(), decoder = new TextDecoder();
  let wire = '', atError = -1;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    wire += decoder.decode(part.value, { stream: true });
    if (atError < 0 && wire.includes('event: error')) atError = loadSession(sessionId)!.messages.length;
  }
  if (typeof unwire === 'function') unwire();
  return { wire, atError, said: loadSession(sessionId)!.messages.map((m) => [m.role, m.answerFailure ?? null]) };
}

test('a refused sign-in is a failed answer: told with its kind, kept with the question, without the words of the provider', async () => {
  const { wire, said, atError } = await ask({ stopReason: 'auth_rejected', finalText: '', errorMessage: 'Somebody is not signed in: person@example.com' });
  expect(wire).toContain('"failure":"sign-in"');
  expect(wire).not.toContain('event: turn-end'); expect(wire).not.toContain('person@example.com');
  expect(said).toEqual([['user', null], ['assistant', 'sign-in']]);
  expect(atError).toBe(2);
});

test('a turn that ends in an error without a word says that there is no answer', async () => {
  const { wire, said } = await ask({ stopReason: 'error', finalText: '' });
  expect(wire).toContain('"error":"turn_failed"');
  expect(said).toEqual([['user', null], ['assistant', 'unknown']]);
});
