import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SimWorldScenario } from '../types.js';
import { world } from './LIVE-EYES-TALK.js';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)); // wait-reason: exercise the real countdown and service events
const until = async (what: string, check: () => boolean) => {
  const limit = Date.now() + 8000; // not-policy: scene timeout
  while (!check()) { assert.ok(Date.now() < limit, `expected ${what}; observed timeout`); await sleep(10); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-HEARD-FIRST', title: 'The heard sentence stands before work starts',
  async run(ctx) {
    const opened: Awaited<ReturnType<ReturnType<typeof world>['press']>>[] = [];
    const make = async (name: string, autoDisplay = true) => {
      const path = join(ctx.universeRoot, `heard-${ctx.seed}`, name); mkdirSync(path, { recursive: true });
      const w = world(path, { autoDisplay }); const talk = await w.press(); opened.push(talk);
      await until('the live session', () => talk.view().money !== null);
      w.service({ type: 'session.started' });
      return { w, talk };
    };
    const say = (w: ReturnType<typeof world>, sentence: string, id: string) => {
      w.service({ type: 'session.input_transcript.delta', delta: sentence });
      w.service({ type: 'session.delegation.created', delegation: { id, target: 'client' } });
    };
    try {
      const normal = await make('normal', false);
      say(normal.w, '표를 만들어 줘', 'normal');
      normal.w.service({ type: 'session.delegation.created', delegation: { id: 'normal', target: 'client' } });
      await until('the exact sentence on the card', () => normal.talk.view().job?.state === 'heard');
      assert.equal(normal.talk.view().job?.sentence, '표를 만들어 줘', 'C1 expected the heard sentence on the card');
      await sleep(2200);
      assert.equal(normal.w.asked.length, 0, 'C1 expected no job before the card is displayed');
      normal.talk.jobShown('표를 만들어 줘');
      normal.talk.jobShown('표를 만들어 줘');
      const deadline = normal.talk.view().job!.startsAt!;
      assert.ok(deadline - Date.now() > 1800, `C1 expected a two-second countdown; observed ${deadline - Date.now()}ms remaining`); // not-policy: scene scheduling tolerance
      await sleep(1200);
      assert.equal(normal.w.asked.length, 0, `C1 expected no early job; observed ${normal.w.asked.length}`);
      await until('the job after the countdown', () => normal.w.asked.length > 0);
      assert.ok(Date.now() >= deadline, 'C1 expected no start before the displayed deadline');
      assert.deepEqual(normal.w.asked.map((x) => x.sentence), ['표를 만들어 줘'], 'C1 expected exactly the displayed sentence');

      const voice = await make('voice');
      say(voice.w, '표를 지워 줘', 'voice');
      await until('the mistaken sentence', () => voice.talk.view().job?.state === 'needs-press');
      voice.w.service({ type: 'session.input_transcript.delta', delta: '표를 지어 줘' });
      assert.equal(voice.talk.view().job?.sentence, '표를 지어 줘', 'C2/U1 expected the corrected sentence on the card');
      await until('the corrected job', () => voice.w.asked.length > 0);
      assert.deepEqual(voice.w.asked.map((x) => x.sentence), ['표를 지어 줘'], 'C2/U1 expected only the correction to start');

      const voicePending = await make('voice-pending');
      say(voicePending.w, '표를 보여 줘', 'voice-pending');
      await until('the pending sentence before a spoken correction', () => voicePending.talk.view().job?.startsAt !== undefined);
      voicePending.w.levels.person = 0.2;
      await until('microphone activity to hold the job', () => voicePending.talk.view().job?.state === 'correcting');
      await sleep(2200);
      assert.equal(voicePending.w.asked.length, 0, `C2 expected speech to hold work; observed ${voicePending.w.asked.length} jobs`);
      voicePending.w.levels.person = 0;
      voicePending.w.service({ type: 'session.input_transcript.delta', delta: '표를 정리해 줘' });
      await until('the spoken correction to start', () => voicePending.w.asked.length > 0);
      assert.deepEqual(voicePending.w.asked.map((x) => x.sentence), ['표를 정리해 줘'], 'C2 expected only the spoken correction to start');

      const manual = await make('manual');
      say(manual.w, '표를 보여 줘', 'manual');
      await until('the editable sentence', () => manual.talk.view().job?.state === 'heard');
      manual.talk.editJob(); manual.talk.startJob('표를 지어 줘');
      await until('the checked manual correction', () => manual.w.asked.length > 0);
      assert.deepEqual(manual.w.asked.map((x) => x.sentence), ['표를 지어 줘'], 'C2 expected the manual correction only');
      await sleep(2200);
      assert.deepEqual(manual.w.asked.map((x) => x.sentence), ['표를 지어 줘'], 'C2 expected the old timer not to start another job');

      const restricted = await Promise.all(['pay', 'send', 'delete', 'calculate', 'mail', 'discard'].map((name) => make(name)));
      ['pay the bill', 'send the letter', 'delete the table', '계산해 줘', '편지 부쳐 줘', '이 파일 버려 줘'].forEach((s, i) => say(restricted[i]!.w, s, `restricted-${i}`));
      await Promise.all(restricted.map(({ talk }) => until('explicit confirmation', () => talk.view().job?.state === 'needs-press')));
      await sleep(2300);
      for (const { w, talk } of restricted) { assert.equal(talk.view().job?.state, 'needs-press', `C3 expected confirmation; observed ${talk.view().job?.state}`); assert.equal(w.asked.length, 0, `C3 expected no job; observed ${w.asked.length}`); }

      const combined = await make('combined');
      combined.w.service({ type: 'session.input_transcript.delta', delta: '표를 만들어 줘. ' });
      say(combined.w, '제목도 넣어 줘', 'combined');
      await until('the combined job', () => combined.w.asked.length > 0);
      assert.deepEqual(combined.w.asked.map((x) => x.sentence), ['표를 만들어 줘. 제목도 넣어 줘'], 'E1 expected both sentences in one job');

      const cancel = await make('cancel');
      say(cancel.w, '표를 만들어 줘', 'cancel');
      await until('the pending job', () => cancel.talk.view().job?.state === 'heard');
      cancel.w.service({ type: 'session.input_transcript.delta', delta: '아니' });
      await sleep(2300);
      assert.equal(cancel.talk.view().job, null, 'E2 expected no pending job after 아니');
      assert.equal(cancel.w.asked.length, 0, `E2 expected no work after 아니; observed ${cancel.w.asked.length}`);
      ctx.recorder.event('desktop.live-eyes-heard-first', { seed: ctx.seed });
      return { ok: true };
    } finally { for (const talk of opened) talk.end(); }
  },
}];

