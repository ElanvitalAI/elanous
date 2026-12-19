import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { parse } from 'yaml';
import { createChildPluginRoutes } from '../../../cli/child-plugin-routes.js';
import { runGoalLoop, type GoalLoopOptions } from '../../../core-turn/run-goal-loop.js';
import type { CoreTurnContext } from '../../../core-turn/types.js';
import { SEAT_TURN_CAP_DEFAULTS, SeatTurnCapAbort } from '../../../core-turn/seat-turn-cap.js';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { createRichSourceBuildWithApprovalRegistry } from '../../../graph-runner/capability-providers/app-build-rich-traversal.js';
import { registerGraphCommands } from '../../../graph-runner/graph-cli.js';
import { readGraphRun } from '../../../graph-runner/runner.js';
import type { SimWorldRecorder, SimWorldScenario } from '../types.js';

// the app-build graph's node ids this scene steps through (graphs/app-build) — named once, compared by name
const NODE = { sourceItems: 'source-items', publish: 'publish', approval: 'publish-approval' } as const;

const fixture = parse(readFileSync(new URL('../../worlds/packs/supervisors/APP-BUILD-TOOL-WALL-CAP.yaml', import.meta.url), 'utf8')).fixture;
const { owner, appSlug, approvalUrl, nexusUrl } = fixture;

async function build(root: string, recorder: Pick<SimWorldRecorder, 'event'>, interrupt: boolean) {
  const elapsed = interrupt ? fixture.interruptMs : fixture.longMs;
  let clock = 0;
  const timers = new Map<() => void, number>();
  const scheduleSeatWallCap: NonNullable<GoalLoopOptions['scheduleSeatWallCap']> = (callback, delay) => {
    timers.set(callback, clock + delay);
    return { dispose: () => { timers.delete(callback); } };
  };
  const cap = new AbortController();
  let publishes = 0;
  const actions: string[] = [];
  const pendingExpiresAt = new Date(Date.now() + fixture.pendingMs).toISOString();
  const base = createRichSourceBuildWithApprovalRegistry();
  const registry = { ...base, providers: base.providers.map(provider =>
    provider.id === 'app-build-owner-publish-approval' ? provider : { ...provider,
      invoke: async ({ nodeId }: { nodeId: string }) => {
        if (nodeId === NODE.sourceItems) {
          for (const [tick, at] of timers) {
            if (at > elapsed) continue;
            timers.delete(tick);
            clock = at;
            tick();
          }
          clock = elapsed;
          return { ok: true, outcome: 'done' as const,
            result: { items: ['web', 'document', 'aside'].map(kind => ({ kind, requested: false })) } };
        }
        if (nodeId === NODE.publish) publishes++;
        return { ok: true, outcome: 'done' as const, result: { status: 'done' } };
      },
    }) };
  const routes = createChildPluginRoutes({
    verifiedOwner: { id: owner, appSlug }, graphDeps: { root, capabilityProviders: registry },
    requestConfirmation: async () => true, requestDecision: async () => ({ approved: true }),
    publishApprovalTransport: async action => {
      actions.push(action);
      return action === 'approval-start' ? { status: 'approval-pending', approvalUrl, pendingExpiresAt }
        : { status: 'approval-approved' };
    },
    requestPublishApproval: async () => {
      if (interrupt) cap.abort(new SeatTurnCapAbort('wall'));
      return !interrupt;
    },
  });
  let runId = '';
  let aborted = false;
  await runGoalLoop({
    sessionId: 'app-build-cap', messages: [{ role: 'user', content: fixture.args.ask }], tools: [],
    signal: cap.signal,
    dispatchTool: async (name, args, ctx) => {
      const response = await routes.dispatchPluginTool(name, args, ctx?.signal);
      if (response.ok) runId = (response.result as { runId: string }).runId;
      return response;
    },
  } as CoreTurnContext, {
    changedFiles: () => [], controlSpaceId: null, intentStallProvider: null,
    attachLifecycleBridge: () => () => {}, startLivenessHeartbeat: () => () => {},
    now: () => clock, seatTurnCap: { seat: 'OP', ...SEAT_TURN_CAP_DEFAULTS }, scheduleSeatWallCap,
    runTurn: async turn => {
      await turn.dispatchTool('app_build', { ...fixture.args, appSlug }, { callId: 'build', signal: turn.signal });
      aborted = turn.signal.aborted;
      return { stopReason: aborted ? 'aborted' : 'end_turn', finalText: '' };
    },
  });
  const saved = readGraphRun('app-build', runId, root);
  const approval = saved.nodes.find(node => node.nodeId === NODE.approval);
  recorder.event('app_build', { elapsedMs: clock, aborted, status: saved.status, approval: approval?.ok, publishes });
  if (clock !== elapsed || aborted !== interrupt) return false;
  if (!interrupt) return saved.status === 'done' && approval?.ok && publishes === 1;
  if (saved.reason !== 'cancelled' || publishes || approval?.error !== `APP_BUILD_APPROVAL_PRESENTATION_RETRYABLE:${pendingExpiresAt}`) return false;

  let presented = false;
  async function resume(memberId: string) {
    const program = new Command().exitOverride();
    registerGraphCommands(program, { root, capabilityProviders: registry,
      ownerDeps: { readSession: () => ({ nexusUrl, appSlug, sessionToken: 'fixture' }), resolveOwner: async () => ({ id: memberId }) },
      approvalTerminal: { presentUrl: (url, expiry) => {
          presented = url === approvalUrl && expiry === pendingExpiresAt;
        },
        transport: async (action, slug, id, member, signal) => {
          if (slug !== appSlug || id !== runId || member !== owner || !signal || signal.aborted) throw new Error('binding changed');
          actions.push(action);
          if (action !== 'approval-poll') throw new Error('duplicate approval');
          return presented ? { status: 'approval-approved' } : { status: 'approval-pending', approvalUrl, pendingExpiresAt };
        } },
    });
    const previous = process.exitCode;
    try { await program.parseAsync(['graph', 'runs', 'resume', runId], { from: 'user' }); }
    // an expected refusal sets exitCode 1 inside the CLI; Bun keeps it on `= undefined`, so restore an explicit 0
    finally { process.exitCode = previous ?? 0; }
  }
  await resume(fixture.foreignOwner);
  const denied = readGraphRun('app-build', runId, root);
  recorder.event('graph.runs.resume.foreign', { status: denied.status, actions: [...actions], publishes });
  if (denied.status !== 'failed' || actions.join() !== 'approval-start' || publishes || presented) return false;
  await resume(owner);
  const resumed = readGraphRun('app-build', runId, root);
  const approved = resumed.nodes.some(node => node.nodeId === NODE.approval && node.ok);
  recorder.event('graph.runs.resume', { actions, presented, approved, status: resumed.status, publishes });
  return actions.join() === 'approval-start,approval-poll,approval-poll' && presented && approved && resumed.status === 'done' && publishes === 1;
}

export async function wallCapScene(root: string, recorder: Pick<SimWorldRecorder, 'event'>) {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  setElanousConfigDir(root, 'flag');
  try {
    const long = await build(root, recorder, false);
    const resumed = await build(root, recorder, true);
    return long && resumed;
  } finally {
    if (previous) setElanousConfigDir(previous, source); else resetElanousConfigDir();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-BUILD-TOOL-WALL-CAP', title: 'Long build and interrupted approval through ordinary resume',
  async run(ctx) {
    return await wallCapScene(ctx.universeRoot, ctx.recorder) ? { ok: true } : { ok: false, diff: 'build or approval resume failed' };
  },
}];
