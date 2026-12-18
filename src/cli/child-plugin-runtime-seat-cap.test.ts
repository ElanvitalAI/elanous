/**
 * APP-BUILD-TOOL-WALL-CAP — 자리 턴 상한에 «실제로» 끊긴 승인만 신뢰 재개(RETRYABLE) 대상이다.
 * 사람 거절·사람 중단·만료된 승인은 그대로 실패로 남는다. 가짜 signal·고정 시각만 쓴다.
 */
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createChildPluginRuntimeContract, seatCapInterruptedApprovalExpiry } from './child-plugin-runtime.js';
import { SeatTurnCapAbort, isSeatTurnCapAbort } from '../core-turn/seat-turn-cap.js';
import { createRichSourceBuildWithApprovalRegistry } from '../graph-runner/capability-providers/app-build-rich-traversal.js';
import { createShellApprovalSession } from '../tui/shell-approval-session.js';
import { decideGraphApproval, readGraphRun, runGraph } from '../graph-runner/runner.js';
import { savedAppBuildApprovalResumeInput, savedAppBuildApprovalStartInput } from '../graph-runner/app-build/cli-publish-approval-resume.js';
import { withCliAppBuildApprovalProvider } from '../graph-runner/app-build/cli-publish-approval-provider.js';
import { buildReplTools } from '../repl/index.js';

const NOW = Date.parse('2026-11-17T07:00:00.000Z');
const LIVE = '2026-11-17T07:10:00.000Z';
const EXPIRED = '2026-11-17T06:59:59.000Z';
const APPROVAL_URL = 'https://api.elanous.ai/v1/members/deployment-approvals/8f195ad4-a4e2-4b31-a7bc-155602760279';
const ORDINARY_APP_BUILD_GRAPH = join(import.meta.dir, '../../plugins/elanous-app-build/graph/app-build.yaml');

const abortedWith = (reason: unknown): AbortSignal => {
  const controller = new AbortController();
  controller.abort(reason);
  return controller.signal;
};

describe('seatCapInterruptedApprovalExpiry', () => {
  test('상한에 끊긴 턴 ⊕ 제시한 미만료 승인 = 그 만료 시각으로 재개 대상', () => {
    expect(seatCapInterruptedApprovalExpiry(abortedWith(new SeatTurnCapAbort('wall')), LIVE, NOW)).toBe(LIVE);
  });

  test('턴이 살아 있는 동안의 거절은 재개 대상이 아니다', () => {
    expect(seatCapInterruptedApprovalExpiry(new AbortController().signal, LIVE, NOW)).toBeUndefined();
    expect(seatCapInterruptedApprovalExpiry(undefined, LIVE, NOW)).toBeUndefined();
  });

  test('사람 중단은 재개 대상이 아니다', () => {
    expect(seatCapInterruptedApprovalExpiry(abortedWith(new Error('person cancelled')), LIVE, NOW)).toBeUndefined();
  });

  test('제시 전에 끊겼거나 승인이 만료됐으면 재개 대상이 아니다', () => {
    const capped = abortedWith(new SeatTurnCapAbort('wall'));
    expect(seatCapInterruptedApprovalExpiry(capped, undefined, NOW)).toBeUndefined();
    expect(seatCapInterruptedApprovalExpiry(capped, EXPIRED, NOW)).toBeUndefined();
    expect(seatCapInterruptedApprovalExpiry(capped, 'not-a-date', NOW)).toBeUndefined();
  });
});

