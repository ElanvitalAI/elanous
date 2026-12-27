import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { parse, stringify } from 'yaml';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { resetUserConfig } from '../../../user-config.js';
import { createNexusState } from '../../../nexus/state/state.js';
import { TabRegistry } from '../../../nexus/state/tab-registry.js';
import { NexusEventBus } from '../../../nexus/api/event-bus.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { canvasAppBridge } from '../../../nexus/api/atelier-canvas-run-api.js';
import { localNexusTokenPath } from '../../../nexus/local-endpoint.js';
import { seatsFile } from '../../../kit/compute-grant/client.js';
import { appPolicy, readStudioJson, studioResultPath, writeStudioJson } from '../../../kit/studio-mcp/app-bridge.js';
import grant from '../../../../graphs/policies/compute-grant.yaml';
import studio from '../../../../graphs/policies/studio-mcp.yaml';
import canvas from '../../../../graphs/policies/atelier-canvas.yaml';
import { elanousPolicy, runViaElanous, type RemoteCard } from '../../../../apps/desktop/src/atelier-canvas/canvas-elanous.js';
import { createCanvas } from '../../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { canvasToWeave } from '../../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import { simkitPorts } from '../../simkit/isolation.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const foreign = 'fixture.render@1';
export function canvasFixture(withProvider = false, root = tmpdir()) {
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  const dir = mkdtempSync(join(root, 'canvas-door-'));
  setElanousConfigDir(dir);
  resetUserConfig();
  const bearerToken = crypto.randomUUID();
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ operator: { enabled: true } }));
  writeFileSync(localNexusTokenPath(dir), bearerToken, { mode: 0o600 });
  const state = createNexusState({ nexusVersion: 'test', phase: 'test' });
  const providers: string[] = [];
  const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
    id: foreign, input: { type: 'object' }, output: { type: 'object' },
  });
  const capabilityProviders = withProvider ? registerGraphCapabilityProviderDeclaration(registry, {
    id: 'fixture-render', tier: 'free', provides: [foreign],
    invoke({ nodeId }) {
      providers.push(nodeId);
      return { ok: true, outcome: 'ok', result: { png_path: 'fixture.png' }, costUsd: 0 };
    },
  }) : undefined;
  const opts = { capabilityProviders, state, registry: new TabRegistry(state), eventBus: new NexusEventBus(), metaApi: { bearerToken, noAuth: false } };
  const baseUrl = 'http://' + grant.relay.bind;
  const commands: string[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => canvasAppBridge.run({
    home: dir, ownerExecutable: process.execPath,
    async launch(_, [, path]) {
      const request = await readStudioJson(path) as { id: string };
      commands.push(request.id);
      const reply = request.id === 'panel.generate'
        ? { panel_id: appPolicy.panels[0], png_path: join(dir, 'panel.png') }
        : { id: 'prop', wall: appPolicy.walls[0], size_m: [1,1,1], position_m: [0,0,0] };
      await writeStudioJson(studioResultPath(path), reply);
    },
  }, async () => (await routeRequest(new Request(url, init), opts, {} as never, null, createDevProxyRuntimeRef()))!);
  const send = (path: string, method: string, yaml?: string, auth = true) => fetchImpl(baseUrl + path, {
    method, headers: { ...(auth ? { authorization: 'Bearer ' + bearerToken } : {}), 'content-type': 'application/json' },
    body: yaml ? JSON.stringify({ yaml, input: { prompt: 'nurion', panel_text: 'nurion', panel_kind: appPolicy.panels[0] }, locale: 'ko' }) : undefined,
  });
  return { dir, send, commands, providers, fetchImpl, locate: async () => baseUrl, close() {
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
    resetUserConfig();
    rmSync(dir, { recursive: true, force: true });
  } };
}
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const glb = Buffer.from('glTF\u0002\0\0\0\x30\0\0\0\u001c\0\0\0JSON{"asset":{"version":"2.0"}} ');

