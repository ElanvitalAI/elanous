// WEB-BUILD-TEMPLATE — the web generation → preview → deployment template (board cell WEB-BUILD-TEMPLATE · 0.4.13).
// The graph YAML (plugins/web-build-template/graph/web-build-template.yaml) is canon; it runs only through runGraph —
// no new node kind, no new execution path. Step order: search → make site → build → preview (link) → preview person
// step → app-publish publish → notify.
// 세 얼굴: 관측 — the synthetic search / make-site / build providers and the fake deployment host record every call,
// artifact and notice; 판단 근거 — the person's answer at the preview step is the graph's only branch (approve →
// publish, «fix it» → rework to make-site, capped at the graph YAML's make-site max_visits (3) so the graph stops
// deterministically with nothing published); 수복과 인계 — a failed search/make/build or a refused publish routes to
// the failed terminal and an expired preview goes back to make-site, so no site is ever published unseen.
// ops-synthetic universe (U1): the search, make-site and build providers and the deployment transport are synthetic
// device boundaries; runGraph and the real app-publish and notify providers are the code path under test. Reused by
// the focused bun test (doneProof) and the ops sim world scene.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration,
  type GraphCapabilityProvider, type GraphCapabilityRegistry,
} from './capabilities.js';
import { registerAppPublishProvider, type AppPublishTransport } from './capability-providers/app-publish.js';
import { createNotifyCapabilityProvider, NOTIFY_CHANNEL_CONTRACT, toNotifyOutboundMessage } from './capability-providers/notify.js';
import { SEARCH_WEB_CONTRACT } from './capability-providers/search-web-contract.js';
import { decideGraphApproval, runGraph, type GraphRunOptions, type GraphRunState } from './runner.js';

/** The template graph YAML (canon), shipped inside the web-build-template plugin. Executed only through runGraph. */
export const WEB_BUILD_TEMPLATE_GRAPH = resolve(import.meta.dir, '../../plugins/web-build-template/graph/web-build-template.yaml');
/** The template's own capability contract: compose the site draft from the request and the search references. */
export const WEB_BUILD_MAKE_SITE_CONTRACT = 'web-build.make-site@1';
/** The synthetic web the search step reads and the made site cites (independent literal, asserted by the proof). */
export const WEB_BUILD_TEMPLATE_REFERENCE_URL = 'https://example.org/web-build-template/reference';
/** U1: the fake deployment host answers every publish with this public URL (independent literal, asserted by the proof). */
export const publishedUrlFor = (appSlug: string): string => `https://${appSlug}.app.sim.invalid/`;

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};

export interface WebBuildDeployment { deploymentId: string; runId: string; artifactId: string; state: 'published' | 'undone'; draft: Row }
/** In-memory stand-in for the Nexus generated-deployment endpoint: previews with expiry, publishes, undo. */
export interface WebBuildHost {
  readonly transport: AppPublishTransport;
  readonly deployments: WebBuildDeployment[];
  readonly previews: Array<{ receipt: string; previewUrl: string; expiresAt: string; artifactId: string }>;
  /** Artifact id the public link serves now, or null when nothing is live. */
  live(): string | null;
  readonly calls: string[];
}

function createWebBuildHost(slug: string, now: () => number, previewTtlMs: number): WebBuildHost {
  const deployments: WebBuildDeployment[] = [];
  const previews: WebBuildHost['previews'] = [];
  const calls: string[] = [];
  const live = () => deployments.filter(entry => entry.state === 'published').at(-1)?.artifactId ?? null;
  const transport: AppPublishTransport = async (appSlug, request) => {
    calls.push(`${request.action}:${appSlug}`);
    if (appSlug !== slug) throw new Error('unknown app slot');
    const artifact = row(request.artifact);
    if (request.action === 'simulate') {
      const receipt = `seal-${previews.length + 1}`;
      const preview = { receipt, previewUrl: `https://preview.sim.invalid/${slug}/${receipt}`,
        expiresAt: new Date(now() + previewTtlMs).toISOString(), artifactId: String(artifact.id) };
      previews.push(preview);
      return { status: 'simulated', receipt, previewUrl: preview.previewUrl, expiresAt: preview.expiresAt,
        runId: request.runId, scope: 'manifest-and-app-host-snapshot' };
    }
    if (request.action === 'publish') {
      const preview = previews.find(entry => entry.receipt === request.receipt);
      if (!preview || preview.artifactId !== String(artifact.id)) throw new Error('receipt does not seal this artifact');
      const deploymentId = `deployment-${deployments.length + 1}`;
      deployments.push({ deploymentId, runId: request.runId, artifactId: String(artifact.id), state: 'published', draft: row(artifact.draft) });
      const resultUrl = publishedUrlFor(slug);
      return { status: 'published', resultUrl, publicUrl: resultUrl, deploymentId, runId: request.runId, scope: 'same-machine-tailnet' };
    }
    const target = deployments.find(entry => entry.deploymentId === request.deploymentId && entry.runId === request.runId);
    if (!target) throw new Error('deployment not found');
    target.state = 'undone';
    return { status: 'undone', deploymentId: target.deploymentId, runId: target.runId };
  };
  return { transport, deployments, previews, live, calls };
}

export interface WebBuildTemplateWorld {
  readonly root: string;
  readonly host: WebBuildHost;
  readonly searches: Row[];
  readonly sites: Row[];
  readonly builds: Row[];
  readonly notices: Row[];
  readonly clock: { now: number };
  start(runId: string): Promise<GraphRunState>;
  decide(state: GraphRunState, decision: 'approved' | 'rejected'): Promise<GraphRunState>;
}

