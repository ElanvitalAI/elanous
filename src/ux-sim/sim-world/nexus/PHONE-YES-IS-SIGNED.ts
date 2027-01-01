// The real listener, gate, key file, chat server and the real doors of decisions, runs, rooms and workflows. Made up: the secure chip of the phone (a P-256 key),
// `tailscale whois`, the tool and the plain clients.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { askFinger, takeFinger, type FingerAsk } from '../../../auth/finger-proof.js';
import { endPhone, listPhones, makePhoneInvite } from '../../../auth/phone-keys.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { handleDecisions } from '../../../nexus/api/decisions-route.js';
import { handleGraphApprovals } from '../../../nexus/api/graph-approvals.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { registerApproval } from '../../../nexus/api/workflow-approvals.js';
import { handleWorkflowApprovalApprove } from '../../../nexus/api/workflows.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { roomsDecisions } from '../../../rooms/room-decisions.js';
import { createRoomLedger } from '../../../rooms/room-ledger.js';
import { readRoomsPolicy } from '../../../rooms/room-policy.js';
import { createRoomsApi } from '../../../rooms/rooms-api.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { fingerPhone } from './finger-phone.js';
import { chat, chatWorld, until } from './PHONE-CHAT-YES-IS-REFUSED-HERE.js';
import { gateOf } from './phone-key.js';

