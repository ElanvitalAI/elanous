import { afterEach, expect, spyOn, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectTuiMemberSessionFile, readTuiMemberSession, type TuiMemberSessionFileState } from './member-session-contract.js';
import { APP_BUILD_APPROVAL_SESSION_MS, APP_BUILD_EXPECTED_MS, APP_BUILD_RESERVE_SESSION_MS, MEMBER_APP_SESSION_TTL_MS,
  assertMemberSessionCovers, MemberSessionExpiringError } from './member-session-budget.js';
import { createAppBuildPublishApprovalProvider, createAppBuildPublishApprovalTransport,
  registerAppBuildPublishApprovalProvider } from '../graph-runner/capability-providers/app-build-publish-approval.js';
import { createBuildExecution } from '../graph-runner/app-build/build-execution.js';
import { createAppBuildRunAuthority, relayMemberKeyFingerprint } from '../nexus/apps/app-build-run-authority.js';
import { connectApprovedMemberSession } from '../cli/member-connect.js';
import { decideGraphApproval, readGraphRun, runGraph } from '../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract,
  registerGraphCapabilityProviderDeclaration } from '../graph-runner/capabilities.js';
import { withCliAppBuildApprovalProvider } from '../graph-runner/app-build/cli-publish-approval-provider.js';
import { savedAppBuildApprovalResumeInput } from '../graph-runner/app-build/cli-publish-approval-resume.js';

// Synthetic token only — it must never reach a log line, an error message or stdout.
const TOKEN = 'aps_syntheticAbSessionNeverLogged';
const NOW = Date.parse('2026-11-17T09:00:00.000Z');
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function sessionFile(expiresAt: number, appSlug = 'demo-app'): string {
  const dir = mkdtempSync(join(tmpdir(), 'ab-session-budget-')); roots.push(dir);
  const path = join(dir, 'member-session.json');
  writeFileSync(path, JSON.stringify({ nexusUrl: 'https://api.elanous.ai', sessionToken: TOKEN,
    expiresAt: new Date(expiresAt).toISOString(), appSlug }), { mode: 0o600 });
  return path;
}
const valid = (remainingMs: number): TuiMemberSessionFileState =>
  ({ state: 'valid', appSlug: 'demo-app', expiresAtMs: NOW + remainingMs, remainingMs, dev: 1, ino: 1 });

test('the reserve budget fits inside one session TTL and reserves the approval window', () => {
  expect(APP_BUILD_RESERVE_SESSION_MS).toBe(APP_BUILD_EXPECTED_MS + APP_BUILD_APPROVAL_SESSION_MS);
  // 출처: src/nexus/apps/app-auth.ts DEFAULT_SESSION_TTL_MS — 새 세션 하나로 reserve 예산을 채울 수 있어야 한다.
  expect(Math.min(MEMBER_APP_SESSION_TTL_MS, APP_BUILD_RESERVE_SESSION_MS)).toBe(APP_BUILD_RESERVE_SESSION_MS);
});

test('the token-free inspector separates missing, expired, valid and unsafe envelopes on a fake clock', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ab-session-missing-')); roots.push(dir);
  expect(inspectTuiMemberSessionFile(join(dir, 'member-session.json'), NOW)).toEqual({ state: 'missing' });
  const expired = sessionFile(NOW - 1);
  const state = inspectTuiMemberSessionFile(expired, NOW);
  expect(state.state).toBe('expired');
  expect(JSON.stringify(state).includes(TOKEN)).toBe(false);
  expect(readTuiMemberSession(expired, NOW)).toBeUndefined();
  expect(readTuiMemberSession(expired, 0)?.sessionToken).toBe(TOKEN);
  const live = sessionFile(NOW + APP_BUILD_RESERVE_SESSION_MS);
  expect(inspectTuiMemberSessionFile(live, NOW)).toMatchObject({ state: 'valid', appSlug: 'demo-app', remainingMs: APP_BUILD_RESERVE_SESSION_MS });
  const linked = join(dir, 'linked.json'); symlinkSync(live, linked);
  expect(inspectTuiMemberSessionFile(linked, NOW)).toEqual({ state: 'unsafe' });
});

