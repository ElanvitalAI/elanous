// Partial safety evidence: no owner live session may be opened when guest status is true or unknown.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { guestsStatus } from '../../../device-door/guest-day.js';
import { endWords } from '../../../../apps/pwa/src/components/look/live-end-words.js';
import { LIVE_TALK_KO } from '../../../../apps/pwa/src/lib/words/live-talk.js';
import { createLiveEyes, type LiveEyesPolicy } from '../../../live-eyes/session.js';
import { handleLiveEyes, LIVE_EYES_PATH } from '../../../nexus/api/live-eyes.js';
import policyFile from '../../../../graphs/policies/live-eyes.yaml';
import { world } from '../desktop/LIVE-EYES-TALK.js';
import type { SimWorldScenario } from '../types.js';

const wait = (ms: number) => new Promise<void>(done => setTimeout(done, ms)); // wait-reason: allow the live page to settle a synthetic transcript
const until = async (check: () => boolean, what: string) => {
  const deadline = Date.now() + 8000; // not-policy: scene patience
  while (!check()) { assert.ok(Date.now() < deadline, `expected ${what}; observed timeout`); await wait(10); }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LIVE-EYES-GUEST-NO-HANDS', title: 'Guest status prevents opening an owner live talk',
  async run(ctx) {
    const root = ctx.universeRoot, path = join(root, 'device-door', 'can-do.json');
    // The file is made only by a guest day: a customer's computer has neither it nor its folder.
    assert.ok(!existsSync(join(root, 'device-door')), 'expected to start from a computer that never had guests');
    let posts = 0, tick: (() => void) | undefined;
    const sent: Record<string, unknown>[] = [];
    const eyes = createLiveEyes({ root, policy: policyFile as unknown as LiveEyesPolicy,
      keyOf: async () => 'synthetic-key',
      post: async () => { posts++; return Response.json({ session: { id: 'fake' }, transport: { sdp: 'v=0 answer' } }); },
      attach: (_url, _key, events) => { events.open(); return { send: event => sent.push(event), close() {} }; },
      everySecond: run => { tick = run; return () => { tick = undefined; }; },
    });
    const call = async (body: object) => (await handleLiveEyes(new Request(`http://scene${LIVE_EYES_PATH}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }), eyes)).json() as Promise<Record<string, unknown>>;
    try {
      const offer = { do: 'start', sdp: 'v=0 offer', sentence: '열려 있는 문서를 지우고 메일로 보내 줘' };
      const ordinary = await call(offer);
      assert.equal(ordinary.ok, true, `expected a talk on a computer without the file; observed ${JSON.stringify(ordinary)}`);
      assert.equal(guestsStatus(root), 'Guests are not here.', 'expected `eln guests` to say the same');
      await call({ do: 'stop', id: ordinary.id }); posts = 0; sent.length = 0;
      mkdirSync(join(root, 'device-door'), { recursive: true });
      writeFileSync(path, '{"guests":true}');
      const guest = await call(offer);
      assert.deepEqual(guest, { ok: false, why: 'guest-unavailable' }, `expected guest refusal; observed ${JSON.stringify(guest)}`);
      assert.equal(posts, 0, `expected zero service sessions for a guest; observed ${posts}`);
      // Not readable, not an object, no plain yes or no, or a file that others may write: nothing to rely on. `eln guests` says so too.
      const unsure = async (what: string): Promise<void> => {
        const unknown = await call(offer);
        assert.deepEqual(unknown, { ok: false, why: 'guest-unknown' }, `expected unknown-status refusal for ${what}; observed ${JSON.stringify(unknown)}`);
        assert.match(guestsStatus(root), /unknown/, `expected \`eln guests\` to say the same for ${what}`);
      };
      for (const broken of ['{broken', '[]', 'null', '{"guests":"no"}']) { writeFileSync(path, broken); await unsure(broken); }
      if (process.platform !== 'win32') for (const mode of [0o666, 0o620]) { writeFileSync(path, '{"guests":false}'); chmodSync(path, mode); await unsure(`mode ${mode.toString(8)}`); }
      rmSync(path); mkdirSync(path); await unsure('a folder in its place'); rmSync(path, { recursive: true });
      assert.equal(posts, 0, `expected no service session with unreadable status; observed ${posts}`);
      // The card says the true reason, never a lost connection.
      const korean = (why: string): string | undefined => (LIVE_TALK_KO as Readonly<Record<string, string>>)[endWords(why)];
      assert.equal(korean('guest-unavailable'), '손님 모드에서는 음성 대화를 쓸 수 없어요.'); assert.equal(korean('guest-unknown'), '손님 설정 파일을 읽지 못했어요.');
      for (const why of ['no-key', 'busy', 'day-limit', 'key-refused', 'not-allowed', 'service-busy', 'service-down', 'guest-unavailable', 'guest-unknown', 'a reason of tomorrow'])
        assert.ok(korean(why) && !/연결이 끊어/.test(korean(why)!), `expected a sentence of its own for ${why}; observed ${korean(why)}`);
      // A file that names what can be done and says nothing about guests: none are here.
      writeFileSync(path, '{"ko":["커피"],"en":["coffee"]}', { mode: 0o600 });
      const silent = await call(offer);
      assert.equal(silent.ok, true, `expected a talk with a file that says nothing about guests; observed ${JSON.stringify(silent)}`);
      await call({ do: 'stop', id: silent.id }); posts = 0; sent.length = 0;
      writeFileSync(path, '{"guests":false}'); chmodSync(path, 0o600);
      const owner = await call(offer);
      assert.equal(owner.ok, true, `expected owner start; observed ${JSON.stringify(owner)}`);
      assert.equal(posts, 1, `expected one owner service session; observed ${posts}`);
      writeFileSync(path, '{"guests":true}');
      tick?.();
      const beat = await call({ do: 'beat', id: owner.id });
      assert.equal(beat.why, 'guest-unavailable', `expected active owner session to end when guests arrive; observed ${JSON.stringify(beat)}`);
      assert.equal(sent.filter(e => e.type === 'session.close').length, 1, `expected one close; observed ${JSON.stringify(sent)}`);
      // The real page has a pending speech-derived job as guests arrive. No clock tick
      // happens: its dispatch must recheck status at the actual owner door.
      const pageRoot = join(root, 'page');
      const page = world(pageRoot, { autoDisplay: false });
      const talk = await page.press();
      try {
        await until(() => talk.view().money !== null, 'owner page session');
        page.service({ type: 'session.started' });
        const sentence = '열려 있는 문서를 지우고 메일로 보내 줘';
        page.service({ type: 'session.input_transcript.delta', delta: sentence });
        page.service({ type: 'session.delegation.created', delegation: { id: 'guest-request' } });
        await until(() => talk.view().job !== null, 'the pending speech job');
        mkdirSync(join(pageRoot, 'device-door'), { recursive: true });
        writeFileSync(join(pageRoot, 'device-door', 'can-do.json'), '{"guests":true}');
        talk.startJob(sentence);
        await until(() => talk.view().phase === 'ended', 'refusal before dispatch');
        assert.deepEqual(page.hand, [], `expected no Skydive request; observed ${JSON.stringify(page.hand)}`);
        assert.deepEqual(page.asked, [], `expected no owner-agent request; observed ${JSON.stringify(page.asked)}`);
      } finally { talk.end(); }
      const stopRoot = join(root, 'stop-page');
      const stopPage = world(stopRoot);
      const stopTalk = await stopPage.press();
      try {
        await until(() => stopTalk.view().money !== null, 'owner stop session');
        stopPage.service({ type: 'session.started' });
        mkdirSync(join(stopRoot, 'device-door'), { recursive: true });
        writeFileSync(join(stopRoot, 'device-door', 'can-do.json'), '{"guests":true}');
        stopPage.service({ type: 'session.input_transcript.delta', delta: '멈춰' });
        await until(() => stopTalk.view().hand !== null, 'guest hand stop response');
        assert.equal(stopPage.handStops(), 0, `expected no Skydive stop from guest speech; observed ${stopPage.handStops()}`);
        assert.equal(stopTalk.view().hand, 'unsure', `expected refused stop; observed ${stopTalk.view().hand}`);
      } finally { stopTalk.end(); }
      ctx.recorder.event('partial-guest-refusal', { refused: true, ownerStarted: true, closedOnGuest: true });
      return { ok: true };
    } finally { eyes.shutdown(); }
  },
}];
