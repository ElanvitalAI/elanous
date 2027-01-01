import { startTailnetAccess } from './tailnet-auth.js';
import { trialDoor } from '../../notices/trial-door.js';
import { registerRequestDevice } from './request-device.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../decisions/decision-ledger.js';
import { MsgStore } from '../../msg/msg-store.js';
import { debug } from '../../debug/log.js';
import { createDevProxyRuntimeRef } from './admin-dev-proxy.js';
import { handleDecisions, parseReleaseProofPolicy, releaseProofPolicyPath } from './decisions-route.js';
import { handleOpsBoard } from './ops-board-route.js';
import { decide as pwaDecide, listOpenDecisions as pwaListOpenDecisions } from '../../../apps/pwa/src/lib/decisions-api.js';
import { routeRequest, type NexusHttpServerOpts } from './http-server.js';
import { isPublicRoute } from './public-routes.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture(now: () => Date = () => new Date('2026-10-04T00:00:00Z')) {
  const root = mkdtempSync(join(tmpdir(), 'decisions-api-'));
  roots.push(root);
  const ledger = new DecisionLedger({ stateDir: root, now, resolveVersion: () => ({ released: null, dev: '0.2.13', codename: null }) });
  const first = ledger.raise({ title: '첫 결정', category: 'money', scqa: { s: '가'.repeat(220), c: '결정이 필요하다', q: '어느 쪽인가?', a: '지금 정한다' },
    options: [{ key: 'a', label: '진행', consequence: '진행한다' }, { key: 'b', label: '대기', consequence: '대기한다' }],
    recommendation: { option: 'a', why: '빠르다' }, raisedBy: { agent: 'OP', track: 'OP' }, alternative: 'b', dissent: '반대 의견',
    crossCheck: [{ seat: 'TC', at: '2026-10-04T00:00:00Z', note: '검토됨' }], pendingQuestion: '전문 첫 줄\n전문 둘째 줄', dueAt: '2026-10-05T00:00:00Z' });
  const second = ledger.raise({ title: '둘째 결정', category: 'other', scqa: { s: '상황', c: '문제' },
    options: [{ key: 'a', label: '예', consequence: '한다' }, { key: 'b', label: '아니오', consequence: '안 한다' }],
    recommendation: { skipped: true, reason: '보류' }, raisedBy: { agent: 'UX' }, crossCheckSkipped: '시간 부족' });
  return { ledger, first, second };
}
function dispatch(ledger: DecisionLedger, path: string, init: RequestInit = {}) {
  const opts = { metaApi: { bearerToken: 'owner-token', noAuth: false }, decisions: { ledger } } as unknown as NexusHttpServerOpts;
  return routeRequest(new Request(`http://nexus.test${path}`, init), opts, {} as never, null, createDevProxyRuntimeRef());
}
const auth = { authorization: 'Bearer owner-token' };
const post = (choice: string, note?: string) => ({ method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ choice, ...(note ? { note } : {}) }) });

