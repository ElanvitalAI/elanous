import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { emptyGraphCapabilityRegistry, type GraphCapabilityRegistry } from '../../../graph-runner/capabilities.js';
import { registerAbsorbAppSourceProvider } from '../../../graph-runner/capability-providers/absorb-app-source.js';
import { createAppPublishTransport, registerAppPublishProvider } from '../../../graph-runner/capability-providers/app-publish.js';
import { createBookforgePdfRegistry } from '../../../graph-runner/capability-providers/bookforge-app-docs.js';
import { createMemberStoreRegistry } from '../../../graph-runner/capability-providers/member-store.js';
import { createNotifyCapabilityRegistry } from '../../../graph-runner/capability-providers/notify.js';
import { lastJsonObject, runGraph } from '../../../graph-runner/runner.js';
import { loadNexusAppHost } from '../../../nexus/apps/app-host.js';
import { createGeneratedAppPublisher, createGeneratedAppPublishRoute, listenOnAppHost } from '../../../nexus/apps/generated-app-publish.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

interface ActionFixture {
  owner: string;
  runId: string;
  graphId: string;
  actionNode: string;
  prepareNode: string;
  nexusUrl: string;
  sessionToken: string;
  sessionKey: string;
  listenAddress: string;
  notify: { text: string };
  manuscript: { file: string; text: string; style: string };
  app: { manifest: { slug: string }; html: string };
}

const policy: ActionFixture = parse(readFileSync(
  new URL('../../worlds/packs/graph/action-nodes-idempotent.yaml', import.meta.url), 'utf8')).fixture;

async function action(root: string, requires: string, input: Record<string, unknown>,
  capabilityProviders: GraphCapabilityRegistry, runId?: string) {
  mkdirSync(root, { recursive: true });
  const graph = join(root, 'graph.yaml');
  const graphInput = { ...input, context: { memberId: policy.owner } };
  writeFileSync(graph, stringify({
    apiVersion: 'elanous.dev/graph/v2',
    graph: { id: policy.graphId, version: '1.0.0', layer: 'flow', purpose: 'Exercise action replay' },
    entry: policy.actionNode,
    nodes: [{ id: policy.actionNode, type: 'capability', requires, with: input }],
    edges: [{ from: policy.actionNode, on: 'outcome', map: { done: 'done', failed: 'failed' } }],
    terminal: ['done', 'failed'],
  }));
  const state = await runGraph(graph, { input: graphInput, verifiedOwnerId: policy.owner, runId, quiet: true,
    deps: { root: join(root, 'runs'), capabilityProviders } });
  const output = lastJsonObject(state.nodes.find(node => node.nodeId === policy.actionNode)?.output);
  return { status: state.status, result: output?.result, evidence: output?.evidence as Record<string, unknown> | undefined };
}

export async function notifyReplay(root: string) {
  let effects = 0;
  const registry = createNotifyCapabilityRegistry(() => {
    effects++;
    return { ok: true, effectId: 'synthetic-send' };
  });
  const run = (directory: string) => action(join(root, directory), 'notify.channel@1', policy.notify, registry, policy.runId);
  const receipts = [await run('first'), await run('replay')];
  return { effects, receipts };
}

export async function storeReplay(root: string) {
  const store = join(root, 'store');
  const input = { owner: policy.owner, ownerScoped: true, op: 'create',
    collection: 'scraps', value: { kind: 'text', text: policy.notify.text } };
  const run = () => action(root, 'store.write@1', input, createMemberStoreRegistry({ root: store }));
  const receipts = [await run(), await run()];
  const journal = readdirSync(store).find(name => name.endsWith('.jsonl'))!;
  const effects = readFileSync(join(store, journal), 'utf8').trim().split('\n').length;
  return { effects, receipts };
}

export async function pdfReplay(root: string) {
  mkdirSync(root, { recursive: true });
  const manuscript = join(root, policy.manuscript.file);
  writeFileSync(manuscript, policy.manuscript.text);
  const outDir = join(root, 'output');
  const bookDir = join(outDir, 'book');
  let effects = 0;
  const run = () => action(root, 'bookforge.pdf@1', { manuscript, outDir, style: policy.manuscript.style },
    createBookforgePdfRegistry(root, async () => {
      effects++;
      mkdirSync(bookDir, { recursive: true });
      const pdf = join(bookDir, 'result.pdf');
      const gateReport = join(bookDir, 'gate-report.json');
      writeFileSync(pdf, '%PDF synthetic renderer output');
      writeFileSync(gateReport, '{}');
      return { status: 0, aborted: false, stderr: '', stdout: JSON.stringify({
        ok: true, pages: 1, qc_pass: true, pdf, gate_report: gateReport, book_dir: bookDir,
      }) };
    }, join(root, 'receipts')));
  const receipts = [await run(), await run()];
  return { effects, receipts };
}

