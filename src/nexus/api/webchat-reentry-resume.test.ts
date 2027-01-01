import { afterAll, afterEach, beforeAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonSessionHistory } from '../../boot/daemon-runtime.js';
import * as coreTurnModule from '../../core-turn/run-core-turn.js';
import { deleteSession } from '../../session/index.js';
import { __setChatEventBusForTest, createChatEventBus, type ChatBusEvent } from './chat-event-bus.js';
import { handleChatEventsGet, handlePromptStreamPost, registerRelayHostChannelRequest } from './meta-api.js';
import { handleSessionsStoreDelete } from './sessions-store.js';
import { claimSessionForMember } from './webchat-session-owner.js';

const OWNER_BEARER = 'daemon-owner-bearer-reentry-test';

let root = '';
let previousRoot: string | undefined;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'webchat-reentry-resume-'));
  previousRoot = process.env.ELANOUS_SESSION_ROOT;
  process.env.ELANOUS_SESSION_ROOT = root;
});

afterAll(() => {
  if (previousRoot === undefined) delete process.env.ELANOUS_SESSION_ROOT;
  else process.env.ELANOUS_SESSION_ROOT = previousRoot;
  rmSync(root, { recursive: true, force: true });
});

afterEach(() => {
  mock.restore();
});

function parseSseFrames(raw: string): Array<{ event: string; data: unknown }> {
  const frames: Array<{ event: string; data: unknown }> = [];
  for (const block of raw.split('\n\n')) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = '';
    let dataLine = '';
    for (const line of trimmed.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice('event: '.length).trim();
      else if (line.startsWith('data: ')) dataLine = line.slice('data: '.length).trim();
    }
    if (event) {
      frames.push({ event, data: dataLine ? JSON.parse(dataLine) : null });
    }
  }
  return frames;
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (collected: string) => boolean,
): Promise<string> {
  const dec = new TextDecoder();
  let collected = '';
  const deadline = Date.now() + 3_000; // 출처: #39431 webchat SSE read test timeout
  while (Date.now() < deadline) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<{ done: true; value: undefined }>((resolve) =>
        setTimeout(() => resolve({ done: true, value: undefined }), 250)), // 출처: #39431 SSE read slice
    ]);
    if (chunk.value) {
      collected += dec.decode(chunk.value, { stream: true });
      if (predicate(collected)) return collected;
    }
    if (chunk.done) break;
  }
  return collected;
}

