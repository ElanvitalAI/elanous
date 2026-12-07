import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { debug } from '../../debug/log.js';
import { getElanousConfigDir } from '../../elanous-config-dir.js';
import { createSeqTracker, makeEnvelope, type FeedbackEnvelope, type OrganRunReceipt } from '../../feedback/envelope.js';
import { loadOrgans } from '../../kit/elan-organ/spec.js';
import { liveOrganRefusal, readOrganState, staleOrganOwner } from '../../kit/elan-organ/store.js';
import { liveStateRoot } from '../../loop-agent/live.js';
import { runLiveOrganCli, type LiveOrganMission } from '../../loop-agent/v5/elan-cli.js';
import { getProjectContextReceptor } from '../../project/project-context.js';
import { getProject } from '../../project/project-store.js';
import { sessionProjectId } from '../../project/session-context.js';
import type { LLMToolSpec } from '../../llm/tool-spec.js';
import { ToolSafetyError, type DaemonToolDispatchCtx } from './types.js';

const { organs, when_to_use } = parse(readFileSync(new URL('../../../graphs/policies/chat-convene.yaml', import.meta.url), 'utf8')) as { organs: Record<string, string>; when_to_use: string };
export const conveneOrganTool: LLMToolSpec = {
  name: 'convene_organ',
  description: `Start an installed Elan organ for a mission. ${when_to_use} Wait for the package before citing its results. ` +
    Object.entries(organs).map(([id, hint]) => `${id}: ${hint}`).join(' '),
  parameters: {
    type: 'object',
    properties: { organ: { type: 'string', enum: Object.keys(organs) }, mission: { type: 'string' }, project: { type: 'string', description: 'Current project ID, if specified' } },
    required: ['organ', 'mission'],
    additionalProperties: false,
  },
};

export const conveneTurn = new AsyncLocalStorage<{ project?: string | undefined; member: boolean }>();
const active = new Map<string, { receipt: OrganRunReceipt; done: Promise<Record<string, unknown>> }>();

// The installed runner keeps a single generation per organ. Reserve that slot before starting
// captain planning, and give each accepted chat run its own permanent key in the existing stage feed.
export function startConveneOrgan(args: Record<string, unknown>, currentProject?: string, ports = {
  load: loadOrgans,
  stateRoot: liveStateRoot,
  run: (id: string, mission: LiveOrganMission) => runLiveOrganCli(id, undefined, null, true, mission),
}) {
  const { organ, mission, project } = args;
  const refuse = (reason: string): never => { throw new ToolSafetyError('unavailable', reason); };
  if (typeof organ !== 'string' || !Object.hasOwn(organs, organ)) return refuse('Choose an organ allowed by the chat policy.');
  if (typeof mission !== 'string' || !mission.trim()) return refuse('A mission is required.');
  if (project !== undefined && project !== currentProject) return refuse('The requested project must match the current chat project.');
  const spec = ports.load().find(o => o.name === organ)?.spec;
  if (spec?.level !== 'live') return refuse(`Organ ${organ} is not installed as a live organ.`);
  const stateRoot = ports.stateRoot();
  const key = join(stateRoot, organ);
  const existing = active.get(key);
  if (existing) {
    if (existing.receipt.project === (currentProject ?? null)) return existing;
    return refuse(`Organ ${organ} is already running in another project.`);
  }
  const state = readOrganState(stateRoot, organ);
  if (state?.phase === 'active' && !staleOrganOwner(stateRoot, state, new Date())) return refuse(liveOrganRefusal(state));

  const primary = currentProject ? getProject(currentProject)?.primaryFolder : getElanousConfigDir();
  if (!primary) return refuse('The current project has no folder.');
  const root = realpathSync(primary);
  const outputs = join(root, 'outputs');
  mkdirSync(outputs, { recursive: true });
  if (dirname(realpathSync(outputs)) !== root) return refuse('The outputs folder must stay inside the project or configuration folder.');
  const context = currentProject ? getProjectContextReceptor().contextFolder(currentProject, { create: true }) : null;
  if (currentProject && !context) return refuse('The context folder must stay inside the current project.');
  const runId = randomUUID();
  const stageRef = runId;
  const folder = join(outputs, `${organ}-${runId}`);
  mkdirSync(folder);
  const receipt: OrganRunReceipt = {
    runId, stageRef, organ, folder, project: currentProject ?? null, title: spec.title, members: spec.members.map(m => m.role),
  };
  let report: Record<string, unknown> = {};
  const done = Promise.resolve().then(async () => {
    debug.log('loops.elan', 'chat-convene.started', { runId, organ, project: receipt.project });
    const code = await ports.run(organ, {
      line: mission.trim(), folder, stageRef, supersedeStaleOnly: true, ...(currentProject ? { project: currentProject } : {}),
      ...(context ? { context } : {}), onReport: value => { report = value; },
    });
    const copied = Array.isArray(report.copied) ? report.copied as string[] : [];
    return { status: code === 0 ? 'done' : 'failed', ...(typeof report.error === 'string' ? { error: report.error } : {}),
      artifacts: [...new Set(copied)].map(name => join(folder, name)), checks: report.checks ?? null, package: report.package ?? null };
  }).catch((error: unknown) => ({ status: 'failed', error: error instanceof Error ? error.message : String(error) }))
    .finally(() => { active.delete(key); });
  const run = { receipt, done };
  active.set(key, run);
  return run;
}

const sequences = new WeakMap<OrganRunReceipt, ReturnType<typeof createSeqTracker>>();
export async function dispatchConveneOrgan(args: Record<string, unknown>, ctx: DaemonToolDispatchCtx, start = startConveneOrgan) {
  const turn = conveneTurn.getStore();
  if (turn?.member) throw new ToolSafetyError('unavailable', 'Organ runs are available in the owner chat.');
  ctx.signal.throwIfAborted();
  const run = start(args, sessionProjectId(ctx.sessionId, turn?.project));
  const { receipt } = run;
  const tracker = sequences.get(receipt) ?? createSeqTracker();
  sequences.set(receipt, tracker);
  const emit = (phase: 'start' | 'end', result?: Record<string, unknown>) => {
    if (!ctx.sessionId || !ctx.emitFeedback) return;
    const envelope: FeedbackEnvelope = makeEnvelope({
      kind: 'organ.run', phase, sessionId: ctx.sessionId, blockId: receipt.runId, payload: { receipt, result },
    }, tracker);
    try { ctx.emitFeedback(envelope); } catch { /* A disconnected chat can still receive the tool result. */ }
  };
  emit('start');
  const result = await run.done;
  emit('end', result);
  return { ...receipt, ...result };
}