describe('APP-BUILD-TOOL-WALL-CAP — TUI REPL signal 전달과 상한 중단 뒤 신뢰 승인 재개', () => {
  test('buildReplTools dispatch 는 자리 턴 상한 signal(SeatTurnCapAbort)을 pluginRuntime.dispatchPluginTool 까지 전달한다', async () => {
    const cap = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const tools = buildReplTools({
      pluginRuntime: {
        hostTools: [{
          name: 'app_build',
          description: 'Build an app',
          parameters: { type: 'object', properties: { ask: { type: 'string' } } },
          pluginId: 'elanous-app-build',
          handlerRef: 'graph:app-build',
          route: {
            triggers: ['앱 만들어'],
            examples: ['앱 만들어줘'],
            sideEffects: 'external',
            risk: 'high',
            cost: 'spawns-run',
            requiresConfirm: true,
          },
          handler: async () => ({ ok: true }),
        }],
        dispatchPluginTool: async (_name, _args, signal) => {
          observedSignal = signal;
          cap.abort(new SeatTurnCapAbort('wall'));
          return { ok: true, result: { status: 'observed' } };
        },
      },
    });
    await tools.dispatch('app_build', { ask: 'demo' }, { signal: cap.signal });
    expect(observedSignal).toBeDefined();
    expect(observedSignal?.aborted).toBe(true);
    expect(isSeatTurnCapAbort(observedSignal?.reason)).toBe(true);
  });

  test('상한(SeatTurnCapAbort)으로 publish-approval 제시 중 끊긴 app_build 는 RETRYABLE 로 남고 신뢰 승인 창으로 재개해 게시된다', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'child-app-build-wall-cap-')));
    try {
      let publishes = 0;
      const pendingExpiresAt = new Date(Date.now() + 60_000).toISOString();
      const registry = buildRegistry(() => { publishes++; });
      const cap = new AbortController();
      const bridge = createChildPluginRuntimeContract({
        verifiedOwner: { id: 'owner-a', appSlug: 'ticketing' },
        graphDeps: { root, capabilityProviders: registry },
        requestConfirmation: async () => true,
        requestDecision: async () => ({ approved: true }),
        publishApprovalTransport: async action => action === 'approval-start'
          ? { status: 'approval-pending', approvalUrl: APPROVAL_URL, pendingExpiresAt }
          : { status: 'approval-approved' },
        requestPublishApproval: async (_url, _expiresAt, _prompt, signal) => {
          // Simulate seat wall-clock cap firing while owner approval URL is presented on screen.
          cap.abort(new SeatTurnCapAbort('wall'));
          expect(signal?.aborted).toBe(true);
          return false;
        },
      });

      const first = await bridge.dispatchPluginTool('app_build', {
        ask: 'Build a ticketing app', seedRequested: false, appSlug: 'ticketing',
        artifactMetadata: { runtime: { startCommand: ['bun', 'backend/entry.ts'], healthPath: '/health' } },
      }, cap.signal);
      expect(first.ok).toBe(true);
      const failedState = (first as { ok: true; result: { runId: string; status: string; nodes: Array<{ nodeId: string; error?: string }> } }).result;
      expect(failedState.status).toBe('failed');
      expect(failedState.nodes.find(node => node.nodeId === 'publish-approval')?.error)
        .toBe(`APP_BUILD_APPROVAL_PRESENTATION_RETRYABLE:${pendingExpiresAt}`);
      expect(publishes).toBe(0);

      // Trusted resume picks up the pending approval with its preserved window and completes publish.
      const saved = readGraphRun('app-build', failedState.runId, root);
      const resume = savedAppBuildApprovalResumeInput(saved, ORDINARY_APP_BUILD_GRAPH);
      expect(resume.pendingExpiresAt).toBe(pendingExpiresAt);
      // A fresh OS process must recover from disk, not from this process's registry or memory.
      const child = Bun.spawn([process.execPath, '-e', `
        import { readGraphRun, runGraph } from ${JSON.stringify(new URL('../graph-runner/runner.ts', import.meta.url).pathname)};
        import { savedAppBuildApprovalResumeInput } from ${JSON.stringify(new URL('../graph-runner/app-build/cli-publish-approval-resume.ts', import.meta.url).pathname)};
        import { withCliAppBuildApprovalProvider } from ${JSON.stringify(new URL('../graph-runner/app-build/cli-publish-approval-provider.ts', import.meta.url).pathname)};
        import { createRichSourceBuildWithApprovalRegistry } from ${JSON.stringify(new URL('../graph-runner/capability-providers/app-build-rich-traversal.ts', import.meta.url).pathname)};
        const root = ${JSON.stringify(root)}, graph = ${JSON.stringify(ORDINARY_APP_BUILD_GRAPH)}, runId = ${JSON.stringify(failedState.runId)};
        const saved = readGraphRun('app-build', runId, root);
        const resume = savedAppBuildApprovalResumeInput(saved, graph);
        const events = [];
        const base = createRichSourceBuildWithApprovalRegistry();
        const registry = { ...base, providers: base.providers.map(p => p.id === 'app-build-owner-publish-approval' ? p : {
          ...p, invoke: async c => { if (c.nodeId === 'publish') events.push('publish'); return { ok: true, outcome: 'done', result: { status: 'done' } }; }
        }) };
        const signal = new AbortController().signal;
        const trusted = withCliAppBuildApprovalProvider(registry, { ownerId: 'owner-a', runId, appSlug: 'ticketing', signal,
          resumePendingExpiresAt: resume.pendingExpiresAt, pollIntervalMsForTesting: 10, presentUrl: () => {},
          transport: async action => { events.push(action); return { status: 'approval-approved' }; } });
        const result = await runGraph(graph, { resumeRunId: runId, fromVisitId: resume.executionId,
          verifiedOwnerId: 'owner-a', signal, quiet: true, deps: { root, capabilityProviders: trusted } });
        console.log('RESTART_RESULT=' + JSON.stringify({ status: result.status, runId: result.runId, events }));
      `], { stdout: 'pipe', stderr: 'pipe' });
      const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ exit, stderr }).toEqual({ exit: 0, stderr: '' });
      const line = stdout.split('\n').find(value => value.startsWith('RESTART_RESULT='));
      expect(line).toBeDefined();
      expect(JSON.parse(line!.slice('RESTART_RESULT='.length))).toEqual({ status: 'done', runId: failedState.runId,
        events: ['approval-poll', 'publish'] });
      expect(readGraphRun('app-build', failedState.runId, root).status).toBe('done');
      expect(publishes).toBe(0);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

