// EVERY-QUESTION-RINGS-THE-PHONE — a program asks through the common door of a running headquarters, and the owner answers on the phone. The server is the shipped
// entry in its own process; the gate, the key of the phone, the rounds of the notices, the lock of a notice and the finger are real. Played: what Apple and Pushcut answer,
// `tailscale whois`, the programs that ask, and the phone as a plain client with a key that signs.
import { strict as assert } from 'node:assert';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FingerAsk } from '../../../auth/finger-proof.js';
import { makePhoneInvite } from '../../../auth/phone-keys.js';
import { ensureAdminToken } from '../../../auth/token-store.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import type { NoticeAsk } from '../../../notices/notice-door.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';
import { gateOf } from './phone-key.js';

const CELL = 'EVERY-QUESTION-RINGS-THE-PHONE';
type Said = { status: number; body: any };
interface Notice { title: string; body?: string; tag?: string; data?: { silent?: boolean; kind?: string; ask?: NoticeAsk } }
const clock = (at: number): string => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Seoul' }).format(at);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A program of a running headquarters asks, the owner\'s phone rings, and the answer of the phone arrives in the program',
  async run(ctx) {
    const root = ctx.universeRoot, { login, gate, end } = gateOf(root, { phone_notices: 'on' }), owner = ensureAdminToken({ configDir: root });
    const env: Record<string, string | undefined> = { ...process.env, HOME: root, ELANOUS_CONFIG_DIR: undefined, ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_TOOL_CWD: root, SCENE_PORT: String(42_000 + (randomBytes(2).readUInt16BE() % 8_000)) };
    mkdirSync(join(root, '.elanous'), { recursive: true }); writeFileSync(join(root, '.elanous/pushcut.json'), JSON.stringify({ apiKey: 'made-up' }), { mode: 0o600 });
    const server = Bun.spawn([process.execPath, join(import.meta.dir, 'support/program-asks-daemon.ts')], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
    const own = createECDH('prime256v1'), secret = randomBytes(16), mine = own.generateKeys(), notices: Notice[] = [], blocks: string[] = [], pushcut: { title?: string; input?: string }[] = [];
    let port = 0, errors = '';
    /** Opens a notice as the phone does. */
    const open = (block: string): Notice => {
      const b = Buffer.from(block, 'base64url'), salt = b.subarray(0, 16), from = b.subarray(21, 86), sealed = b.subarray(86);
      const first = Buffer.from(hkdfSync('sha256', own.computeSecret(from), secret, Buffer.concat([Buffer.from('WebPush: info\0'), mine, from]), 32));
      const part = (what: string, bytes: number) => Buffer.from(hkdfSync('sha256', first, salt, Buffer.from(`Content-Encoding: ${what}\0`), bytes));
      const lock = createDecipheriv('aes-128-gcm', part('aes128gcm', 16), part('nonce', 12)); lock.setAuthTag(sealed.subarray(-16));
      const text = Buffer.concat([lock.update(sealed.subarray(0, -16)), lock.final()]);
      return JSON.parse(text.subarray(0, text.lastIndexOf(2)).toString('utf8')) as Notice;
    };
    void (async () => { let rest = ''; for await (const bytes of server.stdout) {
      const lines = (rest + Buffer.from(bytes).toString('utf8')).split('\n'); rest = lines.pop()!;
      for (const line of lines) { if (line.startsWith('@@ready ')) port = (JSON.parse(line.slice(8)) as { port: number }).port; if (line.startsWith('@@pushcut ')) pushcut.push(JSON.parse(line.slice(10)) as { title?: string; input?: string }); if (line.startsWith('@@apple ')) { const { block } = JSON.parse(line.slice(8)) as { block: string }; blocks.push(block); notices.push(open(block)); } }
    } })().catch((error: unknown) => { errors += String(error); });
    void (async () => { for await (const bytes of server.stderr) errors = (errors + Buffer.from(bytes).toString('utf8')).slice(-3_000); })();
    const until = async <T,>(what: string, look: () => T | undefined | false | Promise<T | undefined | false>, ms = 20_000): Promise<T> => {
      for (const last = Date.now() + ms;; await Bun.sleep(50)) { const got = await look(); if (got) return got; if (Date.now() > last || server.exitCode !== null) throw new Error(`not in time: ${what}`); }
    };
    try {
      await until('the server starts', () => port, 60_000);
      const home = `http://127.0.0.1:${port}`, say = async (url: string, headers: Record<string, string>, body?: unknown): Promise<Said> => {
        const r = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        return { status: r.status, body: await r.json().catch(() => null) };
      };
      const asOwner = { authorization: `Bearer ${owner}` };
      /** A program asks. What it gets back is what the person answered. */
      const asks = async (program: 'scene-confirm' | 'scene-question' | 'ask_user_question' | 'ask_owner', args: object): Promise<any> => { const { body } = await say(`${home}/v1/tools/${program}/call`, asOwner, { args }); assert.ok(body?.ok, JSON.stringify(body)); return body.result; };
      const settings = async (quiet: { on: boolean; from: string; to: string }) => assert.equal((await say(`${home}/v1/notices/settings`, asOwner, { computer: true, phone: true, quiet })).status, 200);

      // Before a phone is there everything is as it was: nobody is called, and silence is a no.
      const early = await asks('scene-confirm', { prompt: 'Too early?', timeoutMs: 500 }); assert.deepEqual([early.answer, early.channel, notices.length], [false, 'timeout', 0]);
      await until('Pushcut has it while no phone is there', () => pushcut.some((one) => one.title === 'Too early?'));

      // The phone comes while the server runs.
      const from = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' }, finger = fingerPhone();
      const { body: { token } } = await say(gate + PHONE_CLAIM_PATH, from, { code: makePhoneInvite({ dir: root, headquarters: true }).code, device: 'Duo', finger: finger.given }); assert.ok(token, 'the phone gets its key');
      const phone = { ...from, authorization: `Bearer ${token}`, 'user-agent': 'Elanous/12 CFNetwork/3860 Darwin/27.2.0' };
      assert.equal((await say(`${gate}/v1/push/subscribe`, phone, { subscription: { endpoint: `apple:${'0c'.repeat(32)}`, keys: { p256dh: mine.toString('base64url'), auth: secret.toString('base64url') } }, kind: 'phone', lang: 'ko', label: 'Duo', zone: 'Asia/Seoul' })).status, 201);
      const read = async (ask: NoticeAsk) => (await say(`${gate}/v1/graph-approvals/${ask.graphId}/${ask.runId}`, phone)).body.items as any[];
      const answer = (ask: NoticeAsk, decision: string, more: object = {}) => say(`${gate}/v1/graph-approvals/${ask.graphId}/${ask.runId}`, phone, { decision, nodeId: ask.nodeId, since: ask.since, owner: 'checked', ...more });

      // Night where the phone is: it stays silent, also after the program has given up.
      const now = Date.now(); await settings({ on: true, from: clock(now - 3_600_000), to: clock(now + 3_600_000) });
      const night = await Promise.all([1, 2, 3].map((n) => asks('scene-confirm', { prompt: `Now, at night ${n}?`, timeoutMs: 5_000 }))); assert.ok(night.every((one) => !one.answer && one.channel === 'timeout'), JSON.stringify(night));
      await settings({ on: false, from: '23:00', to: '08:00' }); assert.equal(notices.length, 0, 'the phone rang at night');

      // Five programs ask at the same time, and a seat, whose question is not the owner's.
      const removes = asks('ask_owner', { header: '정리', question: '오래된 사진을 모두 삭제할까요?', detail: '사진 214장' }); // as a script does, by the tool of the shipped server
      const lamp = asks('ask_owner', { question: '거실 등을 켤까요?', reversible: true });
      const letter = asks('scene-confirm', { prompt: '초안을 보관할까요?', timeoutMs: 60_000 });
      const colour = asks('ask_user_question', { questions: [{ id: 'colour', header: '색', question: '어느 색으로 할까요?', impact: 'low', options: [{ label: '파랑', description: '바다처럼' }, { label: '초록', description: '숲처럼' }, { label: '하양', description: '눈처럼' }] }] }); // as a script does, by the tool of the shipped server
      const elsewhere = asks('scene-confirm', { prompt: '회의실을 예약할까요?', requestId: 'scene-elsewhere', timeoutMs: 60_000 });
      const seat = asks('scene-confirm', { prompt: '자리의 물음', agentKind: 'seat', timeoutMs: 1_000 });
      const rung = await until('the phone rings for each', () => notices.length >= 5 && notices.slice());
      const words = JSON.stringify(rung); assert.ok(!/사진|거실|초안|파랑|회의실|정리|자리/u.test(words), `a notice says what the question is: ${words}`);
      assert.ok(rung.every((one) => one.data?.kind === 'event_rule_asks' && one.data.ask), words); assert.ok(!blocks.some((block) => Buffer.from(block, 'base64url').toString('utf8').includes('엘라누스')), 'Apple can read the notice');
      const byWords = new Map<string, { ask: NoticeAsk; item: any }>();
      for (const one of rung) { const ask = one.data!.ask!, [item] = await read(ask); assert.ok(item, 'the notice opens no question'); assert.deepEqual([item.nodeId, item.since, item.irreversible], [ask.nodeId, ask.since, ask.irreversible]); byWords.set(item.message, { ask, item }); }
      const of = (start: string) => { const found = [...byWords].find(([message]) => message.startsWith(start)); assert.ok(found, `${start} did not ring: ${[...byWords.keys()].join(' | ')}`); return { message: found[0], ...found[1] }; };

      // Deleting: only with the finger, and what is signed is what stands on the screen.
      const photos = of('정리'); assert.equal(photos.message, '정리\n오래된 사진을 모두 삭제할까요?\n사진 214장'); assert.equal(photos.item.irreversible, true);
      const refused = await answer(photos.ask, 'approved'); assert.equal(refused.status, 422); const sign = refused.body.ask as FingerAsk; assert.ok(sign.text.includes(photos.message));
      assert.equal((await answer({ ...photos.ask, since: '2020-01-01T00:00:00.000Z' }, 'approved', { finger: finger.yes(sign) })).status, 409, 'the answer to another question');
      assert.equal((await answer(photos.ask, 'approved', { finger: fingerPhone().yes(sign) })).status, 422, 'the finger of somebody else');
      const fresh = (await answer(photos.ask, 'approved')).body.ask as FingerAsk; assert.equal((await answer(photos.ask, 'approved', { finger: finger.yes(fresh) })).status, 200);
      const removed = await removes; assert.deepEqual([removed.answer, removed.by], ['yes', 'phone']);
      assert.equal((await answer(photos.ask, 'approved')).status, 409, 'one question is answered once'); assert.deepEqual(await read(photos.ask), []);

      // What can be taken back needs one press; what does not say so needs the finger, and its no is free.
      const light = of('거실'); assert.equal(light.item.irreversible, false); assert.equal((await answer(light.ask, 'approved')).status, 200); assert.equal((await lamp).answer, 'yes');
      const draft = of('초안'); assert.equal(draft.item.irreversible, true); assert.equal((await answer(draft.ask, 'approved')).status, 422); assert.equal((await answer(draft.ask, 'rejected')).status, 200);
      const kept = await letter; assert.deepEqual([kept.answer, kept.channel], [false, 'phone']);

      // Several answers: the pressed one arrives.
      const paint = of('어느'); assert.deepEqual(paint.item.choices.map((one: any) => one.key), ['파랑', '초록', '하양']); assert.ok(paint.message.includes('초록: 숲처럼'));
      assert.equal((await answer(paint.ask, 'approved', { choice: '검정' })).status, 409); assert.equal((await answer(paint.ask, 'approved')).status, 409);
      assert.equal((await answer(paint.ask, 'approved', { choice: '초록' })).status, 200); const painted = await colour; assert.deepEqual(JSON.parse(painted.output).answers, { colour: '초록' });

      // Answered on a page of the computer: the phone is told without a sound, and its answer counts no more.
      const room = of('회의실'), rings = notices.length; assert.equal((await say(`${home}/v1/hitl/callback/scene-elsewhere`, asOwner, { answer: true })).status, 200);
      const booked = await elsewhere; assert.deepEqual([booked.answer, booked.channel], [true, 'pwa']); assert.deepEqual(await read(room.ask), []); assert.equal((await answer(room.ask, 'rejected')).status, 409);
      await until('the phone hears that it is over', () => notices.slice(rings).some((one) => one.data?.silent));

      const inList = (start: string) => until(`${start} in the list`, async () => ((await say(`${gate}/v1/graph-approvals`, phone)).body.items as any[]).find((one) => one.message.startsWith(start)));
      // The sixth of the hour still rings: the three of the night were held back and have not rung.
      const loud = () => notices.filter((one) => !one.data?.silent).length; assert.equal(loud(), 5); const sixth = asks('scene-confirm', { prompt: '여섯째 물음', reversible: true, timeoutMs: 60_000 });
      await until('the sixth rings', () => loud() === 6); assert.equal((await answer(await inList('여섯째'), 'rejected')).status, 200); assert.equal((await sixth).answer, false);

      // Pushcut stays silent while the phone is there, unless a program asks for it by name; then its answer arrives.
      assert.ok(!pushcut.some((one) => /삭제|거실|초안|회의실/u.test(one.title ?? '')), JSON.stringify(pushcut));
      const byName = asks('scene-confirm', { prompt: '푸시컷으로만 묻기', delivery: 'pushcut', requestId: 'scene-by-name', timeoutMs: 60_000 });
      await until('Pushcut rings', () => pushcut.some((one) => one.title === '푸시컷으로만 묻기' && one.input === 'scene-by-name'));
      assert.equal((await say(`${home}/v1/hitl/callback/scene-by-name`, asOwner, { answer: true })).status, 200); const named = await byName; assert.deepEqual([named.answer, named.channel], [true, 'pushcut']);

      // A program that checks who said yes: the key of the phone that answered counts, the key of another phone does not, and an answer without a phone neither.
      const checked = async (prompt: string, only: string) => { const done = asks('scene-confirm', { prompt, only, reversible: true, requestId: `scene-${only}`, timeoutMs: 3_000 }), item = await inList(prompt); return { done, item }; };
      const right = await checked('이 폰만 답할 수 있어요', 'Duo'); assert.equal((await say(`${gate}/v1/graph-approvals/${right.item.graphId}/${right.item.runId}`, { ...phone, authorization: 'Bearer elp_nobody' }, { decision: 'approved' })).status, 401, 'an unknown key answers nothing');
      assert.equal((await answer(right.item, 'approved')).status, 200); const proven = await right.done; assert.deepEqual([proven.answer, proven.channel], [true, 'phone']);
      const wrong = await checked('다른 폰만 답할 수 있어요', 'Mini'); assert.equal((await answer(wrong.item, 'approved')).status, 200); assert.equal((await wrong.done).answer, false, 'the yes of another phone counted');
      const page = await checked('폰에서만 답할 수 있어요', 'Duo'); assert.equal((await say(`${home}/v1/hitl/callback/scene-Duo`, asOwner, { answer: true })).status, 200); assert.equal((await page.done).answer, false, 'a yes without the key of the phone counted');

      // Two questions of one run wait side by side, and each gets its own answer.
      const ofRun = (id: string) => asks('scene-question', { timeoutMs: 60_000, request: { runId: 'one-run', questions: [{ id, header: id, question: `${id} 물음`, impact: 'low', options: [{ label: '왼쪽', description: '' }, { label: '오른쪽', description: '' }] }] } });
      const firstOf = ofRun('처음'), one = await inList('처음 물음'), secondOf = ofRun('다음'), other = await inList('다음 물음'); assert.notEqual(one.runId, other.runId);
      assert.equal((await answer(one, 'approved', { choice: '왼쪽' })).status, 200, 'the second question of a run ended the first'); assert.equal((await answer(other, 'approved', { choice: '오른쪽' })).status, 200);
      assert.deepEqual([(await firstOf).result.answers, (await secondOf).result.answers], [{ 처음: '왼쪽' }, { 다음: '오른쪽' }]);

      // A script that is stopped takes its question with it, from the phone and from the page: nobody would hear the answer, and a late yes counts for nothing.
      const cards: { kind: string; detail?: { requestId?: string; prompt?: string } }[] = [], page_ = new AbortController(), stream = await fetch(`${home}/v1/events?topics=hitl.banner.`, { headers: asOwner, signal: page_.signal });
      void (async () => { let rest = ''; for await (const bytes of stream.body!) { const lines = (rest + Buffer.from(bytes).toString('utf8')).split('\n'); rest = lines.pop()!; for (const line of lines) if (line.startsWith('data:')) try { cards.push(JSON.parse(line.slice(5))); } catch { /* a beat */ } } })().catch(() => {});
      for (const [question, options, late] of [['떠난 프로그램의 물음', [{ label: '왼쪽' }, { label: '오른쪽' }], { answers: { answer: '왼쪽' } }], ['떠난 프로그램의 허락', undefined, true]] as const) {
        const stop = new AbortController(), begun = Date.now(), left = fetch(`${home}/v1/tools/ask_owner/call`, { method: 'POST', headers: { 'content-type': 'application/json', ...asOwner }, body: JSON.stringify({ args: { question, ...(options ? { options } : {}) } }), signal: stop.signal }).catch(() => null);
        const stays = asks('scene-confirm', { prompt: `곁에 있는 물음 ${late === true}`, requestId: `scene-stays-${late === true}`, timeoutMs: 60_000 }); // a question beside it keeps its card
        const orphan = await inList(question), card = await until('the card on the page', () => cards.find((one) => one.kind === 'hitl.banner.show' && one.detail?.prompt === question)), name = card.detail!.requestId!;
        await until('the card beside it', () => cards.some((one) => one.kind === 'hitl.banner.show' && one.detail?.requestId === `scene-stays-${late === true}`));
        assert.deepEqual([orphan.irreversible, orphan.choices?.length ?? 0], [true, options?.length ?? 0]); await Bun.sleep(Math.max(0, begun + 3_000 - Date.now())); // wait-reason: the script runs for three seconds
        stop.abort(); await left;
        await until('the question of a stopped script goes away from the phone', async () => (await read({ ...orphan })).length === 0, 3_000);
        await until('and from the page', () => cards.some((one) => one.kind === 'hitl.banner.cancel' && one.detail?.requestId === name), 3_000);
        assert.equal((await answer(orphan, 'approved', options ? { choice: '왼쪽' } : {})).status, 409, 'a late yes on the phone'); assert.equal((await say(`${home}/v1/hitl/callback/${name}`, asOwner, { answer: late })).status, 404, 'a late yes on the page');
        assert.ok(!cards.some((one) => one.kind === 'hitl.banner.cancel' && one.detail?.requestId === `scene-stays-${late === true}`), 'the question beside it lost its card');
        assert.equal((await say(`${home}/v1/hitl/callback/scene-stays-${late === true}`, asOwner, { answer: true })).status, 200); assert.equal((await stays).answer, true);
      }
      page_.abort();

      // The seventh in an hour does not ring; it waits in the list, and what a phone cannot ask at once is answered on the computer.
      assert.equal((await seat).answer, false); assert.equal(loud(), 6);
      const two = asks('scene-question', { timeoutMs: 60_000, request: { questions: [{ id: 'a', header: 'a', question: '첫째?', options: [{ label: '가', description: '' }, { label: '나', description: '' }] }, { id: 'b', header: 'b', question: '둘째?', options: [{ label: '다', description: '' }, { label: '라', description: '' }] }] } });
      const last = await until('the question in the list', async () => ((await say(`${gate}/v1/graph-approvals`, phone)).body.items as any[]).find((one) => one.message.startsWith('첫째?'))); assert.deepEqual(last.choices, []);
      await Bun.sleep(4_000); assert.equal(loud(), 6, 'the seventh question of the hour rang'); // wait-reason: longer than a notice needs to settle and go out
      assert.equal((await answer(last, 'rejected')).status, 200); assert.equal((await two).result.cancelled, true);
      return { ok: true };
    } catch (error) { return simWorldFailure(`${error instanceof Error ? error.stack ?? error.message : String(error)} · ${errors.slice(-1_500).replaceAll('\n', ' ⏎ ')}`, CELL);
    } finally { server.kill('SIGKILL'); await server.exited; end(); }
  },
}];
