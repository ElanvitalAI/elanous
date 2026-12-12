// APP-PUBLISH-PREVIEW-PRESET — ops-synthetic harness for the app publish preset (plugins/app-publish-preview).
// The preset is installed with the ordinary plugin installer and run with runGraph only. The publish provider is the
// real registerAppPublishProvider; only its transport (the Nexus deployment endpoint) and the build/notify providers
// are synthetic, so no member session, host name or secret value is read. Reused by the bun test (doneProof), the
// ops world scene and the design world «one line → link» scene.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityProvider, type GraphCapabilityRegistry,
} from '../../../graph-runner/capabilities.js';
import { registerAppPublishProvider, type AppPublishTransport } from '../../../graph-runner/capability-providers/app-publish.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT, toNotifyOutboundMessage } from '../../../graph-runner/capability-providers/notify.js';
import { decideGraphApproval, runGraph, type GraphRunOptions, type GraphRunState } from '../../../graph-runner/runner.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import type { SimWorldScenario } from '../types.js';

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};

export const PRESET_PLUGIN_DIR = resolve(import.meta.dir, '../../../../plugins/app-publish-preview');
export const PREVIEW_TTL_MS = 30 * 60_000; // Source: preset fixture — a preview link lives 30 minutes in the synthetic host.

export interface SyntheticDeployment { deploymentId: string; runId: string; artifactId: string; state: 'published' | 'undone'; draft: Row }
/** In-memory stand-in for the Nexus generated-deployment endpoint: previews with expiry, versions, undo. */
export interface SyntheticAppHost {
  readonly transport: AppPublishTransport;
  readonly deployments: SyntheticDeployment[];
  readonly previews: Array<{ receipt: string; previewUrl: string; expiresAt: string; artifactId: string }>;
  /** Artifact id the public link serves now, or null when nothing is live. */
  live(): string | null;
  readonly calls: string[];
}

/** `linkless` = today's Nexus simulate shape (receipt only · no preview link · no expiry). */
export function createSyntheticAppHost(slug: string, now: () => number, linkless = false): SyntheticAppHost {
  const deployments: SyntheticDeployment[] = [];
  const previews: SyntheticAppHost['previews'] = [];
  const calls: string[] = [];
  const live = () => deployments.filter(entry => entry.state === 'published').at(-1)?.artifactId ?? null;
  const transport: AppPublishTransport = async (appSlug, request) => {
    calls.push(`${request.action}:${appSlug}`);
    if (appSlug !== slug) throw new Error('unknown app slot');
    const artifact = row(request.artifact);
    if (request.action === 'simulate') {
      const receipt = `seal-${previews.length + 1}`;
      const preview = { receipt, previewUrl: `https://preview.sim.invalid/${slug}/${receipt}`,
        expiresAt: new Date(now() + PREVIEW_TTL_MS).toISOString(), artifactId: String(artifact.id) };
      previews.push(preview);
      return { status: 'simulated', receipt, ...(linkless ? {} : { previewUrl: preview.previewUrl, expiresAt: preview.expiresAt }),
        runId: request.runId, scope: 'manifest-and-app-host-snapshot' };
    }
    if (request.action === 'publish') {
      const preview = previews.find(entry => entry.receipt === request.receipt);
      if (!preview || preview.artifactId !== String(artifact.id)) throw new Error('receipt does not seal this artifact');
      const deploymentId = `deployment-${deployments.length + 1}`;
      deployments.push({ deploymentId, runId: request.runId, artifactId: String(artifact.id), state: 'published', draft: row(artifact.draft) });
      const resultUrl = `https://${slug}.app.sim.invalid/`;
      return { status: 'published', resultUrl, publicUrl: resultUrl, deploymentId, runId: request.runId, scope: 'same-machine-tailnet' };
    }
    const target = deployments.find(entry => entry.deploymentId === request.deploymentId && entry.runId === request.runId);
    if (!target) throw new Error('deployment not found');
    target.state = 'undone';
    return { status: 'undone', deploymentId: target.deploymentId, runId: target.runId };
  };
  return { transport, deployments, previews, live, calls };
}