test('notice transport is private; CLI messages appear and owner reply reaches the original seat without touching the ledger', async () => {
  const { ledger, first } = fixture();
  const root = mkdtempSync(join(tmpdir(), 'ops-board-'));
  roots.push(root);
  const path = join(root, 'messages.db');
  const store = new MsgStore(path);
  const notice = store.post({ from: 'TC', to: 'CEO', body: '조율 채널 요약', kind: 'notice' });
  const unrelated = store.post({ from: 'UX', to: 'MK', body: '비공개' });
  const seatNotice = store.post({ from: 'OP', to: 'CEO', body: 'OP 자리 공지', kind: 'notice' });
  const loopNotice = store.post({ from: 'DIG-LOOP', to: 'CEO', body: '루프 보고', kind: 'coordination-summary' });
  const followUp = store.post({ from: 'TC', to: 'CEO', body: '추가 의견', kind: 'reply' });
  store.close();
  const opts = { metaApi: { bearerToken: 'owner-token', noAuth: false }, decisions: { ledger }, opsBoard: { openStore: () => new MsgStore(path) } } as unknown as NexusHttpServerOpts;
  const route = (req: Request, routeOpts = opts) =>
    routeRequest(req, routeOpts, {} as never, null, createDevProxyRuntimeRef());
  const url = 'http://nexus.test/v1/ops-board/notices';
  const login = 'operator@example.test';
  const unix = join(root, 'nexus.sock');
  expect(isPublicRoute('GET', '/v1/ops-board/notices', { setupMode: false })).toBe(false);
  expect((await route(new Request(url, { headers: { ...auth, 'tailscale-user-login': login } })))?.status).toBe(403);
  const listener = startTailnetAccess({
    socket: unix,
    routes: ['GET', 'POST'].map(method => ({ method, path: '/v1/ops-board/notices', logins: [login] })),
  }, req => route(req));
  const request = (init: RequestInit = {}) => fetch(url, {
    ...init, unix, headers: { ...init.headers, 'tailscale-user-login': login },
  });
  try {
    expect((await request())?.status).toBe(401);
    expect((await request({ method: 'POST', body: JSON.stringify({ noticeId: notice.id, body: '답변' }) }))?.status).toBe(401);
    const listed = await request({ headers: auth });
    expect((await listed?.json() as { notices: Array<{ id: number }> }).notices.map(row => row.id)).toEqual([notice.id, seatNotice.id, loopNotice.id, followUp.id]);
    expect((await request({ method: 'POST', headers: auth, body: JSON.stringify({ noticeId: unrelated.id, body: '답변' }) }))?.status).toBe(404);
    expect((await request({ method: 'POST', headers: auth, body: JSON.stringify({ noticeId: notice.id, body: ' ' }) }))?.status).toBe(400);
    const loopReply = await request({ method: 'POST', headers: auth, body: JSON.stringify({ noticeId: loopNotice.id, body: '루프 확인' }) });
    expect(await loopReply?.json()).toMatchObject({ reply: { from: 'CEO', to: 'DIG-LOOP', body: '루프 확인' } });
    const seatReply = await request({ method: 'POST', headers: auth, body: JSON.stringify({ noticeId: seatNotice.id, body: 'OP 확인' }) });
    expect(await seatReply?.json()).toMatchObject({ reply: { from: 'CEO', to: 'OP', body: 'OP 확인' } });
    const replied = await request({ method: 'POST', headers: auth, body: JSON.stringify({ noticeId: notice.id, body: '답변' }) });
    expect(replied?.status).toBe(201);
    expect(await replied?.json()).toMatchObject({ reply: { from: 'CEO', to: 'TC', body: '답변', kind: 'reply' } });
  } finally {
    listener.stop(true);
  }
  const verify = new MsgStore(path);
  expect(verify.list('TC').map(row => row.body)).toEqual(['답변']);
  expect(verify.list('CEO').map(row => row.id)).toEqual([notice.id, seatNotice.id, loopNotice.id, followUp.id]);
  expect(verify.list('DIG-LOOP').map(row => row.body)).toEqual(['루프 확인']);
  expect(verify.list('OP').map(row => row.body)).toEqual(['OP 확인']);
  expect(verify.getCursor('CEO')).toBe(0);
  verify.close();
  expect(ledger.show(first.id).status).toBe('open');
  expect((await handleOpsBoard(new Request('http://nexus.test/v1/ops-board/notices'), { authorize: () => false })).status).toBe(401);
});

test('eighteen decision responses are recorded in the temporary ledger without changing the card route', async () => {
  const { ledger } = fixture();
  const cards = Array.from({ length: 18 }, (_, index) => ledger.raise({
    title: `묶음 ${index + 1}`, category: 'other', scqa: { s: '상황', c: '결정 필요' },
    options: [{ key: 'a', label: '진행', consequence: '진행' }, { key: 'b', label: '대기', consequence: '대기' }],
    recommendation: { option: 'a', why: '권고 이유' }, raisedBy: { agent: 'OP' },
  }));
  const client = { fetchResponse: (path: string, init?: RequestInit) => dispatch(ledger, path, { ...init, headers: { ...auth, ...init?.headers } }).then(response => response!) };
  const visible = await pwaListOpenDecisions(client);
  expect(cards.every(card => visible.some(item => item.id === card.id))).toBe(true);
  for (const card of cards) {
    expect(await pwaDecide(client, card.id, 'a', '대표 의견')).toHaveProperty('decidedAt');
  }
  expect(cards.map(card => ledger.show(card.id).note)).toEqual(Array(18).fill('대표 의견'));
  expect(cards.every(card => ledger.show(card.id).status === 'decided')).toBe(true);
});