test('a near-expiry session refuses reserve up front with minutes only, and the expiring event carries no token', () => {
  const events: Array<Record<string, unknown>> = [];
  const short = APP_BUILD_RESERVE_SESSION_MS - 60_000;
  let caught: unknown;
  try { assertMemberSessionCovers('reserve', valid(short), (_event, data) => events.push(data)); }
  catch (error) { caught = error; }
  expect(caught).toBeInstanceOf(MemberSessionExpiringError);
  const error = caught as MemberSessionExpiringError;
  expect(error.message).toBe('BUILD_MEMBER_SESSION_EXPIRING');
  expect(error.userMessage.startsWith(`세션 잔여 ${short / 60_000}분 < 빌드 예상 ${APP_BUILD_RESERVE_SESSION_MS / 60_000}분 · 재연결 필요`)).toBe(true);
  expect(events).toEqual([{ stage: 'reserve', remainingMinutes: short / 60_000,
    requiredMinutes: APP_BUILD_RESERVE_SESSION_MS / 60_000, expired: false }]);
  expect(() => assertMemberSessionCovers('reserve', valid(APP_BUILD_RESERVE_SESSION_MS), () => {})).not.toThrow();
  expect(() => assertMemberSessionCovers('reserve', { state: 'missing' }, () => {})).not.toThrow();
});

test('build reserve refuses a near-expiry session before any owner or bridge call', async () => {
  let fetched = 0; let sessionReads = 0;
  const host = createBuildExecution({ sourceHead: 'a'.repeat(40), now: () => NOW,
    getSession: () => { sessionReads++; return { nexusUrl: 'https://api.elanous.ai', sessionToken: TOKEN, appSlug: 'demo-app' }; },
    inspectSession: () => valid(APP_BUILD_RESERVE_SESSION_MS - 60_000),
    fetcher: (async () => { fetched++; return Response.json({}); }) as unknown as typeof fetch });
  await expect(host.reserve('synthetic-owner', 'synthetic-run', 'demo-app')).rejects.toBeInstanceOf(MemberSessionExpiringError);
  expect(fetched).toBe(0);
  expect(sessionReads).toBe(0);
});

test('approval-start refuses a session that would lapse inside the approval window, before the bridge', async () => {
  let fetched = 0;
  const logSpy = spyOn(console, 'log'); const errorSpy = spyOn(console, 'error');
  const writeSpy = spyOn(process.stdout, 'write');
  try {
    const transport = createAppBuildPublishApprovalTransport({ sourceHead: 'a'.repeat(40),
      configDir: join(tmpdir(), 'ab-session-no-runtime'), runtimePath: join(tmpdir(), 'ab-session-no-runtime.json'),
      inspectSession: () => valid(APP_BUILD_APPROVAL_SESSION_MS - 60_000),
      fetcher: (async () => { fetched++; return Response.json({}); }) as unknown as typeof fetch });
    await expect(transport('approval-start', 'demo-app', 'synthetic-run', 'synthetic-owner'))
      .rejects.toBeInstanceOf(MemberSessionExpiringError);
    const controller = new AbortController();
    const provider = createAppBuildPublishApprovalProvider({ transport,
      presentApprovalUrl: async () => {}, trustedWindow: context => ({ signal: context.signal!, deadlineAtMs: Date.now() + 60_000 }) });
    const result = await provider({ runId: 'synthetic-run', verifiedOwnerId: 'synthetic-owner', signal: controller.signal,
      nodeInput: { action: 'start', appSlug: 'demo-app', requireOwner: 'synthetic-owner' },
      graphInput: { context: { memberId: 'synthetic-owner' } } } as never);
    expect(result).toEqual({ ok: false, outcome: 'failed', error: `BUILD_MEMBER_SESSION_EXPIRING: 세션 잔여 ${
      (APP_BUILD_APPROVAL_SESSION_MS - 60_000) / 60_000}분 < 승인 예상 ${APP_BUILD_APPROVAL_SESSION_MS / 60_000}분 · 재연결 필요 (같은 앱으로 elanous member connect 뒤 승인을 재개하면 이 빌드는 유지됩니다)` });
    expect(fetched).toBe(0);
    const printed = [...logSpy.mock.calls, ...errorSpy.mock.calls, ...writeSpy.mock.calls].map(call => call.map(String).join(' ')).join('\n');
    expect(printed.includes(TOKEN)).toBe(false);
  } finally { logSpy.mockRestore(); errorSpy.mockRestore(); writeSpy.mockRestore(); }
});

