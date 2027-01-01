// WEBCHAT-APP-BUILD-PLUGIN-BRIDGE 실행 슬라이스(OP #96590) 시험 — app-deploy-plugin.test.ts 형제 구조.
// 계약: (1) 게이트 원문 그대로(needs_connection · external-agent · ask · 슬롯), (2) published 는 확인된
// 실행 결과의 publicUrl 로만, (3) app_build_plan 은 계획만, (4) 실행기 없음은 started 위조 없이 fail-closed.
import { expect, test } from 'bun:test';
import { applyDeferredTools } from '../session-runtime/tier-flip.js';
import { buildSharedAppTools } from './shared-app-tools.js';
import { APP_BUILD_PLUGIN_ID, appBuildPluginSpecs, runAppBuild } from './app-build-plugin.js';
import { bashApprovalFinding } from '../tool-runtime/bash-approval.js';
import { appBuildDeclinedFailure, createAppBuildDeclineTurnGuard } from '../plugins/core/app-build-decline-guard.js';
import type { ToolRuntimeContext } from '../tool-runtime/types.js';
import { mkdtempSync as mkdtempWallCap, realpathSync as realpathWallCap, rmSync as rmWallCap } from 'node:fs';
import { tmpdir as tmpdirWallCap } from 'node:os';
import { join as joinWallCap } from 'node:path';
import { wallCapScene } from '../ux-sim/sim-world/supervisors/APP-BUILD-TOOL-WALL-CAP.js';

const shared = buildSharedAppTools();
const OWNER: NonNullable<ToolRuntimeContext['verifiedOwner']> = { id: 'member-1', appSlug: 'yongpyong-ski' };
const ASK = '용평 스키 강습 예약 앱 만들어줘';

test('shared app tools carry both app_build tools with their manifest routes', () => {
  expect(shared.specs.map((spec) => spec.name)).toContain('app_build');
  expect(shared.specs.map((spec) => spec.name)).toContain('app_build_plan');
  const build = shared.specs.find((spec) => spec.name === 'app_build');
  const plan = shared.specs.find((spec) => spec.name === 'app_build_plan');
  expect(build?.pluginId).toBe(APP_BUILD_PLUGIN_ID);
  expect(build?.route).toMatchObject({ requiresConfirm: true, risk: 'high' });
  expect(plan?.route).toMatchObject({ requiresConfirm: false });
  expect(appBuildPluginSpecs().map((spec) => spec.name).sort()).toEqual(['app_build', 'app_build_plan']);
});

test('a one-line app request pins app_build in the deferred turn pool', () => {
  const userText = `이거 해줘: ${ASK}`;
  const applied = applyDeferredTools([{ role: 'user', content: userText }], shared.specs, { userText }) as unknown as { turn?: { stats?: { deferredNames?: string[] } }; stats?: { deferredNames?: string[] } };
  const stats = applied.turn?.stats ?? applied.stats;
  expect(stats?.deferredNames).toContain('app_build');
});

test('app_build without a member connection surfaces the explicit needs_connection gate', async () => {
  const calls: unknown[] = [];
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui' }, {
    dispatchGraph: async (...call) => { calls.push(call); return { status: 'done' }; },
  });
  expect(out).toMatchObject({ kind: 'app-build', tool: 'app_build', status: 'needs_connection',
    needsConnection: true, code: 'VERIFIED_OWNER_REQUIRED', buildComplete: false });
  expect(out.error).toContain('needs_connection');
  expect(out.publicUrl).toBeUndefined();
  expect(out.myApp).toBeUndefined();
  expect(calls.length).toBe(0); // 게이트에서 실행기에 닿지 않는다
});

test('app_build_plan also requires a verified owner', async () => {
  const out = await runAppBuild('app_build_plan', { ask: ASK }, { surface: 'tui' }, {
    dispatchGraph: async () => ({ status: 'done' }),
  });
  expect(out).toMatchObject({ status: 'needs_connection', code: 'VERIFIED_OWNER_REQUIRED', buildComplete: false });
});