// Keep both case-colliding scenes independently callable.
import { fakeTimers } from '../els/zaxis-overlay-world.js';
import { createLiveEyes, type LiveEyesPolicy, type WatchEvents } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import { startTalk, type LiveAbout, type Parts, type TalkView } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import { readFileSync } from 'node:fs';

export const voiceHoldScenarios = (() => {
const KEY = 'made-up-key-that-must-not-be-seen';
const policy = shippedPolicy as unknown as LiveEyesPolicy;
const settle = (ms = 0): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
/** Waits for what must happen, however slow the server is; only «nothing happened» is waited out by the clock. */
const until = async (what: string, seen: () => boolean): Promise<void> => { const end = Date.now() + 8000; while (!seen()) { assert.ok(Date.now() < end, `expected ${what}`); await settle(10); } }; // not-policy: a test's patience

function world(root: string, more: { keyed?: boolean; refuse?: number; microphone?: boolean; private?: boolean } = {}) {
  const time = fakeTimers();
  const intervals = new Map<number, { active: boolean; handle: unknown }>(); let intervalId = 0;
  const timers = {
    setTimeout: ((fn: () => void, ms: number) => time.setTimer(fn, ms)) as typeof setTimeout,
    setInterval: ((fn: () => void, ms: number) => { const id = ++intervalId; const item = { active: true, handle: undefined as unknown }; const step = () => { if (!item.active) return; fn(); if (item.active) item.handle = time.setTimer(step, ms); }; item.handle = time.setTimer(step, ms); intervals.set(id, item); return id; }) as typeof setInterval,
    clearInterval: ((handle: unknown) => { const item = intervals.get(handle as number); if (item) { item.active = false; time.clearTimer(item.handle); intervals.delete(handle as number); } else time.clearTimer(handle); }) as typeof clearInterval,
  };
  let at = Date.UTC(2026, 11, 31, 3), tick: (() => void) | null = null, watch: WatchEvents | null = null, microphones = 0, micStopped = 0, handStops = 0;
  const posted: { url: string; body: { session: Record<string, unknown> } }[] = [], toService: Record<string, unknown>[] = [], fromPage: Record<string, unknown>[] = [], replies: string[] = [], quiet: boolean[] = [];
  const eyes = createLiveEyes({
    root, policy, keyOf: async (name) => (more.keyed === false ? undefined : name === policy.keys[1] ? KEY : undefined), now: () => at,
    post: async (url, init) => { posted.push({ url, body: JSON.parse(init.body) }); return more.refuse ? new Response(`refused: ${init.headers.authorization}`, { status: more.refuse }) : Response.json({ session: { id: 'made-up-session' }, transport: { sdp: 'v=0 answer' } }); },
    attach: (_url, _key, events) => { watch = events; queueMicrotask(() => events.open()); return { send: (event) => { toService.push(event); }, close: () => {} }; },
    everySecond: (run) => { tick = run; return () => { tick = null; }; },
  });
  const client = { fetchJson: async <T,>(_path: string, init?: RequestInit): Promise<T> => {
    const answer = await handleLiveEyes(new Request(`http://localhost${LIVE_EYES_PATH}`, init), eyes, async () => { handStops += 1; return { stopped: true }; });
    const text = await answer.text(); replies.push(text); return JSON.parse(text) as T;
  } };
  let onmessage: ((message: { data: string }) => void) | null = null;
  const levels = { person: 0, answer: 0 }, track = { kind: 'audio', stop: () => { micStopped += 1; } }, sender = { track: null as unknown, replaceTrack: async (next: unknown) => { sender.track = next; } };
  let frames = 0;
  const parts: Parts = {
    microphone: async () => { microphones += 1; if (more.microphone === false) throw new Error('refused'); return { getTracks: () => [track], getAudioTracks: () => [track] } as never; },
    connection: () => { const line = { iceGatheringState: 'complete', connectionState: 'connected', localDescription: { sdp: 'v=0 offer' }, addTrack: () => {}, addTransceiver: () => ({ sender, setCodecPreferences: () => {} }), getSenders: () => [{ track }, sender],
      createDataChannel: () => ({ readyState: 'open', send: (text: string) => { fromPage.push(JSON.parse(text)); }, set onmessage(run: typeof onmessage) { onmessage = run; } }), createOffer: async () => ({}), setLocalDescription: async () => {},
      setRemoteDescription: async () => { (line as { ontrack?: (event: unknown) => void }).ontrack?.({ streams: [{}] }); }, close: () => {} }; return line as never; },
    loudness: (stream) => ({ level: () => ('getAudioTracks' in stream ? levels.person : levels.answer), close: () => {} }),
    sound: () => ({ quiet: (on) => { quiet.push(on); }, close: () => { quiet.push(true); } }),
    frames: (_source, _everyMs, changed) => { if (more.private) changed({ why: 'private' }); else { frames += 1; changed({ file: new File(['x'], 'screen.png') }); } return { track: { kind: 'video' } as never, last: () => (more.private ? null : new File(['x'], 'screen.png')), pause: (on) => changed(on ? 'paused' : { file: new File(['x'], 'screen.png') }), stop: () => { frames = -1; } }; },
    now: time.now, timers,
  };
  const asked: { sentence: string; picture: boolean }[] = [], hand: string[] = [], views: TalkView[] = [];
  let finish: (answer: string) => void = () => {};
  const press = async () => startTalk({ client: client as never, korean: true, about: await client.fetchJson<LiveAbout>('', { method: 'GET' }), source: async () => ({ why: 'failed' }), changed: (view) => { views.push(view); },
    doors: { toHand: (sentence) => { if (!/메모장/.test(sentence)) return false; hand.push(sentence); return true; }, askAgent: (sentence, picture) => { asked.push({ sentence, picture: picture !== null }); return new Promise((done) => { finish = done; }); } } }, parts);
  return { advance: time.advance, client, press, posted, toService, fromPage, replies, quiet, asked, hand, levels, finish: (answer: string) => finish(answer), microphones: () => microphones, micStopped: () => micStopped, handStops: () => handStops, frames: () => frames, seeing: () => sender.track,
    service: (event: Record<string, unknown>) => { onmessage?.({ data: JSON.stringify(event) }); }, watch: (event: Record<string, unknown>) => watch!.event(event), pass: (seconds: number) => { for (let i = 0; i < seconds; i++) { at += 1000; tick?.(); } } };
}

const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-VOICE-HOLD', title: 'Voice corrections replace a waiting sentence',
  async run(ctx) {
    const root = join(ctx.universeRoot, `heard-${ctx.seed}`); mkdirSync(root, { recursive: true });
    const a = world(root); const talk = await a.press();
    try {
      await until('the session to open', () => talk.view().money !== null);
      a.service({ type: 'session.started' });
      a.service({ type: 'session.input_transcript.delta', delta: 'Make a table' });
      a.service({ type: 'session.delegation.created', delegation: { id: 'one' } });
      a.advance(600);
      assert.equal(talk.view().job?.sentence, 'Make a table', 'expected the exact transcript on the card');
      assert.equal(talk.view().job?.startsAt, 1700000002600, 'expected the deadline two seconds after the card appears');
      a.advance(1999);
      assert.equal(a.asked.length, 0, 'expected no work at 1999 ms');
      a.advance(1);
      await until('the daemon permission check and first work', () => a.asked.length === 1);
      assert.deepEqual(a.asked.map(x => x.sentence), ['Make a table'], 'expected the displayed sentence at 2000 ms');
      a.finish('done'); await Promise.resolve();

      a.service({ type: 'session.output_transcript.delta', delta: 'Done' }); a.advance(1500);
      a.service({ type: 'session.input_transcript.delta', delta: 'Make a chart' });
      a.service({ type: 'session.delegation.created', delegation: { id: 'two' } }); a.advance(600);
      assert.equal(talk.view().job?.sentence, 'Make a chart');
      talk.editJob(); a.advance(5000);
      assert.deepEqual(a.asked.map(x => x.sentence), ['Make a table'], 'expected pressing the card to hold the countdown');
      assert.equal(talk.view().job?.state, 'editing', 'expected the card to remain held');
      talk.dropJob(); a.service({ type: 'session.output_transcript.delta', delta: 'Ready' }); a.advance(1500);
      a.service({ type: 'session.input_transcript.delta', delta: 'Show a list' });
      a.service({ type: 'session.delegation.created', delegation: { id: 'three' } }); a.advance(600);
      a.levels.person = 0.2; a.advance(40); a.advance(120); a.advance(40);
      assert.equal(talk.view().job?.state, 'editing', 'expected speaking to hold the card');
      a.advance(3000);
      assert.deepEqual(a.asked.map(x => x.sentence), ['Make a table'], 'expected no start while speaking');
      a.levels.person = 0; talk.dropJob();
      a.service({ type: 'session.output_transcript.delta', delta: 'Ready' }); a.advance(1500);
      a.service({ type: 'session.input_transcript.delta', delta: 'Make a table' });
      a.service({ type: 'session.delegation.created', delegation: { id: 'four' } }); a.advance(600);
      a.advance(500); a.service({ type: 'session.input_transcript.delta', delta: ' for me' });
      assert.equal(talk.view().job?.sentence, 'Make a table for me', 'expected the updated sentence on the card');
      a.advance(1999); assert.equal(a.asked.length, 1, 'expected the updated sentence to stand for two seconds');
      a.advance(1); await until('the daemon permission check and corrected work', () => a.asked.length === 2);
      a.advance(1); assert.deepEqual(a.asked.map(x => x.sentence), ['Make a table', 'Make a table for me']);
      a.service({ type: 'session.input_transcript.delta', delta: 'Show a chart' });
      a.service({ type: 'session.delegation.created', delegation: { id: 'five' } }); a.advance(600);
      a.service({ type: 'session.input_transcript.delta', delta: ' stop' });
      assert.equal(talk.view().job, null, 'expected stop to cancel a waiting sentence');
      a.advance(3000);
      assert.deepEqual(a.asked.map(x => x.sentence), ['Make a table', 'Make a table for me'], 'expected no work after stop');
      ctx.recorder.event('desktop.live-eyes-heard-first', { seed: ctx.seed });
      return { ok: true };
    } finally { talk.end(); }
  },
}];

return simWorldScenarios;
})();
