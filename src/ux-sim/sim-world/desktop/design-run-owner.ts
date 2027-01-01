// DESIGN-RUN-OWNER — the Design screen client enters through the real Nexus route.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { designRunCall } from '../../../../apps/pwa/src/lib/design/design-run-client.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { routeRequest, type NexusHttpServerOpts } from '../../../nexus/api/http-server.js';
import type { DesignBoardsRouteDeps } from '../../../nexus/api/design-boards.js';
import { handleGraphRunRoute } from '../../../graph-runner/graph-run-api.js';
import { noteOwner } from '../../../graph-runner/run-owner.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { createOrganUnitHandler } from '../../../graph-runner/runner/organ-unit.js';
import { WEAVE_PATH, syntheticDesignDeps, type Draft } from '../design/design-one-line-to-link.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESIGN-RUN-OWNER',
  title: 'Design runs belong to the signed-in person',
  async run(ctx) {
    const root = ctx.universeRoot;
    let currentRoot = root;
    let expectedPerson = 'person-a';
    let starts = 0, reads = 0, picks = 0, runId = '';
    const pickNode = 'pick';
    const engine = {
      async start(_root: string, id: string, person: string) {
        starts++; runId = id;
        if (person !== expectedPerson) throw new Error('wrong person');
        return { runId: id, status: 'awaiting-approval', pending: { nodeId: pickNode, message: 'Choose a version' } };
      },
      state() { reads++; return { runId, status: 'awaiting-approval' }; },
      async pick(_root: string, id: string, person: string, choice: string) {
        picks++; return { runId: id, person, choice, status: 'done' };
      },
    } as unknown as DesignBoardsRouteDeps['designRun'];
    const deps = { instanceRoot: () => currentRoot, resolveRepository: () => ({ repoRoot: root, repoSource: 'config' }),
      isDirectory: () => true, store: () => ({ loadBoard: () => ({ id: 'board' }) }),
      designRun: engine, now: () => '2026-12-12T00:00:00Z' } as unknown as Partial<DesignBoardsRouteDeps>;
    const opts = { metaApi: { bearerToken: 'fixture-owner', noAuth: false }, designBoardsDeps: deps,
      membersApi: { handle: async () => undefined, sessionBinding: (req: Request) => {
        const cookie = req.headers.get('cookie');
        return cookie === 'session=a' ? { memberId: 'person-a', sessionDigest: 'a'.repeat(64) }
          : cookie === 'session=b' ? { memberId: 'person-b', sessionDigest: 'b'.repeat(64) } : null;
      } } } as unknown as NexusHttpServerOpts;
    const proxy = createDevProxyRuntimeRef();
    const client = (cookie: string | null) => ({
      async fetchResponse(path: string, init?: RequestInit) {
        const headers = new Headers(init?.headers);
        headers.set('authorization', 'Bearer fixture-owner');
        if (cookie) headers.set('cookie', cookie);
        return await routeRequest(new Request(`http://sim${path}`, { ...init, headers }), opts, {} as never, null, proxy)
          ?? new Response(null, { status: 404 });
      },
    });
    const owner = client('session=a'), other = client('session=b'), anonymous = client(null);
    const failures: string[] = [];
    const check = (ok: boolean, message: string) => { if (!ok) failures.push(message); };
    const start = await designRunCall(owner, 'board', { action: 'one-line-start', ask: 'A simple page' });
    check(start.runId === runId && starts === 1 && !!runId, 'owner start failed');
    const read = await designRunCall(owner, 'board', { action: 'one-line-state', runId });
    check(read.runId === runId && reads === 1, 'owner cannot read');
    const raw = (c: typeof owner, action: string) => c.fetchResponse('/v1/design/boards/board', {
      method: 'POST', body: JSON.stringify({ action, runId, choice: 'A', person: 'person-a' }),
    });
    const otherRead = await raw(other, 'one-line-state'), anonRead = await raw(anonymous, 'one-line-state');
    check(otherRead.status === 404 && anonRead.status === 404 && await otherRead.text() === await anonRead.text() && reads === 1,
      'different or absent person was not hidden');
    const otherPick = await raw(other, 'one-line-pick'), anonPick = await raw(anonymous, 'one-line-pick');
    check(otherPick.status === 404 && anonPick.status === 404 && await otherPick.text() === await anonPick.text() && picks === 0,
      'different or absent person could answer');
    const picked = await designRunCall(owner, 'board', { action: 'one-line-pick', runId, choice: 'B' });
    check(picked.status === 'done' && picks === 1, 'owner cannot answer');
    writeFileSync(join(root, 'run-owners', `${runId}.json`), '{broken');
    const corrupt = await raw(owner, 'one-line-state');
    check(corrupt.status === 404 && reads === 1, 'unreadable ownership was not refused');
    const blockedRoot = join(root, 'blocked');
    mkdirSync(blockedRoot, { recursive: true });
    writeFileSync(join(blockedRoot, 'run-owners'), 'not a directory');
    currentRoot = blockedRoot;
    const blocked = await owner.fetchResponse('/v1/design/boards/board', { method: 'POST', body: JSON.stringify({ action: 'one-line-start', ask: 'Page' }) });
    check(blocked.status === 503 && starts === 1, 'unrecorded run started');
    const machineGraph = 'machine';
    const machineDir = join(root, 'graph-runs', machineGraph);
    mkdirSync(machineDir, { recursive: true });
    writeFileSync(join(machineDir, 'ed-a-abcdef.json'), JSON.stringify({ graphId: machineGraph, runId: 'ed-a-abcdef', status: 'done', path: [], nodes: [] }));
    const machine = handleGraphRunRoute('GET', `/v1/graphs/${machineGraph}/runs/ed-a-abcdef`, { root });
    check(machine?.status === 200, 'machine run door changed');
    const general = await routeRequest(new Request(`http://sim/v1/graphs/${machineGraph}/runs/ed-a-abcdef`, {
      headers: { cookie: 'session=a' },
    }), opts, {} as never, null, proxy);
    check(general?.status === 403, 'a person opened the general graph door');
    // One person's own computer: no members at all. The owner's key is the person; a wrong key is nobody.
    currentRoot = join(root, 'own-computer'); expectedPerson = 'owner';
    const alone = { ...opts, membersApi: undefined } as unknown as NexusHttpServerOpts;
    const own = (key: string) => ({ async fetchResponse(path: string, init?: RequestInit) {
      const headers = new Headers(init?.headers); headers.set('authorization', `Bearer ${key}`);
      return await routeRequest(new Request(`http://sim${path}`, { ...init, headers }), alone, {} as never, null, proxy) ?? new Response(null, { status: 404 });
    } });
    const mine = await designRunCall(own('fixture-owner'), 'board', { action: 'one-line-start', ask: 'Page' }).catch(e => ({ runId: '', why: String(e) }));
    check(mine.runId === runId && starts === 2, 'the owner of the computer could not start a run');
    const wrongKey = await raw(own('someone-else') as typeof owner, 'one-line-state');
    check(wrongKey.status === 404, 'a wrong key read the run');
    // Exercise the shipped run engine as well as the route's isolated failure cases above.
    // A real start returns `running`; its state is subsequently read from the graph runner.
    currentRoot = join(root, 'real-engine');
    const { designRun: _fakeEngine, ...realDeps } = deps;
    const realOpts = { ...opts, designBoardsDeps: realDeps } as unknown as NexusHttpServerOpts;
    const realOwner = { async fetchResponse(path: string, init?: RequestInit) {
      const headers = new Headers(init?.headers);
      headers.set('authorization', 'Bearer fixture-owner'); headers.set('cookie', 'session=a');
      return await routeRequest(new Request(`http://sim${path}`, { ...init, headers }), realOpts, {} as never, null, proxy)
        ?? new Response(null, { status: 404 });
    } };
    const realStart = await designRunCall(realOwner, 'board', { action: 'one-line-start', ask: 'A simple page' }).catch((error: unknown) => {
      failures.push(`real engine start failed: ${String(error)}`);
      return null;
    });
    check(realStart?.status === 'running', `real engine start: expected running, observed ${realStart?.status}`);
    const realRead = realStart?.runId ? await designRunCall(realOwner, 'board', { action: 'one-line-state', runId: realStart.runId }).catch((error: unknown) => {
      failures.push(`real engine read failed: ${String(error)}`);
      return null;
    }) : null;
    check(realRead?.runId === realStart?.runId && !!realRead?.runId, `real engine read: expected ${realStart?.runId}, observed ${JSON.stringify(realRead)}`);
    check(realRead?.status === 'running', `real engine state: expected running, observed ${realRead?.status}`);
    const realRequest = (cookie: string | null, action: string) => {
      const headers = new Headers({ authorization: 'Bearer fixture-owner' });
      if (cookie) headers.set('cookie', cookie);
      return routeRequest(new Request('http://sim/v1/design/boards/board', { method: 'POST', headers,
        body: JSON.stringify({ action, runId: realStart?.runId, choice: 'B' }) }), realOpts, {} as never, null, proxy);
    };
    for (const action of ['one-line-state', 'one-line-pick']) {
      const otherResponse = await realRequest('session=b', action);
      const anonymousResponse = await realRequest(null, action);
      const otherBody = await otherResponse?.text();
      const anonymousBody = await anonymousResponse?.text();
      check(otherResponse?.status === 404 && anonymousResponse?.status === 404 && otherBody === '{"ok":false,"reason":"not-found"}' && anonymousBody === otherBody,
        `real engine ${action}: expected identical 404 not-found, observed ${otherResponse?.status} ${otherBody} / ${anonymousResponse?.status} ${anonymousBody}`);
    }
    // A real run cannot be answered while it is still running. Check the owner
    // passes authorization, then that the shipped engine refuses a premature pick.
    const invalidChoice = await realOwner.fetchResponse('/v1/design/boards/board', {
      method: 'POST', body: JSON.stringify({ action: 'one-line-pick', runId: realStart?.runId, choice: 'invalid' }),
    });
    const invalidBody = await invalidChoice.text();
    check(invalidChoice.status === 400 && invalidBody === '{"ok":false,"reason":"invalid-request"}',
      `real engine owner invalid choice: expected 400 invalid-request, observed ${invalidChoice.status} ${invalidBody}`);
    const prematurePick = await realOwner.fetchResponse('/v1/design/boards/board', {
      method: 'POST', body: JSON.stringify({ action: 'one-line-pick', runId: realStart?.runId, choice: 'B' }),
    });
    const prematureBody = await prematurePick.text();
    check(prematurePick.status === 404 && prematureBody === '{"ok":false,"reason":"not-found"}',
      `real engine owner premature pick: expected 404 not-found, observed ${prematurePick.status} ${prematureBody}`);
    // A separate run reaches the real pick node with only external draft and notification
    // providers stood in. Its owner is recorded through the same ownership store.
    const readyId = 'design-ready-pick';
    check(noteOwner(currentRoot, { runId: readyId, graph: 'design-one-line', person: 'person-a', at: '2026-12-12T00:00:00Z' }),
      'real ready run owner: expected recorded, observed refusal');
    let providers = emptyGraphCapabilityRegistry();
    for (const id of ['design.compare-cards@1', 'notify.channel@1'] as const) {
      providers = registerGraphCapabilityContract(providers, { id, input: { type: 'object' }, output: { type: 'object' } });
      providers = registerGraphCapabilityProviderDeclaration(providers, { id: `scene-${id.split('@')[0].replace('.', '-')}`, provides: [id], tier: 'free',
        invoke: () => ({ ok: true, outcome: 'done', result: { text: 'Two drafts' } }) });
    }
    const seen = { starts: 0, brains: [] as string[], costRows: [] as Array<{ unit: string; credits: number }> };
    const generated = new Map<string, Draft>();
    const organ = createOrganUnitHandler({ tickEveryMs: 60_000, deps: spec => syntheticDesignDeps(spec,
      { seed: ctx.seed, providerFails: false, emptyPackage: false }, seen, generated, join(currentRoot, 'organ-state')) });
    const ready = await runGraph(WEAVE_PATH, { runId: readyId, verifiedOwnerId: 'person-a', quiet: true,
      input: { ask: 'A simple page', project: root, context: { memberId: 'person-a', drafts: [
        { id: 'draft-a', goal: 'A simple page — A', role: 'canvas' }, { id: 'draft-b', goal: 'A simple page — B', role: 'canvas' },
      ] } },
      deps: { root: currentRoot, capabilityProviders: providers, inProcessHandlers: { 'organ-unit': organ } } });
    check(ready.status === 'awaiting-approval' && ready.path.at(-1) === 'pick',
      `real ready run: expected awaiting-approval at pick, observed ${ready.status} ${ready.path.join('>')} ${JSON.stringify(ready.nodes)}`);
    const realPicked = await designRunCall(realOwner, 'board', { action: 'one-line-pick', runId: readyId, choice: 'B' }).catch((error: unknown) => {
      failures.push(`real owner pick: expected success, observed ${String(error)}`);
      return null;
    });
    check(realPicked?.runId === readyId, `real owner pick: expected run ${readyId}, observed ${JSON.stringify(realPicked)}`);
    // The graph is the source of truth for the default (B) choice and its destination.
    const graph = Bun.YAML.parse(readFileSync(WEAVE_PATH, 'utf8')) as {
      nodes: Array<{ id: string; hitl?: { options: Array<{ default?: boolean; exit: string }> } }>;
      edges: Array<{ from: string; map?: Record<string, string> }>;
    };
    const pickId = ready.path.at(-1);
    const defaultExit = graph.nodes.find(node => node.id === pickId)?.hitl?.options.find(option => option.default)?.exit;
    const destination = graph.edges.find(edge => edge.from === pickId)?.map?.[defaultExit ?? ''];
    check(!!destination && realPicked?.nodes?.some(node => node.nodeId === destination) === true,
      `real owner pick B: expected graph destination ${destination}, observed ${JSON.stringify(realPicked?.nodes?.map(node => node.nodeId))}`);
    ctx.recorder.event('design-run-owner', { starts, reads, picks, failures });
    return failures.length ? simWorldFailure(failures.join('; '), 'ownership') : { ok: true };
  },
}];