test('75-minute build outlives 60-minute session: same-app reconnect rebinds seal and resumes approval without restarting build', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ab-session-outlives-75m-'))); roots.push(root);
  chmodSync(root, 0o700);
  const configDir = join(root, 'config');
  const sessionPath = join(configDir, 'member-session.json');
  const keyPath = join(configDir, 'member.key');
  const authorityRoot = join(root, 'authority');
  const stateRoot = join(root, 'state');
  const graph = join(root, 'app-build.yaml');
  const head = 'a'.repeat(40);
  const runId = 'run-75m-outlive';
  const initialToken = 'aps_syntheticInitial75m';
  const refreshedToken = 'aps_syntheticRefreshed75m';
  const otherAppToken = 'aps_syntheticOtherApp75m';
  const approvalUrl = 'https://api.elanous.ai/v1/members/deployment-approvals/8f195ad4-a4e2-4b31-a7bc-155602760279';
  const input = { appSlug: 'demo-app', context: { memberId: 'owner-a' } };

  // Start at t=0 with a fresh 60m session and existing relay key.
  let clock = NOW;
  mkdirSync(configDir, { mode: 0o700 });
  writeFileSync(keyPath, 'emk_SyntheticKey75m', { mode: 0o600 });
  writeFileSync(join(configDir, 'config.json'), JSON.stringify({ nexus: { relay: { memberKeyFile: keyPath } } }), { mode: 0o600 });
  writeFileSync(sessionPath, JSON.stringify({ nexusUrl: 'https://api.elanous.ai', sessionToken: initialToken,
    expiresAt: new Date(clock + MEMBER_APP_SESSION_TTL_MS).toISOString(), appSlug: 'demo-app' }), { mode: 0o600 });
  writeFileSync(join(root, 'recipes.yaml'), '{}\n');
  writeFileSync(graph, 'apiVersion: elanous.dev/graph/v2\n'
    + 'graph: { id: app-build, version: 1.0.0, layer: flow, purpose: session-outlives-build-proof }\n'
    + 'entry: materialize\n'
    + 'nodes:\n'
    + '  - { id: materialize, type: capability, requires: source-build.materialize@1 }\n'
    + '  - id: review-publish\n'
    + '    type: hitl\n'
    + '    with: { approval: "publish?" }\n'
    + '    hitl:\n'
    + '      options:\n'
    + '        - { key: y, exit: approved, default: false }\n'
    + '        - { key: N, exit: declined, default: true }\n'
    + '  - { id: publish-approval, type: capability, requires: app-build.publish-approval@1, with: { action: start, appSlug: $input.appSlug, requireOwner: $context.memberId } }\n'
    + '  - { id: publish, type: capability, requires: source-build.publish@1 }\n'
    + 'edges:\n'
    + '  - { from: materialize, on: outcome, map: { done: review-publish, failed: failed } }\n'
    + '  - { from: review-publish, on: outcome, map: { approved: publish-approval, declined: failed } }\n'
    + '  - { from: publish-approval, on: outcome, map: { done: publish, failed: failed } }\n'
    + '  - { from: publish, on: outcome, map: { done: done, failed: failed } }\n'
    + 'terminal: [done, failed]\n');

  // Reserve checks session budget and Nexus issues a 2h build seal using expired-tolerant retainedSession(..., 0).
  assertMemberSessionCovers('reserve', inspectTuiMemberSessionFile(sessionPath, clock), () => {});
  const authority = createAppBuildRunAuthority({ root: authorityRoot, hostKey: 'c'.repeat(64),
    now: () => clock, retainedSession: () => readTuiMemberSession(sessionPath, 0),
    relayKeyFingerprint: () => relayMemberKeyFingerprint(configDir) });
  const grant = { ownerId: 'owner-a', userSlug: 'owner-slot', runId, appSlug: 'demo-app', sourceHead: head,
    issuerExpiresAt: new Date(clock + 2 * MEMBER_APP_SESSION_TTL_MS).toISOString() };
  authority.issue(grant, readTuiMemberSession(sessionPath, clock)!);

  let materializes = 0;
  let publishes = 0;
  const makeRegistry = () => {
    let registry = registerAppBuildPublishApprovalProvider(emptyGraphCapabilityRegistry(), {
      transport: createAppBuildPublishApprovalTransport({ sourceHead: head, configDir,
        runtimePath: join(root, 'missing-runtime.json'),
        inspectSession: () => inspectTuiMemberSessionFile(sessionPath, clock),
        fetcher: (async () => { throw new Error('expired session must fail before bridge fetch'); }) as unknown as typeof fetch }),
    });
    registry = registerGraphCapabilityContract(registry, { id: 'source-build.materialize@1', input: { type: 'object' }, output: { type: 'object' } });
    registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'fake-materialize',
      provides: ['source-build.materialize@1'], tier: 'free', invoke: async () => {
        materializes++;
        return { ok: true, outcome: 'done', result: { materialized: true } };
      } });
    registry = registerGraphCapabilityContract(registry, { id: 'source-build.publish@1', input: { type: 'object' }, output: { type: 'object' } });
    return registerGraphCapabilityProviderDeclaration(registry, { id: 'fake-publish',
      provides: ['source-build.publish@1'], tier: 'free', invoke: async () => {
        const owner = authority.resolve(runId, 'demo-app', head);
        if (owner?.memberId !== 'owner-a') return { ok: false, outcome: 'failed', error: 'seal-revoked' };
        publishes++;
        return { ok: true, outcome: 'done', result: { status: 'published' } };
      } });
  };

  // Phase 1: materialize completes and pauses at review-publish; owner approves.
  const awaiting = await runGraph(graph, { runId, input, verifiedOwnerId: 'owner-a', quiet: true,
    deps: { root: stateRoot, capabilityProviders: makeRegistry() } });
  expect(awaiting.status).toBe('awaiting-approval');
  expect(materializes).toBe(1);
  decideGraphApproval('app-build', runId, 'approved', 'owner-a', stateRoot, { nodeId: 'review-publish', visit: 1 });

  // Phase 2: 75 minutes elapsed (출처: 11-17 데모 4차 33cf2d41, 60분 세션 TTL < ~75분 빌드).
  clock = NOW + MEMBER_APP_SESSION_TTL_MS + 15 * 60_000;
  expect(readTuiMemberSession(sessionPath, clock)).toBeUndefined();
  expect(authority.resolve(runId, 'demo-app', head)).toEqual({ memberId: 'owner-a', userSlug: 'owner-slot' });

  const expiredRegistry = withCliAppBuildApprovalProvider(makeRegistry(), { ownerId: 'owner-a', runId,
    appSlug: 'demo-app', signal: new AbortController().signal, pollIntervalMsForTesting: 10,
    presentUrl: () => {},
    transport: createAppBuildPublishApprovalTransport({ sourceHead: head, configDir,
      runtimePath: join(root, 'missing-runtime.json'),
      inspectSession: () => inspectTuiMemberSessionFile(sessionPath, clock),
      fetcher: (async () => { throw new Error('expired session must fail before bridge fetch'); }) as unknown as typeof fetch }) });
  const failed = await runGraph(graph, { resumeRunId: runId, verifiedOwnerId: 'owner-a',
    signal: new AbortController().signal, quiet: true, deps: { root: stateRoot, capabilityProviders: expiredRegistry } });
  expect(failed.status).toBe('failed');
  const failedApproval = failed.nodes.find(node => node.nodeId === 'publish-approval')!;
  expect(failedApproval.error).toBe(
    `BUILD_MEMBER_SESSION_EXPIRING: 세션 잔여 0분 < 승인 예상 ${APP_BUILD_APPROVAL_SESSION_MS / 60_000}분 · 재연결 필요 (같은 앱으로 elanous member connect 뒤 승인을 재개하면 이 빌드는 유지됩니다)`);
  expect(publishes).toBe(0);

  // Phase 3: same member reconnects to the same app (replaces expired file atomically, keeps existing relay key).
  clock += 60_000;
  const refreshedExpiresAt = new Date(clock + MEMBER_APP_SESSION_TTL_MS).toISOString();
  await connectApprovedMemberSession({ nexusUrl: 'https://api.elanous.ai', configDir,
    code: 'synthetic-code', state: 'synthetic-state', codeVerifier: 'synthetic-verifier', now: () => clock,
    fetchImpl: (async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/exchange')) return Response.json({ sessionToken: refreshedToken,
        expiresAt: refreshedExpiresAt, appSlot: { appSlug: 'demo-app' } });
      if (String(url).includes('/v1/members/owner')) return Response.json({ memberId: 'owner-a' });
      return Response.json({ error: 'existing-relay-kept' }, { status: 503 });
    }) as typeof fetch });
  expect(readTuiMemberSession(sessionPath, clock)?.sessionToken).toBe(refreshedToken);

  // Phase 4: trusted CLI resume accepts the BUILD_MEMBER_SESSION_EXPIRING failure and publishes without restarting materialize.
  const saved = readGraphRun('app-build', runId, stateRoot);
  const restart = savedAppBuildApprovalResumeInput(saved, graph, clock);
  expect(restart).toEqual({ input, executionId: failedApproval.executionId! });
  const approvalActions: string[] = [];
  const resumedRegistry = withCliAppBuildApprovalProvider(makeRegistry(), { ownerId: 'owner-a', runId,
    appSlug: 'demo-app', signal: new AbortController().signal, pollIntervalMsForTesting: 10,
    presentUrl: () => {},
    transport: async action => {
      assertMemberSessionCovers(action, inspectTuiMemberSessionFile(sessionPath, clock), () => {});
      approvalActions.push(action);
      return action === 'approval-start'
        ? { status: 'approval-pending', approvalUrl, pendingExpiresAt: new Date(Date.now() + 60_000).toISOString() }
        : { status: 'approval-approved' };
    } });
  const resumed = await runGraph(graph, { resumeRunId: runId, fromVisitId: restart.executionId,
    verifiedOwnerId: 'owner-a', signal: new AbortController().signal, quiet: true,
    deps: { root: stateRoot, capabilityProviders: resumedRegistry } });
  expect(resumed.status).toBe('done');
  expect(approvalActions).toEqual(['approval-start', 'approval-poll']);
  expect(materializes).toBe(1);
  expect(publishes).toBe(1);

  // Negative control 1: replaying the retired initial session revokes the rebound seal.
  writeFileSync(sessionPath, JSON.stringify({ nexusUrl: 'https://api.elanous.ai', sessionToken: initialToken,
    expiresAt: refreshedExpiresAt, appSlug: 'demo-app' }), { mode: 0o600 });
  expect(authority.resolve(runId, 'demo-app', head)).toBeNull();

  // Negative control 2: reconnecting to a different app still revokes an active build seal.
  const secondRunId = 'run-75m-other-app';
  writeFileSync(sessionPath, JSON.stringify({ nexusUrl: 'https://api.elanous.ai', sessionToken: refreshedToken,
    expiresAt: new Date(clock + MEMBER_APP_SESSION_TTL_MS).toISOString(), appSlug: 'demo-app' }), { mode: 0o600 });
  authority.issue({ ...grant, runId: secondRunId,
    issuerExpiresAt: new Date(clock + 2 * MEMBER_APP_SESSION_TTL_MS).toISOString() },
    readTuiMemberSession(sessionPath, clock)!);
  clock += MEMBER_APP_SESSION_TTL_MS + 60_000;
  await connectApprovedMemberSession({ nexusUrl: 'https://api.elanous.ai', configDir,
    code: 'synthetic-code-2', state: 'synthetic-state-2', codeVerifier: 'synthetic-verifier-2', now: () => clock,
    fetchImpl: (async (url: RequestInfo | URL) => {
      if (String(url).endsWith('/exchange')) return Response.json({ sessionToken: otherAppToken,
        expiresAt: new Date(clock + MEMBER_APP_SESSION_TTL_MS).toISOString(), appSlot: { appSlug: 'other-app' } });
      if (String(url).includes('/v1/members/owner')) return Response.json({ memberId: 'owner-a' });
      return Response.json({ error: 'existing-relay-kept' }, { status: 503 });
    }) as typeof fetch });
  expect(authority.resolve(secondRunId, 'demo-app', head)).toBeNull();

  // Negative control 3: BUILD_MEMBER_SESSION_EXPIRING without a passing materialize stays refused.
  const brokenMaterialize = { ...saved, nodes: saved.nodes.map(node => node.nodeId === 'materialize' ? { ...node, ok: false } : node) };
  expect(() => savedAppBuildApprovalResumeInput(brokenMaterialize, graph, clock)).toThrow();
});
