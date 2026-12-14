// APP-PUBLISH-PREVIEW-LINK-NEXUS — the app-publish-preview preset over the REAL Nexus generated-deployment handler.
//
// S: the preset (plugins/app-publish-preview) was proven over an in-memory stand-in of the Nexus endpoint.
// C: the live Nexus `simulate` answer had no link and no expiry, so a real run stopped at require-link, right before approval.
// Q: with the Nexus answer carrying `url`/`previewUrl` + `expiresAt`, does the installed preset reach approval and promote
//    on the real handler, and does the link really open (HTTP 200) and refuse after expiry?
// A: this world wires the real pieces — the preset's own registry (createAppPublishPreviewRegistry: the design draft →
//    app source converter + the generated-app writer for build, DESIGN-DRAFT-TO-APP-SOURCE-BUILD), createGeneratedAppPublisher +
//    createGeneratedAppPublishRoute (the Nexus handler) and createAppPublishTransport + registerAppPublishProvider — and
//    stands in only for the outer boundaries: the member session check (one synthetic bearer) and the tailnet address
//    (the link binds this machine's loopback, the 1-machine member's address). Reused by the bun test and the design scene.
//
// 세 얼굴: 관측 = notices (what the person read) ⊕ preview/publish answers ⊕ real HTTP status of each link /
//          판단 근거 = graphs/policies/app-publish-preview.yaml (link lifetime) / 수복과 인계 = expired → rebuild ·
//          a draft the converter refuses (empty · no stylesheet · unsafe slug) → build fails, no approval asked, no link.
import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createAppPublishTransport } from '../../../graph-runner/capability-providers/app-publish.js';
import { createAppPublishPreviewRegistry } from '../../../graph-runner/capability-providers/design-draft-app-source.js';
import { toNotifyOutboundMessage } from '../../../graph-runner/capability-providers/notify.js';
import { decideGraphApproval, runGraph, type GraphRunOptions, type GraphRunState } from '../../../graph-runner/runner.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createGeneratedAppPublisher, createGeneratedAppPublishRoute, listenOnAppHost, type GeneratedPublisherOptions } from '../../../nexus/apps/generated-app-publish.js';
import { installPlugin } from '../../../plugins/install/plugin-install.js';
import { PRESET_PLUGIN_DIR } from './app-publish-preview-preset.js';

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
/** Synthetic member session token (shape only · no real credential). */
const SESSION = 'aps_sim_preview_member';

export interface NexusPresetWorld {
  readonly clock: { now: number };
  readonly notices: string[];
  /** Every simulate / publish answer the real Nexus handler returned (in order). */
  readonly answers: Row[];
  /** The Nexus state root (preview copies live under generated-app-deployments/.preview-*). */
  readonly nexusRoot: string;
  /** `appSlug` overrides the world's slot (edge: an unsafe slug the converter refuses). */
  start(runId: string, draft: Row, appSlug?: string): Promise<GraphRunState>;
  decide(state: GraphRunState, decision: 'approved' | 'rejected'): Promise<GraphRunState>;
  close(): void;
}

export async function createNexusPresetWorld(input: { root: string; ownerId: string; appSlug: string; startMs: number;
  previewListen?: GeneratedPublisherOptions['previewListen'];
  listenerOptions?: Pick<GeneratedPublisherOptions, 'previewShareSwitch' | 'probeTailnet'> }): Promise<NexusPresetWorld> {
  const clock = { now: input.startMs };
  const now = () => clock.now;
  const root = join(input.root, 'nexus');
  const appsRoot = join(root, 'apps');
  mkdirSync(appsRoot, { recursive: true });
  const { appHost } = loadNexusAppHost(appsRoot, undefined, {
    key: randomBytes(32).toString('hex'), dir: join(root, 'auth'), databaseDirectory: join(root, 'db') });
  // outer boundary: the tailnet address → this machine's loopback (real HTTP on a real port)
  const listen = async (host: Parameters<typeof listenOnAppHost>[0], slug: string, previous?: string) =>
    listenOnAppHost(host, slug, '127.0.0.1', true, previous);
  const publisher = createGeneratedAppPublisher({ artifactRoot: root, appsRoot, appHost, now,
    databaseDirectory: join(root, 'db'), sessionDirectory: join(root, 'auth'),
    ...(input.listenerOptions ?? { listen }),
    ...(input.previewListen ? { previewListen: input.previewListen } : {}) });
  // outer boundary: the member session check (/v1/members/owner) → one synthetic bearer
  const route = createGeneratedAppPublishRoute(publisher, async request =>
    request.headers.get('authorization') === `Bearer ${SESSION}` ? input.ownerId : null);
  const answers: Row[] = [];
  const transport = createAppPublishTransport(() => ({ nexusUrl: 'http://127.0.0.1', sessionToken: SESSION } as never),
    (async (url: RequestInfo | URL, init?: RequestInit) => {
      const response = await route(new Request(String(url), init)) ?? new Response(null, { status: 404 });
      if (response.ok) answers.push(row(await response.clone().json()));
      return response;
    }) as typeof fetch);
  const notices: string[] = [];
  // the preset's production registry; only the notify channel's outbound send is captured (what the person reads)
  const providers = createAppPublishPreviewRegistry({ artifactRoot: root, transport, now,
    send: message => { const out = toNotifyOutboundMessage(message); if (out) notices.push(out.text); return !!out; } });
  const stateRoot = join(input.root, 'state');
  mkdirSync(stateRoot, { recursive: true });
  const plugin = await installPlugin(PRESET_PLUGIN_DIR, { root: stateRoot, yes: true });
  const graph = join(plugin.path, 'graph', 'app-publish-preview.yaml');
  const runRoot = join(input.root, 'runs');
  const options = (extra: Row): GraphRunOptions => ({ quiet: true, verifiedOwnerId: input.ownerId,
    deps: { root: runRoot, capabilityProviders: providers }, ...extra } as unknown as GraphRunOptions);
  return {
    clock, notices, answers, nexusRoot: root,
    start: (runId, draft, appSlug) => runGraph(graph, options({ runId, input: { appSlug: appSlug ?? input.appSlug, draft, context: { memberId: input.ownerId } } })),
    decide: (state, decision) => {
      decideGraphApproval(state.graphId, state.runId, decision, input.ownerId, runRoot);
      return runGraph(graph, options({ resumeRunId: state.runId }));
    },
    close: () => { publisher.close(); appHost.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

/** Real HTTP GET of a link: status and body. */
export async function getLink(url: string): Promise<{ status: number; body: string }> {
  const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
  return { status: response.status, body: await response.text() };
}
