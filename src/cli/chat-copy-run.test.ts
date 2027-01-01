// The switch as the command uses it: which server it speaks to, whose vault it takes, and that «off» asks nobody.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBackupRecoveryKeyPair, createBackupSenderKeyPair } from '../members/backup-crypto.js';
import { chatCopyCard, chatCopyDeps, chatCopyStatePath, chatCopyWake, chatCopyOff, chatCopyOn, chatCopyOpenFor, chatCopyRound, chatCopyStatus, CHAT_COPY_SENTENCE, CHAT_COPY_SENTENCE_KO } from './chat-copy-run.js';
import { runCopy, turnCopyOn } from '../session/locked-copy-switch.js';

const ends: (() => void)[] = [];
afterEach(() => { for (const end of ends.splice(0).reverse()) end(); });
const room = () => { const dir = mkdtempSync(join(tmpdir(), 'chat-copy-run-')); ends.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };
const TEST_SERVER = 'http://127.0.0.1:59999';
const never: typeof fetch = (async () => { throw new Error('a request left this computer'); }) as never;
const keys = async () => ({ recovery: await createBackupRecoveryKeyPair(), sender: await createBackupSenderKeyPair() });

test('while the policy says closed, only a member server on this machine is spoken to', async () => {
  expect([chatCopyOpenFor(TEST_SERVER), chatCopyOpenFor('http://localhost:1'), chatCopyOpenFor('https://members.example.test'), chatCopyOpenFor('https://127.0.0.1.example.test')]).toEqual([true, true, false, false]);
  const stateDir = room();
  expect(await chatCopyOn({ base: 'https://members.example.test', session: 'made-up', stateDir, fetchImpl: never, keys })).toBe('not-open');
  expect(chatCopyStatus(stateDir).on).toBe(false); // refused: the switch did not go on
});

test('no sign-in, no vault, or the vault of a company: refused, the switch stays off and nothing is asked', async () => {
  const stateDir = room();
  expect(await chatCopyOn({ base: TEST_SERVER, session: null, stateDir, fetchImpl: never, keys })).toBe('signed-out');
  expect(await chatCopyOn({ base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: never, keys: async () => null })).toBe('no-vault');
  expect(await chatCopyOn({ base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: never, keys: async () => 'company' })).toBe('company');
  expect(chatCopyStatus(stateDir)).toEqual({ on: false, chats: 0, pieces: 0 });
});

test('off: a round reads no sign-in, opens no key and asks no server', async () => {
  const stateDir = room();
  const round = await chatCopyRound({ base: TEST_SERVER, stateDir, fetchImpl: never, keys: async () => { throw new Error('a key was opened'); } });
  expect(round).toEqual({ on: false, copied: 0, newPieces: 0, sentBytes: 0, removed: 0 });
});

test('only the own road is asked, and turning off waits until the server lists nothing', async () => {
  const stateDir = room(), asked: string[] = [];
  const empty: typeof fetch = (async (url: URL, init: RequestInit) => { asked.push(`${init.method} ${url.pathname}${url.search}`); return Response.json({ files: [], usedBytes: 0, limitBytes: 1, parts: { chats: 0 } }); }) as never;
  const deps = await chatCopyDeps({ base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: empty, keys });
  expect(typeof deps).toBe('object');
  expect(await chatCopyOff({ base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: empty, keys })).toEqual({ off: true, removed: 0, stillThere: 0 });
  expect(asked.every(line => line.includes('/v1/members/files') && !line.includes('/orgs/'))).toBe(true);
  const down: typeof fetch = (async () => new Response('', { status: 503 })) as never;
  expect(await chatCopyOff({ base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: down, keys })).toMatchObject({ off: false, stillThere: -1 });
});

test('the sign-in of the app goes as a bearer: the member server refuses it in the cookie', async () => {
  const seen: (string | null)[][] = [];
  const door: typeof fetch = (async (_url: URL, init: RequestInit) => { const h = new Headers(init.headers); seen.push([h.get('authorization'), h.get('cookie')]); return Response.json({ files: [], usedBytes: 0, limitBytes: 1 }); }) as never;
  for (const session of ['eds_made_up', 'made-up']) await chatCopyOff({ base: TEST_SERVER, session, stateDir: room(), fetchImpl: door, keys });
  expect([seen[0], seen.at(-1)]).toEqual([['Bearer eds_made_up', null], [null, '__Host-elanous_member_session=made-up']]);
});

test('an «off» while the server is silent or the sign-in has ended is kept: the next round sends nothing and takes the copies away', async () => {
  for (const [held, said] of [['no-answer', { off: false, removed: 0, stillThere: -1 }], ['signed-out', 'signed-out']] as const) {
    const stateDir = room(), methods: string[] = [], letters = 'f'.repeat(64);
    const door: typeof fetch = (async (_url: URL, init: RequestInit) => { methods.push(init.method!); return Response.json({ files: methods.includes('DELETE') ? [] : [{ path: 'chats/switch', bytes: 36, sha256: letters, updatedAt: '' }], usedBytes: 36, limitBytes: 1000 }); }) as never;
    const place = { base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: door, keys };
    expect(await turnCopyOn((await chatCopyDeps(place)) as Exclude<Awaited<ReturnType<typeof chatCopyDeps>>, string>)).toBeNull();
    expect<unknown>(await chatCopyOff({ ...place, fetchImpl: never, keys: async () => held })).toEqual(said);
    expect(chatCopyStatus(stateDir).leaving).toBe(true);
    methods.length = 0;
    expect(await chatCopyRound(place)).toMatchObject({ on: false, copied: 0 });
    expect(methods).toContain('DELETE'); expect(methods).not.toContain('PUT');
    expect(chatCopyStatus(stateDir).on).toBe(false);
  }
});