export async function exerciseDoor(withProvider: boolean, check: (name: string, actual: unknown, expected: unknown) => void, ctx?: Pick<SimWorldScenarioContext, 'universeRoot' | 'seed'>) {
  const saved = canvasToWeave(createCanvas(), { id: 'nurion', purpose: 'fixture' });
  if (!('yaml' in saved)) throw Error('fixture');
  const graph = parse(saved.yaml);
  graph.nodes.find((n: { id: string }) => n.id === 'render').requires = foreign;
  const yaml = stringify(graph);
  const args = { yaml, input: { prompt: 'nurion', panel_text: 'nurion', panel_kind: appPolicy.panels[0] }, locale: 'ko' as const };
  const policy = { ...elanousPolicy, poll_ms: 5 };
  let images = 0;
  let hold = false;
  const release = Promise.withResolvers<void>();
  const relay = Bun.serve({
    hostname: grant.relay.bind, port: ctx ? simkitPorts()[ctx.seed - 1] : 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname.endsWith('/images')) {
        images++;
        return Response.json({ data: [{ b64_json: png }] });
      }
      if (url.pathname.endsWith('/me')) return Response.json({ badge: { left: '$1' } });
      if (url.pathname.endsWith('/run')) {
        if (hold) await release.promise;
        return Response.json({ output: { modelUrl: new URL('/result', url).href } });
      }
      if (url.pathname === '/result') return new Response(glb);
      return Response.error();
    },
  });
  const f = canvasFixture(withProvider, ctx?.universeRoot);
  try {
    const seats = seatsFile(f.dir);
    mkdirSync(dirname(seats), { recursive: true });
    writeFileSync(seats, JSON.stringify({ seats: [{ grant: 'grant_0123456789ab', relay: relay.url.origin, token: 'fixture', llm: true, jobs: [studio.seat_jobs[0].id] }] }));
    check('absent', await runViaElanous(args, { locate: async () => null }), { fallback: { fromCard: 'image', reason: 'absent' } });
    check('operator', (await f.send(policy.route, 'POST', yaml, false)).status, 403);
    check('refusal', await runViaElanous(args, { ...f, policy, readCredential: () => undefined }),
      { fallback: { fromCard: 'image', reason: 'refused' } });
    const mismatch = 'different';
    check('graph identity', (await f.send(policy.route + '/' + mismatch, 'POST', yaml)).status, 400);
    const badVersion = { ...parse(yaml), apiVersion: 'unknown' };
    check('graph version', (await f.send(policy.route, 'POST', stringify(badVersion))).status, 400);
    const badContract = parse(yaml);
    badContract.nodes[0].requires = 'invalid';
    check('graph contract', (await f.send(policy.route, 'POST', stringify(badContract))).status, 400);

    const gateState = createNexusState({ nexusVersion: 'test', phase: 'test' });
    for (const noAuth of [false, true]) {
      const gateOpts = {
        state: gateState, registry: new TabRegistry(gateState), eventBus: new NexusEventBus(),
        metaApi: { bearerToken: crypto.randomUUID(), noAuth },
      };
      const origin = 'http://' + grant.relay.bind;
      const request = new Request(origin + policy.route, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin, 'sec-fetch-site': 'same-origin' },
        body: JSON.stringify(args),
      });
      const response = await routeRequest(request, gateOpts, {} as never, null, createDevProxyRuntimeRef());
      check(noAuth ? 'no-auth operator gate' : 'same-origin operator gate', response?.status, 403);
    }

    let discoveries = 0;
    const stalled = () => { discoveries++; return new Promise<string>(() => {}); };
    check('disabled fallback', await runViaElanous(args, {
      policy: { ...policy, enabled: false }, locate: stalled,
    }), { fallback: { fromCard: 'image', reason: 'absent' } });
    check('disabled never probes', discoveries, 0);
    check('probe timeout', await runViaElanous(args, {
      policy: { ...policy, probe_timeout_ms: 30 }, locate: stalled,
    }), { fallback: { fromCard: 'image', reason: 'timeout' } });
    const states: string[] = [];
    const terminalCards: RemoteCard[] = [];
    let renderCard: { state: string; reason?: string } | undefined;
    let runPath = '';
    const result = await runViaElanous({ ...args, onCard(id, card) {
      if (card.state !== 'running') {
        states.push(id + '.' + card.state);
        terminalCards.push(card);
      }
      if (id === 'render') renderCard = card;
    } }, { ...f, policy, async fetchImpl(url, init) {
      const response = await f.fetchImpl(url, init);
      if (init.method === 'POST' && response.status === 201) {
        const { runId } = await response.clone().json() as { runId: string };
        runPath = policy.route + '/' + runId;
      }
      return response;
    } });
    check('terminal', result, { done: true });
    check('app', f.commands, ['booth.place', 'panel.generate']);
    check('ordered cards', states.slice(0, 4), ['image.done', 'gen3d.done', 'placement.done', 'panel.done']);
    check('foreign provider', states[4], withProvider ? 'render.done' : 'render.failed');
    check('foreign provider reason', terminalCards.find(card => card.id === 'render')?.reason,
      withProvider ? undefined : 'provider-missing');
    check('other card outcomes', terminalCards.filter(card => card.id !== 'render').map(card => [card.id, card.state]),
      withProvider
        ? [['image', 'done'], ['gen3d', 'done'], ['placement', 'done'], ['panel', 'done'], ['video', 'failed']]
        : [['image', 'done'], ['gen3d', 'done'], ['placement', 'done'], ['panel', 'done']]);
    check('provider calls', f.providers, withProvider ? ['render'] : []);
    if (!withProvider) {
      check('missing provider reason', [renderCard?.state, renderCard?.reason], ['failed', 'provider-missing']);
      const runId = runPath.slice(policy.route.length + 1);
      const persisted = JSON.parse(readFileSync(join(f.dir, canvas.elanous_run.folder, runId, 'status.json'), 'utf8')) as { cards: { id: string; state: string; reason?: string }[] };
      check('persisted missing provider card', persisted.cards.find(card => card.id === 'render'),
        { id: 'render', state: 'failed', reason: 'provider-missing' });
      check('persisted other cards', persisted.cards.filter(card => card.id !== 'render').map(card => [card.id, card.state]),
        [['image', 'done'], ['gen3d', 'done'], ['placement', 'done'], ['panel', 'done']]);
    }
    hold = true;
    for (const stop of [false, true]) {
      const controller = new AbortController();
      let drop = false;
      let deleted = '';
      const before = images;
      const outcome = await runViaElanous({ ...args, signal: controller.signal, onCard(id, card) {
        if (id === 'gen3d' && card.state === 'running') {
          if (stop) controller.abort();
          else drop = true;
        }
      } }, { ...f, policy, async fetchImpl(url, init) {
        if (init.method === 'DELETE') deleted = new URL(url).pathname;
        else if (drop) throw Error('dropped');
        if (init.method === 'DELETE') {
          const response = await f.fetchImpl(url, init);
          const snapshot = await response.clone().json() as { done: boolean; cards: { state: string }[] };
          check(stop ? 'stop DELETE response' : 'drop DELETE response',
            [response.status, snapshot.done, snapshot.cards.at(-1)?.state], [200, true, 'stopped']);
          return response;
        }
        return f.fetchImpl(url, init);
      } });
      check(stop ? 'stop' : 'drop', outcome, stop ? { done: false } : { fallback: { fromCard: 'gen3d', reason: 'dropped' } });
      check('one image', images - before, 1);
      if (!deleted) throw Error('no DELETE');
      const read = async () => (await f.send(deleted, 'GET')).json() as Promise<{ done: boolean; cards: { state: string }[] }>;
      const frozen = await read();
      check('stopped', [frozen.done, frozen.cards.at(-1)?.state], [true, 'stopped']);
      if (stop) release.resolve();
      await Bun.sleep(studio.app_bridge.poll_ms);
      check('frozen', await read(), frozen);
    }
  } finally {
    release.resolve();
    await relay.stop(true);
    f.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ATELIER-CANVAS-RUN-DAEMON-DOOR',
  title: 'Operator gate, saved graph, cancellation and shell continuation',
  async run(ctx) {
    const failures: string[] = [];
    // Exercise the missing-provider checks and the existing provider/continuation path in the same scene.
    for (const withProvider of [false, true]) {
      await exerciseDoor(withProvider, (name, actual, expected) => {
        ctx.recorder.event('desktop.check', { withProvider, name, actual, expected });
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          failures.push(name + ' expected=' + JSON.stringify(expected) + ' observed=' + JSON.stringify(actual));
          failures.push(`${withProvider ? 'with provider' : 'without provider'} ${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
        }
      }, ctx);
    }
    return failures.length ? { ok: false, diff: failures.join(', ') } : { ok: true };
  },
}];