test('an external-agent origin is refused before anything runs', async () => {
  const calls: unknown[] = [];
  const out = await runAppBuild('app_build', { ask: ASK },
    { surface: 'tui', requestOrigin: 'external-agent', verifiedOwner: OWNER,
      appBuildRouteDispatch: async (...call) => { calls.push(call); return { ok: true }; } });
  expect(out).toMatchObject({ status: 'rejected', buildComplete: false });
  expect(out.error).toContain('external-agent');
  expect(calls.length).toBe(0);
});

test('a missing ask is rejected before anything runs', async () => {
  const out = await runAppBuild('app_build', {}, { surface: 'tui', verifiedOwner: OWNER }, {
    dispatchGraph: async () => ({ status: 'done' }),
  });
  expect(out).toMatchObject({ status: 'rejected', code: 'APP_BUILD_ASK_REQUIRED', buildComplete: false });
});

test('a member without an app slot stays needs_connection (slot from server receipt only)', async () => {
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', verifiedOwner: { id: 'member-2' } }, {
    dispatchGraph: async () => ({ status: 'done' }),
  });
  expect(out).toMatchObject({ status: 'needs_connection', code: 'MEMBER_APP_SLOT_REQUIRED', buildComplete: false });
});

test('a confirmed member app build publishes the graph public URL', async () => {
  let seen: Record<string, unknown> | undefined;
  const out = await runAppBuild('app_build', { ask: ASK },
    { surface: 'tui', verifiedOwner: OWNER, confirmChannels: [] }, {
      requestConfirmation: async () => true,
      dispatchGraph: async (_pluginId, _graphId, _graphFile, graphArgs) => {
        seen = graphArgs;
        return { graphId: 'app-build', runId: 'run-9', status: 'done',
          publicUrl: 'https://yongpyong-ski--member-1.elanous.app/' };
      },
    });
  expect(out).toMatchObject({ status: 'published', publicUrl: 'https://yongpyong-ski--member-1.elanous.app/',
    buildComplete: true, graphId: 'app-build' });
  expect(out.myApp).toBe('hosted:yongpyong-ski');
  expect(seen?.ask).toContain(ASK); // 한 줄 그대로 + 호스트 주석
  expect(seen?.appSlug).toBe('yongpyong-ski'); // 슬롯은 서버 검증 문맥에서만
});

test('publishing stays behind the confirmation — a declined build never runs', async () => {
  const calls: unknown[] = [];
  const out = await runAppBuild('app_build', { ask: ASK },
    { surface: 'tui', verifiedOwner: OWNER, confirmChannels: [] }, {
      requestConfirmation: async () => false,
      dispatchGraph: async (...call) => { calls.push(call); return { status: 'done', publicUrl: 'https://x/' }; },
    });
  expect(out).toMatchObject({ status: 'rejected', code: 'APP_BUILD_DECLINED', buildComplete: false });
  expect(out.publicUrl).toBeUndefined();
  expect(calls.length).toBe(0);
});

test('app_build_plan asks no confirmation, plans, and never publishes', async () => {
  const confirmations: unknown[] = [];
  const out = await runAppBuild('app_build_plan', { ask: ASK },
    { surface: 'tui', verifiedOwner: OWNER, confirmChannels: [] }, {
      requestConfirmation: async (opts) => { confirmations.push(opts); return true; },
      dispatchGraph: async () => ({ graphId: 'app-build-plan', runId: 'run-p', status: 'done',
        publicUrl: 'https://never-published.example/' }),
    });
  expect(out).toMatchObject({ status: 'planned', buildComplete: false, graphId: 'app-build-plan' });
  expect(out.publicUrl).toBeUndefined(); // 계획은 공개를 위조하지 않는다
  expect(confirmations.length).toBe(0); // requiresConfirm:false
});

test('a done build without a public URL is never published', async () => {
  const out = await runAppBuild('app_build', { ask: ASK },
    { surface: 'tui', verifiedOwner: OWNER, confirmChannels: [] }, {
      requestConfirmation: async () => true,
      dispatchGraph: async () => ({ status: 'done' }),
    });
  expect(out).toMatchObject({ status: 'failed', buildComplete: false });
  expect(out.error).toContain('without a public URL');
});

