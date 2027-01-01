// LIVE-EYES-TALK — a live talk from the press to its end, over the real door of the daemon and the real page side. Made up: the live service, the
// microphone, the line between them, the pictures and the clock of the daemon. No paid call.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync as readRawFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from '../../../live-eyes/session.js';
import { readRows } from '../../../live-eyes/money.js';
import { guestAllowsHand } from '../../../live-eyes/guest.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import { startTalk, type LiveAbout, type Parts, type TalkView } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import type { SimWorldScenario } from '../types.js';

const KEY = 'made-up-key-that-must-not-be-seen';
const policy = shippedPolicy as unknown as LiveEyesPolicy;
const settle = (ms = 0): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
/** Waits for what must happen, however slow the server is; only «nothing happened» is waited out by the clock. */
const until = async (what: string, seen: () => boolean): Promise<void> => { const end = Date.now() + 8000; while (!seen()) { assert.ok(Date.now() < end, `expected ${what}; observed timeout`); await settle(10); } }; // not-policy: a test's patience

let fixtureWindow: (EventTarget & { open: (url: string) => null }) | undefined;
let fixtureWindowUsers = 0;
function acquireFixtureWindow(): () => void {
  if (typeof window !== 'undefined' && window !== fixtureWindow) return () => {};
  if (!fixtureWindow) {
    fixtureWindow = new EventTarget() as EventTarget & { open: (url: string) => null };
    const browser = fixtureWindow;
    browser.open = (url) => {
      const id = url.split('/').at(-1)!;
      queueMicrotask(() => browser.dispatchEvent(new CustomEvent('elanous:look-picture', { detail: {
        id, over: [], file: { mime: 'image/png', base64: 'eA==' },
      } })));
      return null;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  }
  fixtureWindowUsers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    fixtureWindowUsers -= 1;
    if (fixtureWindowUsers === 0) {
      if (globalThis.window === fixtureWindow) Reflect.deleteProperty(globalThis, 'window');
      fixtureWindow = undefined;
    }
  };
}