describe('WEBCHAT-REENTRY-RESUME', () => {
  test('chat event bus replays active in-flight turn events to late subscribers and clears on closeSession', () => {
    const bus = createChatEventBus();
    const seen: ChatBusEvent[] = [];

    expect(bus.isTurnActive?.('sess-1')).toBe(false);
    bus.publish('sess-1', { event: 'turn-begin', data: { sessionId: 'sess-1' } });
    bus.publish('sess-1', { event: 'text-delta', data: { text: 'part-1 ' } });
    expect(bus.isTurnActive?.('sess-1')).toBe(true);
    expect(bus.replayEvents?.('sess-1')).toEqual([
      { event: 'turn-begin', data: { sessionId: 'sess-1' } },
      { event: 'text-delta', data: { text: 'part-1 ' } },
    ]);

    let closed = false;
    const unsub = bus.subscribeWithReplay?.('sess-1', (e) => seen.push(e), () => { closed = true; });
    bus.publish('sess-1', { event: 'text-delta', data: { text: 'part-2' } });
    bus.publish('sess-1', { event: 'turn-end', data: { stopReason: 'end_turn' } });

    expect(seen).toEqual([
      { event: 'turn-begin', data: { sessionId: 'sess-1' } },
      { event: 'text-delta', data: { text: 'part-1 ' } },
      { event: 'text-delta', data: { text: 'part-2' } },
      { event: 'turn-end', data: { stopReason: 'end_turn' } },
    ]);
    expect(bus.isTurnActive?.('sess-1')).toBe(false);
    expect(bus.replayEvents?.('sess-1')).toEqual([]);

    bus.closeSession('sess-1');
    expect(closed).toBe(true);
    unsub?.();
  });

  test('SSE disconnect during an in-flight member turn does not abort it; reconnecting owner replays and resumes while foreign member gets 403', async () => {
    const bus = createChatEventBus();
    const restoreBus = __setChatEventBusForTest(bus);
    const sessionId = '11111111-2222-4333-8444-555555555555';
    expect(claimSessionForMember(sessionId, 'member-a', root)).toBe(true);
    const history = new DaemonSessionHistory({ diskDir: root });

    let firstChunkSent!: () => void;
    const waitFirstChunk = new Promise<void>((resolve) => { firstChunkSent = resolve; });
    let releaseSecondChunk!: () => void;
    const waitReleaseSecond = new Promise<void>((resolve) => { releaseSecondChunk = resolve; });
    let turnSignal: AbortSignal | undefined;

    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
      turnSignal = ctx.signal;
      ctx.callbacks?.onText?.('첫 번째 조각 ', '첫 번째 조각 ');
      firstChunkSent();
      await waitReleaseSecond;
      ctx.callbacks?.onText?.('두 번째 조각', '첫 번째 조각 두 번째 조각');
      ctx.callbacks?.onTurnComplete?.([{ role: 'assistant', content: '첫 번째 조각 두 번째 조각' }]);
      return { stopReason: 'end_turn', finalText: '첫 번째 조각 두 번째 조각' };
    });

    try {
      const promptReq = new Request('https://alpha.elanous.app/v1/prompt/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userText: '긴 답변 시작', sessionId }),
      });
      registerRelayHostChannelRequest(promptReq, 'member-a', 'member-a');

      const postRes = await handlePromptStreamPost(promptReq, {
        history,
        bearerToken: OWNER_BEARER,
        toolCwd: process.cwd(),
      } as never);
      expect(postRes.status).toBe(200);

      // Wait for first delta, then simulate browser refresh by cancelling the original POST stream.
      const postReader = postRes.body!.getReader();
      await waitFirstChunk;
      const initialRaw = await readUntil(postReader, (text) => text.includes('첫 번째 조각'));
      expect(initialRaw).toContain('첫 번째 조각');
      await postReader.cancel();

      // Stream disconnect MUST NOT abort the in-flight turn.
      expect(turnSignal?.aborted).toBe(false);
      expect(bus.isTurnActive?.(sessionId)).toBe(true);

      // Foreign member trying to attach to the in-flight turn is rejected 403 with zero replay leak.
      const foreignReq = new Request(`https://bravo.elanous.app/v1/chat/events?sessionId=${sessionId}`);
      registerRelayHostChannelRequest(foreignReq, 'member-b', 'member-b');
      const foreignRes = handleChatEventsGet(foreignReq, new URL(foreignReq.url), { bearerToken: OWNER_BEARER } as never);
      expect(foreignRes.status).toBe(403);

      // Same owner reconnects to /v1/chat/events and receives replayed + live remaining events.
      const ownerEventsReq = new Request(`https://alpha.elanous.app/v1/chat/events?sessionId=${sessionId}`);
      registerRelayHostChannelRequest(ownerEventsReq, 'member-a', 'member-a');
      const ownerEventsRes = handleChatEventsGet(ownerEventsReq, new URL(ownerEventsReq.url), { bearerToken: OWNER_BEARER } as never);
      expect(ownerEventsRes.status).toBe(200);
      const eventsReader = ownerEventsRes.body!.getReader();

      // Release the second half of the turn and verify seamless replay + live completion.
      releaseSecondChunk();
      const resumedRaw = await readUntil(eventsReader, (text) => text.includes('event: turn-end'));
      await eventsReader.cancel();

      const frames = parseSseFrames(resumedRaw);
      expect(frames[0]).toEqual({ event: 'subscribed', data: { sessionId, inFlight: true } });
      expect(frames.some((f) => f.event === 'turn-begin')).toBe(true);
      const deltas = frames
        .filter((f) => f.event === 'text-delta')
        .map((f) => (f.data as { delta?: string })?.delta ?? '');
      expect(deltas.join('')).toBe('첫 번째 조각 두 번째 조각');
      expect(frames.some((f) => f.event === 'turn-end')).toBe(true);
      // Reload from disk, not the live history cache, as a later conversation would.
      const reopened = new DaemonSessionHistory({ diskDir: root });
      expect(reopened.get(sessionId)).toContainEqual({ role: 'assistant', content: '첫 번째 조각 두 번째 조각' });
    } finally {
      releaseSecondChunk();
      deleteSession(sessionId, root);
      restoreBus();
    }
  });

  test('explicit session delete still aborts an in-flight turn and clears its replay buffer', async () => {
    const bus = createChatEventBus();
    const restoreBus = __setChatEventBusForTest(bus);
    const sessionId = '22222222-3333-4444-8555-666666666666';
    expect(claimSessionForMember(sessionId, 'member-a', root)).toBe(true);
    const history = new DaemonSessionHistory({ diskDir: root });

    let entered!: () => void;
    const waitEntered = new Promise<void>((resolve) => { entered = resolve; });
    let release!: () => void;
    const waitRelease = new Promise<void>((resolve) => { release = resolve; });
    let turnSignal: AbortSignal | undefined;

    spyOn(coreTurnModule, 'runCoreTurn').mockImplementation(async (ctx) => {
      turnSignal = ctx.signal;
      ctx.callbacks?.onText?.('삭제 전 조각', '삭제 전 조각');
      entered();
      await waitRelease;
      return { stopReason: 'aborted', finalText: '' };
    });

    try {
      const promptReq = new Request('https://alpha.elanous.app/v1/prompt/stream', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userText: '취소될 턴', sessionId }),
      });
      registerRelayHostChannelRequest(promptReq, 'member-a', 'member-a');
      const postRes = await handlePromptStreamPost(promptReq, {
        history,
        bearerToken: OWNER_BEARER,
        toolCwd: process.cwd(),
      } as never);
      expect(postRes.status).toBe(200);
      await waitEntered;

      const delReq = new Request(`https://alpha.elanous.app/v1/sessions/store/${sessionId}`, {
        method: 'DELETE',
        headers: { origin: 'https://alpha.elanous.app' },
      });
      registerRelayHostChannelRequest(delReq, 'member-a', 'member-a');
      const delRes = handleSessionsStoreDelete(delReq, sessionId, { history, bearerToken: OWNER_BEARER });
      expect(delRes.status).toBe(200);
      expect(turnSignal?.aborted).toBe(true);
      expect(bus.isTurnActive?.(sessionId)).toBe(false);
      expect(bus.replayEvents?.(sessionId)).toEqual([]);
      release();
      await postRes.body?.cancel();
    } finally {
      release();
      deleteSession(sessionId, root);
      restoreBus();
    }
  });
});