test('an approval hold surfaces as awaiting-approval, not a silent start', async () => {
  const out = await runAppBuild('app_build', { ask: ASK },
    { surface: 'tui', verifiedOwner: OWNER, confirmChannels: [] }, {
      requestConfirmation: async () => true,
      dispatchGraph: async () => ({ status: 'awaiting-approval',
        pending: { nodeId: 'review-publish', message: '게시 승인을 진행할까요?' }, approvalHold: 'unavailable' }),
    });
  expect(out).toMatchObject({ status: 'awaiting-approval', approvalHold: 'unavailable', buildComplete: false });
});

test('the server route delegate is the preferred execution machine', async () => {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', verifiedOwner: OWNER,
    appBuildRouteDispatch: async (name, args) => {
      calls.push([name, args]);
      return { ok: true, result: { graphId: 'app-build', runId: 'run-7', status: 'done',
        publicUrl: 'https://yongpyong-ski--member-1.elanous.app/' } };
    } });
  expect(out).toMatchObject({ status: 'published', publicUrl: 'https://yongpyong-ski--member-1.elanous.app/',
    buildComplete: true });
  expect(calls.length).toBe(1);
  expect(calls[0]![0]).toBe('app_build'); // 위임은 route adapter 로 — 확인·게이트는 그 안에서
  expect(calls[0]![1].ask).toBe(ASK); // 원문 인자가 위임된다(autofill 은 adapter 가 수행)
});

test('the route delegate decline and needs_connection cards translate verbatim', async () => {
  const declined = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', verifiedOwner: OWNER,
    appBuildRouteDispatch: async () => appBuildDeclinedFailure('app_build', 'declined') });
  expect(declined).toMatchObject({ status: 'rejected', code: 'APP_BUILD_DECLINED', buildComplete: false });
  const gate = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui',
    appBuildRouteDispatch: async () => ({ ok: false,
      error: 'needs_connection: verified member connection required before app_build (eln member connect)',
      code: 'VERIFIED_OWNER_REQUIRED' }) });
  expect(gate).toMatchObject({ status: 'needs_connection', needsConnection: true,
    code: 'VERIFIED_OWNER_REQUIRED', buildComplete: false });
});

test('a member slot restored from the server receipt reaches the graph', async () => {
  let seen: Record<string, unknown> | undefined;
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', verifiedOwner: { id: 'member-2' },
    appDeploymentOwner: { appSlug: 'yongpyong-ski', memberId: 'member-2', userSlug: 'joosung',
      plan: 'free', entitlements: {} } }, {
    requestConfirmation: async () => true,
    dispatchGraph: async (_pluginId, _graphId, _graphFile, graphArgs) => {
      seen = graphArgs;
      return { status: 'done', publicUrl: 'https://yongpyong-ski--member-2.elanous.app/' };
    },
  });
  expect(out).toMatchObject({ status: 'published', publicUrl: 'https://yongpyong-ski--member-2.elanous.app/',
    buildComplete: true });
  expect(seen?.appSlug).toBe('yongpyong-ski'); // verifiedOwnerOf 와 같은 영수증 일치 규칙
});

test('without any executor the bridge fails closed instead of pretending a start', async () => {
  const out = await runAppBuild('app_build', { ask: ASK },
    { surface: 'tui', verifiedOwner: OWNER, confirmChannels: [] });
  expect(out).toMatchObject({ status: 'failed', buildComplete: false });
  expect(out.error).toContain('graph route executor is not configured');
  expect('started' in out).toBe(false); // started 상태는 이제 존재하지 않는다
});