const APP = 'Elanous/8 CFNetwork/3860 Darwin/27.2.0';
const claim = async (base: string, body: object, headers: Record<string, string> = {}) => {
  const r = await fetch(base + PHONE_CLAIM_PATH, { method: 'POST', headers, body: JSON.stringify({ device: 'iPhone', ...body }) });
  return { status: r.status, ...await r.json() as { token?: string; error?: string; message?: string } };
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-YES-IS-SIGNED',
  title: 'A phone with its owner\'s finger key says yes to what cannot be undone only with one signature for one question; without it there is always a way out',
  async run(ctx) {
    const root = ctx.universeRoot, w = await chatWorld(root), open: { close(): void }[] = [];
    try {
      // The phone brings its finger key with the QR. A key it cannot prove uses up nothing.
      const finger = fingerPhone(), other = fingerPhone(), invite = makePhoneInvite({ dir: root });
      assert.deepEqual([(await claim(w.own, { code: invite.code, finger: { key: finger.given.key, signature: other.given.signature } })).error], ['bad-key']);
      const key = (await claim(w.own, { code: invite.code, finger: finger.given })).token!; assert.ok(key);
      const mine = listPhones({ dir: root })[0]!; assert.equal(mine.finger, true); assert.ok(!JSON.stringify(mine).includes(finger.given.key), 'the list shows that there is a key, not the key');
      const second = (await claim(w.own, { code: makePhoneInvite({ dir: root }).code, finger: other.given })).token!;

      // Chat.
      const phone = await chat(w.own, key), beside = await chat(w.own, second); open.push(phone, beside);
      const { sessionId } = await phone.call('session/new', { cwd: root, mcpServers: [] }) as { sessionId: string };
      await beside.call('session/load', { sessionId, cwd: root, mcpServers: [] });
      const turn = (command: string) => { w.nextCommand(command); const from = phone.asks.length, theirs = beside.asks.length; const done = phone.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'go' }], _meta: { elanous: { chatWidgets: true } } });
        void done.catch(() => undefined); return { done, ask: (n: number) => until(() => phone.asks[from + n], `question ${n} on the phone: ${command}`), theirs: (n: number) => until(() => beside.asks[theirs + n], `question ${n} on the other phone`) }; };
      const one = turn('rm old-photos.txt'); phone.say(await one.ask(0), 'allow_once');
      const sign = (await one.ask(1)).finger!; assert.ok(sign.help.includes('새 판') && sign.help.includes('QR') && sign.help.includes('컴퓨터에서 답'), 'an app that cannot sign says the three ways out'); assert.ok(sign.text.includes('rm old-photos.txt') && sign.text.includes('Bash'), 'the app gets the tool and the whole command');
      // A page that shows other words than the computer's gets a signature that counts for nothing.
      phone.say(await one.ask(1), 'allow_once', finger.yes({ ...sign, text: sign.text.replace('old-photos.txt', 'nothing') }));
      const again = (await one.ask(2)).finger!; assert.notEqual(again.number, sign.number);
      // The number of this phone, signed by another phone.
      beside.say(await one.theirs(0), 'allow_once', other.yes(again)); await one.theirs(1); assert.deepEqual(w.ran, []);
      // That try used the number up; the next one is good, once.
      phone.say(await one.ask(2), 'allow_once', finger.yes(again)); const good = (await one.ask(3)).finger!; assert.deepEqual(w.ran, []);
      const used = finger.yes(good); phone.say(await one.ask(3), 'allow_once', used); await one.done; assert.deepEqual(w.ran, ['rm old-photos.txt']);
      const two = turn('rm old-photos.txt'); phone.say(await two.ask(0), 'allow_once', used); await two.ask(1); assert.equal(w.ran.length, 1, 'one yes is one time');
      phone.say(await two.ask(1), 'reject_once'); await two.done; assert.equal(w.ran.length, 1);

      // An old number.
      const q = { kind: 'chat' as const, id: 'x', answer: 'yes', text: 'rm -rf x' }, minute = 60_000, late = askFinger(mine.id, q, Date.now() - 3 * minute), intime = askFinger(mine.id, q, Date.now() - minute);
      assert.deepEqual([takeFinger(mine.id, q, finger.yes(late), { dir: root }), takeFinger(mine.id, q, finger.yes(intime), { dir: root })], [false, true]);

      // Every other door: «the app has checked» counts for nothing from this phone; the signed yes does, once.
      const post = (path: string, body: object, as = key) => new Request(`http://x${path}`, { method: 'POST', headers: { 'user-agent': APP, authorization: `Bearer ${as}` }, body: JSON.stringify({ owner: 'checked', ...body }) });
      const ledger = new DecisionLedger({ stateDir: root, resolveVersion: () => ({ released: null, dev: null, codename: null }) as never, postDecisionNotice: () => 0 });
      const card = () => ledger.raise({ title: '이번 달 요금', category: 'money', scqa: { s: '상황', c: '문제' }, options: [{ key: 'a', label: '결제', consequence: '돈이 나간다' }, { key: 'b', label: '보류', consequence: '안 한다', refuses: true }],
        recommendation: { skipped: true, reason: '사람 판단' }, raisedBy: { agent: 'scene' }, crossCheckSkipped: 'scene' }).id;
      const doors: { name: string; words: string; ask(finger?: object): Promise<Response> }[] = [];
      const pay = card(); doors.push({ name: 'decision', words: '돈이 나간다', ask: async (f) => (await handleDecisions(post(`/v1/decisions/${pay}/decide`, { choice: 'a', finger: f }), { ledger, authorize: () => true }))! });
      const graphId = 'scene-graph', nodeId = 'ask', runs = join(root, 'graph-runs', graphId); mkdirSync(runs, { recursive: true });
      const run = { graphId, runId: 'r1', status: 'awaiting-approval', path: [nodeId], executed: 0, nodes: [], input: {}, pending: { nodeId, message: '오래된 파일을 모두 삭제할까요?', since: '2026-12-29T00:00:00Z' } };
      writeFileSync(join(runs, 'r1.json'), JSON.stringify(run)); let decided = 0;
      doors.push({ name: 'graph', words: '모두 삭제', ask: (f) => handleGraphApprovals(post('/v1/graph-approvals/scene-graph/r1', { decision: 'approved', finger: f }), { root, authorize: () => true, authReason: () => 'temp-token', decide: (() => { decided += 1; }) as never }) });
      const policy = readRoomsPolicy(), rooms = createRoomLedger({ dir: join(root, 'rooms'), policy }), me = { kind: 'human' as const, address: 'human:me' as const, name: 'Me', spaces: ['org:acme'] }, bot = { kind: 'agent' as const, address: 'seat:TC' as const };
      const room = rooms.createRoom(me as never, { space: 'org:acme', title: 'Room' } as never); assert.ok(room.ok); rooms.invite(me as never, room.value.id, 'seat:TC');
      const fee = card(), line = rooms.post(bot as never, room.value.id, { body: '색을 고를까요?', card: { options: [{ key: 'a', label: '결제' }, { key: 'b', label: '보류' }], decisionRef: fee } } as never); assert.ok(line.ok);
      const api = createRoomsApi({ ledger: rooms, policy, authenticate: () => ({ principal: me as never, operator: true }), decisions: roomsDecisions(ledger) } as never);
      doors.push({ name: 'room', words: '돈이 나간다', ask: async (f) => (await api.handle(post(`/v1/rooms/${room.value.id}/cards/${line.value.message.id}`, { choice: 'a', finger: f })))! });
      const flow = registerApproval('flow-1', '거래처에 메일을 보낼까요?'); doors.push({ name: 'workflow', words: '메일을 보낼까요', ask: (f) => handleWorkflowApprovalApprove(post('/v1/workflows/runs/flow-1/approve', { finger: f }), 'flow-1', { bearerToken: w.key } as never) });
      for (const door of doors) {
        const said = await door.ask(), body = await said.json() as { ask: FingerAsk; error: string; message?: string }; assert.ok([403, 422].includes(said.status), `${door.name} took the word of the app (${said.status})`);
        assert.ok(body.ask.text.includes(door.words), `${door.name} does not say what it is about`); assert.ok(`${body.error}${body.message ?? ''}`.includes('컴퓨터에서'), `${door.name} names no way out`);
        const changed = await door.ask(finger.yes({ ...body.ask, text: 'ok' })); assert.ok(changed.status >= 400, door.name);
        assert.equal((await door.ask(other.yes(((await changed.json()) as { ask: FingerAsk }).ask))).ok, false, door.name);
        const fresh = (await (await door.ask()).json() as { ask: FingerAsk }).ask, proof = finger.yes(fresh); assert.equal((await door.ask(proof)).status, 200, `${door.name} refused the signed yes`);
        assert.equal((await door.ask(proof)).ok, false, `${door.name} took one signature twice`);
      }
      // One key of a choice that now leads somewhere else: what was signed for the old result opens nothing.
      const choices = (exit: string) => [{ key: 'go', exit }, { key: 'later', exit: 'wait' }, { key: 'no', exit: 'rejected' }], pick = (more: object = {}) => handleGraphApprovals(post(`/v1/graph-approvals/${graphId}/r2`, { decision: 'approved', choice: 'go', ...more }), { root, authorize: () => true, authReason: () => 'temp-token', decide: (() => { decided += 1; }) as never });
      const asks = (exit: string) => writeFileSync(join(runs, 'r2.json'), JSON.stringify({ ...run, runId: 'r2', pending: { ...run.pending, choices: choices(exit) } }));
      asks('delete-one'); const small = (await (await pick()).json() as { ask: FingerAsk }).ask; assert.ok(small.text.includes('delete-one'));
      asks('delete-everything'); const wide = await pick({ finger: finger.yes(small) }); assert.equal(wide.ok, false, 'the old yes opened another result'); assert.equal(decided, 1);
      const seen = (await wide.json() as { ask: FingerAsk }).ask; assert.ok(seen.text.includes('delete-everything')); assert.equal((await pick({ finger: finger.yes(seen) })).status, 200); assert.equal(decided, 2);
      await flow; assert.deepEqual([ledger.show(pay).choice, ledger.show(fee).choice], ['a', 'a']);
      const no = card(); assert.equal((await handleDecisions(post(`/v1/decisions/${no}/decide`, { choice: 'b' }), { ledger, authorize: () => true }))!.status, 200, 'a no stays free');

      // An ended phone: its line closes and a signature it still makes counts for nothing.
      const last = turn('rm old-films.txt'); phone.say(await last.ask(0), 'allow_once'); const kept = (await last.ask(1)).finger!; endPhone(mine.id, { dir: root });
      phone.say(await last.ask(1), 'allow_once', finger.yes(kept)); await Bun.sleep(100); assert.equal(w.ran.length, 1);
      beside.say(await last.theirs(0), 'reject_once');

      // An ordinary computer cannot tell a joined phone from its thief: the phone joins again by the QR, and is told so.
      const plain = (await claim(w.own, { code: makePhoneInvite({ dir: root }).code })).token!, late2 = await claim(w.own, { finger: finger.given }, { authorization: `Bearer ${plain}` });
      assert.equal(late2.error, 'join-again'); assert.ok(late2.message!.includes('QR'));
      assert.equal((await handleDecisions(post(`/v1/decisions/${card()}/decide`, { choice: 'a' }, plain), { ledger, authorize: () => true }))!.status, 428, 'a phone without a finger key answers as before');
      const file = readFileSync(join(root, 'phone-keys.json'), 'utf8'); assert.ok(!file.includes(used.signature) && !file.includes(good.number));
      await w.stop();

      // A headquarters knows the device: one finger and the key it has, once. A phone that lost its finger key joins again by the QR.
      const { login, gate, end } = gateOf(root), hq = await chatWorld(root);
      try {
        await withTrialDoor(root, async (notices) => {
          const from = (ip: string) => ({ 'tailscale-user-login': login, 'x-forwarded-for': ip }), here = from('100.64.0.7'), join1 = async (body: object = {}) => (await claim(gate, { code: makePhoneInvite({ dir: root, headquarters: true }).code, ...body }, here)).token!;
          const joined = await join1(), bearer = { ...here, authorization: `Bearer ${joined}` };
          assert.notEqual((await claim(gate, { finger: finger.given }, { ...from('100.64.0.9'), authorization: `Bearer ${joined}` })).status, 200, 'another device adds a finger');
          assert.notEqual((await claim(hq.own, { finger: finger.given }, bearer)).status, 200, 'past the gate');
          assert.equal((await claim(gate, { finger: finger.given }, bearer)).status, 200);
          assert.equal((await claim(gate, { finger: other.given }, bearer)).error, 'join-again', 'a key that is there is not replaced');
          const lines = () => notices.door.list().filter((n) => n.kind === 'phone_finger_added').length; assert.equal(lines(), 1); await notices.pass(600_000); assert.equal(notices.sent.length, 0, 'no phone rings for it');
          const anew = await join1({ finger: other.given }); assert.ok(anew); assert.equal(lines(), 2, 'a finger that comes with the QR is told as well'); await notices.pass(600_000); assert.equal(notices.sent.length, 0); assert.equal(listPhones({ dir: root }).filter((p) => p.device === 'nPhone' && p.finger).length, 1);
        });
      } finally { await hq.stop(); end(); }
      return { ok: true };
    } catch (error) { return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error), 'PHONE-YES-IS-SIGNED'); }
    finally { for (const line of open) line.close(); await w.stop().catch(() => undefined); }
  },
}];