test('GET is owner-only, open-only, and returns full decision card material', async () => {
  const { ledger, first, second } = fixture();
  expect(isPublicRoute('GET', '/v1/decisions', { setupMode: false })).toBe(false);
  expect((await dispatch(ledger, '/v1/decisions?status=open'))?.status).toBe(401);
  expect((await dispatch(ledger, '/v1/decisions?status=open', { headers: { authorization: 'Bearer wrong' } }))?.status).toBe(401);
  const response = await dispatch(ledger, '/v1/decisions?status=open', { headers: auth });
  expect(response?.status).toBe(200);
  const body = await response?.json() as { decisions: Array<Record<string, unknown>> };
  expect(body.decisions).toHaveLength(2);
  const item = body.decisions.find(row => row.id === first.id)!;
  expect(item).toMatchObject({
    id: first.id, title: '첫 결정', situation: '가'.repeat(200),
    options: [{ id: 'a', label: '진행', consequence: '진행한다' }, { id: 'b', label: '대기', consequence: '대기한다' }],
    recommendation: { option: 'a', why: '빠르다' }, raisedAt: first.raisedAt, dueAt: first.dueAt,
    category: 'money', raisedBy: { agent: 'OP', track: 'OP' }, alternative: 'b', dissent: '반대 의견',
    crossCheck: [{ seat: 'TC', at: '2026-10-04T00:00:00.000Z', note: '검토됨' }], pendingQuestion: '전문 첫 줄\n전문 둘째 줄',
  });
  expect(item.scqa).toEqual(first.scqa);
  expect(item.scqa).toMatchObject({ s: '가'.repeat(220), c: '결정이 필요하다', q: '어느 쪽인가?', a: '지금 정한다' });
  expect(item.irreversible).toBe(true);
  // DESKTOP-HITL-CARD: a money decision is first class on every surface; no Elan ask behind it.
  expect([item.tier, item.surfaces, item.ask]).toEqual(['first_class', { badge: true, os: true, push: true, telegram: true }, undefined]);
  expect(body.decisions.find(row => row.id === second.id)).toMatchObject({ irreversible: false, crossCheckSkipped: '시간 부족' });
  expect(debug.events(20)).toContainEqual(expect.objectContaining({ category: 'decisions.api', event: 'listed', data: expect.objectContaining({ count: 2 }) }));
  expect((await dispatch(ledger, '/v1/decisions?status=all', { headers: auth }))?.status).toBe(400);
});

test('HQ-MENU: only the owner of a federation PC is «headquarters», and only that screen reads the past decisions', async () => {
  let ticks = 0;
  const { ledger, first, second } = fixture(() => new Date(Date.parse('2026-10-04T00:00:00Z') + 1000 * ticks++));
  const council = ledger.raise({
    title: '설치 위험 변경', category: 'scope', scqa: { s: '상황', c: '결정 필요' },
    options: [{ key: 'a', label: '설치', consequence: '설치한다' }, { key: 'b', label: '대기', consequence: '기다린다' }],
    recommendation: { option: 'a', why: '권고' }, raisedBy: { agent: 'rail' }, refs: ['tier:delegated'],
  });
  const ask = (query: string, deps: Partial<Parameters<typeof handleDecisions>[1]>) => handleDecisions(
    new Request(`http://localhost/v1/decisions?status=${query}`), { ledger, authorize: () => true, ...deps });
  for (const [ownerProof, federation, headquarters] of [[true, true, true], [true, false, false], [false, true, false]] as const) {
    const deps = { ownerProof: () => ownerProof, federation };
    expect((await (await ask('open', deps)).json() as { headquarters: boolean }).headquarters).toBe(headquarters);
    expect((await ask('decided', deps)).status).toBe(headquarters ? 200 : 403);
  }
  expect((await ask('decided', { authorize: () => false, ownerProof: () => true, federation: true })).status).toBe(401);
  const human = { kind: 'human', via: 'pwa', platformUserId: 'pwa-owner' } as const;
  ledger.decide(first.id, 'b', human);
  ledger.decide(council.id, 'a', human);
  ledger.decide(second.id, 'a', human);
  const past = (await (await ask('decided', { ownerProof: () => true, federation: true })).json() as { decisions: Array<{ id: string; choice: string; decidedBy: string }> }).decisions;
  expect(past.map(row => row.id)).toEqual([second.id, first.id]);
  expect(past[1]).toMatchObject({ choice: '대기', decidedBy: 'human', via: 'pwa' });
});

