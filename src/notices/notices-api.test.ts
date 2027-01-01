import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimPhoneInvite, makePhoneInvite } from '../auth/phone-keys.js';
import { claimSetupLinkToken, issueSetupLinkToken } from '../auth/setup-link-tokens.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../elanous-config-dir.js';
import { APP_LINK_PATH, appLinkDoor } from '../nexus/api/app-link.js';
import { DESIGN_LINK_PATH, designLinkDoor, makeDesignLink } from '../nexus/api/design-link.js';
import { checkAuth, registerAuthPeerAddress, registerRelayHostChannelRequest } from '../nexus/api/meta-auth.js';
import { registerRequestDevice } from '../nexus/api/request-device.js';
import { trialDoor } from './trial-door.js';
import { handleNotices } from './notices-api.js';

const HOME = 'https://home.example.ts.net', auth = { bearerToken: 'owner-key', relayHostChannelMember: () => ({ memberId: 'member-a' }) };
let dir: string, trial: ReturnType<typeof trialDoor>, answered: boolean[];
function start() {
  dir = mkdtempSync(join(tmpdir(), 'notices-api-')); answered = [];
  setElanousConfigDir(dir);
  trial = trialDoor(dir);
  trial.door.happened({ key: 'approval:edit', kind: 'approval', place: 'chat:shop', url: '/app/chat/', name: 'menu.md', answer: yes => { answered.push(yes); } });
}
afterEach(() => { trial.close(); resetElanousConfigDir(); rmSync(dir, { recursive: true, force: true }); });

/** The list, and pressing «allow» in it, by whoever these headers are. */
async function tries(headers: Record<string, string>, mark: (req: Request) => void = () => undefined, opts: object = auth): Promise<number[]> {
  const asked = [new Request(`${HOME}/v1/notices`, { headers }), new Request(`${HOME}/v1/notices/answer`, { method: 'POST', headers, body: JSON.stringify({ key: 'approval:edit', yes: true }) })];
  return Promise.all(asked.map(async req => { mark(req); return (await handleNotices(req, opts)).status; }));
}

test('the owner can snooze a waiting question through the notices door', async () => {
  start();
  const headers = { authorization: 'Bearer owner-key' };
  const later = (until: number) => handleNotices(new Request(`${HOME}/v1/notices/later`, {
    method: 'POST', headers, body: JSON.stringify({ key: 'approval:edit', until }),
  }), auth);
  expect((await later(Date.now() + 3_600_000)).status).toBe(200);
  expect((await later(Date.now() + 7_200_000)).status).toBe(409);
  const list = await handleNotices(new Request(`${HOME}/v1/notices`, { headers }), auth);
  expect(await list.json()).toMatchObject({ waiting: 0, items: [{ key: 'approval:edit', over: false }] });
  expect(answered).toEqual([]);
});

test('the owner reads the list and answers from it', async () => {
  start();
  expect(await tries({ authorization: 'Bearer owner-key' })).toEqual([200, 200]);
  expect(answered).toEqual([true]);
});

test('answered notice is kept for the owner without inventing an outcome', async () => {
  start();
  expect(await tries({ authorization: 'Bearer owner-key' })).toEqual([200, 200]);
  const response = await handleNotices(new Request(`${HOME}/v1/notices/answers`, { headers: { authorization: 'Bearer owner-key' } }), auth);
  expect(response.status).toBe(200);
  const body = await response.json() as { answers: Array<Record<string, unknown>> };
  expect(body.answers).toHaveLength(1);
  expect(body.answers[0]).toMatchObject({ title: 'menu.md', answer: 'yes', device: null, fingerprint: null, outcome: null });
  expect((await handleNotices(new Request(`${HOME}/v1/notices/answers`), auth)).status).toBe(401);
});

test('history keeps the authenticated answering device across restart', async () => {
  start();
  const headers = { authorization: 'Bearer owner-key' };
  const request = new Request(`${HOME}/v1/notices/answer`, { method: 'POST', headers, body: JSON.stringify({ key: 'approval:edit', yes: true }) });
  registerRequestDevice(request, 'Duo');
  expect((await handleNotices(request, auth)).status).toBe(200);
  trial.close();
  trial = trialDoor(dir);
  const response = await handleNotices(new Request(`${HOME}/v1/notices/answers`, { headers }), auth);
  expect((await response.json() as { answers: Array<Record<string, unknown>> }).answers[0]).toMatchObject({ device: 'Duo', fingerprint: null, outcome: null });
});

test('history survives restart and cannot be used to answer again', async () => {
  start();
  expect(await tries({ authorization: 'Bearer owner-key' })).toEqual([200, 200]);
  trial.close();
  trial = trialDoor(dir);
  const headers = { authorization: 'Bearer owner-key' };
  const history = await handleNotices(new Request(`${HOME}/v1/notices/answers`, { headers }), auth);
  expect((await history.json() as { answers: unknown[] }).answers).toHaveLength(1);
  const replay = await handleNotices(new Request(`${HOME}/v1/notices/answers`, { method: 'POST', headers, body: JSON.stringify({ key: 'approval:edit', yes: true }) }), auth);
  expect(replay.status).toBe(404);
  expect(answered).toEqual([true]);
});

