import { expect, test } from 'bun:test';
import { startTalk, type Parts } from './talk';

test.each([false, true])('sends the blind state when the channel opens before a picture (first frame reported: %s)', async (reported) => {
  const sent: Record<string, unknown>[] = [];
  const channel = { readyState: 'connecting', onopen: null as (() => void) | null, onmessage: null, send: (text: string) => sent.push(JSON.parse(text)) };
  const track = { stop() {} };
  let change: Parameters<Parts['frames']>[2] | undefined;
  const sender = { track: null, replaceTrack: async () => {} };
  const line = { addTrack() {}, addTransceiver: () => ({ sender }), createDataChannel: () => channel,
    iceGatheringState: 'complete', localDescription: { sdp: 'offer' }, createOffer: async () => ({}),
    setLocalDescription: async () => {}, setRemoteDescription: async () => {}, getSenders: () => [sender], close() {} };
  const parts: Parts = {
    microphone: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) as never,
    connection: () => line as never,
    loudness: () => ({ level: () => 0, close() {} }), sound: () => ({ quiet() {}, close() {} }),
    frames: (_source, _ms, changed) => { change = changed; if (reported) changed({ why: 'private' }); return { track: track as never, last: () => null, pause(on) { if (on) changed('paused'); }, stop() {} }; }, now: Date.now,
  };
  const talk = startTalk({ client: { fetchJson: async () => ({ ok: true, id: 'one', sdp: 'answer' }) as never }, korean: false,
    about: { can: true, today: 0, limit: Number.POSITIVE_INFINITY, perMinute: 0, frameEveryMs: 1000 }, source: async () => ({ why: 'private' }), // not-policy: synthetic session settings
    doors: { toHand: () => false, askAgent: async () => null }, changed() {} }, parts);
  try {
    for (let i = 0; i < 20 && !channel.onopen; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    if (reported) {
      for (let i = 0; i < 20 && talk.view().blind !== 'private'; i++) await new Promise((resolve) => setTimeout(resolve, 1));
      expect(talk.view().blind).toBe('private');
    }
    expect(channel.onopen).not.toBeNull();
    channel.readyState = 'open'; channel.onopen?.();
    expect(sent.some((event) => event.type === 'session.instructions.append' && String(event.content).includes('You see nothing at the moment'))).toBe(true);
    for (let i = 0; i < 20 && !change; i++) await new Promise((resolve) => setTimeout(resolve, 1));
    expect(change).toBeDefined();
    const picture = { file: new File(['new'], 'page.png', { type: 'image/png' }) };
    change!(picture);
    expect(sent.at(-1)?.content).toBe('You see the window again. Speak only of what the newest picture shows.');
    talk.pauseSeeing(true);
    expect(sent.at(-1)?.content).toContain('Do not answer from earlier pictures');
    const count = sent.length;
    talk.pauseSeeing(true);
    expect(sent).toHaveLength(count);
    talk.pauseSeeing(false);
    change!(picture);
    expect(sent.at(-1)?.content).toBe('You see the window again. Speak only of what the newest picture shows.');
    if (!reported) {
      for (const id of ['1', '2', '3', '4', '5']) change!({ ...picture, view: { id, title: id === '5' ? 'alice@example.com' : 'Old page' } });
      await new Promise((resolve) => setTimeout(resolve, 2100)); // wait-reason: observe the two-second coalescing window
      const notices = sent.filter((event) => String(event.content).startsWith('The view changed'));
      expect(notices.map((event) => event.content)).toEqual(['The view changed. Use only the newest picture, not earlier pictures.']);
    }
  } finally { talk.end(); }
});
