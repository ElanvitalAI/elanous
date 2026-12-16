import { createHash } from 'node:crypto';
import { expect, test } from 'bun:test';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMemberStore } from './member-store.js';
import { createMemberConnectEntry } from './member-connect-entry-api.js';
import { createMembersApi } from './members-api.js';

const apiOrigin = 'https://api.example.test';
const webOrigin = 'https://app.example.test';
const verifier = 'v'.repeat(43);
const challenge = createHash('sha256').update(verifier).digest('base64url');
const state = 's'.repeat(43);
const pollSecret = 'p'.repeat(43);

function fixture(sub: string) {
  const dir = mkdtempSync(join(tmpdir(), 'member-connect-deletion-'));
  const at = Date.parse('2026-11-14T09:00:00.000Z');
  const path = join(dir, 'members.sqlite');
  const store = createMemberStore({ path, now: () => at });
  const member = store.register({ sub, email: sub + '@example.test', emailVerified: true, name: sub },
    { consents: { privacy: 'v1', terms: 'v1' } }, new Date(at).toISOString());
  let issued = 0;
  const api = createMembersApi({ store, now: () => at,
    google: { redirectUri: apiOrigin + '/v1/members/oauth/google/callback' } as never,
    successRedirectUri: webOrigin + '/member', webOrigin,
    issueOwnerSession: () => { issued++; return { sessionToken: 'aps_fake-owner-session', expiresAt: '2026-11-15T09:00:00.000Z' }; },
  });
  const cookie = '__Host-elanous_member_session=' + member.session.token;
  const start = async () => {
    const response = await api.handle(new Request(apiOrigin + '/v1/members/connect/start', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state, codeChallenge: challenge, pollSecret }),
    }));
    const body = await response?.json() as { id: string; approvalUrl: string; userCode: string };
    return { response, ...body };
  };
  const preview = async (approvalUrl: string) => {
    const response = await api.handle(new Request(approvalUrl, { headers: { cookie } }));
    const csrf = /name="csrf" value="([^"]+)"/.exec(await response?.text() ?? '')?.[1];
    return { response, csrf };
  };
  const approve = (approvalUrl: string, csrf: string, userCode: string) => api.handle(new Request(approvalUrl, {
    method: 'POST', headers: { origin: apiOrigin, cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf, userCode }).toString(),
  }));
  const deleteAccount = (origin: string) => api.handle(new Request(apiOrigin + '/v1/members', {
    method: 'DELETE', headers: { origin, cookie },
  }));
  const poll = (id: string) => api.handle(new Request(apiOrigin + '/v1/members/connect/poll?id=' + id, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pollSecret }),
  }));
  const exchange = (code: string) => api.handle(new Request(apiOrigin + '/v1/members/app-slot/exchange', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, state, codeVerifier: verifier }),
  }));
  return { api, store, member, path, dir, cookie, start, preview, approve, deleteAccount, poll, exchange,
    issued: () => issued, close: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

test('foreign-origin deletion and wrong user code cannot cancel or approve a valid TUI connection', async () => {
  const box = fixture('control-member');
  try {
    const started = await box.start();
    const page = await box.preview(started.approvalUrl);
    expect(started.response?.status).toBe(201);
    expect(page.response?.status).toBe(200);
    expect(page.csrf).toBeTruthy();
    const deniedDelete = await box.deleteAccount('https://foreign.example.test');
    const wrongCode = await box.approve(started.approvalUrl, page.csrf!, 'ABCD-EFGH');
    const approved = await box.approve(started.approvalUrl, page.csrf!, started.userCode);
    const polled = await box.poll(started.id);
    const pollBody = await polled?.json() as { code?: string };
    const exchanged = pollBody.code ? await box.exchange(pollBody.code) : undefined;
    const observed = { foreignDelete: deniedDelete?.status, wrongCode: wrongCode?.status,
      approval: approved?.status, poll: polled?.status, exchange: exchanged?.status, issuerCalls: box.issued() };
    expect(observed).toEqual({ foreignDelete: 403, wrongCode: 403, approval: 200, poll: 200, exchange: 200, issuerCalls: 1 });
  } finally { box.close(); }
});

test('account deletion after approval must not deliver or exchange the pending TUI code', async () => {
  const box = fixture('cancel-member');
  try {
    const started = await box.start();
    const page = await box.preview(started.approvalUrl);
    expect(started.response?.status).toBe(201);
    expect(page.response?.status).toBe(200);
    const approved = await box.approve(started.approvalUrl, page.csrf!, started.userCode);
    const deleted = await box.deleteAccount(webOrigin);
    const profile = await box.api.handle(new Request(apiOrigin + '/v1/members', { headers: { cookie: box.cookie } }));
    const polled = await box.poll(started.id);
    const pollBody = await polled?.json() as { code?: string };
    const exchanged = pollBody.code ? await box.exchange(pollBody.code) : undefined;
    const observed = { approval: approved?.status, deletion: deleted?.status, staleProfile: profile?.status,
      codeDelivered: Boolean(pollBody.code), exchangeStatus: exchanged?.status ?? null, issuerCalls: box.issued() };
    expect(observed.approval).toBe(200);
    expect(observed.deletion).toBe(202);
    expect(observed.staleProfile).toBe(401);
    expect({ codeDelivered: observed.codeDelivered, exchangeStatus: observed.exchangeStatus,
      issuerCalls: observed.issuerCalls }).toEqual({ codeDelivered: false, exchangeStatus: null, issuerCalls: 0 });
  } finally { box.close(); }
});

test('account deletion before approval prevents stale browser approval and code delivery', async () => {
  const box = fixture('cancel-before-member');
  try {
    const started = await box.start();
    const page = await box.preview(started.approvalUrl);
    expect(started.response?.status).toBe(201);
    expect(page.response?.status).toBe(200);
    const deleted = await box.deleteAccount(webOrigin);
    const staleApproval = await box.approve(started.approvalUrl, page.csrf!, started.userCode);
    const polled = await box.poll(started.id);
    const pollBody = await polled?.json() as { code?: string; approved?: boolean };
    const observed = { deletion: deleted?.status, staleApproval: staleApproval?.status,
      poll: polled?.status, codeDelivered: Boolean(pollBody.code), issuerCalls: box.issued() };
    expect(observed).toEqual({ deletion: 202, staleApproval: 401, poll: 202, codeDelivered: false, issuerCalls: 0 });
  } finally { box.close(); }
});

type RaceOrderingEvent =
  | 'decision-lock-entered'
  | 'delete-attempt'
  | 'decision-response-committed'
  | 'delete-committed';

/**
 * Deterministic commit-ordering verifier (MEMBER-DELETION-COMMIT-MARKER-PROOF):
 * proves real SQLite commit serialization from explicit commit-complete markers and event order,
 * never passing on attempt-marker / sleep / child.exitCode heuristics alone.
 */
function verifyDeletionCommitOrdering(
  events: readonly string[],
  mode: 'delete-first' | 'decision-first',
  commitMarkerPresent: boolean,
): { ok: true } | { ok: false; reason: string } {
  if (!commitMarkerPresent) {
    return { ok: false, reason: 'missing child DELETE commit-complete marker' };
  }
  const pos = (event: RaceOrderingEvent): number | undefined =>
    events.includes(event) ? events.indexOf(event) : undefined;
  const deleteAttempt = pos('delete-attempt');
  const deleteCommitted = pos('delete-committed');
  const decisionEntered = pos('decision-lock-entered');
  const decisionCommitted = pos('decision-response-committed');

  if (deleteAttempt === undefined || deleteCommitted === undefined) {
    return { ok: false, reason: 'missing delete-attempt or delete-committed event' };
  }
  if (deleteAttempt >= deleteCommitted) {
    return { ok: false, reason: 'delete-committed occurred before delete-attempt' };
  }

  if (mode === 'delete-first') {
    if (decisionEntered !== undefined && decisionEntered < deleteCommitted) {
      return { ok: false, reason: 'decision entered before delete-committed in delete-first mode' };
    }
    if (decisionCommitted !== undefined) {
      return { ok: false, reason: 'decision-response-committed must not occur in delete-first mode' };
    }
    return { ok: true };
  }

  if (decisionEntered === undefined || decisionCommitted === undefined) {
    return { ok: false, reason: 'missing decision-lock-entered or decision-response-committed event' };
  }
  if (!(decisionEntered < deleteAttempt && deleteAttempt < decisionCommitted && decisionCommitted < deleteCommitted)) {
    return {
      ok: false,
      reason: `decision-first causal order violated: ${events.join(' -> ')}`,
    };
  }
  return { ok: true };
}

test('MEMBER-DELETION-COMMIT-MARKER-PROOF: ordering verifier rejects missing commit marker and ordering violations', () => {
  // Attempt-only without commit-complete marker MUST fail.
  expect(verifyDeletionCommitOrdering(
    ['decision-lock-entered', 'delete-attempt', 'decision-response-committed'],
    'decision-first',
    false,
  ).ok).toBe(false);

  // Child committing DELETE before parent finishes decision MUST fail in decision-first mode.
  expect(verifyDeletionCommitOrdering(
    ['decision-lock-entered', 'delete-attempt', 'delete-committed', 'decision-response-committed'],
    'decision-first',
    true,
  ).ok).toBe(false);

  // Decision executing before DELETE commits MUST fail in delete-first mode.
  expect(verifyDeletionCommitOrdering(
    ['decision-lock-entered', 'delete-attempt', 'delete-committed'],
    'delete-first',
    true,
  ).ok).toBe(false);

  // Strict serialized causal order passes.
  expect(verifyDeletionCommitOrdering(
    ['decision-lock-entered', 'delete-attempt', 'decision-response-committed', 'delete-committed'],
    'decision-first',
    true,
  )).toEqual({ ok: true });
});

test('poll code decision and deletion serialize across separate SQLite processes', async () => {
  const childPath = join(import.meta.dir, 'member-connect-deletion-child.ts');
  const at = Date.parse('2026-11-14T09:00:00.000Z');
  const setup = async (
    box: ReturnType<typeof fixture>,
    hooks?: { beforeDecision?: () => void; afterDecisionInsideLock?: () => void },
  ) => {
    const guardedStore = { ...box.store,
      withActiveForAuth: <T>(memberId: string, effect: () => T) => box.store.withActiveForAuth(memberId, () => {
        hooks?.beforeDecision?.();
        const result = effect();
        hooks?.afterDecisionInsideLock?.();
        return result;
      }),
    };
    const entry = createMemberConnectEntry({ origin: apiOrigin, now: () => at,
      memberForRequest: () => box.member.id, store: guardedStore });
    const start = await entry.handle(new Request(apiOrigin + '/v1/members/connect/start', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state, codeChallenge: challenge, pollSecret }),
    }));
    const { id, approvalUrl, userCode } = await start!.json() as { id: string; approvalUrl: string; userCode: string };
    const page = await entry.handle(new Request(approvalUrl));
    const csrf = /name="csrf" value="([^"]+)"/.exec(await page!.text())![1];
    const approved = await entry.handle(new Request(approvalUrl, { method: 'POST', headers: { origin: apiOrigin },
      body: new URLSearchParams({ csrf, userCode }).toString() }));
    expect(approved?.status).toBe(200);
    const poll = () => entry.handle(new Request(apiOrigin + '/v1/members/connect/poll?id=' + id, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pollSecret }),
    }));
    return { poll };
  };
  const spawnDeletion = (
    box: ReturnType<typeof fixture>,
    ready: string,
    go: string,
    attempting: string,
    committed: string,
    eventLog: string,
  ) => Bun.spawn({
    cmd: [process.execPath, childPath, box.path, box.member.session.token, ready, go, attempting, committed, eventLog, String(at)],
    stdout: 'ignore', stderr: 'pipe',
  });
  const awaitMarker = async (marker: string) => {
    const deadline = Date.now() + 3_000; // 출처: #37816 existing SQLite child marker wait bound
    while (!existsSync(marker) && Date.now() < deadline) await Bun.sleep(5); // 출처: #37816 poll interval
    expect(existsSync(marker)).toBe(true);
  };
  const readEvents = (eventLog: string): string[] =>
    existsSync(eventLog) ? readFileSync(eventLog, 'utf8').trim().split('\n').filter(Boolean) : [];

  const deletedFirst = fixture('poll-delete-first');
  try {
    const eventLog = join(deletedFirst.dir, 'delete-first.events');
    const committed = join(deletedFirst.dir, 'delete-first.committed');
    const { poll } = await setup(deletedFirst, {
      beforeDecision: () => appendFileSync(eventLog, 'decision-lock-entered\n'),
      afterDecisionInsideLock: () => appendFileSync(eventLog, 'decision-response-committed\n'),
    });
    const ready = join(deletedFirst.dir, 'delete-first.ready');
    const go = join(deletedFirst.dir, 'delete-first.go');
    writeFileSync(go, 'go');
    const child = spawnDeletion(
      deletedFirst,
      ready,
      go,
      join(deletedFirst.dir, 'delete-first.attempting'),
      committed,
      eventLog,
    );
    expect(await child.exited).toBe(0);
    await awaitMarker(committed);
    const commitPayload = JSON.parse(readFileSync(committed, 'utf8')) as { committed: boolean; deleted: boolean; atNs: string };
    expect(commitPayload.committed).toBe(true);
    expect(commitPayload.deleted).toBe(true);
    const polled = await poll();
    expect(polled?.status).toBe(401);
    // The unauthorized response is generated only after the child DELETE commit marker exists.
    const responseAtNs = polled?.headers.get('x-member-connect-response-at-ns');
    expect(responseAtNs).toBeTruthy();
    expect(BigInt(responseAtNs!) > BigInt(commitPayload.atNs)).toBe(true);
    expect(verifyDeletionCommitOrdering(readEvents(eventLog), 'delete-first', existsSync(committed))).toEqual({ ok: true });
  } finally { deletedFirst.close(); }

  const decisionFirst = fixture('poll-decision-first');
  try {
    let commitMarkerAbsentDuringDecision = false;
    const ready = join(decisionFirst.dir, 'decision-first.ready');
    const go = join(decisionFirst.dir, 'decision-first.go');
    const attempting = join(decisionFirst.dir, 'decision-first.attempting');
    const committed = join(decisionFirst.dir, 'decision-first.committed');
    const eventLog = join(decisionFirst.dir, 'decision-first.events');
    const { poll } = await setup(decisionFirst, {
      beforeDecision: () => {
        appendFileSync(eventLog, 'decision-lock-entered\n');
        writeFileSync(go, 'go');
        const deadline = Date.now() + 3_000; // 출처: #37816 existing SQLite lock wait bound
        while (!existsSync(attempting) && Date.now() < deadline)
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); // 출처: #37816 spin interval
        if (!existsSync(attempting)) throw new Error('deletion child did not attempt');
      },
      afterDecisionInsideLock: () => {
        // While parent still holds the SQLite write lock, the child's DELETE cannot have committed.
        commitMarkerAbsentDuringDecision = !existsSync(committed);
        appendFileSync(eventLog, 'decision-response-committed\n');
      },
    });
    const child = spawnDeletion(decisionFirst, ready, go, attempting, committed, eventLog);
    await awaitMarker(ready);
    const delivered = await poll();
    expect(delivered?.status).toBe(200);
    const deliveredBody = await delivered?.json() as { code?: string };
    expect(typeof deliveredBody.code).toBe('string');
    expect(commitMarkerAbsentDuringDecision).toBe(true);
    // Response object exists before the child can publish its commit-complete marker.
    const responseAtNs = delivered?.headers.get('x-member-connect-response-at-ns');
    expect(responseAtNs).toBeTruthy();
    expect(existsSync(committed)).toBe(false);
    expect(await child.exited).toBe(0);
    await awaitMarker(committed);
    const commitPayload = JSON.parse(readFileSync(committed, 'utf8')) as { committed: boolean; deleted: boolean };
    expect(commitPayload.committed).toBe(true);
    expect(commitPayload.deleted).toBe(true);
    expect(verifyDeletionCommitOrdering(readEvents(eventLog), 'decision-first', existsSync(committed))).toEqual({ ok: true });
    expect(decisionFirst.store.activeForAuth(decisionFirst.member.id)).toBe(false);
    expect((await poll())?.status).toBe(404);
  } finally { decisionFirst.close(); }
});