test('a member who is signed in does neither, over the relay or at the same address', async () => {
  start();
  expect(await tries({ authorization: 'Bearer emt_member' }, req => registerRelayHostChannelRequest(req, 'member-a', 'member-a'))).toEqual([401, 401]);
  // A browser at the very address of this computer passes the common gate without any key: this door asks for the key itself.
  const page = { cookie: '__Host-elanous_member_session=member', 'sec-fetch-site': 'same-origin' }, here = (req: Request) => registerAuthPeerAddress(req, '127.0.0.1');
  const common = new Request(`${HOME}/v1/notices`, { headers: page });
  here(common);
  expect(checkAuth(common, auth)).toBe(true);
  expect(await tries(page, here)).toEqual([401, 401]);
  expect(answered).toEqual([]);
});

test('a link to one app, to the drawings or to the first steps opens neither, and an open door is no key', async () => {
  start();
  const app = makeDesignLink({ folder: '', app: 'listen' }, dir), drawings = makeDesignLink({ folder: '/drawings' }, dir), here = (req: Request) => registerAuthPeerAddress(req, '127.0.0.1');
  const unused = () => { throw new Error('a link reached another door'); };
  const cookies = [(await appLinkDoor(new Request(`${HOME}${APP_LINK_PATH}${app.key}`), { trusted: true, dir, apps: unused }))!, (await designLinkDoor(new Request(`${HOME}${DESIGN_LINK_PATH}${drawings.key}`), { trusted: true, dir, boards: unused }))!]
    .map(opened => opened.headers.get('set-cookie')!.split(';')[0]!);
  for (const cookie of cookies) {
    const asked = new Request(`${HOME}/v1/notices`, { headers: { cookie, 'sec-fetch-site': 'same-origin' } });
    expect(await appLinkDoor(asked, { trusted: true, dir, apps: unused })).toBeUndefined();
    expect(await designLinkDoor(asked, { trusted: true, dir, boards: unused })).toBeUndefined();
    expect(await tries({ cookie, 'sec-fetch-site': 'same-origin' }, here)).toEqual([401, 401]);
  }
  for (const key of [app.key, drawings.key]) expect(await tries({ authorization: `Bearer ${key}` })).toEqual([401, 401]);
  const first = claimSetupLinkToken(issueSetupLinkToken({ dir }).token, { dir });
  expect(await tries({ authorization: `Bearer ${first.ok ? first.bearer : ''}` })).toEqual([403, 403]);
  expect(await tries({}, undefined, { ...auth, noAuth: true })).toEqual([401, 401]);
  expect(answered).toEqual([]);
});

test('phone answering keys identify the first answering device and record a late second device', async () => {
  start();
  const inv1 = makePhoneInvite({ dir, headquarters: true });
  const phone1 = claimPhoneInvite(inv1.code, 'Phone One', { dir, device: 'iPhone-1' })!;
  const inv2 = makePhoneInvite({ dir, headquarters: true });
  const phone2 = claimPhoneInvite(inv2.code, 'Phone Two', { dir, device: 'iPhone-2' })!;

  const req1 = new Request(`${HOME}/v1/notices/answer`, {
    method: 'POST',
    headers: { authorization: `Bearer ${phone1.key}` },
    body: JSON.stringify({ key: 'approval:edit', yes: true }),
  });
  registerRequestDevice(req1, 'iPhone-1');
  const res1 = await handleNotices(req1, auth);
  expect(res1.status).toBe(200);

  const req2 = new Request(`${HOME}/v1/notices/answer`, {
    method: 'POST',
    headers: { authorization: `Bearer ${phone2.key}` },
    body: JSON.stringify({ key: 'approval:edit', yes: false }),
  });
  registerRequestDevice(req2, 'iPhone-2');
  const res2 = await handleNotices(req2, auth);
  expect(res2.status).toBe(409);

  const row = trial.door.ledger.get('approval:edit')!;
  expect(row.answered_device).toBe('iPhone-1');
  expect(row.late_device).toBe('iPhone-2');
  expect(row.late_at).not.toBeNull();
  expect(answered).toEqual([true]);
});

test('later through the owner route hides the count until due, without answering, and rejects a time past the deadline', async () => {
  start();
  const now = Date.now();
  trial.door.happened({ key: 'approval:ends', kind: 'approval', place: 'chat:shop', url: '/app/chat/', name: 'private', deadline: now + 30_000 });
  const later = (key: string, until: number) => handleNotices(new Request(`${HOME}/v1/notices/later`, {
    method: 'POST', headers: { authorization: 'Bearer owner-key' }, body: JSON.stringify({ key, until }),
  }), auth);
  expect((await later('approval:ends', now + 60_000)).status).toBe(409);
  expect((await later('approval:edit', now + 60_000)).status).toBe(200);
  expect(trial.door.waiting()).toBe(1);
  expect(trial.door.list().map(item => item.key)).toContain('approval:edit');
  expect(answered).toEqual([]);
  await trial.pass(59_000);
  expect(trial.sent.filter(item => item.payload.tag === 'approval:edit')).toHaveLength(0);
  await trial.pass(2_000);
  expect(trial.sent.filter(item => item.payload.tag === 'approval:edit')).toHaveLength(1);
  expect(trial.door.waiting()).toBe(2);
  await trial.pass(60_000);
  expect(trial.sent.filter(item => item.payload.tag === 'approval:edit')).toHaveLength(1);
  expect(answered).toEqual([]);
});

test('later is limited to three per question', async () => {
  start();
  const until = Date.now() + 60_000;
  const later = () => handleNotices(new Request(`${HOME}/v1/notices/later`, {
    method: 'POST', headers: { authorization: 'Bearer owner-key' }, body: JSON.stringify({ key: 'approval:edit', until }),
  }), auth);
  expect(await Promise.all([later(), later(), later(), later()]).then(rs => rs.map(r => r.status))).toEqual([200, 200, 200, 409]);
});
