// The key of one phone, on real listeners with the real token files. Played: the phone (a plain client), `tailscale whois`, and
// time (the dates in the key file are set back).
import { spyOn } from 'bun:test';
import { createECDH, randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DecisionCardService } from '../../../decisions/decision-cards.js';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import { endPhone, listPhones, makePhoneInvite, phoneInviteState } from '../../../auth/phone-keys.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { answerPhone, phoneCodeLink, phoneRoad } from '../../../cli/phone.js';
import * as coreTurn from '../../../core-turn/run-core-turn.js';
import { PHONE_CLAIM_PATH } from '../../../nexus/api/phone-claim.js';
import { PHONE_OPEN_PATH } from '../../../nexus/api/phone-open-page.js';
import { HQ_OPERATOR_SESSION_PATH } from '../../../nexus/api/tailnet-auth-contract.js';
import { resetTailnetPolicyCache } from '../../../nexus/api/tailnet-auth.js';
import { buildNexusWsBridgeAuth } from '../../../nexus/index.js';
import { _setAppleHereForTest } from '../../../notices/apple-here.js';
import { decisionNotices } from '../../../notices/decision-notices.js';
import { noticePolicy, noticePush } from '../../../notices/notice-policy.js';
import { probeTailscale } from '../../../nexus/onboarding/tailscale-probe.js';
import { withTrialDoor } from '../../../notices/trial-door.js';
import { sendPushTo } from '../../../web-push/sender.js';
import { listSubscriptions } from '../../../web-push/subscriptions.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { shareWorld } from './share-needs-the-key.js';