export interface PresetWorld {
  readonly root: string;
  readonly host: SyntheticAppHost;
  readonly providers: GraphCapabilityRegistry;
  readonly installed: { previewGraph: string; rollbackGraph: string; path: string; version: string };
  readonly notices: Row[];
  readonly builds: Row[];
  readonly clock: { now: number };
  start(runId: string, draft: Row): Promise<GraphRunState>;
  decide(state: GraphRunState, decision: 'approved' | 'rejected'): Promise<GraphRunState>;
  rollback(runId: string, deployment: { deploymentId: string; runId: string }): Promise<GraphRunState>;
}

/** Install the preset into an isolated state root and bind synthetic build/notify plus the real publish provider. */
export async function createPresetWorld(input: { root: string; ownerId: string; appSlug: string; startMs: number;
  buildFails?: boolean; linkless?: boolean }): Promise<PresetWorld> {
  const clock = { now: input.startMs };
  const now = () => clock.now;
  const host = createSyntheticAppHost(input.appSlug, now, input.linkless === true);
  const notices: Row[] = [];
  const builds: Row[] = [];
  const build: GraphCapabilityProvider = ({ runId, nodeInput, graphCorrection }) => {
    const request = row(nodeInput);
    if (input.buildFails) return { ok: false, outcome: 'failed', error: 'synthetic build failed' };
    const version = builds.length + 1;
    const artifact = { id: `${input.appSlug}-v${version}`, ownerId: input.ownerId, runId,
      manifest: { slug: input.appSlug }, draft: row(request.draft) };
    builds.push({ version, runId, visit: graphCorrection?.nodeVisits?.build ?? null });
    return { ok: true, outcome: 'done', result: { artifactId: artifact.id }, evidence: { artifact } };
  };
  // the real notify provider; only the outbound send is captured (what the person would read)
  const notify = createNotifyCapabilityProvider(message => {
    const outbound = toNotifyOutboundMessage(message);
    if (!outbound) return false;
    notices.push({ text: outbound.text, kind: outbound.kind });
    return true;
  });
  let providers = emptyGraphCapabilityRegistry();
  providers = registerGraphCapabilityContract(providers, { id: 'app-publish.source@1', input: { type: 'object' }, output: { type: 'object' } });
  providers = registerGraphCapabilityContract(providers, NOTIFY_CHANNEL_CONTRACT);
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'sim-app-build', provides: ['app-publish.source@1'], tier: 'free', invoke: build });
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'sim-notify', provides: ['notify.channel@1'], tier: 'free', invoke: notify });
  providers = registerAppPublishProvider(providers, host.transport, { now });

  const stateRoot = join(input.root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const plugin = await installPlugin(PRESET_PLUGIN_DIR, { root: stateRoot, yes: true });
  const installed = { path: plugin.path, version: plugin.version,
    previewGraph: join(plugin.path, 'graph', 'app-publish-preview.yaml'),
    rollbackGraph: join(plugin.path, 'graph', 'app-publish-rollback.yaml') };
  const runRoot = join(input.root, 'runs');
  const options = (extra: Row): GraphRunOptions => ({ quiet: true, verifiedOwnerId: input.ownerId,
    deps: { root: runRoot, capabilityProviders: providers }, ...extra } as unknown as GraphRunOptions);
  const graphInput = (draft: Row) => ({ appSlug: input.appSlug, draft, context: { memberId: input.ownerId } });
  const inputs = new Map<string, Row>();
  return {
    root: input.root, host, providers, installed, notices, builds, clock,
    start: (runId, draft) => {
      inputs.set(runId, graphInput(draft));
      return runGraph(installed.previewGraph, options({ runId, input: graphInput(draft) }));
    },
    decide: (state, decision) => {
      decideGraphApproval(state.graphId, state.runId, decision, input.ownerId, runRoot);
      return runGraph(installed.previewGraph, options({ resumeRunId: state.runId }));
    },
    rollback: (runId, deployment) => runGraph(installed.rollbackGraph, options({ runId, input: {
      appSlug: input.appSlug, deploymentId: deployment.deploymentId, deploymentRunId: deployment.runId,
      context: { memberId: input.ownerId } } })),
  };
}