test('S longer than 200 characters is not cut in SCQA while legacy situation remains capped', async () => {
  const { ledger, first } = fixture();
  const response = await dispatch(ledger, '/v1/decisions?status=open', { headers: auth });
  const body = await response?.json() as { decisions: Array<{ id: string; situation: string; scqa: { s: string } }> };
  const card = body.decisions.find(item => item.id === first.id)!;
  expect(card.situation).toBe('가'.repeat(200));
  expect(card.scqa.s).toBe('가'.repeat(220));
});

test('list carries consequences and irreversible flag from the ledger card rule', async () => {
  const { ledger, first, second } = fixture();
  const response = await dispatch(ledger, '/v1/decisions?status=open', { headers: auth });
  const body = await response?.json() as { decisions: Array<{ id: string; irreversible: boolean; options: Array<{ consequence: string }> }> };
  expect(body.decisions.find(item => item.id === first.id)).toMatchObject({ irreversible: true, options: [{ consequence: '진행한다' }, { consequence: '대기한다' }] });
  expect(body.decisions.find(item => item.id === second.id)?.irreversible).toBe(false);
});

test('owner decision is listed once with the known device and without inventing an outcome', async () => {
  const { ledger, second } = fixture();
  const root = mkdtempSync(join(tmpdir(), 'decision-notice-history-'));
  roots.push(root);
  const trial = trialDoor(root);
  try {
    const req = new Request(`http://nexus.test/v1/decisions/${second.id}/decide`, post('b', 'private note'));
    registerRequestDevice(req, 'Duo');
    const opts = { metaApi: { bearerToken: 'owner-token', noAuth: false }, decisions: { ledger, ownerProof: () => true } } as unknown as NexusHttpServerOpts;
    const response = await routeRequest(req, opts, {} as never, null, createDevProxyRuntimeRef());
    expect(response?.status).toBe(200);
    expect(trial.door.ledger.keptAnswers(Date.now())).toMatchObject([
      { title: '둘째 결정', answer: 'b', device: 'Duo', fingerprint: null, outcome: null },
    ]);
    expect(JSON.stringify(trial.door.ledger.keptAnswers(Date.now()))).not.toContain('private note');
    expect((await dispatch(ledger, `/v1/decisions/${second.id}/decide`, post('b')))?.status).toBe(409);
    expect(trial.door.ledger.keptAnswers(Date.now())).toHaveLength(1);
  } finally { trial.close(); }
});

test('an owner decision keeps both authenticated device identity and notice history', async () => {
  const { ledger, second } = fixture();
  const root = mkdtempSync(join(tmpdir(), 'decision-both-histories-'));
  roots.push(root);
  const trial = trialDoor(root);
  try {
    const req = new Request(`http://nexus.test/v1/decisions/${second.id}/decide`, post('b'));
    registerRequestDevice(req, 'Duo');
    const response = await handleDecisions(req, { ledger, authorize: () => true, ownerProof: () => true, authenticatedDeviceId: 'trusted-device' });
    expect(response.status).toBe(200);
    expect(ledger.show(second.id).decidedBy).toMatchObject({ kind: 'human', deviceId: 'trusted-device' });
    expect(trial.door.ledger.keptAnswers(Date.now())).toMatchObject([
      { title: '둘째 결정', answer: 'b', device: 'Duo', fingerprint: null, outcome: null },
    ]);
    const again = await handleDecisions(new Request(`http://nexus.test/v1/decisions/${second.id}/decide`, post('b')), { ledger, authorize: () => true, ownerProof: () => true, authenticatedDeviceId: 'trusted-device' });
    expect(again.status).toBe(409);
    expect(trial.door.ledger.keptAnswers(Date.now())).toHaveLength(1);
  } finally { trial.close(); }
});