export function world(root: string, more:  { keyed?: boolean; refuse?: number; microphone?: boolean; private?: boolean; secretPage?: boolean; autoDisplay?: boolean; pageNow?: () => number; realDoors?: boolean; askAgent?: (sentence: string, picture: File | null) => Promise<string | null>; stopHand?: () => Promise<{ stopped: boolean; unsure?: true }>; names?: () => Promise<string[]>; storage?: import('../../../../apps/pwa/src/lib/live-eyes/names.js').NameStorage; frameSource?: Parts['frames'] } = {}) {
  let at = Date.UTC(2026, 11, 31, 3), voiceOffset = 0, tick: (() => void) | null = null, watch: WatchEvents | null = null, microphones = 0, micStopped = 0, handStops = 0;
  const liveStreams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  const liveEvents: Uint8Array[] = [];
  const posted: { url: string; body: { session: Record<string, unknown> } }[] = [], toService: Record<string, unknown>[] = [], fromPage: Record<string, unknown>[] = [], replies: string[] = [], quiet: boolean[] = [];
  const live = (event: Record<string, unknown>) => { const block = `event: ${String(event.kind ?? 'workflow.run.node-done')}\ndata: ${JSON.stringify(event)}\n\n`; const bytes = new TextEncoder().encode(block); liveEvents.push(bytes); for (const stream of liveStreams) stream.enqueue(bytes); };
  const legacyEndReceipt = (ended: { why?: unknown; seconds?: unknown; usd?: unknown }): void => {
    if (!liveId || typeof ended.why !== 'string') return;
    const ledger = join(root, 'live-eyes', 'talks.jsonl'); mkdirSync(join(root, 'live-eyes'), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify({ kind: 'live-eyes.talk@1', id: liveId, step: 'end', at: new Date(at).toISOString(), seconds: typeof ended.seconds === 'number' ? ended.seconds : 0, usd: typeof ended.usd === 'number' ? ended.usd : 0, counted: 'clock', why: ended.why })}\n`);
  };
  let liveId: string | null = null;
  const eyes = createLiveEyes({
    root, policy, keyOf: async (name) => (more.keyed === false ? undefined : name === policy.keys[1] ? KEY : undefined), now: () => at,
    post: async (url, init) => { posted.push({ url, body: JSON.parse(init.body) }); return more.refuse ? new Response(`refused: ${init.headers.authorization}`, { status: more.refuse }) : Response.json({ session: { id: 'made-up-session' }, transport: { sdp: 'v=0 answer' } }); },
    attach: (_url, _key, events) => { watch = events; queueMicrotask(() => events.open()); return { send: (event) => { toService.push(event); if (event.type === 'session.close' && liveId) legacyEndReceipt(eyes.beat(liveId)); }, close: () => {} }; },
    everySecond: (run) => { tick = run; return () => { tick = null; }; },
  });
  const client = { fetchResponse: async (path: string): Promise<Response> => {
    if (!path.startsWith('/v1/events')) return new Response('not found', { status: 404 });
    return new Response(new ReadableStream<Uint8Array>({ start(controller) { liveStreams.add(controller); for (const bytes of liveEvents) controller.enqueue(bytes); }, cancel() {} }), { headers: { 'content-type': 'text/event-stream' } });
  }, fetchJson: async <T,>(_path: string, init?: RequestInit): Promise<T> => {
    const answer = await handleLiveEyes(new Request(`http://localhost${LIVE_EYES_PATH}`, init), eyes, async () => { handStops += 1; return more.stopHand ? more.stopHand() : { stopped: true }; }, () => guestAllowsHand(root));
    const text = await answer.text(); replies.push(text);
    const body = JSON.parse(text) as T & { id?: unknown };
    if (typeof body.id === 'string') liveId = body.id;
    return body;
  } };
  let onmessage: ((message: { data: string }) => void) | null = null;
  const levels = { person: 0, answer: 0 }, track = { kind: 'audio', enabled: true, stop: () => { micStopped += 1; } }, sender = { track: null as unknown, replaceTrack: async (next: unknown) => { sender.track = next; } };
  const answerStream = { madeUpAnswer: true }, sounds: unknown[] = [];
  let disconnect: () => void = () => {};
  let frames = 0;
  let current: File | null = null;
  let frameChanged: Parameters<Parts['frames']>[2] | null = null;
  let emitFrame: (preview: string) => void = () => {};
  const parts: Parts = {
    microphone: async () => { microphones += 1; if (more.microphone === false) throw new Error('refused'); return { getTracks: () => [track], getAudioTracks: () => [track] } as never; },
    connection: () => { const line = { iceGatheringState: 'complete', connectionState: 'connected', localDescription: { sdp: 'v=0 offer' }, addTrack: () => {}, addTransceiver: () => ({ sender, setCodecPreferences: () => {} }), getSenders: () => [{ track }, sender],
      createDataChannel: () => ({ readyState: 'open', send: (text: string) => { fromPage.push(JSON.parse(text)); }, set onmessage(run: typeof onmessage) { onmessage = run; } }), createOffer: async () => ({}), setLocalDescription: async () => {},
      setRemoteDescription: async () => { (line as { ontrack?: (event: unknown) => void }).ontrack?.({ streams: [answerStream] }); }, close: () => {} }; disconnect = () => { line.connectionState = 'disconnected'; (line as { onconnectionstatechange?: () => void }).onconnectionstatechange?.(); }; return line as never; },
    loudness: (stream) => ({ level: () => ('getAudioTracks' in stream ? levels.person : levels.answer), close: () => {} }),
    sound: (stream) => { sounds.push(stream); return { quiet: (on) => { quiet.push(on); }, close: () => { quiet.push(true); } }; },
    frames: more.frameSource ?? ((_source, _everyMs, changed) => {
      frameChanged = changed;
      const why = more.private ? 'private' : more.secretPage ? 'secret-page' : null;
      emitFrame = (preview) => { if (why) { current = null; changed({ why }); return; } current = new File(['x'], 'screen.png'); changed({ file: current }, preview); };
      if (why) changed({ why });
      else { frames += 1; current = new File(['x'], 'screen.png'); changed({ file: current }); }
      return {
        track: { kind: 'video' } as never,
        last: () => current,
        pause: (on) => { if (on) { current = null; changed('paused'); } else if (why) { current = null; changed({ why }); } else { current = new File(['x'], 'screen.png'); changed({ file: current }); } },
        stop: () => { current = null; frameChanged = null; frames = -1; },
      };
    }),
    now: () => (more.pageNow ?? Date.now)() + voiceOffset, storage: more.storage,
  };
  const asked: { sentence: string; picture: boolean }[] = [], rawAsked: string[] = [], hand: string[] = [], views: TalkView[] = [];
  let finish: (answer: string) => void = () => {};
  const completions: ((answer: string) => void)[] = [], failures: ((error: Error) => void)[] = [];
  const press = async () => {
    const releaseWindow = acquireFixtureWindow();
    let talk: ReturnType<typeof startTalk>;
    talk = startTalk({ client: client as never, korean: true, about: await client.fetchJson<LiveAbout>('', { method: 'GET' }), source: async () => ({ why: 'failed' }), names: more.names, changed: (view) => { views.push(view); if (more.autoDisplay !== false && view.job?.state === 'heard' && view.job.startsAt === undefined) { const sentence = view.job.sentence; queueMicrotask(() => talk.jobShown(sentence)); } },
      doors: { toHand: (sentence) => { if (!/메모장/.test(sentence)) return false; hand.push(sentence); return true; }, askAgent: (sentence, picture, _current, raw) => { rawAsked.push(sentence); asked.push({ sentence: raw ? (talk.view().job?.sentence ?? sentence) : sentence, picture: picture !== null }); if (more.askAgent) return more.askAgent(sentence, picture); return new Promise((done, fail) => { finish = (answer) => done(raw ? JSON.stringify({ readable: true, words: answer }) : answer); completions.push(finish); failures.push(fail); }); } } }, parts);
    const end = talk.end.bind(talk);
    talk.end = () => { try { end(); } finally { releaseWindow(); } };
    return talk;
  };
  const begin = (on: Parameters<typeof startTalk>[0]) => {
    // The DOM card fixture supplies the desktop capture outside the real controller.
    if (!more.realDoors && typeof window !== 'undefined') window.open = ((url: string | URL | undefined) => {
      const id = String(url).split('/').at(-1)!;
      queueMicrotask(() => window.dispatchEvent(new window.CustomEvent('elanous:look-picture', { detail: {
        id, over: [], file: { mime: 'image/png', base64: 'eA==' },
      } })));
      return null;
    }) as typeof window.open;
    return startTalk({ ...on, client: client as never,
      changed: (view) => { views.push(view); on.changed(view); },
      doors: more.realDoors ? on.doors : { toHand: (sentence) => { if (!/메모장/.test(sentence)) return false; hand.push(sentence); return true; }, askAgent: (sentence, picture, _current, raw) => { asked.push({ sentence, picture: picture !== null }); if (more.askAgent) return more.askAgent(sentence, picture); return new Promise((done, fail) => { finish = (answer) => done(raw ? JSON.stringify({ readable: true, words: answer }) : answer); completions.push(finish); failures.push(fail); }); } },
    }, parts);
  };
  return { client, press, begin, posted, toService, fromPage, replies, quiet, sounds, answerStream, asked, rawAsked, hand, levels, finish: (answer: string) => finish(answer), finishJob: (index: number, answer: string) => completions[index]!(answer), failJob: (index: number) => failures[index]!(new Error('made-up failure')), voiceNow: () => parts.now(), advanceVoice: (ms: number) => { voiceOffset += ms; }, microphones: () => microphones, micStopped: () => micStopped, handStops: () => handStops, frames: () => frames, seeing: () => sender.track,
    show: (id: string, title: string, contents: string) => { current = new File([contents], 'screen.png'); frameChanged?.({ file: current, view: { id, title } }); },
    noView: () => { current = null; frameChanged?.({ why: 'failed' }); },
    picture: () => current,
    microphoneEnabled: () => track.enabled, disconnect: () => disconnect(),
    service: (event: Record<string, unknown>) => { onmessage?.({ data: JSON.stringify(event) }); }, emitFrame: (preview: string) => emitFrame(preview), live, liveReady: () => liveStreams.size > 0, watch: (event: Record<string, unknown>) => watch!.event(event), pass: (seconds: number) => { for (let i = 0; i < seconds; i++) { at += 1000; tick?.(); } } };
}
const said = (sent: readonly Record<string, unknown>[], pattern: RegExp): boolean => sent.some((event) => pattern.test(String(event.content ?? '')));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-TALK', title: 'One press opens a live talk about the window in front; it answers aloud, gives work away, stops at once and ends at its limits',
  async run(ctx) {
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const browser = new EventTarget() as EventTarget & { open: (url: string) => null };
    browser.open = (url) => {
      const id = url.split('/').at(-1)!;
      queueMicrotask(() => browser.dispatchEvent(new CustomEvent('elanous:look-picture', { detail: {
        id, over: [], file: { mime: 'image/png', base64: 'eA==' },
      } })));
      return null;
    };
    Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
    try {
    const root = join(ctx.universeRoot, `live-${ctx.seed}`);
    const folder = (name: string): string => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path; };

    // Before the press nothing is open. After it the person is heard and seen, and the answer comes back.
    const a = world(folder('a'));
    assert.equal(a.microphones(), 0, 'expected no microphone before the press'); assert.equal(a.posted.length, 0, 'expected no session before the press');
    const talk = await a.press();
    await until('the session to open', () => a.posted.length === 1 && talk.view().money !== null);
    a.service({ type: 'session.started' }); await until('the pictures to go out', () => a.seeing() !== null);
    assert.equal(talk.view().phase, 'on'); assert.equal(talk.view().blind, null); assert.ok(a.seeing(), 'expected the pictures to go out once the session has started');
    await until('the service answer stream to reach sound', () => a.sounds.length > 0);
    assert.deepEqual(a.sounds, [a.answerStream], `expected the service answer stream at sound; observed ${a.sounds.length} streams`);
    a.service({ type: 'session.input_transcript.delta', delta: '이 가방 ' }); a.service({ type: 'session.input_transcript.delta', delta: '얼마야?' });
    a.service({ type: 'session.output_transcript.delta', delta: '12만 9천 원이에요.' });
    assert.equal(talk.view().heard, '이 가방 얼마야?'); assert.equal(talk.view().said, '12만 9천 원이에요.');
    assert.equal(a.asked.length, 0, 'expected a plain question to start no work');
    // The key is in no answer to the page, and the service is asked to signal work only.
    assert.ok(a.replies.every((text) => !text.includes(KEY)), 'expected no answer to the page to hold the key');
    assert.deepEqual(a.posted[0]!.body.session.delegation, { type: 'client' }); assert.equal(a.posted[0]!.body.session.model, policy.model);

    // Work: the sentence stands two seconds, then our agent gets exactly it, with one picture; its answer is said.
    a.service({ type: 'session.input_transcript.delta', delta: '작은 글씨 읽어 줘' }); await settle(5);
    a.service({ type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } }); await until('the sentence to stand on the card', () => talk.view().job?.state === 'heard'); assert.match(talk.view().job!.sentence, /작은 글씨 읽어 줘$/); assert.equal(a.asked.length, 0, 'expected nothing to start before the two seconds are over');
    const startsAt = talk.view().job!.startsAt!; await until('the work to start', () => a.asked.length === 1); assert.ok(Date.now() >= startsAt - 5, 'expected the sentence to stand its two seconds');
    assert.ok(a.asked[0]!.picture, 'expected one picture to go with the work');
    a.finish('주문 후 이틀 안에 보내 드려요.');
    await until('the answer of our agent to be given back to be said', () => a.fromPage.some((event) => event.type === 'session.commentary.append' && event.delegation_id === 'd1' && String(event.content).includes('이틀 안에')));

    // Stop: silent at once, the hand is stopped, waiting work is dropped, before the service has done anything.
    a.levels.answer = 0.1;
    talk.stop(); assert.equal(a.quiet.at(-1), true, 'expected the voice to be cut at the press'); await until('the hand to be stopped', () => talk.view().hand === 'stopped');
    assert.equal(a.handStops(), 1);
    a.levels.answer = 0; await settle(600); assert.equal(a.quiet.at(-1), true, 'expected a pause in the old answer not to bring it back');

    // What deletes waits for a press. Typing on the screen goes to Skydive's own door.
    a.service({ type: 'session.input_transcript.delta', delta: '이 표 지워 줘' }); await until('the next answer to be heard after the person has spoken', () => a.quiet.at(-1) === false);
    assert.equal(a.quiet.at(-1), false, `expected the answer sound to be unmuted; observed ${a.quiet.at(-1)}`);
    a.service({ type: 'session.delegation.created', delegation: { id: 'd2', target: 'client' } }); await until('deleting to wait for a press', () => talk.view().job?.state === 'needs-press'); await settle(2300);
    assert.equal(talk.view().job?.state, 'needs-press'); assert.equal(a.asked.length, 1, 'expected deleting to wait however long it stands');
    talk.dropJob(); await settle(1500);
    a.service({ type: 'session.output_transcript.delta', delta: '네.' }); await settle(700);
    a.service({ type: 'session.input_transcript.delta', delta: '메모장에 "세 시" 적어 저장해 줘' }); a.service({ type: 'session.delegation.created', delegation: { id: 'd3', target: 'client' } }); await until('the job to go to the door of Skydive', () => talk.view().job?.state === 'at-hand');
    assert.deepEqual(a.hand, ['메모장에 "세 시" 적어 저장해 줘']); assert.ok(said(a.fromPage, /Nothing has moved/), 'expected the voice to be told that nothing has moved');

    // One press ends both, and the daemon closes the session itself.
    talk.end(); await until('the daemon to close the session', () => a.toService.some((event) => event.type === 'session.close'));
    assert.ok(a.micStopped() > 0, 'expected the microphone to be closed'); assert.equal(a.frames(), -1, 'expected the pictures to end');

    // The daemon ends a talk alone: at the limit of the day, by the service's own seconds; and nothing new starts that day.
    const b = world(folder('b')); const spent = await b.press(); await until('the session to open', () => spent.view().money !== null); b.service({ type: 'session.started' });
    const minute = policy.usd_per_minute.voice + policy.usd_per_minute.seeing, near = (policy.day_limit_usd * 60 - 2.5 * minute) / policy.usd_per_minute.voice; // two and a half of the dearest seconds before the limit
    b.watch({ type: 'session.usage.updated', usage: { seconds: near, active_seconds: near } });
    b.pass(1); assert.ok(!b.toService.some((event) => event.type === 'session.close'), 'expected the talk to go on while there is money');
    b.pass(1); assert.ok(b.toService.some((event) => event.type === 'session.close'), 'expected the talk to end one second before the limit of the day');
    const paid = await b.client.fetchJson<LiveAbout>('', { method: 'GET' }); assert.ok(paid.today < paid.limit, 'expected the day to end within its limit'); assert.ok(paid.limit - paid.today < paid.perMinute);
    const again = await b.press(); await until('a start with less than a minute of money to be refused', () => again.view().phase === 'ended'); assert.equal(again.view().why, 'day-limit'); assert.equal(b.posted.length, 1, 'expected no second session on that day');
    // Inspect raw legacy and per-talk records, including malformed ones, for secrets.
    const readFileSync = (path: string, encoding: 'utf8'): string => {
      const dir = join(dirname(path), 'talks');
      const files = [...(existsSync(path) ? [path] : []), ...(existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')).map((name) => join(dir, name)) : [])];
      return files.map((file) => readRawFileSync(file, encoding)).join('\n');
    };
    // A page that is gone, and a talk in which nobody speaks.
    const c = world(folder('c')); const gone = await c.press(); await until('the session to open', () => gone.view().money !== null); c.pass(policy.page_gone_s + 1); assert.ok(c.toService.some((event) => event.type === 'session.close'), 'expected a page without a sign of life to end the talk');
    gone.end(); const rows = readRows(join(root, 'c')); assert.ok(rows.some((row) => row.why === 'page-gone'), 'expected the page-gone end to be recorded'); assert.ok(!JSON.stringify(rows).includes(KEY));
    { gone.end(); const rows = readFileSync(join(root, 'c', 'live-eyes', 'talks.jsonl'), 'utf8'); assert.match(rows, /"why":"page-gone"/); assert.ok(!rows.includes(KEY)); }

    // The microphone is refused: said, nothing opened. A private window: no picture, the talk goes on. No key, a refused key.
    const deaf = world(folder('d'), { microphone: false }); const none = await deaf.press(); await until('the end of a talk without a microphone', () => none.view().phase === 'ended'); assert.equal(none.view().why, 'no-microphone'); assert.equal(deaf.posted.length, 0, 'expected no session without a microphone');
    const hidden = world(folder('e'), { private: true }); const blind = await hidden.press(); await until('the session to open', () => blind.view().blind !== null); hidden.service({ type: 'session.started' });
    assert.equal(blind.view().phase, 'on'); assert.equal(blind.view().blind, 'private'); assert.equal(hidden.frames(), 0, `E2 expected no private picture; observed ${hidden.frames()}`); assert.ok(said(hidden.fromPage, /You see nothing/), 'expected the voice to know that it sees nothing'); blind.end();
    const keys = world(folder('keys'), { secretPage: true }); const keyTalk = await keys.press(); await until('the key page to remain hidden', () => keyTalk.view().blind !== null); keys.service({ type: 'session.started' });
    assert.equal(keyTalk.view().phase, 'on', `E2 expected voice to continue on the keys page; observed ${keyTalk.view().phase}`);
    assert.equal(keyTalk.view().blind, 'secret-page', `E2 expected the keys page to be hidden; observed ${keyTalk.view().blind}`);
    assert.equal(keys.frames(), 0, `E2 expected no keys-page picture; observed ${keys.frames()}`); keyTalk.end();
    const poor = world(folder('f'), { keyed: false }); assert.equal((await poor.client.fetchJson<LiveAbout>('', { method: 'GET' })).can, false);
    const wrong = world(folder('g'), { refuse: 401 }); const refused = await wrong.press(); await until('the refusal to be said', () => refused.view().phase === 'ended'); assert.equal(refused.view().why, 'key-refused'); assert.ok(wrong.replies.every((text) => !text.includes(KEY)), 'expected the refusal of the service not to be passed on');
    ctx.recorder.event('desktop.live-eyes-talk', { seed: ctx.seed });
    return { ok: true };
    } finally {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else Reflect.deleteProperty(globalThis, 'window');
    }
  },
}];