test('APP-BUILD-LOCAL-PATH: a local host builds locally without a member and reports one local-build status', async () => {
  const graph: unknown[] = [];
  const out = await runAppBuild('app_build', { ask: '번역 서비스 만들어줘' }, { surface: 'tui' }, {
    dispatchGraph: async (...call) => { graph.push(call); return { status: 'done' }; },
    localAppBuild: async () => ({ kind: 'app-build', tool: 'app_build', status: 'local-build', mode: 'local', memberConnected: false,
      buildComplete: true, page: { state: 'filled', chars: 120, blocks: 3 }, workspace: '/tmp/translator', files: [], capabilities: [], choices: [],
      run: { started: true, localUrl: 'http://127.0.0.1:31500/' }, message: '회원 연결이 없어 공개 게시 대신 이 기기에서 로컬로 만들었습니다: /tmp/translator',
      forTheBuilder: 'Do not repeat any of this to the person.\nworkspace: /tmp/translator' }),
  });
  expect(out).toMatchObject({ status: 'local-build', buildComplete: true, local: { workspace: '/tmp/translator' } });
  expect(out.message).toContain('로컬로 만들었습니다');
  expect(out.forTheBuilder).toContain('workspace: /tmp/translator');
  expect(out.needsConnection).toBeUndefined();
  expect(graph).toEqual([]);
  // External agents are still refused before any local build.
  const external = await runAppBuild('app_build', { ask: '번역 서비스 만들어줘' }, { surface: 'tui', requestOrigin: 'external-agent' }, {
    localAppBuild: async () => { throw new Error('must not run'); } });
  expect(external.status).toBe('rejected');
});

// APP-BUILD-START-WITHOUT-MEMBER-BINDING — the owner device's daemon turn carries a working directory but no
// verified member. Start, plan, choice card and local build must not need the binding; only publishing does.
const localOutput = (workspace: string) => ({ kind: 'app-build' as const, tool: 'app_build' as const, status: 'local-build' as const,
  mode: 'local' as const, memberConnected: false as const, buildComplete: true, page: { state: 'filled' as const, chars: 120, blocks: 3 },
  workspace, files: [], capabilities: [], choices: [], run: { started: true, localUrl: 'http://127.0.0.1:31500/' },
  message: '로컬로 만들었습니다', forTheBuilder: `Do not repeat any of this to the person.\nworkspace: ${workspace}` });

test('APP-BUILD-START-WITHOUT-MEMBER-BINDING: an unbound owner-device turn with a working directory starts a local build, not needs_connection', async () => {
  const seen: Array<{ ask: string; cwd: string }> = [];
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', cliToolCwd: '/work/dir' }, {
    localRun: async input => { seen.push(input); return localOutput('/work/dir/ski'); },
  });
  expect(out).toMatchObject({ status: 'local-build', buildComplete: true, local: { workspace: '/work/dir/ski' } });
  expect(out.needsConnection).toBeUndefined();
  expect(out.code).toBeUndefined();
  expect(seen).toEqual([{ ask: ASK, cwd: '/work/dir' }]);
  // Publishing is the only step that asks for the binding — said honestly, no top-level gate code.
  expect(out.publish).toMatchObject({ status: 'needs_connection', code: 'VERIFIED_OWNER_REQUIRED' });
  expect(out.publish?.error).toContain('needs_connection');
  expect(out.publish?.message).toContain('회원 연결 필요');
});

test('APP-BUILD-START-WITHOUT-MEMBER-BINDING: member and anonymous app sessions, external agents and a missing cwd never build locally', async () => {
  const never = { localRun: async () => { throw new Error('must not run'); } };
  for (const context of [
    { surface: 'tui', cliToolCwd: '/work/dir', appDeploymentSession: 'member' },
    { surface: 'tui', cliToolCwd: '/work/dir', appDeploymentSession: 'anonymous' },
    { surface: 'tui', cliToolCwd: '/work/dir', requestOrigin: 'external-agent' },
  ] as ToolRuntimeContext[]) {
    const out = await runAppBuild('app_build', { ask: ASK }, context, never);
    expect(['needs_connection', 'rejected']).toContain(out.status);
  }
  const noCwd = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui' }, never);
  expect(noCwd).toMatchObject({ status: 'needs_connection', code: 'VERIFIED_OWNER_REQUIRED' });
  // app_build_plan has no local path: still the gate.
  const plan = await runAppBuild('app_build_plan', { ask: ASK }, { surface: 'tui', cliToolCwd: '/work/dir' }, never);
  expect(plan).toMatchObject({ status: 'needs_connection', code: 'VERIFIED_OWNER_REQUIRED' });
});