test('an unfinished «off» goes on at the wake of the service: growing waits, nothing while signed out, and no second question with a sign-in that has ended', async () => {
  const stateDir = room(), letters = 'f'.repeat(64); let answer: 'down' | 'ended' | 'up' = 'down', gone = false, asked = 0;
  const door: typeof fetch = (async (_url: URL, init: RequestInit) => {
    asked += 1;
    if (answer !== 'up') return new Response('', { status: answer === 'down' ? 502 : 401 });
    if (init.method === 'DELETE') gone = true;
    return Response.json({ files: gone ? [] : [{ path: 'chats/switch', bytes: 36, sha256: letters, updatedAt: '' }], usedBytes: 0, limitBytes: 1 });
  }) as never;
  const place = { base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: door, keys }, at = (minutes: number) => new Date(Date.UTC(2031, 0, 1) + minutes * 60_000);
  answer = 'up'; await turnCopyOn((await chatCopyDeps(place)) as Exclude<Awaited<ReturnType<typeof chatCopyDeps>>, string>);
  asked = 0; expect(await chatCopyWake(place, at(0))).toBeNull(); expect(asked).toBe(0); // on, and nothing to remove
  answer = 'down'; expect(await chatCopyOff(place)).toMatchObject({ off: false });
  expect(await chatCopyWake(place, at(0))).toEqual({ off: false });
  expect([await chatCopyWake(place, at(4)), await chatCopyWake(place, at(5)), await chatCopyWake(place, at(14)), await chatCopyWake(place, at(15))]).toEqual([null, { off: false }, null, { off: false }]);
  asked = 0; expect(await chatCopyWake({ ...place, session: null }, at(500))).toBeNull(); expect(asked).toBe(0);
  answer = 'ended'; expect(await chatCopyWake(place, at(500))).toEqual({ off: false });
  asked = 0; expect(await chatCopyWake(place, at(5000))).toBeNull(); expect(asked).toBe(0);
  answer = 'up'; expect(await chatCopyWake({ ...place, session: 'signed-in-again' }, at(5000))).toEqual({ off: true });
  expect([gone, chatCopyStatus(stateDir).on]).toEqual([true, false]);
});

test('chats that another computer locked with a vault of its own are counted apart on the card', async () => {
  const stateDir = room(), one = await keys(), mine = Buffer.from(one.recovery.publicKey).toString('base64'), letters = 'f'.repeat(64);
  const row = (id: string) => ({ path: `chats/00000000-0000-4000-8000-00000000000${id}/index`, bytes: 5, sha256: letters, updatedAt: '' });
  let index = 0; const door: typeof fetch = (async (url: URL) => {
    if (url.pathname.endsWith('/index')) { index += 1; return Response.json({ recoveryPublicKey: url.pathname.includes('0001/') ? mine : 'another' }); }
    return Response.json({ files: [{ path: 'chats/switch', bytes: 36, sha256: letters, updatedAt: '' }, row('1'), row('2')], usedBytes: 10, limitBytes: 100 });
  }) as never;
  const place = { base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: door, keys: async () => one };
  await turnCopyOn((await chatCopyDeps(place)) as Exclude<Awaited<ReturnType<typeof chatCopyDeps>>, string>);
  expect(await chatCopyCard(place)).toMatchObject({ on: true, chats: 1, otherVault: 1 });
  await chatCopyCard(place); expect(index).toBe(2); // each is asked for once
});

test('the sentence says who can read the chats', () => {
  expect(CHAT_COPY_SENTENCE).toContain('Every approved computer and phone that has this vault can read these chats');
  expect(CHAT_COPY_SENTENCE_KO).toContain('이 금고가 있는 승인된 내 컴퓨터와 폰은 모두 이 대화를 읽을 수 있습니다');
});

test('switched on before the vault was written down: the first round writes it, and the card then tells the other vault', async () => {
  const stateDir = room(), one = await keys(), path = chatCopyStatePath(stateDir), letters = 'e'.repeat(64);
  const door: typeof fetch = (async (url: URL) => url.pathname.endsWith('/index') ? Response.json({ recoveryPublicKey: 'another' })
    : Response.json({ files: [{ path: 'chats/switch', bytes: 36, sha256: letters, updatedAt: '' }, { path: 'chats/00000000-0000-4000-8000-00000000000a/index', bytes: 5, sha256: letters, updatedAt: '' }], usedBytes: 10, limitBytes: 100 })) as never;
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify({ version: 1, on: true, ticket: letters, chats: {} })); // as 12-31's first version wrote it
  const place = { base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: door, keys: async () => one }, deps = (await chatCopyDeps(place)) as Exclude<Awaited<ReturnType<typeof chatCopyDeps>>, string>;
  expect((await chatCopyCard(place)).otherVault).toBeUndefined();
  await runCopy({ ...deps, chats: () => [] });
  expect(await chatCopyCard(place)).toMatchObject({ on: true, chats: 0, otherVault: 1 });
});
test('an unfinished «off» ends as soon as the card sees that the server is empty', async () => {
  const stateDir = room(), path = chatCopyStatePath(stateDir), door: typeof fetch = (async () => Response.json({ files: [], usedBytes: 0, limitBytes: 100 })) as never;
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify({ version: 1, on: true, leaving: true, ticket: 'a', chats: {} }));
  const card = await chatCopyCard({ base: TEST_SERVER, session: 'made-up', stateDir, fetchImpl: door });
  expect([card.on, card.leaving, chatCopyStatus(stateDir).on]).toEqual([false, undefined, false]);
});
