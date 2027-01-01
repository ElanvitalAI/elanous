// 12-29 and 12-30: the server wrote «this seat still listens» every few seconds and waited for the disk; one rename held every phone, page and terminal for up to
// 3.4 s, seven times in a day. The real mail stream with 30 seats and a disk that takes 300 ms for each write. Stand-ins: the write and the keepalive's timer.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHqMailStreamServer, HQ_MAIL_STREAM_PATH } from '../../../kit/remote-hand/hq-mail-stream.js';
import { liveHqMailPolicy } from '../../../kit/remote-hand/hq-mail-policy.js';
import type { SimWorldScenario } from '../types.js';

const SEATS = Array.from({ length: 30 }, (_, i) => `TC-H-${i + 1}`);
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MAIL-STREAM-WRITES-ASIDE', title: 'A slow disk under the mail stream holds nobody up, and the last state is what stands',
  async run({ recorder }) {
    let now = 1_000, together = 0, most = 0, fail = false; const beats = new Set<() => void>(), written: string[] = [], said: string[] = [];
    const server = createHqMailStreamServer({
      read: seat => ({ seat, messages: [] }), watchBell: () => () => {}, policy: liveHqMailPolicy, log: event => { said.push(event); },
      presence: { root: '/nowhere', now: () => now, authorize: () => true,
        write: async (_path, text) => { together++; most = Math.max(most, together); await new Promise(done => setTimeout(done, 300)); together--; if (fail) { fail = false; throw new Error('disk full'); } written.push(text); } },
      schedule: { set: () => null, clear: () => {}, every: fn => { beats.add(fn); return fn; }, cancel: fn => { beats.delete(fn as () => void); } },
    });
    const at = performance.now();
    const streams = SEATS.map(seat => server.handle(new Request(`http://localhost${HQ_MAIL_STREAM_PATH}?seat=${seat}`)).body!);
    for (now = 1_001; now < 1_020; now++) for (const beat of beats) beat();
    assert.ok(performance.now() - at < 250, `600 beats waited for the disk: ${Math.round(performance.now() - at)} ms`);
    await server.presenceWritten();
    assert.equal(most, 1, 'two writes at the same time could land in the wrong order'); assert.ok(written.length <= 3, `beats that come together share a write: ${written.length}`);
    assert.deepEqual(JSON.parse(written.at(-1)!), Object.fromEntries(SEATS.map(seat => [seat, 1_019])), 'every seat with its last beat');
    fail = true; for (const beat of beats) beat(); await server.presenceWritten(); assert.ok(said.includes('presence-write-failed'));
    await Promise.all(streams.slice(1).map(s => s.cancel())); await server.presenceWritten(); assert.deepEqual(Object.keys(JSON.parse(written.at(-1)!)), ['TC-H-1'], 'a failed write is said, and the next one stands');
    await streams[0]!.cancel(); await server.presenceWritten(); assert.equal(written.at(-1), '{}\n', 'nobody listens');
    assert.doesNotMatch(readFileSync(new URL('../../../kit/remote-hand/hq-mail-stream.ts', import.meta.url), 'utf8'), /(?:writeFile|rename|append(?:File)?|fsync)Sync|writeInboxBeatAtomic/u, 'nothing in the stream writes the waiting way');
    recorder.event('mail-stream.aside', { seats: SEATS.length }); return { ok: true };
  },
}];