const HOUR = 3_600_000;
const claim = async (base: string, code: string, device: string, headers: Record<string, string> = {}) => {
  const r = await fetch(base + PHONE_CLAIM_PATH, { method: 'POST', headers, body: JSON.stringify({ code, device }) });
  return { status: r.status, key: (await r.json().catch(() => ({})) as { token?: string }).token ?? '' };
};
const read = (base: string, key: string, headers: Record<string, string> = {}) => fetch(`${base}/v1/sessions`, { headers: { ...headers, authorization: `Bearer ${key}` } }).then((r) => r.status);
/** The page behind a link in a message: there without a key, not kept, and only to be read. */
const opens = async (base: string, headers: Record<string, string> = {}) => {
  const page = await fetch(base + PHONE_OPEN_PATH, { headers }), post = await fetch(base + PHONE_OPEN_PATH, { method: 'POST', headers });
  return page.status === 200 && page.headers.get('cache-control') === 'no-store' && (await page.text()).includes('id="open"') && post.status !== 200;
};
/** An open chat line; `closed` says when the other side ended it. */
function chatLine(base: string, key: string, headers: Record<string, string> = {}): Promise<{ open: boolean; closed: Promise<boolean>; end(): void }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/v1/acp`, { headers } as never);
    let over = (_: boolean): void => {};
    const closed = new Promise<boolean>((done) => { over = done; setTimeout(() => done(false), 8_000); }); // wait-reason: longer than the server needs to notice an ended key
    ws.onopen = () => ws.send(JSON.stringify({ kind: 'auth', token: key }));
    ws.onmessage = (m) => resolve({ open: String(m.data).includes('"ok":true'), closed, end: () => ws.close() });
    ws.onclose = () => { over(true); resolve({ open: false, closed, end: () => {} }); };
  });
}
const world = (root: string, more?: Record<string, unknown>) => shareWorld(root, (key) => buildNexusWsBridgeAuth(key, { configDir: root }).wsAuthVerifier!, undefined, more);

/** A headquarters' gate with a played `tailscale whois`; `operator` adds to its policy. */
export function gateOf(root: string, operator: Record<string, unknown> = {}) {
  const login = 'owner@example.test', bin = join(root, 'bin'), policy = join(root, 'policy.yaml');
  mkdirSync(bin, { recursive: true });
  const node = (id: string, who = login) => JSON.stringify({ Node: { StableID: id, ComputedName: id }, UserProfile: { LoginName: who } });
  writeFileSync(join(bin, 'tailscale'), `#!/bin/sh\ncase "$3" in\n100.64.0.7) echo '${node('nPhone')}';;\n100.64.0.8) echo '${node('nPhone', 'other@example.test')}';;\n100.64.0.1) echo '${node('nLaptop')}';;\n100.64.0.6) kill -9 $$;;\n100.64.0.5) exit 1;;\n100.64.0.4) echo 'Failed to connect to local Tailscale daemon for /localapi/v0/whois; not running?' >&2; exit 1;;\n*) echo '${node('nOther')}';;\nesac\n`);
  chmodSync(join(bin, 'tailscale'), 0o755);
  const gatePort = 52_000 + (randomBytes(2).readUInt16BE() % 8_000), gate = `http://127.0.0.1:${gatePort}`;
  writeFileSync(policy, JSON.stringify({ listen: { host: '127.0.0.1', port: gatePort, passThrough: true },
    routes: [{ method: 'POST', path: HQ_OPERATOR_SESSION_PATH, logins: [login] }],
    operator: { member_server: 'https://api.example.test', company: 'acme', address: 'https://hq.example.ts.net:8443', devices: ['nLaptop'], phones: ['nPhone'], ...operator } }));
  const before = { path: process.env.PATH, policy: process.env.ELANOUS_NEXUS_TAILNET_POLICY };
  process.env.PATH = `${bin}:${before.path}`; process.env.ELANOUS_NEXUS_TAILNET_POLICY = policy; resetTailnetPolicyCache();
  return { login, gate, end() {
    process.env.PATH = before.path;
    if (before.policy === undefined) delete process.env.ELANOUS_NEXUS_TAILNET_POLICY; else process.env.ELANOUS_NEXUS_TAILNET_POLICY = before.policy;
    resetTailnetPolicyCache();
  } };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PHONE-KEY-OF-ITS-OWN', title: 'A phone gets a key of its own from a QR that works once; the key stays, and ends alone, with everything that is open',
  async run(ctx) {
    const no = (what: string) => simWorldFailure(what, 'PHONE-KEY-OF-ITS-OWN');
    const root = ctx.universeRoot, file = join(root, 'phone-keys.json'), w = await world(root);
    const back = (ms: number) => writeFileSync(file, readFileSync(file, 'utf8').replace(/"(lastUsedAt|expiresAt)": "([^"]+)"/gu, (_, name: string, at: string) => `"${name}": "${new Date(Date.parse(at) - ms).toISOString()}"`), { mode: 0o600 });
    // The road to this computer is played; what the card then does is real.
    const road = { headquarters: async () => false, port: async () => w.server.port, tailscale: async () => ({ installed: true, alive: true, magicDnsHost: 'mac.example.ts.net' }), shared: async () => true };
    try {
      for (const [away, missing] of [['no-tailscale', { tailscale: async () => ({ installed: false, alive: false }) }], ['tailscale-off', { tailscale: async () => ({ installed: true, alive: false }) }],
        ['not-shared', { shared: async () => false }], ['headquarters', { headquarters: async () => true }], ['not-running', { port: async () => undefined }]] as const) {
        const said = await answerPhone('invite', '', { ...road, ...missing });
        if (said.ok || !('road' in said) || said.road !== away) return no(`no word about what is missing: ${away}`);
      }
      // Looked at for real: no such program here, and a program that is there and does not run.
      const looks = async (path: string) => {
        const before = process.env.PATH; process.env.PATH = path;
        try { return await phoneRoad({ ...road, tailscale: () => probeTailscale({ candidates: ['tailscale'] }) }); } finally { process.env.PATH = before; }
      };
      const none = join(root, 'no-programs'), off = join(root, 'tailscale-off');
      mkdirSync(none); mkdirSync(off); writeFileSync(join(off, 'tailscale'), '#!/bin/sh\nexit 1\n'); chmodSync(join(off, 'tailscale'), 0o755);
      if ((await looks(none)).road !== 'no-tailscale') return no('a computer without Tailscale is told that it is switched off');
      if ((await looks(off)).road !== 'tailscale-off') return no('a Tailscale that is switched off is told as missing');
      let made = false;
      try { made = readFileSync(file, 'utf8').length > 0; } catch { made = false; }
      if (made) return no('a code was made although no phone can reach this computer');
      const card = await answerPhone('invite', '', road);
      if (!card.ok || !('qr' in card) || !card.qr.startsWith('data:image/png') || card.qr.includes('elc_')) return no('the card shows no QR');
      const copied = new URL(card.link);
      if (copied.pathname !== PHONE_OPEN_PATH || copied.search || !copied.hash.includes('code=elc_')) return no('the link to copy shows its code to a server');

      const invite = makePhoneInvite();
      const link = new URL(phoneCodeLink(`https://mac.example.ts.net:${w.server.port}`, invite, 'mac')).searchParams;
      if (link.get('token') || link.get('code') !== invite.code) return no('the QR holds a key instead of a code');
      if (phoneInviteState(card.id).state !== 'over') return no('an older QR still works beside the new one');
      if (!await opens(w.shared)) return no('the page that opens the app is not there for a phone without a key');
      if ((await claim(w.shared, 'elc_wrong', 'phone')).status !== 410) return no('a wrong code was not refused');
      if ((await claim(w.shared, w.key, 'phone')).status !== 410) return no('the owner key was taken for a code');
      if (await read(w.shared, invite.code) !== 401) return no('the code itself opens the conversations');
      const phone = await claim(w.shared, invite.code, 'Duo <b>');
      if (phone.status !== 200 || !phone.key || phone.key === w.key) return no('the phone got no key of its own');
      if ((await claim(w.shared, invite.code, 'thief')).status !== 410) return no('a QR worked twice');
      const state = phoneInviteState(invite.id);
      if (state.state !== 'connected' || state.phone.name !== 'Duo b') return no('the card does not learn which phone came');
      if (readFileSync(file, 'utf8').includes(phone.key) || readFileSync(file, 'utf8').includes(invite.code)) return no('a key or a code lies in the file');
      if (await read(w.shared, phone.key) !== 200) return no('the key does not open the conversations');

      // A program that ended in the middle of a change leaves its lock.
      writeFileSync(`${file}.lock`, ''); utimesSync(`${file}.lock`, 1, 1);
      const late = makePhoneInvite();
      back(601_000);
      if ((await claim(w.shared, late.code, 'late')).status !== 410) return no('a QR worked after its ten minutes');
      back(25 * HOUR);
      if (await read(w.shared, phone.key) !== 200) return no('the key is over after 25 hours');
      if (Date.now() - Date.parse(listPhones()[0]!.lastUsedAt) > HOUR) return no('using the phone is not noted, so it would end after thirty days');

      const second = makePhoneInvite(), other = await claim(w.shared, second.code, 'tablet');
      const [mine, theirs] = [await chatLine(w.shared, phone.key), await chatLine(w.shared, other.key)];
      if (!mine.open || !theirs.open) return no('a phone gets no chat line');
      if (!endPhone(state.phone.id)) return no('the phone cannot be ended');
      if (await read(w.shared, phone.key) !== 401) return no('an ended phone still reads');
      if (!await mine.closed) return no('the open chat line of an ended phone stays open');
      if (await read(w.shared, other.key) !== 200) return no('ending one phone ended the other too');
      theirs.end();

      back(31 * 24 * HOUR);
      if (await read(w.shared, other.key) !== 401) return no('a phone that was away for 31 days still comes in');
      return { ok: true };
    } finally { w.stop(); }
  },
}, {
  id: 'PHONE-KEY-BOUND-AT-HEADQUARTERS', title: 'A headquarters gives a key only to a phone on its list, and that key works on that phone alone',
  async run(ctx) {
    const no = (what: string) => simWorldFailure(what, 'PHONE-KEY-BOUND-AT-HEADQUARTERS');
    const { login, gate, end } = gateOf(ctx.universeRoot);
    const w = await world(ctx.universeRoot);
    try {
      const from = (ip: string, who = login) => ({ 'tailscale-user-login': who, 'x-forwarded-for': ip });
      const phone = from('100.64.0.7');
      const plain = makePhoneInvite();
      if (!await opens(gate, phone)) return no('the page that opens the app is not there at the gate of a headquarters');
      if ((await claim(gate, plain.code, 'phone', phone)).status !== 410) return no('a code that was not made for the headquarters opened it');
      const invite = makePhoneInvite({ headquarters: true });
      for (const [who, headers] of [['the laptop', from('100.64.0.1')], ['a device that is not listed', from('100.64.0.9')], ['another login on the phone', from('100.64.0.8', 'other@example.test')], ['somebody without a login', {}]] as const) {
        const got = await claim(gate, invite.code, 'thief', headers as Record<string, string>);
        if (got.status !== 403 || got.key) return no(`${who} got a key (${got.status})`);
      }
      // The Tailnet does not answer (100.64.0.6) on a computer with too much to do: nothing is over, and the QR still works. An answer that is a no stays one.
      if ((await claim(gate, invite.code, 'Duo', from('100.64.0.6'))).status !== 503) return no('a computer that is busy tells a phone that it is not allowed');
      if ((await claim(gate, invite.code, 'Duo', from('100.64.0.4'))).status !== 503) return no('a Tailnet service that starts again tells a phone that it is not allowed');
      if ((await claim(gate, invite.code, 'Duo', from('100.64.0.5'))).status !== 403) return no('a device the Tailnet does not know is not refused');
      const past = await claim(w.own, invite.code, 'thief');
      if (past.key) return no('a code was changed for a key past the gate');
      if (phoneInviteState(invite.id).state !== 'waiting') return no('a refused visitor used up the QR');
      const got = await claim(gate, invite.code, 'Duo', phone);
      if (got.status !== 200 || !got.key) return no(`the listed phone got no key (${got.status})`);
      if (await read(gate, got.key, phone) !== 200) return no('the phone came in but sees nothing');
      const once = await fetch(`${gate}/v1/notices`, { headers: { ...from('100.64.0.6'), authorization: `Bearer ${got.key}` } });
      if (once.status !== 503 || !(await once.json() as { error?: string }).error?.includes('한 번 더')) return no(`a busy computer tells a phone that its key is over (${once.status})`);
      if (await read(gate, got.key, from('100.64.0.5')) !== 401) return no('the key of the phone works for a device the Tailnet does not know');
      const share = (headers: Record<string, string>) => fetch(`${gate}/v1/share`, { method: 'POST', headers: { ...headers, authorization: `Bearer ${got.key}`, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'speech-0001-0001', to: { kind: 'saved', id: 'saved' }, things: [{ kind: 'text', title: 'milk', text: 'buy milk' }] }) });
      if ((await share(from('100.64.0.9'))).status !== 401) return no('another device puts a thing into Saved with the key of the phone');
      const put = await share(phone);
      if (put.status !== 200) return no(`the phone cannot put a thing into Saved (${put.status})`);
      const line = await chatLine(gate, got.key, phone);
      if (!line.open) return no('the phone gets no chat line');
      for (const [who, base, headers] of [['the laptop', gate, from('100.64.0.1')], ['another device', gate, from('100.64.0.9')], ['a road past the gate', w.own, phone]] as const) {
        if (await read(base, got.key, headers) !== 401) return no(`${who} reads with the key of the phone`);
        if ((await chatLine(base, got.key, headers)).open) return no(`${who} opens the chat line with the key of the phone`);
      }
      const again = makePhoneInvite({ headquarters: true }), fresh = await claim(gate, again.code, 'Duo', phone);
      if (!fresh.key || await read(gate, got.key, phone) !== 401 || listPhones().length !== 1) return no('the same phone holds two keys');
      if (!await line.closed) return no('the chat line of the older key stays open');
      endPhone(listPhones()[0]!.id);
      if (await read(gate, fresh.key, phone) !== 401) return no('an ended phone still reads');
      return { ok: true };
    } finally {
      w.stop(); end();
    }
  },
}, {
  id: 'PHONE-NOTICE-FROM-HEADQUARTERS', title: 'A headquarters tells only its own listed phone, in a block only that phone opens, and Apple sees no word of it',
  async run(ctx) {
    const no = (what: string) => simWorldFailure(what, 'PHONE-NOTICE-FROM-HEADQUARTERS');
    const { login, gate, end } = gateOf(ctx.universeRoot, { phone_notices: 'test' }), w = await world(ctx.universeRoot);
    const apple: { token: string; block: string }[] = [], token = 'ab'.repeat(32);
    _setAppleHereForTest(async (to, block) => { apple.push({ token: to.token, block }); return 'taken'; });
    try {
      const from = (ip: string) => ({ 'tailscale-user-login': login, 'x-forwarded-for': ip }), phone = from('100.64.0.7'), laptop = from('100.64.0.1');
      const own = createECDH('prime256v1'), keys = { p256dh: own.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
      const key = (await claim(gate, makePhoneInvite({ headquarters: true }).code, 'Duo', phone)).key;
      const ask = (path: string, as: Record<string, string>, bearer: string, body?: unknown) => fetch(gate + path, { method: body ? 'POST' : 'GET', headers: { ...as, authorization: `Bearer ${bearer}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const mine = { subscription: { endpoint: `apple:${token}`, keys }, kind: 'phone', lang: 'ko', label: 'Duo' };
      const here = await (await ask('/v1/push/iphone', phone, key)).json() as { here?: boolean };
      if (here.here !== true) return no('the listed phone is not told that notices come from here');
      if ((await ask('/v1/push/subscribe', laptop, w.key, mine)).status !== 403) return no('the laptop put itself in the place of the phone');
      const put = (await ask('/v1/push/subscribe', phone, key, mine)).status;
      if (put !== 201) return no(`the phone could not leave its name (${put})`);
      const ring = (kind: string, data = {}) => sendPushTo(listSubscriptions(), noticePush(kind, { url: '/app/', tag: 'q', data }));
      await ring('decision');
      if (apple.length) return no('a question of the house rang on the phone although only the test is open');
      if ((await ring('test')).delivered !== 1 || apple.length !== 1 || apple[0]!.token !== token) return no('the test notice did not go to the one phone');
      const sent = Buffer.from(apple[0]!.block, 'base64url');
      if (/알림|Elanous|엘라누스/u.test(sent.toString('utf8'))) return no('Apple can read the notice');
      endPhone(listPhones()[0]!.id);
      await ring('test');
      if (apple.length !== 1 || listSubscriptions().length) return no('an ended phone was still told something');
      return { ok: true };
    } finally { _setAppleHereForTest(undefined); w.stop(); end(); }
  },
}, {
  id: 'DECISION-RINGS-ITS-OWNER-ONCE', title: 'A headquarters calls its owner\'s phone once for a decision of theirs, in the morning when it came at night, and never for one another seat may answer',
  async run(ctx) {
    const no = (what: string) => simWorldFailure(what, 'DECISION-RINGS-ITS-OWNER-ONCE');
    const { login, gate, end } = gateOf(ctx.universeRoot, { phone_notices: 'on' }), w = await world(ctx.universeRoot);
    const blocks: Buffer[] = [], token = 'cd'.repeat(32);
    _setAppleHereForTest(async (_to, block) => { blocks.push(Buffer.from(block, 'base64url')); return 'taken'; });
    const midnight = Date.parse('2026-12-28T15:00:00Z'); // 00:00 in Seoul
    try {
      const phone = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const own = createECDH('prime256v1'), keys = { p256dh: own.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
      const key = (await claim(gate, makePhoneInvite({ headquarters: true }).code, 'Duo', phone)).key;
      const put = await fetch(`${gate}/v1/push/subscribe`, { method: 'POST', headers: { ...phone, authorization: `Bearer ${key}` }, body: JSON.stringify({ subscription: { endpoint: `apple:${token}`, keys }, kind: 'phone', lang: 'ko', label: 'Duo' }) });
      if (put.status !== 201) return no(`the phone could not leave its name (${put.status})`);
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        notices.door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: true, from: '23:00', to: '08:00' } });
        let at = midnight;
        const now = () => new Date(at), ledger = new DecisionLedger({ stateDir: ctx.universeRoot, now, pointToBus: () => undefined, resolveVersion: () => ({ released: '0', dev: '0', codename: null }) });
        const cards = new DecisionCardService({ ledger, transport: decisionNotices(ledger, now), ownerIds: [], signer: null, now });
        // Somebody works at a computer of the headquarters the whole time; that is not the owner, whose phone is two hours further east.
        const pass = async (ms: number) => { at += ms; await cards.tick(); notices.beat(); await notices.pass(ms); notices.beat(); await notices.pass(0); };
        const raise = (title: string, refs: string[], hours?: number, agent = 'OP', category: 'scope' | 'money' = 'scope') => ledger.raise({ title, category, scqa: { s: 's', c: 'c' }, options: [{ key: 'a', label: 'A', consequence: 'a' }, { key: 'b', label: 'B', consequence: 'b' }],
          recommendation: { option: 'a', why: 'w' }, raisedBy: { agent }, refs, ...(hours === undefined ? {} : { dueAt: new Date(at + hours * HOUR).toISOString() }) }).id;
        const minutes = async (n: number) => { for (let i = 0; i < n; i++) await pass(60_000); };
        notices.beat({ page: 'app', device: 'duo', kind: 'phone', front: false, idleMs: HOUR, zone: 'Australia/Sydney' }); notices.door.phoneIn('Australia/Sydney');
        await pass(1_000);
        const inner = raise('설치를 승인할까요', ['tier:delegated'], 0.3), silent = raise('물레 예약', ['tier:auto']);
        // Cards without a tier: an install, an incident, an elan that asks for money, one of OP.
        const house = [raise('Install risky operations changes', ['rail-install:a..b'], 0.3, 'GUARDIAN'), raise('사건 조치', [], 0.3, 'incident-kit'), raise('유약 값', [], 0.3, 'elan:land-repair', 'money'), raise('이름 없는 등급', [], 0.3),
          // First class, but OP's own, or an elan's that is of nothing the owner alone decides.
          raise('조직 바꾸기', ['tier:first_class'], 0.3), raise('국면', ['tier:first_class', 'organ:kiln', 'node:fire'], 0.3, 'elan:kiln')];
        const mine = raise('흙 주문', ['tier:first_class', 'to:owner'], 9), second = raise('간판 값', ['tier:first_class'], undefined, 'elan:kd', 'money');
        await minutes(3);
        if (blocks.length) return no('a question rang in the night');
        const pressing = raise('가마 끄기', ['tier:first_class', 'to:owner'], 1);
        await minutes(3);
        if (blocks.length !== 1) return no(`what could not wait for the morning rang ${blocks.length} times`);
        ledger.decide(pressing, 'a', { kind: 'human', via: 'pwa' }); await minutes(1);
        const after = blocks.length;
        await pass(5 * HOUR); // 05:10 in Seoul, 07:10 where the phone is
        if (blocks.length !== after) return no('a question rang before the morning of the phone');
        await pass(HOUR); await minutes(3); // past 08:00 where the phone is, still night in Seoul
        if (blocks.length !== after + 2) return no(`two questions of the night rang ${blocks.length - after} times in the morning`);
        await pass(2 * HOUR); await minutes(10); // the reminder of the first one is due in this time
        if (blocks.length !== after + 2) return no('a question rang twice');
        const list = notices.door.list(), kind = (id: string) => list.find((one) => one.key === `decision-${id}`)?.kind;
        if (kind(mine) !== 'owner_decision' || kind(second) !== 'owner_decision') return no('a question of the owner is not in the list as theirs');
        if ([inner, silent, ...house].some((id) => kind(id) === 'owner_decision')) return no('a question for another seat is taken for the owner\'s');
        const told = notices.sent.filter((one) => one.payload.kind === 'owner_decision');
        if (told.length !== 3 || /흙|간판|가마|설치|물레|Install|사건|유약|등급|조직|국면/u.test(JSON.stringify(told))) return no('the notice says what the question is');
        return { ok: true };
      }, { subscriptions: listSubscriptions, push: sendPushTo, start: midnight });
    } finally { _setAppleHereForTest(undefined); w.stop(); end(); }
  },
}, {
  id: 'NIGHT-IS-WHERE-THE-PHONE-IS', title: 'At 23:30 in Sydney the phone stays silent while its headquarters in Seoul says 21:30, and rings at eight in the morning of Sydney',
  async run(ctx) {
    const no = (what: string) => simWorldFailure(what, 'NIGHT-IS-WHERE-THE-PHONE-IS');
    const { login, gate, end } = gateOf(ctx.universeRoot, { phone_notices: 'on' }), w = await world(ctx.universeRoot);
    let rings = 0;
    _setAppleHereForTest(async () => { rings++; return 'taken'; });
    const evening = Date.parse('2026-12-29T12:30:00Z'); // 21:30 in Seoul, 23:30 in Sydney
    try {
      const phone = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const own = createECDH('prime256v1'), keys = { p256dh: own.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
      const key = (await claim(gate, makePhoneInvite({ headquarters: true }).code, 'Duo', phone)).key;
      const say = async (path: string, body: unknown, bearer = key) => (await fetch(gate + path, { method: 'POST', headers: { ...phone, ...(bearer === w.key ? { 'x-forwarded-for': '100.64.0.1' } : {}), authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) })).status;
      const leavesItsName = (more: object) => say('/v1/push/subscribe', { subscription: { endpoint: `apple:${'ef'.repeat(32)}`, keys }, kind: 'phone', lang: 'ko', label: 'Duo', ...more });
      if (await leavesItsName({}) !== 201) return no('the phone could not leave its name');
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        notices.door.ledger.saveSettings({ computer: true, phone: true, quiet: { on: true, from: '23:00', to: '08:00' } });
        // Somebody works at a computer of the headquarters the whole time.
        const minutes = async (n: number) => { for (let i = 0; i < n; i++) { notices.beat(); await notices.pass(60_000); } };
        const calls = (key: string, kind: string) => notices.door.happened({ key, kind, place: `event-rule:${key}`, url: '/app/automations/', name: 'rule', only: 'phone' });
        calls('first', 'event_rule_asks'); await minutes(2);
        if (rings !== 1) return no(`before the phone told its zone the night of the headquarters counts, and it is not night there: ${rings} rings`);
        notices.door.over('first'); // told to the phone without a sound, by nobody waited for
        for (let i = 0; i < 200 && rings < 2; i++) await new Promise((done) => setTimeout(done, 10));
        const after = rings;
        if (await say('/v1/notices/zone', { zone: 'Harbour Street 1, Sydney' }) !== 400 || await say('/v1/notices/zone', { zone: 'Australia/Sydney' }, 'no-key') !== 401) return no('a place, or a stranger, was taken for the zone of the phone');
        if (await say('/v1/notices/zone', { zone: 'Australia/Sydney' }) !== 200) return no('the phone could not tell its zone');
        // Somebody at a computer in Seoul opens the pages of a phone with the owner's key. No notice comes there, so the night of the phone stays where it is.
        const stands = () => notices.door.settings().phoneZone, here = { page: 'narrow', device: 'narrow', kind: 'phone', front: true, idleMs: 0, places: [], can: false, zone: 'Asia/Seoul' };
        if (await say('/v1/notices/zone', { zone: 'Asia/Seoul' }, w.key) !== 200 || await say('/v1/notices/here', here, w.key) !== 200) return no('a page in the size of a phone is not answered');
        if (stands() !== 'Australia/Sydney') return no(`a page on another computer moved the night of the phone to ${stands()}`);
        // The owner may set it by hand, with the owner's key and not with one of a phone.
        if (await say('/v1/notices/zone', { zone: 'Pacific/Auckland', hand: true }) !== 400 || stands() !== 'Australia/Sydney') return no('a phone set a zone by hand');
        if (await say('/v1/notices/zone', { zone: 'Pacific/Auckland', hand: true }, w.key) !== 200 || stands() !== 'Pacific/Auckland') return no('the owner could not set the zone by hand');
        if (await say('/v1/notices/zone', { zone: 'Australia/Sydney' }) !== 200 || stands() !== 'Australia/Sydney') return no('the phone does not have the last word');
        calls('asks', 'event_rule_asks'); calls('result', 'event_rule_result'); calls('own', 'owner_decision');
        await minutes(20);
        if (rings !== after) return no('the phone rang at 23:50 where it is');
        await notices.pass(8 * HOUR - 5 * 60_000); // 07:50 in Sydney
        if (rings !== after) return no('the phone rang before its morning');
        await minutes(20); // past 08:00 in Sydney, 06:00 in Seoul
        if (rings !== after + 3) return no(`three notices of the night rang ${rings - after} times in the morning of the phone`);
        // It flew home: the name it leaves again says so, and there it is night until eight.
        if (await leavesItsName({ zone: 'Asia/Seoul' }) !== 201) return no('the phone could not leave its name again');
        calls('home', 'event_rule_asks'); await minutes(5);
        return rings === after + 3 ? { ok: true } : no('the phone rang at six in the morning at home');
      }, { subscriptions: listSubscriptions, push: sendPushTo, start: evening });
    } finally { _setAppleHereForTest(undefined); w.stop(); end(); }
  },
}, {
  id: 'RESULT-STAYS-IN-THE-PHONE-APP', title: 'The result of a rule comes to the phone although Apple refused it once, and stands in the app until its owner opens it',
  async run(ctx) {
    const no = (what: string) => simWorldFailure(what, 'RESULT-STAYS-IN-THE-PHONE-APP');
    const { login, gate, end } = gateOf(ctx.universeRoot, { phone_notices: 'on' }), w = await world(ctx.universeRoot);
    let apple: 'taken' | 'failed' = 'failed', sends = 0;
    const names = new Set<string | undefined>();
    _setAppleHereForTest(async (_to, _block, same) => { sends++; names.add(same); return apple; });
    const asked = () => sends;
    try {
      const phone = { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' };
      const own = createECDH('prime256v1'), keys = { p256dh: own.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
      const key = (await claim(gate, makePhoneInvite({ headquarters: true }).code, 'Duo', phone)).key;
      const say = async (path: string, body: unknown, bearer = key) => { const r = await fetch(gate + path, { method: 'POST', headers: { ...phone, authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) as { lines?: { key: string; kind: string; url: string }[] } }; };
      if ((await say('/v1/push/subscribe', { subscription: { endpoint: `apple:${'cd'.repeat(32)}`, keys }, kind: 'phone', lang: 'ko', label: 'Duo' })).status !== 201) return no('the phone could not leave its name');
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        const { again_ms } = noticePolicy().road, { soon_per_hour } = noticePolicy().limits;
        const lines = async () => (await say('/v1/notices/zone', { zone: 'Australia/Sydney' })).body.lines?.map((one) => one.key).join() ?? 'none';
        // A busy headquarters: more ends within the hour than may ring, and none of them is for this phone.
        for (let i = 0; i <= soon_per_hour; i++) { notices.door.happened({ key: `task-${i}`, kind: 'task_done', place: `task:${i}`, url: '/app/home/', name: 'task' }); await notices.pass(); }
        if (asked()) return no('an end inside the headquarters was sent to the phone');
        const result = { key: 'exec-1', kind: 'event_rule_result', place: 'event-rule:r1', url: '/app/automations/?rule=r1', name: '하루 정리', only: 'phone' as const };
        notices.door.happened(result); await notices.pass();
        if (asked() !== 1) return no(`the result was handed to Apple ${asked()} times after ends that never rang`);
        if (await lines() !== 'exec-1') return no('what Apple refused does not stand in the app');
        apple = 'taken'; await notices.pass(again_ms);
        if (asked() !== 2) return no('what Apple refused was not sent again');
        if (names.size !== 1 || names.has(undefined) || [...names].join().includes('exec-1')) return no('the second send does not take the place of the first, or its name says what it is about');
        for (let i = 0; i < 5; i++) await notices.pass(again_ms);
        if (asked() !== 2) return no('what Apple took was sent again');
        // iOS showed it for some seconds, or the app took it off the lock screen: it still stands in the page.
        if (await lines() !== 'exec-1' || await lines() !== 'exec-1') return no('the result is gone from the app before it was opened');
        const stranger = await say('/v1/notices/zone', { zone: 'Australia/Sydney' }, 'no-key');
        if (stranger.status !== 401 || stranger.body.lines) return no('somebody without the key was told what stands there');
        await say('/v1/notices/open', { key: 'exec-1' });
        if (await lines() !== '') return no('an opened result still stands there');
        // A question stays also after it was looked at, until it is answered.
        notices.door.happened({ ...result, key: 'ask-1', kind: 'event_rule_asks' }); await notices.pass();
        await say('/v1/notices/open', { key: 'ask-1' });
        if (await lines() !== 'ask-1') return no('a question that nobody answered does not stand there');
        notices.door.over('ask-1');
        if (await lines() !== '') return no('an answered question still stands there');
        // Many at once: the newest few stand there, and one press puts all ends away, not the question.
        for (let i = 0; i < 5; i++) { notices.door.happened({ ...result, key: `many-${i}` }); await notices.pass(); }
        notices.door.happened({ ...result, key: 'ask-2', kind: 'event_rule_asks' }); await notices.pass();
        if (await lines() !== 'ask-2,many-4,many-3') return no(`many ends stand there as ${await lines()}`);
        await say('/v1/notices/put-away', {});
        return await lines() === 'ask-2' ? { ok: true } : no('one press did not put the ends away');
      }, { subscriptions: listSubscriptions, push: sendPushTo });
    } finally { _setAppleHereForTest(undefined); w.stop(); end(); }
  },
}, {
  id: 'ANSWER-RINGS-THE-PHONE-THAT-ASKED', title: 'What was asked in the share sheet of the owner\'s phone rings that phone when it is answered; no other finished answer does',
  brainPath: { door: 'real', network: 'scripted', provider: 'scripted' },
  async run(ctx) {
    const no = (what: string) => simWorldFailure(what, 'ANSWER-RINGS-THE-PHONE-THAT-ASKED');
    const { login, gate, end } = gateOf(ctx.universeRoot, { phone_notices: 'on' });
    const w = await world(ctx.universeRoot, { history: new DaemonSessionHistory({ diskDir: join(ctx.universeRoot, 'chats') }), toolCwd: ctx.universeRoot });
    let broken = false;
    const rung: string[] = [], rings = () => rung.length;
    _setAppleHereForTest(async (to) => { rung.push(to.token); return 'taken'; });
    const brain = spyOn(coreTurn, 'runCoreTurn').mockImplementation(async (turn) => {
      if (broken) throw new Error('the brain is away');
      turn.callbacks?.onText?.('바닷가예요.', '바닷가예요.');
      turn.callbacks?.onTurnComplete?.([{ role: 'assistant', content: '바닷가예요.' }]);
      return { stopReason: 'end_turn', finalText: '바닷가예요.' };
    });
    try {
      const at = (ip: string, key: string) => ({ 'tailscale-user-login': login, 'x-forwarded-for': ip, 'content-type': 'application/json', authorization: `Bearer ${key}` });
      const own = createECDH('prime256v1'), keys = { p256dh: own.generateKeys('base64url'), auth: randomBytes(16).toString('base64url') };
      const key = (await claim(gate, makePhoneInvite({ headquarters: true }).code, 'Duo', { 'tailscale-user-login': login, 'x-forwarded-for': '100.64.0.7' })).key;
      const phone = at('100.64.0.7', key), laptop = at('100.64.0.1', w.key);
      const send = async (path: string, headers: Record<string, string>, body: unknown) => { const r = await fetch(gate + path, { method: 'POST', headers, body: JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, any> }; };
      if ((await send('/v1/push/subscribe', phone, { subscription: { endpoint: `apple:${'0a'.repeat(32)}`, keys }, kind: 'phone', lang: 'ko', label: 'Duo', zone: 'Asia/Seoul' })).status !== 201) return no('the phone could not leave its name');
      return await withTrialDoor(ctx.universeRoot, async (notices) => {
        notices.door.ledger.saveSettings({ ...notices.door.settings(), phoneZone: 'Asia/Seoul', quiet: { on: true, from: '23:00', to: '08:00' } });
        let n = 0;
        const page = { kind: 'page', title: '바다', url: 'https://a.example.test/sea' };
        const share = async (headers: Record<string, string>, more: Record<string, unknown>) => (await send('/v1/share', headers, { key: `share-${ctx.engine}-${ctx.seed}-${n++}`, to: { kind: 'new' }, said: '여기 어디예요?', things: [page], ...more })).body;
        const row = (chat: string) => notices.door.ledger.get(`chat:${chat}`);
        const answered = async (chat: string) => { for (let i = 0; i < 500; i++) { const now = row(chat); if (now?.over_at === null && (now.step === 'to-phone' || now.step === 'settle')) return true; await new Promise((done) => setTimeout(done, 10)); } return false; };
        const looks = (places: string[]) => send('/v1/notices/looking', phone, { page: 'sheet-1', places });

        const asked = await share(phone, { ring: true });
        if (asked.answers !== true || asked.rings !== true || asked.night) return no(`the sheet was told ${JSON.stringify(asked)}`);
        const chat = asked.id as string, first = await answered(chat);
        await notices.pass(); await notices.pass(60_000);
        const told = notices.sent.at(-1)?.payload;
        if (!first || rings() !== 1 || told?.kind !== 'share_answer_done' || told.only !== 'nPhone' || told.url !== `/app/chat/?session=${chat}`) return no(`the answer rang ${rings()} times: ${JSON.stringify(told)}`);
        if (/바다|바닷가|어디/u.test(JSON.stringify(told))) return no('the notice says what the answer is about');

        // The same chat goes on at a computer, a share that did not ask for it, and one from the laptop: the phone stays silent.
        const typed = await fetch(`${gate}/v1/prompt/stream`, { method: 'POST', headers: laptop, body: JSON.stringify({ sessionId: chat, userText: '더 알려 줘' }) }); await typed.text();
        const plain = await share(phone, {}), other = await share(laptop, { ring: true });
        if (plain.rings || other.rings) return no('a ring was promised to a phone that did not ask, or to a laptop');
        if (!await answered(chat) || !await answered(plain.id) || !await answered(other.id)) return no('an answer did not end');
        await notices.pass(); await notices.pass(60_000);
        if (rings() !== 1) return no('another finished answer rang the phone');

        // Words alone go on in the chat; while the phone shows it, nothing rings.
        await looks([`chat:${chat}`]);
        const more = await share(phone, { to: { kind: 'chat', id: chat }, said: '그럼 가까운 곳은?', things: [], ring: true });
        if (more.rings !== true || !await answered(chat)) return no(`words alone were not taken: ${JSON.stringify(more)}`);
        await notices.pass(12_000); await looks([`chat:${chat}`]); await notices.pass(60_000);
        if (rings() !== 1 || row(chat)?.over_why !== 'seen') return no('the phone rang while it showed the answer');
        await looks([]);

        broken = true;
        const failed = await share(phone, { ring: true });
        if (!await answered(failed.id)) return no('an answer that could not be finished said nothing');
        await notices.pass(); await notices.pass(60_000); broken = false;
        if (rings() !== 2 || notices.sent.at(-1)?.payload.kind !== 'share_answer_failed') return no('the phone waits for an answer that never comes');

        await notices.pass(11 * HOUR + 30 * 60_000); // after 23:30
        const late = await share(phone, { ring: true });
        if (late.rings !== true || late.night !== true || !await answered(late.id)) return no(`at night the sheet was told ${JSON.stringify(late)}`);
        await notices.pass(); await notices.pass(60_000);
        if (rings() !== 2) return no('the phone rang in its night');
        await notices.pass(9 * HOUR); await notices.pass(60_000);
        return rings() === 3 ? { ok: true } : no('the answer of the night did not ring in the morning');
      }, { subscriptions: listSubscriptions, push: sendPushTo, start: Date.parse('2026-12-29T03:00:00Z') }); // noon in Seoul
    } finally { brain.mockRestore(); _setAppleHereForTest(undefined); w.stop(); end(); }
  },
}];
