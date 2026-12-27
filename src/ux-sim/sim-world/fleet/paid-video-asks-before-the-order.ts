// PAID-VIDEO-ASKS-BEFORE-THE-ORDER — a video step spends a person's money and its price is not known before the order. A weave with that step is
// started the way the app starts it; the shipped seat provider talks to a counted relay, so a request that leaves before the yes is seen.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { videoJob } from '../../../kit/compute-grant/client.js';
import { createDesignGenRegistry } from '../../../graph-runner/capability-providers/design-gen-registry.js';
import { seatVideoProvider } from '../../../graph-runner/capability-providers/genjob-video.js';
import { graphTick } from '../../../graph-runner/graph-tick.js';
import { decideGraphApproval, readGraphRun, runGraph } from '../../../graph-runner/runner.js';
import { addVideoGenNode, emptyGraph, toYaml } from '../../../../apps/pwa/src/components/editor/graph-canvas-model.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const video = (id: string) => `  - { id: ${id}, type: extract, requires: generation.video@1, max_visits: 2, with: { ask: $input.ask, imagePath: $input.imagePath } }`;
const v2 = (id: string, nodes: string[], edges: string[], entry: string): string => [`apiVersion: elanous.dev/graph/v2`, `graph: { id: ${id}, version: 1.0.0, layer: flow, purpose: Make videos }`,
  `entry: ${entry}`, 'nodes:', ...nodes, 'edges:', ...edges.map(edge => `  - ${edge}`), 'terminal: [done, failed]', ''].join('\n');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAID-VIDEO-ASKS-BEFORE-THE-ORDER',
  title: 'A video step says that it costs money and waits; a no orders nothing, and each order has its own yes',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'state'), files = join(ctx.universeRoot, 'weaves');
    mkdirSync(join(root, 'compute-grant'), { recursive: true }); mkdirSync(files, { recursive: true });
    writeFileSync(join(root, 'compute-grant', 'seats.json'), JSON.stringify({ seats: [{ grant: 'g', jobs: [videoJob], until: '2099-01-01', relay: 'https://relay.test', token: 'synthetic' }] }));
    writeFileSync(join(root, 'image.png'), 'image'); writeFileSync(join(files, 'recipes.yaml'), '{}\n');
    let orders = 0, requests = 0, copyTo = '';
    const relay = async (url: string): Promise<Response> => {
      requests++;
      if (url.endsWith('/run')) { orders++; if (copyTo) { cpSync(root, copyTo, { recursive: true }); copyTo = ''; } return Response.json({ ok: true, output: { videoUrl: 'https://relay.test/v1/grant/files/video' } }); }
      return new Response('video');
    };
    const ordered = (): number => orders, asked = (): number => requests;
    const deps = { root, capabilityProviders: createDesignGenRegistry({ root, videoProvider: seatVideoProvider(root, relay) }) };
    const input = { ask: 'A moving shop', imagePath: 'image.png' };
    const weave = (name: string, text: string): string => { const file = join(files, `${name}.yaml`); writeFileSync(file, text); return file; };
    const tick = (file: string, name: string, resumeRunId?: string) => graphTick(file, { deps, input, registryRoot: root, triggerId: `person:${name}`, dedupeKey: name,
      ...(resumeRunId ? { resumeRunId } : { startIfIdle: true }) });
    const asks = (id: string, runId: string): string => { const pending = readGraphRun(id, runId, root).pending; return pending && !pending.decision ? pending.message : ''; };
    const says = (text: string): boolean => /costs money/u.test(text) && /price is not known/u.test(text);

    // 1. The weave that the palette makes: started, it asks first; asked again, it still waits.
    const made = weave('palette', toYaml(addVideoGenNode(emptyGraph('paid-video-palette')).graph));
    const no = await tick(made, 'no');
    if (no.status !== 'awaiting-approval' || asked() !== 0) return simWorldFailure(`started: ${no.status}, ordered before a person was asked: ${ordered()}`);
    if (!says(asks('paid-video-palette', no.runId!))) return simWorldFailure(`the question does not tell the cost: ${asks('paid-video-palette', no.runId!)}`);
    if ((await tick(made, 'no')).status !== 'awaiting-approval' || asked() !== 0) return simWorldFailure(`a second look ordered ${ordered()}`);
    // 2. A no: nothing is ordered, and the run says why it ended.
    decideGraphApproval('paid-video-palette', no.runId!, 'rejected', 'person', root);
    const refused = await tick(made, 'no', no.runId);
    const why = readGraphRun('paid-video-palette', no.runId!, root).nodes.at(-1) ?? readGraphRun('paid-video-palette', no.runId!, root).nodes[0];
    if (refused.status === 'awaiting-approval' || refused.status === 'running' || asked() !== 0) return simWorldFailure(`after the no: ${refused.status}, requests ${asked()}`);
    if (!readGraphRun('paid-video-palette', no.runId!, root).nodes.some(node => /a person said no \(person\)/u.test(node.reason ?? ''))) return simWorldFailure(`the no is not told: ${JSON.stringify(why)}`);
    // 3. A yes: one order.
    const yes = await tick(made, 'yes');
    if (yes.status !== 'awaiting-approval' || ordered() !== 0) return simWorldFailure(`a new run: ${yes.status}, orders ${ordered()}`);
    decideGraphApproval('paid-video-palette', yes.runId!, 'approved', 'person', root);
    const done = await tick(made, 'yes', yes.runId);
    if (done.status !== 'done' || ordered() !== 1) return simWorldFailure(`after the yes: ${done.status}, orders ${ordered()}, ${JSON.stringify(readGraphRun('paid-video-palette', yes.runId!, root).nodes.map(node => node.reason ?? node.output))}`);

    // 4. A yes given earlier in the weave is not a yes for the order, and two orders need two.
    const two = weave('two', v2('paid-video-two', ['  - { id: look, type: hitl, with: { approval: Is the text good }, hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] } }', video('first'), video('second')],
      ['{ from: look, on: outcome, map: { approved: first, rejected: failed } }', '{ from: first, on: outcome, map: { ok: second, fail: failed } }', '{ from: second, on: outcome, map: { ok: done, fail: failed } }'], 'look'));
    const seen: string[] = [];
    let state = await runGraph(two, { runId: 'two', input, quiet: true, deps });
    for (let n = 0; n < 5 && state.status === 'awaiting-approval'; n++) {
      seen.push(`${state.pending!.nodeId}:${says(state.pending!.message)}:${ordered() - 1}`);
      decideGraphApproval('paid-video-two', 'two', 'approved', 'person', root);
      state = await runGraph(two, { resumeRunId: 'two', quiet: true, deps });
    }
    if (state.status !== 'done' || seen.join(' ') !== 'look:false:0 first:true:0 second:true:1' || ordered() !== 3) return simWorldFailure(`two orders: ${state.status}, asked ${seen.join(' ')}, orders ${ordered() - 1}`);

    // 5. The computer stops during the order: the run goes on from what was on disk then, and does not order a second time.
    const stopped = join(ctx.universeRoot, 'stopped'); copyTo = stopped;
    const cut = await runGraph(made, { runId: 'cut', input, quiet: true, deps });
    decideGraphApproval(cut.graphId, 'cut', 'approved', 'person', root);
    if ((await runGraph(made, { resumeRunId: 'cut', quiet: true, deps })).status !== 'done') return simWorldFailure('the run to stop did not order');
    const saved = join(stopped, 'graph-runs', cut.graphId, 'cut.json'), was = JSON.parse(readFileSync(saved, 'utf8')) as Record<string, unknown>;
    if (was.status !== 'running') return simWorldFailure(`during the order the run was ${String(was.status)}`);
    writeFileSync(saved, JSON.stringify({ ...was, pid: 2 ** 22 + 1 }));
    rmSync(`${saved}.resume.lock`, { recursive: true, force: true });   // the lock of the stopped process
    const after = { root: stopped, capabilityProviders: createDesignGenRegistry({ root: stopped, videoProvider: seatVideoProvider(stopped, relay) }) }, had = ordered();
    let again = await runGraph(made, { resumeRunId: 'cut', quiet: true, deps: after });
    if (again.status === 'awaiting-approval') again = await runGraph(made, { resumeRunId: 'cut', quiet: true, deps: after });
    if (ordered() !== had || again.status === 'awaiting-approval' || again.status === 'running') return simWorldFailure(`after the stop: ${again.status}, ordered again ${ordered() - had}`);

    // 6. The older graph text has no other way in.
    const old = weave('old', ['graph_id: paid-video-old', 'version: 1', 'entry_node: v', 'terminal_nodes: [done, failed]', 'nodes:',
      '  - { node_id: v, kind: capability, recipe: none, max_visits: 1, requires: generation.video@1, input: { ask: $input.ask, imagePath: $input.imagePath } }',
      '  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }', '  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }',
      'edges:', '  - { from: v, on: outcome, map: { ok: done, fail: failed } }', ''].join('\n'));
    const before = asked(), held = await runGraph(old, { runId: 'old', input, quiet: true, deps });
    if (held.status !== 'awaiting-approval' || !says(held.pending?.message ?? '') || asked() !== before) return simWorldFailure(`the older graph text: ${held.status}, requests ${asked() - before}`);
    ctx.recorder.event('paid.video', { orders, requests, old: held.status, asked: seen, stopped: again.status, why: again.nodes.at(-1)?.reason ?? '' });
    return { ok: true };
  },
}];