export async function publishReplay(root: string) {
  const appsRoot = join(root, 'apps');
  const dir = join(root, 'sessions');
  const databaseDirectory = join(root, 'db');
  mkdirSync(appsRoot, { recursive: true });
  const { appHost } = loadNexusAppHost(appsRoot, undefined, { key: policy.sessionKey, dir, databaseDirectory });
  let effects = 0;
  const publisher = createGeneratedAppPublisher({ artifactRoot: root, appsRoot, appHost, databaseDirectory,
    sessionDirectory: dir, previewListen: async (host, slug) => listenOnAppHost(host, slug, policy.listenAddress, true),
    listen: async (host, slug, previous) => {
      effects++;
      return listenOnAppHost(host, slug, policy.listenAddress, true, previous);
    } });
  try {
    const manifestYaml = stringify(policy.app.manifest);
    const slug = policy.app.manifest.slug;
    const source = registerAbsorbAppSourceProvider(emptyGraphCapabilityRegistry(), root).providers[0]!;
    const build = await source.invoke({ graphId: policy.graphId, nodeId: policy.prepareNode, runId: policy.runId,
      verifiedOwnerId: policy.owner, input: { context: { memberId: policy.owner } }, outputs: {},
      nodeInput: { memberId: policy.owner, appId: slug, suggestion: { owner: policy.owner, appId: slug },
        draft: { manifestYaml, html: policy.app.html } } });
    const artifact = (build.result as { artifact: unknown }).artifact;
    const simulation = await publisher.execute(policy.owner, { action: 'simulate', runId: policy.runId, artifact });
    const input = { action: 'publish', artifact, receipt: simulation.receipt, requireOwner: policy.owner, requirePassingReceipt: true };
    const route = createGeneratedAppPublishRoute(publisher, async request =>
      request.headers.get('authorization') === `Bearer ${policy.sessionToken}` ? policy.owner : null, policy.nexusUrl);
    let committed: unknown;
    const keys: Array<string | null> = [];
    const run = (directory: string, loseResponse = false) => {
      const transport = createAppPublishTransport(() => ({ nexusUrl: policy.nexusUrl, sessionToken: policy.sessionToken }),
        (async (url: URL, init: RequestInit) => {
          const request = new Request(url, init);
          keys.push(request.headers.get('idempotency-key'));
          const response = await route(request);
          if (!response) throw new Error('synthetic publish route did not match');
          if (loseResponse && response.ok) {
            committed = (await response.json()).deploymentId;
            throw new DOMException('Response lost after publish committed', 'TimeoutError');
          }
          return response;
        }) as typeof fetch);
      return action(join(root, directory), 'app-publish.action@1', input,
        registerAppPublishProvider(emptyGraphCapabilityRegistry(), transport), policy.runId);
    };
    const timedOut = await run('timeout', true);
    const receipts = [await run('first-retry'), await run('second-retry')];
    return { effects, receipts, timedOut: timedOut.status, committed, keys };
  } finally {
    publisher.close();
    appHost.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ACTION-NODES-IDEMPOTENT',
  title: 'Deterministic actions replay the same effect receipt',
  async run(ctx) {
    const notify = await notifyReplay(join(ctx.universeRoot, 'notify'));
    const store = await storeReplay(join(ctx.universeRoot, 'store'));
    const pdf = await pdfReplay(join(ctx.universeRoot, 'pdf'));
    const publish = await publishReplay(join(ctx.universeRoot, 'publish'));
    const actions = { notify, store, pdf, publish };
    ctx.recorder.event('graph.action-receipts', { synthetic: true, actions });
    const replayed = Object.values(actions).every(({ effects, receipts: [first, second] }) =>
      effects === 1 && first?.status === 'done' && second?.status === 'done' &&
      typeof first.evidence?.idempotencyKey === 'string' &&
      first.evidence.idempotencyKey === second.evidence?.idempotencyKey &&
      JSON.stringify(first.evidence) === JSON.stringify(second.evidence));
    const recovered = publish.timedOut === 'failed' && typeof publish.committed === 'string'
      && publish.committed === publish.receipts[0]?.evidence?.effectId
      && publish.keys.every(key => key === publish.receipts[0]?.evidence?.idempotencyKey);
    return replayed && recovered ? { ok: true } : simWorldFailure('action replay duplicated an effect or lost its receipt', 'action replay duplicated an effect or lost its receipt');
  },
}];