function buildRegistry(onPublish: () => void) {
  const base = createRichSourceBuildWithApprovalRegistry();
  return { ...base, providers: base.providers.map(provider =>
    provider.id === 'app-build-owner-publish-approval' ? provider : { ...provider,
      invoke: async (context: { nodeId: string }) => {
        if (context.nodeId === 'source-items') return { ok: true, outcome: 'done' as const,
          result: { items: [{ kind: 'web', requested: false }, { kind: 'document', requested: false },
            { kind: 'aside', requested: false }] } };
        if (context.nodeId === 'publish') onPublish();
        return { ok: true, outcome: 'done' as const, result: { status: 'done' } };
      },
    }) };
}

for (const verdict of ['approval-approved', 'approval-denied'] as const) {
  test(`review-publish 대기 중 seat cap → 같은 런에서 y → publish-approval ${verdict}`, async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'child-review-cap-')));
    try {
      const events: string[] = [];
      const registry = buildRegistry(() => events.push('publish'));
      const cap = new AbortController();
      const session = createShellApprovalSession({
        setStatus: () => {}, render: () => {}, viewport: () => ({ columns: 80, rows: 6, sidetabWidth: 0 }),
      });
      const bridge = createChildPluginRuntimeContract({
        verifiedOwner: { id: 'owner-a', appSlug: 'ticketing' },
        graphDeps: { root, capabilityProviders: registry },
        requestConfirmation: async () => true,
        requestDecision: async (prompt, signal, options) => {
          if (!prompt.includes('게시 승인을 진행합니까')) return { approved: true };
          const waiting = session.beginDecision(prompt, 'review', 'graph', options?.timeoutMs);
          expect(session.active()?.callId).toBe('review');
          expect(signal).toBe(cap.signal);
          signal!.addEventListener('abort', () => session.cancel('review', 'turn-cancelled'), { once: true });
          cap.abort(new SeatTurnCapAbort('wall'));
          return waiting;
        },
        publishApprovalTransport: async action => { events.push(action); return { status: 'approval-denied' }; },
      });
      const response = await bridge.dispatchPluginTool('app_build', {
        ask: 'Build a ticketing app', seedRequested: false, appSlug: 'ticketing',
        artifactMetadata: { runtime: { startCommand: ['bun', 'backend/entry.ts'], healthPath: '/health' } },
      }, cap.signal);
      if (!response.ok) throw new Error(response.error);
      expect(isSeatTurnCapAbort(cap.signal.reason)).toBe(true);
      expect(response.result).toMatchObject({ status: 'awaiting-approval',
        approvalHold: { nodeId: 'review-publish', reason: 'turn-cancelled' } });
      const { runId } = response.result as { runId: string };
      const read = () => readGraphRun('app-build', runId, root);
      const held = read();
      expect(held.pending?.decision).toBeUndefined();
      expect(held.path.at(-1)).toBe('review-publish');
      expect(events).toEqual([]);
      expect(() => savedAppBuildApprovalStartInput(held, ORDINARY_APP_BUILD_GRAPH)).toThrow();

      // Re-present the durable card and use the same decision writer as graph approve.
      const answer = session.beginDecision(held.pending!.message, 'resume', 'graph');
      session.handleKey({ name: 'y', ctrl: false, shift: false });
      const decision = await answer;
      expect(decision.approved).toBe(true);
      decideGraphApproval('app-build', runId, decision.approved ? 'approved' : 'rejected', 'owner-a', root,
        { nodeId: 'review-publish', visit: 1 });
      const input = savedAppBuildApprovalStartInput(read(), ORDINARY_APP_BUILD_GRAPH);
      const signal = new AbortController().signal;
      const trusted = withCliAppBuildApprovalProvider(registry, {
        ownerId: 'owner-a', runId, appSlug: input.appSlug as string, signal, pollIntervalMsForTesting: 10,
        presentUrl: url => { events.push(url); },
        transport: async (action, slug, id, owner) => {
          expect([slug, id, owner]).toEqual(['ticketing', runId, 'owner-a']);
          events.push(action);
          return action === 'approval-start' ? { status: 'approval-pending', approvalUrl: APPROVAL_URL,
            pendingExpiresAt: new Date(Date.now() + 60_000).toISOString() } : { status: verdict };
        },
      });
      const resumed = await runGraph(ORDINARY_APP_BUILD_GRAPH, { resumeRunId: runId, verifiedOwnerId: 'owner-a',
        signal, quiet: true, deps: { root, capabilityProviders: trusted } });
      const saved = read();
      const approved = verdict === 'approval-approved';
      expect(resumed.runId).toBe(runId);
      expect(saved.status).toBe(approved ? 'done' : 'failed');
      expect(saved.path).toEqual([...held.path, 'publish-approval', ...(approved ? ['publish', 'done'] : ['failed'])]);
      expect(saved.nodes.find(n => n.nodeId === 'review-publish')?.output).toContain('approved');
      const approval = saved.nodes.find(n => n.nodeId === 'publish-approval');
      expect(approval?.ok).toBe(approved);
      if (approved) expect(approval?.output).toContain('approved');
      else {
        expect(() => savedAppBuildApprovalResumeInput(saved, ORDINARY_APP_BUILD_GRAPH)).toThrow();
        expect(approval?.error).toBe('APP_BUILD_APPROVAL_DENIED');
      }
      expect(events).toEqual(['approval-start', APPROVAL_URL, 'approval-poll', ...(approved ? ['publish'] : [])]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
