import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { APP_BUILD_MEMBER_CONNECTION_ERROR, APP_BUILD_PUBLISH_NEEDS_CONNECTION, autofillAppBuildArgs, classifyAppBuildIntent, inferAppBuildDataNeeds } from './app-build-autofill.js';
import { createPluginRouteAdapter } from './route-adapter.js';
import { runAppBuild } from '../../agent/app-build-plugin.js';
import { createBuildExecution } from '../../graph-runner/app-build/build-execution.js';

const SLOT = 'a1b2c3d4e5f6a1b2c3d4e5f6';
const member = { verifiedOwner: { id: 'member-a', appSlug: SLOT } };
const pluginRoot = resolve(import.meta.dir, '../../../plugins');

test.each([
  ['용평 스키 강습 예약 앱 만들어줘', { database: true, mail: false, auth: false, seed: false }, '용평 스키 강습 예약'],
  ['콘서트 티케팅 시스템 만들어서 가상 데이터로 채워 넣고 배포해줘', { database: true, mail: false, auth: false, seed: true }, '콘서트 티케팅'],
  ['회원 로그인되는 동호회 게시판 앱 만들고 가입하면 이메일 보내줘', { database: true, mail: true, auth: true, seed: false }, undefined],
  ['Build a ski lesson booking app with sample data', { database: true, mail: false, auth: false, seed: true }, 'ski lesson booking'],
  ['create a newsletter signup website', { database: false, mail: true, auth: true, seed: false }, 'newsletter signup'],
] as const)('one line fills intent, member slot, handle source and data needs: %s', (line, needs, name) => {
  expect(classifyAppBuildIntent(line)).toBe(true);
  const result = autofillAppBuildArgs({ ask: line }, member);
  if (result.status !== 'filled') throw new Error(result.error);
  expect(result.filled).toMatchObject({ intent: 'app-build', intentSource: 'line-cue', appSlug: SLOT,
    appSlugSource: 'verified-member-slot', appSlugReplaced: false, handleSource: 'nexus-owner-endpoint-at-reserve',
    dataNeeds: needs, seedRequested: needs.seed, runtimeSource: 'default' });
  if (name) expect(result.filled.appName).toBe(name);
  expect(result.filled.appSlug).toMatch(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
  expect(result.args).toMatchObject({ appSlug: SLOT, seedRequested: needs.seed,
    artifactMetadata: { runtime: { startCommand: ['bun', 'backend/entry.ts'], healthPath: '/health' } } });
  expect(String(result.args.ask).startsWith(line)).toBe(true);
  expect(String(result.args.ask)).toContain('[host-filled · not user text] runtime: bun backend/entry.ts');
});

test('non-app lines are not classified as a new app build', () => {
  for (const line of ['오늘 용평 날씨 알려줘', '등록된 앱 배포해줘', '기존 앱 산출물을 배포해줘', '앱 만드는 법 알려줘',
    'deploy existing app', 'how to build an app?', 'summarize this document']) {
    expect(classifyAppBuildIntent(line)).toBe(false);
  }
  expect(inferAppBuildDataNeeds('오늘 날씨 알려줘')).toEqual({ database: false, mail: false, auth: false, seed: false });
});

test('missing member binding stays needs_connection and never guesses a slot', () => {
  expect(autofillAppBuildArgs({ ask: '예약 앱 만들어줘', appSlug: 'model-guess' }, {}))
    .toMatchObject({ status: 'needs_connection', code: 'VERIFIED_OWNER_REQUIRED' });
  expect(autofillAppBuildArgs({ ask: '예약 앱 만들어줘', appSlug: 'model-guess' }, { verifiedOwner: { id: 'member-a' } }))
    .toMatchObject({ status: 'needs_connection', code: 'MEMBER_APP_SLOT_REQUIRED' });
  for (const unsafe of ['Bad_Slot', '../etc', '-leading', 'a'.repeat(SLOT.length + 1)]) {
    const result = autofillAppBuildArgs({ ask: '예약 앱 만들어줘' }, { verifiedOwner: { id: 'member-a', appSlug: unsafe } });
    expect(result).toMatchObject({ status: 'needs_connection', code: 'MEMBER_APP_SLOT_REQUIRED' });
  }
  expect(autofillAppBuildArgs({ ask: '  ' }, member)).toMatchObject({ status: 'invalid', code: 'APP_BUILD_ASK_REQUIRED' });
});

test('colliding or unsafe model slug and identity arguments are replaced by the verified member context', () => {
  const result = autofillAppBuildArgs({ ask: 'Build a ticketing app', appSlug: '../other-member', handle: 'someone-else',
    userSlug: 'someone-else', ownerId: 'member-b', memberId: 'member-b', verifiedOwner: { id: 'member-b' },
    seedRequested: false, context: { memberId: 'member-b' },
    artifactMetadata: { runtime: { startCommand: ['bun', 'backend/server.ts'], healthPath: '/healthz' } } }, member);
  if (result.status !== 'filled') throw new Error(result.error);
  expect(result.filled).toMatchObject({ appSlug: SLOT, appSlugReplaced: true, runtimeSource: 'caller' });
  expect(result.args.appSlug).toBe(SLOT);
  for (const key of ['handle', 'userSlug', 'ownerId', 'memberId', 'verifiedOwner']) expect(Object.hasOwn(result.args, key)).toBe(false);
  expect(Object.hasOwn(result.args.context as object, 'memberId')).toBe(false);
  expect(result.args.artifactMetadata).toEqual({ runtime: { startCommand: ['bun', 'backend/server.ts'], healthPath: '/healthz' } });
  expect(String(result.args.ask)).not.toContain('runtime:');
  const again = autofillAppBuildArgs(result.args, member);
  if (again.status !== 'filled') throw new Error(again.error);
  expect(again.args.ask).toBe(result.args.ask);
  const traversal = autofillAppBuildArgs({ ask: '예약 앱 만들어줘',
    artifactMetadata: { runtime: { startCommand: ['bun', 'backend/../../escape.ts'], healthPath: '/health' } } }, member);
  expect(traversal.status === 'filled' && traversal.filled.runtimeSource).toBe('default');
});

test('route adapter fills the built-in app_build route before confirmation and keeps needs_connection typed', async () => {
  const calls: Array<Record<string, unknown>> = [];
  const prompts: string[] = [];
  const adapter = createPluginRouteAdapter({ pluginRoot, dispatchCore: async () => null,
    requestConfirmation: async prompt => { prompts.push(prompt); return true; },
    dispatchGraph: async (_pluginId, graphId, _file, args) => { calls.push({ graphId, ...args }); return { status: 'done' }; } });
  const anonymous = await adapter.dispatch('app_build', { ask: '용평 스키 강습 예약 앱 만들어줘' }, false, { surface: 'tui' });
  expect(anonymous).toMatchObject({ ok: false, code: 'VERIFIED_OWNER_REQUIRED' });
  expect(prompts).toEqual([]);
  expect(calls).toEqual([]);
  const filled = await adapter.dispatch('app_build', { ask: '용평 스키 강습 예약 앱 만들어줘', appSlug: 'model-guess' }, false,
    { surface: 'tui', ...member });
  expect(filled).toMatchObject({ ok: true, result: { status: 'done' } });
  expect(prompts.length).toBe(1);
  expect(calls[0]).toMatchObject({ graphId: 'app-build', appSlug: SLOT, seedRequested: false,
    artifactMetadata: { runtime: { startCommand: ['bun', 'backend/entry.ts'], healthPath: '/health' } },
    context: { oneLineAutofill: { appSlugReplaced: true, dataNeeds: { database: true } } } });
  const tool = adapter.hostTools([]).find(item => item.name === 'app_build');
  expect((tool?.parameters as { required?: string[] }).required).toEqual(['ask']);
});

test('APP-BUILD-LOCAL-PATH: a local host opt-in turns the missing member into a local build, never a confirmation or graph run', async () => {
  const calls: unknown[] = [];
  const local: Array<Record<string, unknown>> = [];
  const adapter = createPluginRouteAdapter({ pluginRoot, dispatchCore: async () => null,
    requestConfirmation: async () => { calls.push('confirm'); return true; },
    dispatchGraph: async () => { calls.push('graph'); return { status: 'done' }; },
    localAppBuild: async args => { local.push(args); return { status: 'local-build', workspace: '/tmp/translator' }; } });
  const out = await adapter.dispatch('app_build', { ask: '번역 서비스 만들어줘', capabilities: ['translation'] }, false, { surface: 'tui' });
  expect(out).toEqual({ ok: true, result: { status: 'local-build', workspace: '/tmp/translator' } });
  expect(local).toEqual([{ ask: '번역 서비스 만들어줘', capabilities: ['translation'] }]);
  expect(calls).toEqual([]);
  // A connected member still takes the member graph, not the local path.
  await adapter.dispatch('app_build', { ask: '번역 서비스 만들어줘' }, false, { surface: 'tui', ...member });
  expect(local.length).toBe(1);
  expect(calls).toEqual(['confirm', 'graph']);
  const tool = adapter.hostTools([]).find(item => item.name === 'app_build');
  expect(Object.keys((tool?.parameters as { properties: Record<string, unknown> }).properties)).toContain('capabilities');
});

test('APP-BUILD-LOCAL-PATH: app_create refusal names the local path only where the host offers it', async () => {
  const local = createPluginRouteAdapter({ pluginRoot, dispatchCore: async () => null, localAppBuild: async () => ({}) });
  const withLocal = await local.dispatch('app_create', { root: '/tmp/x', files: [], metadata: {} }, false, { surface: 'tui' });
  expect((withLocal as { error: string }).error).toContain('call app_build — it builds in a local workspace');
  const daemon = createPluginRouteAdapter({ pluginRoot, dispatchCore: async () => null });
  const withoutLocal = await daemon.dispatch('app_create', { root: '/tmp/x', files: [], metadata: {} }, false, { surface: 'tui' });
  expect((withoutLocal as { error: string }).error).toBe('file artifact creation context required: app_create writes only inside a member app_build run (eln member connect).');
});

test('APP-BUILD-APPSLUG-FROM-MEMBER-BINDING (UX #77466): model-invented appSlug is ignored in favor of owner binding so source-reserve never hits BUILD_AUTHORITY_REFUSED', async () => {
  const hallucinatedSlug = 'concert-ticketing-202611';
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'app-build-slug-binding-')));
  try {
    chmodSync(root, 0o700);
    const sources = join(root, 'sources');
    const configDir = join(root, 'config');
    const runtimePath = join(root, 'runtime.json');
    const head = 'a'.repeat(40);
    const runId = 'run-ux-77466';
    const ownerHash = createHash('sha256').update('member-a').digest('hex');
    const parent = join(sources, ownerHash, runId);
    const sourceRoot = join(parent, `${SLOT}-${'b'.repeat(32)}`);
    const issuerExpiresAt = new Date(Date.now() + 60 * 60_000).toISOString();
    mkdirSync(sources, { mode: 0o700 });
    mkdirSync(join(sources, ownerHash), { mode: 0o700 });
    mkdirSync(parent, { mode: 0o700 });
    mkdirSync(sourceRoot, { mode: 0o700 });
    mkdirSync(configDir, { mode: 0o700 });
    writeFileSync(join(configDir, 'acp-token'), 'local_control_token_test\n', { mode: 0o600 });
    writeFileSync(runtimePath, JSON.stringify({ httpAuth: 'on', httpPort: 41999, pid: process.pid }), { mode: 0o600 });
    const claim = {
      ownerId: 'member-a', userSlug: 'member-a-handle', runId, appSlug: SLOT,
      sourceHead: head, issuerExpiresAt, root: sourceRoot,
    };
    writeFileSync(join(parent, `${SLOT}.claim.json`), JSON.stringify(claim), { mode: 0o600 });

    const host = createBuildExecution({
      sourceRoot: sources,
      sourceHead: head,
      issuerBridge: { configDir, runtimePath },
      getSession: () => ({ nexusUrl: 'https://api.elanous.ai', sessionToken: 'aps_syntheticSlugBind', appSlug: SLOT }),
      fetcher: (async (url: string | URL | Request) => {
        const target = String(url);
        if (target.startsWith('https://api.elanous.ai/v1/members/owner')) {
          return Response.json({ memberId: 'member-a', userSlug: 'member-a-handle' });
        }
        if (target.endsWith(`/v1/apps/${SLOT}/dynamic-deployment-local`)) {
          return Response.json({
            ownerId: 'member-a', userSlug: 'member-a-handle', runId, appSlug: SLOT,
            sourceRoot, sourceHead: head, issuerExpiresAt,
          });
        }
        return Response.json({ error: 'local-issuer-refused' }, { status: 403 });
      }) as typeof fetch,
    });

    // Negative control: raw model-invented slug causes the exact 11-16 BUILD_AUTHORITY_REFUSED.
    await expect(host.reserve('member-a', runId, hallucinatedSlug)).rejects.toThrow('BUILD_AUTHORITY_REFUSED');

    // Schema check: app_build does not expose appSlug as a model-supplied property.
    const adapter = createPluginRouteAdapter({
      pluginRoot, dispatchCore: async () => null,
      requestConfirmation: async () => true,
      dispatchGraph: async (_pluginId, _graphId, _file, args) => {
        const grant = await host.reserve('member-a', runId, String(args.appSlug));
        return { status: 'reserved', appSlug: grant.appSlug, sourceRoot: grant.sourceRoot };
      },
    });
    const spec = adapter.hostTools([]).find(item => item.name === 'app_build')!;
    const props = (spec.parameters as { properties?: Record<string, unknown>; additionalProperties?: boolean });
    expect(Object.hasOwn(props.properties ?? {}, 'appSlug')).toBe(false);
    expect(props.additionalProperties).toBe(false);

    // TUI route-adapter path: ignores model-invented concert-ticketing-202611 and reserves member-bound SLOT.
    const tuiRes = await adapter.dispatch('app_build',
      { ask: '콘서트 티케팅 앱 만들어줘', appSlug: hallucinatedSlug }, false, { surface: 'tui', ...member });
    expect(tuiRes).toEqual({ ok: true, result: { status: 'reserved', appSlug: SLOT, sourceRoot } });

    // Shared daemon/CLI runAppBuild path: also ignores concert-ticketing-202611 and injects member-bound SLOT.
    const daemonCalls: Array<{ appSlug: unknown }> = [];
    const daemonRes = await runAppBuild('app_build',
      { ask: '콘서트 티케팅 앱 만들어줘', appSlug: hallucinatedSlug },
      { surface: 'tui', verifiedOwner: { id: 'member-a', appSlug: SLOT } },
      {
        requestConfirmation: async () => true,
        dispatchGraph: async (_pluginId, _graphId, _file, args) => {
          daemonCalls.push({ appSlug: args.appSlug });
          const grant = await host.reserve('member-a', runId, String(args.appSlug));
          return { status: 'done', publicUrl: `https://${grant.appSlug}--member-a-handle.elanous.app/` };
        },
      });
    expect(daemonCalls).toEqual([{ appSlug: SLOT }]);
    expect(daemonRes).toMatchObject({ status: 'published', publicUrl: `https://${SLOT}--member-a-handle.elanous.app/` });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('APP-BUILD-START-WITHOUT-MEMBER-BINDING: the publish gate and the route gate share one needs_connection text, 회원 연결 필요 for the publish step', () => {
  const gate = autofillAppBuildArgs({ ask: '용평 스키 강습 예약 앱 만들어줘' }, {});
  expect(gate).toMatchObject({ status: 'needs_connection', code: 'VERIFIED_OWNER_REQUIRED', error: APP_BUILD_MEMBER_CONNECTION_ERROR });
  expect(APP_BUILD_PUBLISH_NEEDS_CONNECTION).toMatchObject({ status: 'needs_connection', code: 'VERIFIED_OWNER_REQUIRED', error: APP_BUILD_MEMBER_CONNECTION_ERROR });
  expect(APP_BUILD_PUBLISH_NEEDS_CONNECTION.message).toContain('회원 연결 필요');
});
