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
import { readGraphRun, runGraph } from '../graph-runner/runner.js';
import { savedAppBuildApprovalResumeInput } from '../graph-runner/app-build/cli-publish-approval-resume.js';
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
      const base = createRichSourceBuildWithApprovalRegistry();
      const registry = { ...base, providers: base.providers.map(provider =>
        provider.id === 'app-build-owner-publish-approval' ? provider : { ...provider,
          invoke: async (context: { nodeId: string }) => {
            if (context.nodeId === 'source-items') return { ok: true, outcome: 'done' as const,
              result: { items: [{ kind: 'web', requested: false }, { kind: 'document', requested: false },
                { kind: 'aside', requested: false }] } };
            if (context.nodeId === 'publish') publishes++;
            return { ok: true, outcome: 'done' as const, result: { status: 'done' } };
          },
        }) };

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
      const resumedActions: string[] = [];
      const trusted = withCliAppBuildApprovalProvider(registry, {
        ownerId: 'owner-a', runId: failedState.runId, appSlug: 'ticketing',
        signal: new AbortController().signal, resumePendingExpiresAt: resume.pendingExpiresAt,
        pollIntervalMsForTesting: 10, presentUrl: () => {},
        transport: async action => {
          resumedActions.push(action);
          return { status: 'approval-approved' };
        },
      });
      const resumed = await runGraph(ORDINARY_APP_BUILD_GRAPH, {
        resumeRunId: failedState.runId, fromVisitId: resume.executionId,
        verifiedOwnerId: 'owner-a', signal: new AbortController().signal, quiet: true,
        deps: { root, capabilityProviders: trusted },
      });
      expect(resumed.status).toBe('done');
      expect(resumedActions).toEqual(['approval-poll']);
      expect(publishes).toBe(1);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});
