import { browserParts, startTalk, type Parts, type TalkView } from '../../../../apps/pwa/src/lib/live-eyes/talk.js';
import { startFrames, type Seen } from '../../../../apps/pwa/src/lib/live-eyes/frames.js';

// source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts — patience for asynchronous setup.
const patience = 8000;
async function until(label: string, ready: () => boolean): Promise<void> {
  const end = Date.now() + patience;
  while (!ready()) {
    if (Date.now() >= end) throw new Error(`Timed out: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20)); // wait-reason: ICE, audio and decoded video arrive asynchronously
  }
}
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function gathered(pc: RTCPeerConnection): Promise<void> { await until('ICE gathering', () => pc.iceGatheringState === 'complete'); }

async function run(): Promise<void> {
  const port = Number(new URL(location.href).searchParams.get('stun'));
  check(Number.isInteger(port) && port > 0, 'local STUN port missing');
  const peer = () => new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
  const local = peer(), remote = peer(), audio = new AudioContext();
  const speech = await audio.decodeAudioData(await (await fetch('/voice.wav')).arrayBuffer());
  const playback = audio.createBufferSource(); playback.buffer = speech; playback.loop = true;
  const mic = audio.createMediaStreamDestination(); playback.connect(mic); playback.start(); await audio.resume();
  const source: number[] = [], toService: number[] = [], toPerson: number[] = [];
  const readers: ScriptProcessorNode[] = [], sinks: HTMLAudioElement[] = [];
  function listen(stream: MediaStream, samples: number[]): void {
    if (samples !== source) { const sink = new Audio(); sink.srcObject = stream; sink.volume = 0; sinks.push(sink); void sink.play(); }
    const node = audio.createScriptProcessor(2048, 1, 1); readers.push(node);
    audio.createMediaStreamSource(stream).connect(node); node.connect(audio.destination);
    node.onaudioprocess = (event) => { const values = event.inputBuffer.getChannelData(0); let sum = 0; for (const v of values) sum += v * v; samples.push(Math.sqrt(sum / values.length)); };
  }
  listen(mic.stream, source);
  let received: HTMLVideoElement | undefined, channel: RTCDataChannel | undefined;
  remote.ontrack = ({ track, streams }) => {
    const stream = streams[0] ?? new MediaStream([track]);
    if (track.kind === 'audio') listen(stream, toService);
    if (track.kind === 'video') { received = document.createElement('video'); received.autoplay = true; received.muted = true; received.srcObject = stream; void received.play(); }
  };
  remote.ondatachannel = ({ channel: opened }) => { channel = opened; opened.onopen = () => opened.send(JSON.stringify({ type: 'session.started' })); };
  let view: TalkView | undefined, pending: ((seen: Seen) => void) | undefined;
  const parts: Parts = {
    ...browserParts, microphone: async () => mic.stream, connection: () => local,
    frames: (_source, ms, changed) => startFrames(() => new Promise((resolve) => { pending = resolve; }), ms, changed),
    loudness: () => ({ level: () => 0, close() {} }),
    sound: (stream) => { listen(stream, toPerson); return { quiet() {}, close() {} }; },
  };
  const client = { fetchJson: async <T>(_: string, init?: RequestInit): Promise<T> => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { do?: string; sdp?: string };
    if (body.do === 'start') {
      await remote.setRemoteDescription({ type: 'offer', sdp: body.sdp });
      remote.addTrack(mic.stream.getAudioTracks()[0]!, mic.stream);
      await remote.setLocalDescription(await remote.createAnswer()); await gathered(remote);
      return { ok: true, id: 'test', sdp: remote.localDescription!.sdp, usd: 0, today: 0, limit: 10, seconds: 0 } as T;
    }
    return { on: true, usd: 0, today: 0, limit: 10, seconds: 0 } as T;
  } };
  const talk = startTalk({ client: client as never, korean: false, about: { can: true, today: 0, limit: 10, perMinute: 1, frameEveryMs: 10 }, source: async () => ({ why: 'failed' }), doors: { toHand: () => false, askAgent: async () => null }, changed: (next) => { view = next; } }, parts);
  const give = async (color: string): Promise<void> => {
    await until('capture requested', () => !!pending);
    const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 128;
    const paint = canvas.getContext('2d')!; paint.fillStyle = color; paint.fillRect(0, 0, 128, 128);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('PNG capture failed')), 'image/png'));
    const take = pending!; pending = undefined; take({ file: new File([blob], 'frame.png', { type: 'image/png' }) });
  };
  const pixel = (image: CanvasImageSource): number[] => {
    const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
    const paint = canvas.getContext('2d')!; paint.drawImage(image, 0, 0, 1, 1); return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  // source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts — the encoder may alter RGB values.
  const close = (a: number[], b: number[]): boolean => a.length === 3 && b.length === 3 && a.every((n, i) => Math.abs(n - b[i]!) < 30);
  const thumbnail = async (): Promise<number[]> => { const img = new Image(); img.src = view!.lastFrame!.src; await img.decode(); return pixel(img); };
  const frame = async (color: string, expected: number[]): Promise<void> => {
    const end = Date.now() + patience;
    while (!received || received.readyState < 2 || !close(pixel(received), expected)) {
      check(Date.now() < end, `Timed out: received image ${color}`);
      await give(color);
      await new Promise((resolve) => setTimeout(resolve, 250)); // wait-reason: let the encoder and receiver deliver the requested image; source: src/ux-sim/sim-world/desktop/LIVE-EYES-TALK.ts
    }
    await until('thumbnail', () => !!view?.lastFrame);
    check(close(await thumbnail(), expected), 'thumbnail is not the expected image');
    check(close(await thumbnail(), pixel(received!)), 'thumbnail differs from the last received image');
  };
  // Compare the envelope of a speech recording after lossy encoding with the original, allowing network delay.
  const correlation = (reference: number[], heard: number[]): number => {
    const sample = heard.slice(-32); if (sample.length < 32 || reference.length < 64) return -1;
    let best = -1;
    for (let start = 0; start + sample.length <= reference.length; start++) {
      const part = reference.slice(start, start + sample.length), a = part.reduce((x, y) => x + y, 0) / part.length, b = sample.reduce((x, y) => x + y, 0) / sample.length;
      let cross = 0, aa = 0, bb = 0;
      for (let i = 0; i < sample.length; i++) { const x = part[i]! - a, y = sample[i]! - b; cross += x * y; aa += x * x; bb += y * y; }
      if (aa > 0 && bb > 0) best = Math.max(best, cross / Math.sqrt(aa * bb));
    }
    return best;
  };
  const speechCheck = (label: string): void => {
    const person = correlation(source, toService), answer = correlation(source, toPerson);
    check(person > 0.55 && answer > 0.55, `${label}: recorded speech did not arrive in both directions (${person.toFixed(2)}, ${answer.toFixed(2)}; peaks ${Math.max(...source).toFixed(4)}/${Math.max(...toService).toFixed(4)}/${Math.max(...toPerson).toFixed(4)})`);
  };
  try {
    await until('talk connected', () => view?.phase === 'on' && channel?.readyState === 'open');
    await until('video attached', () => local.getSenders().some((s) => s.track?.kind === 'video'));
    await frame('#e52224', [229, 34, 36]);
    await frame('#2050e0', [32, 80, 224]);
    await until('speech received', () => source.length >= 160 && toService.length >= 100 && toPerson.length >= 100);
    try { speechCheck('before pause'); } catch (error) { const stats: unknown[] = []; for (const pc of [local, remote]) (await pc.getStats()).forEach((s) => { if (s.kind === 'audio' && (s.type === 'inbound-rtp' || s.type === 'outbound-rtp' || s.type === 'media-source')) stats.push({ type: s.type, packetsSent: s.packetsSent, packetsReceived: s.packetsReceived, audioLevel: s.audioLevel, totalAudioEnergy: s.totalAudioEnergy }); }); throw new Error(`${String(error)} stats=${JSON.stringify(stats)}`); }
    const sender = local.getTransceivers().find((t) => t.receiver.track.kind === 'video')!.sender;
    const count = async (): Promise<number> => { let n = -1; (await local.getStats()).forEach((s) => { if (s.type === 'outbound-rtp' && s.kind === 'video') n = s.framesSent; }); return n; };
    await until('in-flight capture requested', () => !!pending);
    const before = await count(); check(before >= 0, 'video frame statistics unavailable');
    const sourceAt = source.length, serviceAt = toService.length, personAt = toPerson.length;
    talk.pauseSeeing(true); talk.pauseSeeing(true);
    await give('#f0b020');
    await until('video detached', () => sender.track === null);
    await until('speech continues during pause', () => source.length >= sourceAt + 50 && toService.length >= serviceAt + 40 && toPerson.length >= personAt + 40);
    const after = await count(); check(after === before, `video frames transmitted during pause: ${before} -> ${after}`);
    speechCheck('during pause');
    check(view?.blind === 'paused' && view.lastFrame === null, 'pause did not clear thumbnail');
    const resumedServiceAt = toService.length, resumedPersonAt = toPerson.length;
    talk.pauseSeeing(false);
    await until('video reattached', () => !!sender.track);
    await frame('#20d040', [32, 208, 64]);
    check(await count() > before, 'no video transmitted after explicit resume');
    check(view?.phase === 'on', 'talk ended after resume');
    await until('speech continues after resume', () => toService.length >= resumedServiceAt + 40 && toPerson.length >= resumedPersonAt + 40);
    speechCheck('after resume');
  } finally { talk.end(); playback.stop(); for (const node of readers) node.disconnect(); for (const sink of sinks) { sink.pause(); sink.srcObject = null; } local.close(); remote.close(); await audio.close(); }
}
(window as unknown as { proof: Promise<void> }).proof = run();