export interface WebBuildTemplateInput {
  /** Universe root: the run state lives under <root>/runs. */
  readonly root: string;
  /** Verified member — build stamps it on the artifact and publish requires the owner to match. */
  readonly ownerId: string;
  readonly appSlug: string;
  /** U1: the synthetic request the template graph turns into a published site. */
  readonly request: string;
  readonly startMs: number;
  /** Lifetime of a preview link in the synthetic deployment host. */
  readonly previewTtlMs: number;
  /** An installed copy of the template to run in place of the one in the package. */
  readonly graph?: string;
}

/** Bind the template graph to a synthetic ops universe — fake web search, site maker, builder and deployment host,
 * the real app-publish and notify providers — then run it with runGraph only. */
export async function createWebBuildTemplateWorld(input: WebBuildTemplateInput): Promise<WebBuildTemplateWorld> {
  const clock = { now: input.startMs };
  const now = () => clock.now;
  const host = createWebBuildHost(input.appSlug, now, input.previewTtlMs);
  const searches: Row[] = [];
  const sites: Row[] = [];
  const builds: Row[] = [];
  const notices: Row[] = [];
  const search: GraphCapabilityProvider = ({ nodeInput }) => {
    const query = String(row(nodeInput).query ?? '');
    searches.push({ query });
    return { ok: true, outcome: 'done',
      result: { provider: 'sim-web', results: [
        { title: `Reference for ${query}`, url: WEB_BUILD_TEMPLATE_REFERENCE_URL, snippet: 'a web build reference' },
        { title: `Layout for ${query}`, url: `${WEB_BUILD_TEMPLATE_REFERENCE_URL}/layout`, snippet: 'a page layout reference' },
      ] },
      evidence: { query } };
  };
  const makeSite: GraphCapabilityProvider = ({ nodeInput }) => {
    const request = row(nodeInput);
    const references = Array.isArray(request.references) ? request.references : [];
    const revision = sites.length + 1;
    const sources = references.map(entry => row(entry).url).filter(url => typeof url === 'string');
    const draft = { title: `Site for ${String(request.request ?? '')}`, sources,
      css: 'body{font-family:system-ui}', applied: { status: 'applied', id: `make-site-v${revision}` } };
    sites.push({ revision, request: String(request.request ?? ''), sources });
    return { ok: true, outcome: 'done', result: { draft, revision }, evidence: { revision } };
  };
  const build: GraphCapabilityProvider = ({ runId, nodeInput }) => {
    const request = row(nodeInput);
    const version = builds.length + 1;
    const artifact = { id: `${input.appSlug}-v${version}`, ownerId: String(request.memberId ?? input.ownerId), runId,
      manifest: { slug: input.appSlug }, draft: row(request.draft) };
    builds.push({ version, runId, site: row(request.draft).applied ?? null });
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
  providers = registerGraphCapabilityContract(providers, SEARCH_WEB_CONTRACT);
  providers = registerGraphCapabilityContract(providers, { id: WEB_BUILD_MAKE_SITE_CONTRACT, input: { type: 'object' }, output: { type: 'object' } });
  providers = registerGraphCapabilityContract(providers, { id: 'app-publish.source@1', input: { type: 'object' }, output: { type: 'object' } });
  providers = registerGraphCapabilityContract(providers, NOTIFY_CHANNEL_CONTRACT);
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'sim-web-search', provides: ['search.web@1'], tier: 'free', invoke: search });
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'sim-make-site', provides: [WEB_BUILD_MAKE_SITE_CONTRACT], tier: 'free', invoke: makeSite });
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'sim-app-build', provides: ['app-publish.source@1'], tier: 'free', invoke: build });
  providers = registerGraphCapabilityProviderDeclaration(providers, { id: 'sim-notify', provides: ['notify.channel@1'], tier: 'free', invoke: notify });
  providers = registerAppPublishProvider(providers, host.transport, { now });

  const runRoot = join(input.root, 'runs');
  mkdirSync(runRoot, { recursive: true });
  const options = (extra: Row): GraphRunOptions => ({ quiet: true, verifiedOwnerId: input.ownerId,
    deps: { root: runRoot, capabilityProviders: providers }, ...extra } as unknown as GraphRunOptions);
  const graphInput = () => ({ appSlug: input.appSlug, request: input.request, context: { memberId: input.ownerId } });
  return {
    root: input.root, host, searches, sites, builds, notices, clock,
    start: runId => runGraph(input.graph ?? WEB_BUILD_TEMPLATE_GRAPH, options({ runId, input: graphInput() })),
    decide: (state, decision) => {
      decideGraphApproval(state.graphId, state.runId, decision, input.ownerId, runRoot);
      return runGraph(input.graph ?? WEB_BUILD_TEMPLATE_GRAPH, options({ resumeRunId: state.runId }));
    },
  };
}

/** Production wiring for the web-build-template plugin graphs: the template's own contracts. The real search, build
 * and deployment providers arrive from the host and the installed provider plugins; the sim world and the focused
 * test bind the synthetic universe above instead. */
export function createWebBuildTemplateGraphRootRegistry(graphRoot: string): GraphCapabilityRegistry {
  void graphRoot;
  let registry = emptyGraphCapabilityRegistry();
  registry = registerGraphCapabilityContract(registry, SEARCH_WEB_CONTRACT);
  registry = registerGraphCapabilityContract(registry, { id: WEB_BUILD_MAKE_SITE_CONTRACT, input: { type: 'object' }, output: { type: 'object' } });
  registry = registerGraphCapabilityContract(registry, { id: 'app-publish.source@1', input: { type: 'object' }, output: { type: 'object' } });
  return registry;
}