test('a gate-identified device is retained in owner history and late notices', async () => {
  const { ledger, second } = fixture();
  const root = mkdtempSync(join(tmpdir(), 'decision-gate-device-'));
  roots.push(root);
  const trial = trialDoor(root);
  try {
    const key = `decision-${second.id}`;
    trial.door.happened({ key, kind: 'decision', place: 'headquarters', url: '/', name: 'Choice' });
    const decide = (device: string) => {
      const req = new Request(`http://nexus.test/v1/decisions/${second.id}/decide`, post('b'));
      registerRequestDevice(req, device);
      return handleDecisions(req, { ledger, authorize: () => true, ownerProof: () => true });
    };
    expect((await decide('phone-a')).status).toBe(200);
    expect(ledger.show(second.id).decidedBy).toMatchObject({ kind: 'human', deviceId: 'phone-a' });
    expect(trial.door.ledger.get(key)).toMatchObject({ over_why: 'answered', answered_device: 'phone-a' });
    expect((await decide('phone-b')).status).toBe(409);
    expect(trial.door.ledger.get(key)).toMatchObject({ answered_device: 'phone-a', late_device: 'phone-b' });
    expect(trial.door.ledger.keptAnswers(Date.now())).toHaveLength(1);
  } finally { trial.close(); }
});

test('POST decides in the real temporary ledger as human; missing, closed and invalid choices map to 404/409/400', async () => {
  const { ledger, first, second } = fixture();
  const path = (id: string) => `/v1/decisions/${encodeURIComponent(id)}/decide`;
  expect(isPublicRoute('POST', path(first.id), { setupMode: false })).toBe(false);
  expect((await dispatch(ledger, path(first.id), { method: 'POST', body: JSON.stringify({ choice: 'a' }) }))?.status).toBe(401);
  expect(ledger.show(first.id).status).toBe('open');
  expect((await dispatch(ledger, path('missing'), post('a')))?.status).toBe(404);
  expect((await dispatch(ledger, path(first.id), post('z')))?.status).toBe(400);
  expect(ledger.show(first.id).status).toBe('open');
  // Irreversible (money): the first POST asks for the two-step confirm; a wrong or reused token is refused.
  const asked = await dispatch(ledger, path(first.id), post('a', '선택 이유'));
  expect(asked?.status).toBe(428);
  const { confirmToken } = await asked!.json() as { confirmToken: string };
  expect(confirmToken).toMatch(/^[0-9a-f]{32}$/);
  expect(ledger.show(first.id).status).toBe('open');
  const confirm = (token: string, choice = 'a') => ({ method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ choice, note: '선택 이유', confirmToken: token }) });
  expect((await dispatch(ledger, path(first.id), confirm(confirmToken, 'b')))?.status).toBe(409); // bound to choice a · now spent
  const again = await (await dispatch(ledger, path(first.id), post('a', '선택 이유')))!.json() as { confirmToken: string };
  const response = await dispatch(ledger, path(first.id), confirm(again.confirmToken));
  expect(response?.status).toBe(200);
  expect(await response?.json()).toMatchObject({ id: first.id, status: 'decided', choice: 'a', decidedBy: { kind: 'human' } });
  expect(ledger.show(first.id)).toMatchObject({ status: 'decided', decidedBy: { kind: 'human', via: 'pwa', platformUserId: 'pwa-owner' }, choice: 'a', note: '선택 이유' });
  expect(ledger.show(first.id).proof).toBeUndefined(); // not a release-critpath card — nothing is signed
  expect((await dispatch(ledger, path(first.id), post('b')))?.status).toBe(409);
  expect((await dispatch(ledger, path(second.id), { method: 'POST', headers: auth, body: '{}' }))?.status).toBe(400);
  const listed = await dispatch(ledger, '/v1/decisions?status=open', { headers: auth });
  expect((await listed?.json() as { decisions: Array<{ id: string }> }).decisions.map(item => item.id)).toEqual([second.id]);
  const events = debug.events(30).filter(event => event.category === 'decisions.api');
  expect(events).toContainEqual(expect.objectContaining({ event: 'decided', data: expect.objectContaining({ id: first.id }) }));
  for (const reason of ['not-found', 'bad_request', 'already-decided', 'confirm-invalid']) {
    expect(events).toContainEqual(expect.objectContaining({ event: 'rejected', data: expect.objectContaining({ reason }) }));
  }
  expect(JSON.stringify(events)).not.toContain('선택 이유');
});

