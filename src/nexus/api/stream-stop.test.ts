import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../../boot/daemon-runtime.js';
import * as core from '../../core-turn/run-core-turn.js';
import { handlePromptStreamPost } from './meta-api.js';

const root = mkdtempSync(join(tmpdir(), 'stream-stop-'));
const previous = process.env.ELANOUS_SESSION_ROOT;
process.env.ELANOUS_SESSION_ROOT = root;
afterEach(() => {
  process.env.ELANOUS_SESSION_ROOT = previous;
  rmSync(root, { recursive: true, force: true });
});

test('explicit stop aborts the stream turn and releases the same session', async () => {
  const history = new DaemonSessionHistory({ diskDir: root });
  const opts = { history, noAuth: true, toolCwd: process.cwd() } as never;
  const sessionId = 'stop-test-session';
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const signals: AbortSignal[] = [];
  let otherStarted!: () => void;
  const otherReady = new Promise<void>(resolve => { otherStarted = resolve; });
  let replacementStarted!: () => void;
  const replacementReady = new Promise<void>(resolve => { replacementStarted = resolve; });
  const spy = spyOn(core, 'runCoreTurn').mockImplementation(async ctx => {
    if (signals.length < 3 && ctx.signal) {
      signals.push(ctx.signal);
      if (signals.length === 1) started(); else if (signals.length === 2) otherStarted(); else replacementStarted();
      await new Promise<void>(resolve => ctx.signal?.addEventListener('abort', () => resolve(), { once: true }));
      return { stopReason: 'aborted', finalText: '' };
    }
    ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: 'next answer' }]);
    return { stopReason: 'end_turn', finalText: 'next answer' };
  });
  const request = (body: object) => new Request('http://test/v1/prompt/stream', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const first = await handlePromptStreamPost(request({ sessionId, userText: 'first', stopToken: 'first-token' }), opts);
    await ready;
    const other = await handlePromptStreamPost(request({ sessionId: 'other-session', userText: 'other' }), opts);
    await otherReady;
    const stopped = await handlePromptStreamPost(request({ sessionId, stop: true }), opts);
    expect(stopped.status).toBe(200);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    const replacement = await handlePromptStreamPost(request({ sessionId, userText: 'replacement', stopToken: 'second-token' }), opts);
    await replacementReady;
    expect((await handlePromptStreamPost(request({ sessionId, stop: true, stopToken: 'first-token' }), opts)).status).toBe(409);
    expect(signals[2]?.aborted).toBe(false);
    expect((await handlePromptStreamPost(request({ sessionId, stop: true, stopToken: 'second-token' }), opts)).status).toBe(200);
    await replacement.text();
    const next = await handlePromptStreamPost(request({ sessionId, userText: 'next' }), opts);
    expect(await next.text()).toContain('next answer');
    expect((await handlePromptStreamPost(request({ sessionId, stop: true }), opts)).status).toBe(409);
    await handlePromptStreamPost(request({ sessionId: 'other-session', stop: true }), opts);
    await Promise.all([first.text(), other.text()]);
  } finally {
    spy.mockRestore();
  }
});