/** Node output as the runner stored it (string or object). */
export function nodeOutput(state: GraphRunState, nodeId: string): Row {
  const node = state.nodes.filter(entry => entry.nodeId === nodeId).at(-1);
  const output = node?.output;
  if (typeof output === 'string') { try { return row(JSON.parse(output)); } catch { return {}; } }
  return row(output);
}

/** U1: synthetic app → preview → approve → v2 published → rollback → v1 serves again. Returns a diff or null. */
export async function runPresetJourney(world: PresetWorld, tag: string): Promise<string | null> {
  const first = await world.start(`${tag}-v1`, { title: 'v1' });
  if (first.status !== 'awaiting-approval' || first.path.at(-1) !== 'approve') return `v1 did not stop at approve: ${first.status}`;
  const v1 = await world.decide(first, 'approved');
  if (v1.status !== 'done' || world.host.live() === null) return `v1 publish did not finish: ${v1.status}`;
  const v1Artifact = world.host.live();
  const second = await world.start(`${tag}-v2`, { title: 'v2' });
  const v2 = await world.decide(second, 'approved');
  const published = world.host.deployments.at(-1);
  if (v2.status !== 'done' || !published || world.host.live() === v1Artifact) return `v2 publish did not replace v1: ${v2.status}`;
  const back = await world.rollback(`${tag}-rollback`, published);
  if (back.status !== 'done') return `rollback did not finish: ${back.status}`;
  if (world.host.live() !== v1Artifact) return `rollback left ${world.host.live()} live instead of ${v1Artifact}`;
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'APP-PUBLISH-PREVIEW-PRESET',
  title: 'ops · app publish preset: install → preview → approve → publish v2 → rollback v1 · reject reworks · expired link refused',
  async run(ctx) {
    const world = await createPresetWorld({ root: join(ctx.universeRoot, 'preset'), ownerId: `member-${ctx.seed}`,
      appSlug: `event-page-${ctx.seed}`, startMs: Date.parse('2026-12-12T00:00:00.000Z') + ctx.seed * 1000 });
    ctx.recorder.event('preset.installed', { version: world.installed.version });
    const journey = await runPresetJourney(world, `s${ctx.seed}`);
    if (journey) return { ok: false, diff: journey, reason: 'journey' };
    const rejected = await world.start(`s${ctx.seed}-reject`, { title: 'reject' });
    const buildsBefore = world.builds.length;
    const reworked = await world.decide(rejected, 'rejected');
    if (reworked.status !== 'awaiting-approval' || world.builds.length !== buildsBefore + 1)
      return { ok: false, diff: `reject did not rework at build: ${reworked.status}`, reason: 'reject' };
    world.clock.now += PREVIEW_TTL_MS + 1;
    const deploymentsBefore = world.host.deployments.length;
    const expired = await world.decide(reworked, 'approved');
    const refusal = world.host.deployments.length === deploymentsBefore && expired.status === 'awaiting-approval'
      && String(row(nodeOutput(expired, 'promote').result).refusal ?? '').includes('rebuild preview');
    if (!refusal) return { ok: false, diff: `expired preview was not refused with «rebuild preview»: ${expired.status}`, reason: 'expired' };
    ctx.recorder.event('preset.done', { deployments: world.host.deployments.length, previews: world.host.previews.length });
    return { ok: true };
  },
}];