test('GET serves the trail and same-category precedent that the now and precedent cells read', async () => {
  const { ledger, first, second } = fixture();
  ledger.decide(second.id, 'a', { kind: 'human' }, '과거 판단');
  const open = ledger.raise({ title: '열린 결정', category: 'other', scqa: { s: '상황', c: '결정 필요' },
    options: [{ key: 'a', label: '진행', consequence: '진행' }, { key: 'b', label: '대기', consequence: '대기' }],
    recommendation: { option: 'a', why: '빠르다' }, raisedBy: { agent: 'OP' } });
  const response = await dispatch(ledger, '/v1/decisions?status=open', { headers: auth });
  const body = await response?.json() as { decisions: Array<{
    id: string; history: Array<{ type: string; at?: string; by: string; choice?: string }>;
    precedent: { id: string; title: string; choice: string; decidedAt: string; decidedBy: string } | null }> };
  const item = body.decisions.find(row => row.id === open.id)!;
  expect(item.history).toEqual([{ type: 'raised', at: open.raisedAt!, by: 'OP' }]);
  expect(item.precedent).toMatchObject({ id: second.id, title: '둘째 결정', choice: '예', decidedBy: 'human' });
  expect(item.precedent!.decidedAt).toBe(ledger.show(second.id).decidedAt!);
  expect(body.decisions.find(row => row.id === first.id)!.precedent).toBeNull();
});

test('a precedent decided without a recorded actor stays unknown instead of being reported as autonomous', async () => {
  const { ledger, second } = fixture();
  ledger.decide(second.id, 'a', { kind: 'human' }, '과거 판단');
  const decided = ledger.list({ status: 'decided' })
    .map(entry => entry.id === second.id ? { ...entry, decidedBy: undefined } : entry);
  const open = ledger.raise({ title: '열린 결정', category: 'other', scqa: { s: '상황', c: '결정 필요' },
    options: [{ key: 'a', label: '진행', consequence: '진행' }, { key: 'b', label: '대기', consequence: '대기' }],
    recommendation: { option: 'a', why: '빠르다' }, raisedBy: { agent: 'OP' } });
  const stub = {
    list: (query: { status: 'open' | 'decided' }) => query.status === 'decided' ? decided : ledger.list(query),
    decide: ledger.decide.bind(ledger),
  } as unknown as DecisionLedger;
  const response = await dispatch(stub, '/v1/decisions?status=open', { headers: auth });
  const body = await response?.json() as { decisions: Array<{ id: string; precedent: Record<string, unknown> | null }> };
  const item = body.decisions.find(row => row.id === open.id)!;
  expect(item.precedent).not.toBeNull();
  expect(item.precedent!.decidedBy).toBeUndefined();
  expect(JSON.stringify(item.precedent)).not.toContain('auto');
});

test('route handler fails closed without an injected authorization check, even with a ledger', async () => {
  const { ledger, first } = fixture();
  expect((await handleDecisions(new Request('http://nexus.test/v1/decisions?status=open'), { ledger })).status).toBe(401);
  expect((await handleDecisions(new Request(`http://nexus.test/v1/decisions/${first.id}/decide`, post('a')), { ledger })).status).toBe(401);
  expect(ledger.show(first.id).status).toBe('open');
});

test('release-proof policy pack: the shipped pwa_confirm values parse; a malformed pack is loud', () => {
  expect(parseReleaseProofPolicy(readFileSync(releaseProofPolicyPath(), 'utf8'))).toEqual({ ttlMs: 300000, maxPending: 256 }); // 출처: #40665 graphs/policies/release-proof.yaml pwa_confirm (shipped values)
  expect(() => parseReleaseProofPolicy('version: 1\npwa_confirm:\n  ttl_ms: soon\n  max_pending: 256\n')).toThrow('release-proof policy: pwa_confirm.ttl_ms must be a positive integer');
  expect(() => parseReleaseProofPolicy('version: 2\npwa_confirm:\n  ttl_ms: 1\n  max_pending: 1\n')).toThrow('release-proof policy: version must be 1');
});

test('the list says which choice is the refusal, and says nothing when the card does not', async () => {
  const { ledger, first } = fixture();
  const named = ledger.raise({ title: 'Which hall?', category: 'scope', scqa: { s: 'situation', c: 'problem' }, options: [{ key: 'a', label: 'Small', consequence: 'cheap' }, { key: 'b', label: 'None', consequence: 'nothing', refuses: true }],
    recommendation: { skipped: true, reason: 'none' }, raisedBy: { agent: 'test' } });
  const response = await handleDecisions(new Request('http://nexus.test/v1/decisions?status=open'), { ledger, authorize: () => true });
  const { decisions } = await response.json() as { decisions: Array<{ id: string; options: Array<{ refuses?: boolean }> }> };
  const said = (id: string) => decisions.find(row => row.id === id)?.options.map(option => 'refuses' in option);
  expect(said(named.id)).toEqual([false, true]);
  expect(said(first.id)).toEqual([false, false]);
});