test('APP-BUILD-START-WITHOUT-MEMBER-BINDING: the shared daemon dispatch with only a working directory reaches the local build', async () => {
  const out = await shared.dispatch('app_build', { ask: ASK }, { surface: 'tui', cliToolCwd: '/definitely/not/a/dir/' + Date.now() }) as { status?: string; code?: string };
  // The local build runs (and may fail honestly on the unusable directory) — it is never the member gate.
  expect(out.status).not.toBe('needs_connection');
  expect(out.code).not.toBe('VERIFIED_OWNER_REQUIRED');
  expect(['local-build', 'failed']).toContain(out.status as string);
});

test('declined or unanswered build blocks direct builds and exposure, and exposure needs approval', async () => {
  for (const answer of [false, undefined]) {
    const result = await runAppBuild('app_build', { ask: ASK },
      { surface: 'tui', verifiedOwner: OWNER, confirmChannels: [] }, {
        requestConfirmation: async () => answer,
        dispatchGraph: async () => { throw new Error('must not run'); },
      });
    const guard = createAppBuildDeclineTurnGuard(() => 'turn');
    guard.observe(result);
    expect(result.error).toContain('ask the user');
    expect(guard.refuse('Bash', { command: 'npm run build' })?.refused).toBe(true);
    expect(guard.refuse('RunShell', { script: 'bun run build' })?.refused).toBe(true);
    expect(guard.refuse('Bash', { command: 'tailscale serve --bg 3000' })?.refused).toBe(true);
    expect(guard.refuse('Bash', { command: 'echo hello' })).toBeNull();
  }
  expect(bashApprovalFinding('tailscale serve --bg 3000', 'dangerous')).not.toBeNull();
  expect(bashApprovalFinding('tailscale funnel 3000', 'dangerous')).not.toBeNull();
  expect(bashApprovalFinding('echo hello', 'dangerous')).toBeNull();
});

test('app_build completes past the old wall cap and ordinary resume polls the interrupted owner approval', async () => {
  const root = realpathWallCap(mkdtempWallCap(joinWallCap(tmpdirWallCap(), 'app-build-cap-')));
  try {
    expect(await wallCapScene(root, { event: (kind, data) => console.log(kind, JSON.stringify(data)) })).toBe(true);
  } finally { rmWallCap(root, { recursive: true, force: true }); }
});

test('completed graph exposes its successful publish node to the chat card', async () => {
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', verifiedOwner: OWNER }, {
    requestConfirmation: async () => true,
    dispatchGraph: async () => ({ status: 'done', nodes: [
      { nodeId: 'publish', ok: true, executed: true, output: { ok: true, result: { status: 'published', publicUrl: 'https://yongpyong-ski--member-1.elanous.app/' } } },
    ] }),
  });
  expect(out).toMatchObject({ status: 'published', buildComplete: true, myApp: 'hosted:yongpyong-ski', publicUrl: 'https://yongpyong-ski--member-1.elanous.app/' });
});

test('the plain line of an app that keeps personal information reaches the answer for the person, and is no failure', async () => {
  const line = '이 앱은 개인정보를 받습니다. 삭제가 실제로 되는지는 저희가 확인하지 못했습니다.';
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', verifiedOwner: OWNER }, {
    requestConfirmation: async () => true,
    dispatchGraph: async () => ({ status: 'done', nodes: [
      { nodeId: 'publish', ok: true, executed: true, output: { ok: true, result: { status: 'published', publicUrl: 'https://yongpyong-ski--member-1.elanous.app/', personalDataNotice: line } } },
    ] }),
  });
  expect(out).toMatchObject({ status: 'published', buildComplete: true, publicUrl: 'https://yongpyong-ski--member-1.elanous.app/', notice: line });
  expect(out.error).toBeUndefined();
});

test('a failed last publish node cannot make a completed graph look published', async () => {
  const out = await runAppBuild('app_build', { ask: ASK }, { surface: 'tui', verifiedOwner: OWNER }, {
    requestConfirmation: async () => true,
    dispatchGraph: async () => ({ status: 'done', nodes: [
      { nodeId: 'publish', ok: true, executed: true, output: { ok: true, result: { publicUrl: 'https://old.example/' } } },
      { nodeId: 'publish', ok: false, executed: true, output: { ok: false, result: { publicUrl: 'https://wrong.example/' } } },
    ] }),
  });
  expect(out.status).toBe('failed');
  expect(out.myApp).toBeUndefined();
});
