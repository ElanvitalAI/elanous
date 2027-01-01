// FU-RECOVERY-A74ADBE90931BBC38142-20328 — Live talk thumbnail matches last sent frame and pause stops video while voice continues
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { startFrames, type Seen } from '../../../../apps/pwa/src/lib/live-eyes/frames.js';
import { startTalk, type LiveAbout, type Parts } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import shippedPolicy from '../../../../graphs/policies/live-eyes.yaml';
import type { SimWorldScenario } from '../types.js';

const policy = shippedPolicy as unknown as LiveEyesPolicy;
const settle = (ms = 0): Promise<void> => new Promise((done) => { setTimeout(done, ms); }); // wait-reason: allow async sender replacement and microtasks to settle

const until = async (what: string, ready: () => boolean): Promise<void> => {
  const deadline = Date.now() + 5000; // not-policy: scene patience
  while (!ready()) {
    assert.ok(Date.now() < deadline, `expected ${what}`);
    await settle(5);
  }
};

const pngOf = (label: string): string => `data:image/png;base64,${Buffer.from(label).toString('base64')}`;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-RECOVERY-A74ADBE90931BBC38142-20328-PROOF',
    title: 'Live talk thumbnail matches last sent frame and pause stops video while voice continues',
    async run(ctx) {
      const priorDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
      const priorBitmap = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap');
      const root = join(ctx.universeRoot, 'live-eyes-recovery');
      let at = Date.UTC(2026, 11, 31, 4);
      let canvasState = 'blank';
      let sourceCalls = 0;
      let micStopped = 0;
      const networkSentFrames: string[] = [];
      const quiet: boolean[] = [];
      const micTrack = { kind: 'audio', enabled: true, stop: () => { micStopped += 1; } };
      const sender: { track: unknown; replaceTrack(next: unknown): Promise<void> } = {
        track: null,
        async replaceTrack(next: unknown) { sender.track = next; },
      };
      const videoTrack = {
        kind: 'video',
        requestFrame() {
          if (sender.track === videoTrack) networkSentFrames.push(canvasState);
        },
        stop() {},
      };
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ({
          fillRect() { canvasState = 'grey'; },
          drawImage(img: { tag: string }) { canvasState = `drawn:${img.tag}`; },
        }),
        toDataURL: () => pngOf(canvasState),
        captureStream: () => ({ getVideoTracks: () => [videoTrack] }),
      };

      Object.defineProperty(globalThis, 'document', {
        configurable: true,
        value: { createElement: () => canvas },
      });
      Object.defineProperty(globalThis, 'createImageBitmap', {
        configurable: true,
        value: async (file: File) => ({ width: 640, height: 360, tag: await file.text(), close() {} }),
      });

      let onmessage: ((message: { data: string }) => void) | null = null;
      const eyes = createLiveEyes({
        root,
        policy,
        keyOf: async (name) => (name === policy.keys[1] ? 'recovery-key' : undefined),
        now: () => at,
        post: async () => Response.json({ session: { id: 'recovery-session' }, transport: { sdp: 'v=0 answer' } }),
        attach: (_url, _key, events) => {
          queueMicrotask(() => events.open());
          return { send: () => {}, close: () => {} };
        },
        everySecond: () => () => {},
      });
      const client = {
        fetchJson: async <T,>(_path: string, init?: RequestInit): Promise<T> => {
          const res = await handleLiveEyes(new Request(`http://localhost${LIVE_EYES_PATH}`, init), eyes, async () => ({ stopped: true }));
          return JSON.parse(await res.text()) as T;
        },
      };
      const parts: Parts = {
        microphone: async () => ({ getTracks: () => [micTrack], getAudioTracks: () => [micTrack] }) as never,
        connection: () => ({
          iceGatheringState: 'complete',
          connectionState: 'connected',
          localDescription: { sdp: 'v=0 offer' },
          addTrack: () => {},
          addTransceiver: () => ({ sender, setCodecPreferences: () => {} }),
          getSenders: () => [{ track: micTrack }, sender],
          createDataChannel: () => ({ readyState: 'open', send: () => {}, set onmessage(fn: typeof onmessage) { onmessage = fn; } }),
          createOffer: async () => ({}),
          setLocalDescription: async () => {},
          setRemoteDescription: async function (this: { ontrack?: (event: unknown) => void }) {
            this.ontrack?.({ streams: [{}] });
          },
          close: () => {},
        }) as never,
        loudness: () => ({ level: () => 0, close: () => {} }),
        sound: () => ({ quiet: (on) => { quiet.push(on); }, close: () => {} }),
        frames: startFrames,
        now: () => at,
      };

      let holdNextCapture = false;
      let inFlightResolve: ((seen: Seen) => void) | null = null;
      const source = (): Promise<Seen> => {
        sourceCalls += 1;
        const call = sourceCalls;
        if (holdNextCapture && !inFlightResolve) {
          return new Promise<Seen>((resolve) => { inFlightResolve = resolve; });
        }
        return Promise.resolve({ file: new File([`frame-${call}`], `frame-${call}.png`) });
      };

      const about: LiveAbout = {
        ...(await client.fetchJson<LiveAbout>('', { method: 'GET' })),
        frameEveryMs: 25, // not-policy: scene frame cadence
      };
      const talk = startTalk({
        client: client as never,
        korean: false,
        about,
        source,
        changed: () => {},
        doors: { toHand: () => false, askAgent: async () => null },
      }, parts);

      try {
        await until('data channel open', () => onmessage !== null);
        onmessage!({ data: JSON.stringify({ type: 'session.started' }) });
        await until('video sender attached and first live frame sent', () => sender.track === videoTrack && networkSentFrames.length >= 2 && talk.view().lastFrame !== null);

        // C1: thumbnail matches the exact frame that left last on the network sender, without calling source again
        const lastSent = networkSentFrames[networkSentFrames.length - 1]!;
        const callsBeforeCheck = sourceCalls;
        assert.equal(talk.view().lastFrame?.src, pngOf(lastSent), 'C1: thumbnail must match the last frame sent on RTCRtpSender');
        assert.equal(sourceCalls, callsBeforeCheck, 'C1: reading thumbnail must not trigger a fresh source capture');

        // C2: pauseSeeing(true) stops frames immediately (including in-flight), detaches sender, and keeps voice going
        holdNextCapture = true;
        await until('next capture in flight', () => inFlightResolve !== null);
        const sentBeforePause = networkSentFrames.length;
        talk.pauseSeeing(true);
        assert.equal(talk.view().blind, 'paused', 'C2: blind state must be paused');
        assert.equal(talk.view().lastFrame, null, 'C2: thumbnail must clear on pause');
        inFlightResolve!({ file: new File(['frame-3'], 'frame-3.png') });
        await settle(80); // wait-reason: confirm 0 frames leave across multiple frame intervals while paused
        assert.equal(sender.track, null, 'C2: video sender track must be detached while paused');
        assert.equal(networkSentFrames.length, sentBeforePause, 'C2: 0 frames may leave on RTCRtpSender while paused');
        assert.equal(micTrack.enabled, true, 'C2: microphone track must stay enabled while seeing is paused');
        assert.equal(micStopped, 0, 'C2: microphone must not stop while seeing is paused');
        assert.deepEqual(quiet, [], 'C2: speaker output must not be muted while seeing is paused');

        // Voice continues while seeing is paused
        onmessage!({ data: JSON.stringify({ type: 'session.input_transcript.delta', delta: 'Can you still hear me?' }) });
        onmessage!({ data: JSON.stringify({ type: 'session.output_transcript.delta', delta: 'Yes, I hear you clearly.' }) });
        assert.ok(talk.view().heard.includes('Can you still hear me?'), 'C2: person voice transcript must continue while paused');
        assert.ok(talk.view().said.includes('Yes, I hear you clearly.'), 'C2: assistant voice transcript must continue while paused');

        // Explicit resume reattaches sender and sends fresh frames again
        talk.pauseSeeing(false);
        await until('video sender reattached and fresh frame sent after resume', () => sender.track === videoTrack && networkSentFrames.length > sentBeforePause && talk.view().lastFrame !== null);
        const resumedSent = networkSentFrames[networkSentFrames.length - 1]!;
        assert.equal(talk.view().blind, null, 'C2: blind state must clear after resume');
        assert.equal(talk.view().lastFrame?.src, pngOf(resumedSent), 'C1+C2: thumbnail must match the resumed sent frame');

        ctx.recorder.event('supervisors.goal-fu-recovery-a74adbe90931bbc38142-20328-proof', {
          seed: ctx.seed,
          sentBeforePause,
          sentAfterResume: networkSentFrames.length,
        });
        return { ok: true };
      } finally {
        talk.end();
        if (priorDoc) Object.defineProperty(globalThis, 'document', priorDoc);
        else delete (globalThis as { document?: unknown }).document;
        if (priorBitmap) Object.defineProperty(globalThis, 'createImageBitmap', priorBitmap);
        else delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
      }
    },
  },
];