test('an organ card about its own trouble, kept from before the update, is not listed on a PC without a federation; its question about the result is', async () => {
  const { ledger } = fixture();
  const raise = (title: string, refs: string[]) => ledger.raise({ title, category: 'scope', scqa: { s: 'situation', c: 'problem' },
    options: [{ key: 'a', label: 'Retry', consequence: 'tries again' }, { key: 'b', label: 'Stop', consequence: 'stops' }],
    recommendation: { skipped: true, reason: 'none' }, raisedBy: { agent: 'organ:elanous-design' }, refs });
  raise('the world refuses a part', ['organ-blocked:elanous-design:18242a21447a#e1', 'decision-kind:organ-part-refused']);
  raise('a unit keeps failing', ['organ-human:elanous-design:retry:g1:unit-blocked:canvas:1']);
  raise('Is this page good?', ['organ-human:elanous-design:20261224:g1:sign-off:1']);
  const titles = async (federation: boolean) => {
    const response = await handleDecisions(new Request('http://nexus.test/v1/decisions?status=open'), { ledger, authorize: () => true, federation });
    return ((await response.json()) as { decisions: Array<{ title: string }> }).decisions.map(row => row.title);
  };
  const customer = await titles(false), headquarters = await titles(true);
  expect(customer).toContain('Is this page good?');
  expect(customer).not.toContain('the world refuses a part');
  expect(customer).not.toContain('a unit keeps failing');
  expect(headquarters).toEqual(expect.arrayContaining(['the world refuses a part', 'a unit keeps failing', 'Is this page good?']));
});

test('a phone page cannot choose a destructive consequence hidden behind a neutral label', async () => {
  const { ledger } = fixture();
  const entry = ledger.raise({ title: 'Choose an action', category: 'other', scqa: { s: 'A choice', c: 'A decision is needed' },
    options: [{ key: 'a', label: 'Continue', consequence: 'Delete the files' }, { key: 'b', label: 'Cancel', consequence: 'Do nothing', refuses: true }],
    recommendation: { skipped: true, reason: 'Owner decides' }, raisedBy: { agent: 'UX' } });
  const send = (choice: string) => dispatch(ledger, `/v1/decisions/${entry.id}/decide`, { method: 'POST',
    headers: { ...auth, 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone) Mobile' }, body: JSON.stringify({ choice }) });
  const refused = (await send('a'))!;
  expect([refused.status, (await refused.json() as { error: string }).error]).toEqual([403, 'finger-needed']);
  expect(ledger.list({ status: 'open' }).some(one => one.id === entry.id)).toBe(true);
  expect((await send('b'))!.status).toBe(200);
});

test('a page on a phone cannot decide what cannot be taken back; it can decide the rest, and a computer can decide both', async () => {
  const { ledger, first, second } = fixture();
  const from = (agent: string, choice: string, on?: string) => ({ method: 'POST', headers: { ...auth, 'content-type': 'application/json', 'user-agent': agent }, body: JSON.stringify({ choice, ...(on ? { on } : {}) }) });
  const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) Mobile/15E148', computer = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';
  const refused = (await dispatch(ledger, `/v1/decisions/${first.id}/decide`, from(phone, 'a')))!;
  expect([refused.status, (await refused.json() as { error: string }).error]).toEqual([403, 'finger-needed-both-ways']); // this card does not say which choice is the no
  expect((await dispatch(ledger, `/v1/decisions/${first.id}/decide`, from(computer, 'a', 'phone')))!.status).toBe(403); // a tablet that calls itself a computer
  expect((await dispatch(ledger, `/v1/decisions/${first.id}/decide`, from(computer, 'a')))!.status).toBe(428); // the second press, as before
  expect(ledger.list({ status: 'open' }).map((one) => one.id)).toContain(first.id);
  expect((await dispatch(ledger, `/v1/decisions/${second.id}/decide`, from(phone, 'b')))!.status).toBe(200);
});
