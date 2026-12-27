// Partial cell evidence: keep the original generation checks and expose the missing video palette path.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { parse, stringify } from 'yaml';
import { runGenJob, type GenPhase, type GenPorts, type GenProvider } from '../../../graph-runner/gen-job.js';
import { decideGraphApproval, runGraph } from '../../../graph-runner/runner.js';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../../graph-runner/capabilities.js';
import { registerDesignGenJob } from '../../../graph-runner/capability-providers/genjob-design.js';
import { createDesignGenRegistry } from '../../../graph-runner/capability-providers/design-gen-registry.js';
import { addDesignGenNode, designGenCard, emptyGraph, toYaml } from '../../../../apps/pwa/src/components/editor/graph-canvas-model.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));

/** Inspect the actual editor palette, not a synthetic provider or graph node. */
async function videoPaletteEvidence(workDir: string): Promise<{ ok: true } | ReturnType<typeof simWorldFailure>> {
  const { createElement } = pwa('react');
  const { act, create } = pwa('react-test-renderer');
  const { GraphCanvasEditor } = pwa('./src/components/editor/GraphCanvasEditor.tsx');
  const globals = globalThis as Record<string, any>;
  const keys = ['IS_REACT_ACT_ENVIRONMENT', 'window', 'ResizeObserver', 'requestAnimationFrame'];
  const previous = Object.fromEntries(keys.map(key => [key, globals[key]]));
  const noop = () => {};
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  globals.requestAnimationFrame ??= (fn: () => void) => setTimeout(fn, 0);
  globals.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  globals.window ??= { requestAnimationFrame: globals.requestAnimationFrame, cancelAnimationFrame: clearTimeout, addEventListener: noop, removeEventListener: noop, devicePixelRatio: 1, matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }) };
  let root: any;
  let canvas: { yaml: string } | undefined;
  try {
    await act(async () => { root = create(createElement(GraphCanvasEditor, { palette: [], client: null, initialGraph: emptyGraph('video-palette'), onChange: (value: { yaml: string }) => { canvas = value; } })); });
    const palette = root.root.findByProps({ 'aria-label': '노드 팔레트' });
    const buttons = palette.findAllByType('button');
    const labels = buttons.map((button: any) => button.props['aria-label']).filter(Boolean);
    const video = buttons.find((button: any) => /video|영상/i.test(String(button.props['aria-label'] ?? '')));
    if (!video) return simWorldFailure(JSON.stringify({ expected: 'shipped video generation palette entry', observed: labels }), 'video generation palette entry is missing');
    const words = video.findAllByType('small').map((item: any) => item.children.join('')).join(' ');
    if (!words.includes('cost not told')) return simWorldFailure(JSON.stringify({ expected: 'cost not told before video execution', observed: words }), 'video cost is not shown before execution');
    await act(async () => { video.props.onClick(); });
    const doc = parse(canvas?.yaml ?? '') as { nodes: Array<Record<string, unknown>>; edges: Array<unknown> };
    const source = doc?.nodes?.[0];
    if (source?.requires !== 'generation.video@1') return simWorldFailure(JSON.stringify({ expected: 'generation.video@1', observed: source }), 'video palette did not add the video node');
    const sourceId = String(source.id);
    doc.edges = [
      { from: sourceId, on: 'outcome', map: { ok: 'downstream', fail: 'failed' } },
      { from: 'downstream', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
    ];
    doc.nodes.push({ id: 'downstream', type: 'extract', requires: 'downstream.video@1', with: { mediaRef: `$${sourceId}.result.mediaRef` } });
    const file = join(workDir, 'video-palette.yaml');
    const media = join(workDir, 'video-palette.mp4');
    writeFileSync(file, stringify(doc));
    writeFileSync(join(workDir, 'recipes.yaml'), '{}\n');
    let saved: { provider: string; jobId: string } | null = null;
    let submitted = 0; let received: unknown; let receivedBytes: number[] = [];
    const ports: GenPorts = { now: Date.now, sleep: async () => {}, log: () => {},
      store: async bytes => { writeFileSync(media, bytes); return { mediaRef: 'media:video-palette' }; },
      ledger: { load: () => saved, save: (_key, value) => { saved = value; }, clear: () => { saved = null; } } };
    const provider: GenProvider = { name: 'fixture-video', submit: async () => { submitted++; return { jobId: 'video-job' }; },
      poll: async () => ({ state: 'done', resultId: 'video-result' }), fetch: async () => ({ bytes: new Uint8Array([21, 22]), mime: 'video/mp4' }),
      cost: async () => ({ usd: null, credits: null, payer: 'seat' }) };
    let registry = createDesignGenRegistry({ root: workDir, ports, videoProvider: provider });
    registry = registerGraphCapabilityContract(registry, { id: 'downstream.video@1', input: { type: 'object', required: ['mediaRef'], properties: { mediaRef: { type: 'string' } } }, output: { type: 'object' } });
    registry = registerGraphCapabilityProviderDeclaration(registry, { id: 'video-consumer', provides: ['downstream.video@1'], tier: 'free', invoke: async context => {
      received = (context.nodeInput as { mediaRef?: unknown })?.mediaRef;
      receivedBytes = [...readFileSync(media)];
      return { ok: true, outcome: 'ok', result: {} };
    } });
    const videoRun = { quiet: true, deps: { root: join(workDir, 'video-state'), capabilityProviders: registry } };
    const asked = await runGraph(file, { ...videoRun, runId: 'video-palette-run', input: { ask: 'A moving shop', imagePath: 'fixture.png' } });
    if (asked.status !== 'awaiting-approval' || Number(submitted) !== 0) return simWorldFailure(JSON.stringify({ expected: { status: 'awaiting-approval', submitted: 0 }, observed: { status: asked.status, submitted } }), 'the video was ordered before a person was asked');
    decideGraphApproval(asked.graphId, asked.runId, 'approved', 'person', videoRun.deps.root);
    const run = await runGraph(file, { ...videoRun, resumeRunId: asked.runId });
    if (run.status !== 'done' || submitted !== 1 || received !== 'media:video-palette' || JSON.stringify(receivedBytes) !== '[21,22]') return simWorldFailure(JSON.stringify({ expected: { status: 'done', submitted: 1, received: 'media:video-palette', bytes: [21, 22] }, observed: { status: run.status, submitted, received, bytes: receivedBytes } }), 'video provider file did not reach downstream');
    return { ok: true };
  } finally {
    if (root) await act(async () => root.unmount());
    for (const key of keys) { if (previous[key] === undefined) delete globals[key]; else globals[key] = previous[key]; }
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-VIDEO-NODE-IN-THE-CANVAS', title: 'Generation refuses empty provider files',
  async run(ctx) {
    let row: { provider: string; jobId: string } | null = null;
    let submissions = 0, empty = true;
    const path = join(ctx.universeRoot, 'generated-video');
    const ports: GenPorts = {
      now: Date.now, sleep: async () => {},
      store: async bytes => { writeFileSync(path, bytes); return { mediaRef: path }; },
      ledger: { load: () => row, save: (_key, value) => { row = value; }, clear: () => { row = null; } },
      log: () => {},
    };
    const provider: GenProvider = {
      name: 'video', submit: async () => { submissions++; return { jobId: 'job-1' }; },
      poll: async () => ({ state: 'done', resultId: 'result-1' }),
      fetch: async () => ({ bytes: new Uint8Array(empty ? [] : [7, 8]), mime: 'video/mp4' }),
      cost: async () => ({ usd: 1, credits: null, payer: 'owner' }),
    };
    const request = { key: 'run-node', input: {}, options: {}, providers: [provider], pollMs: 1, timeoutMs: 10 };
    const first = await runGenJob(request, ports);
    if (first.exit !== 'needs-human' || first.why !== 'The result is ready but could not be kept: Provider returned an empty file') return simWorldFailure(JSON.stringify(first), 'empty file accepted');
    empty = false;
    const second = await runGenJob(request, ports);
    if (second.exit !== 'done' || submissions !== 1 || JSON.stringify([...readFileSync(path)]) !== '[7,8]') return simWorldFailure(JSON.stringify(second), 'retry did not reuse provider job and store its file');
    const graphFile = join(ctx.universeRoot, 'graph.yaml');
    const designFile = join(ctx.universeRoot, 'design.txt');
    writeFileSync(graphFile, toYaml(addDesignGenNode(emptyGraph('design-canvas')).graph));
    writeFileSync(join(ctx.universeRoot, 'recipes.yaml'), '{}\n');
    let ask: unknown;
    const designPorts: GenPorts = { ...ports, store: async bytes => { writeFileSync(designFile, bytes); return { mediaRef: 'media:design' }; } };
    const registry = registerDesignGenJob(emptyGraphCapabilityRegistry(), {
      findSystem: async () => null,
      submit: async value => { ask = value.ask; return { jobId: 'design-job' }; },
      poll: async () => ({ state: 'done', resultId: 'design-result' }),
      fetch: async () => ({ bytes: new TextEncoder().encode('design file'), mime: 'text/plain' }),
      cost: async () => ({ usd: null, credits: null, payer: 'owner' }),
    }, designPorts, { pollMs: 1, timeoutMs: 100 });
    const graph = await runGraph(graphFile, { runId: 'design-run', input: { ask: 'A shop' }, quiet: true,
      deps: { root: join(ctx.universeRoot, 'state'), capabilityProviders: registry } });
    if (graph.status !== 'done' || ask !== 'A shop' || readFileSync(designFile, 'utf8') !== 'design file') return simWorldFailure(JSON.stringify({ status: graph.status, ask }), 'design palette did not run its provider');

    const workDir = mkdtempSync(join(ctx.universeRoot, 'media-work-'));
    try {
      const mediaKinds = [
        { kind: 'video', mime: 'video/mp4', bytes: [21, 22] },
        { kind: 'image', mime: 'image/png', bytes: [31, 32] },
        { kind: 'voice', mime: 'audio/mpeg', bytes: [41, 42] },
        { kind: '3d', mime: 'model/gltf-binary', bytes: [51, 52] },
      ] as const;
      for (const spec of mediaKinds) {
        let kindRow: { provider: string; jobId: string } | null = null;
        let kindSubmits = 0;
        let mode: 'empty' | 'stopped' | 'done' = 'empty';
        const outPath = join(workDir, `generated-${spec.kind}`);
        const kindPorts: GenPorts = {
          now: Date.now,
          sleep: async () => {},
          store: async bytes => { writeFileSync(outPath, bytes); return { mediaRef: `media:${spec.kind}` }; },
          ledger: { load: () => kindRow, save: (_key, value) => { kindRow = value; }, clear: () => { kindRow = null; } },
          log: () => {},
        };
        const kindProvider: GenProvider = {
          name: spec.kind,
          submit: async () => { kindSubmits++; return { jobId: `${spec.kind}-job-1` }; },
          poll: async (): Promise<GenPhase> => mode === 'stopped' ? { state: 'stopped' } : { state: 'done', resultId: `${spec.kind}-res-1` },
          fetch: async () => ({ bytes: new Uint8Array(mode === 'empty' ? [] : spec.bytes), mime: spec.mime }),
          cost: async () => ({ usd: 1, credits: null, payer: 'owner' }),
        };
        const req = { key: `run-${spec.kind}`, input: {}, options: {}, providers: [kindProvider], pollMs: 1, timeoutMs: 10 };
        const emptyRes = await runGenJob(req, kindPorts);
        if (emptyRes.exit !== 'needs-human' || emptyRes.why !== 'The result is ready but could not be kept: Provider returned an empty file') {
          return simWorldFailure(JSON.stringify({ kind: spec.kind, emptyRes }), `${spec.kind} accepted empty file`);
        }
        mode = 'stopped';
        const stoppedRes = await runGenJob(req, kindPorts);
        if (stoppedRes.exit !== 'needs-human' || kindSubmits !== 1 || !kindRow) {
          return simWorldFailure(JSON.stringify({ kind: spec.kind, stoppedRes, kindSubmits, kindRow }), `${spec.kind} did not preserve job on stopped`);
        }
        mode = 'done';
        const resumedRes = await runGenJob(req, kindPorts);
        if (resumedRes.exit !== 'done' || kindSubmits !== 1 || JSON.stringify([...readFileSync(outPath)]) !== JSON.stringify(spec.bytes)) {
          return simWorldFailure(JSON.stringify({ kind: spec.kind, resumedRes, kindSubmits }), `${spec.kind} did not resume same job without double payment`);
        }
      }

      const card = designGenCard({ installed: true, costWords: '$1.00' });
      const baseYaml = toYaml(addDesignGenNode(emptyGraph('handoff-canvas')).graph);
      const doc = parse(baseYaml) as {
        nodes: Array<Record<string, unknown>>;
        edges: Array<{ from: string; on: string; map: Record<string, string> }>;
      };
      const extractNode = doc.nodes[0]!;
      const extractId = String(extractNode.id);
      doc.edges = [
        { from: extractId, on: 'outcome', map: { ok: 'downstream', fail: 'failed' } },
        { from: 'downstream', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
      ];
      doc.nodes.push({
        id: 'downstream',
        type: 'extract',
        requires: 'downstream.consume@1',
        with: { mediaRef: `$${extractId}.result.mediaRef` },
      });
      const handoffGraphFile = join(workDir, 'handoff-graph.yaml');
      const handoffMediaFile = join(workDir, 'handoff-media.bin');
      const sourceMediaRef = 'media:handoff-1';
      writeFileSync(handoffGraphFile, stringify(doc));
      writeFileSync(join(workDir, 'recipes.yaml'), '{}\n');

      let handoffRow: { provider: string; jobId: string } | null = null;
      const handoffPorts: GenPorts = {
        now: Date.now,
        sleep: async () => {},
        store: async bytes => { writeFileSync(handoffMediaFile, bytes); return { mediaRef: sourceMediaRef }; },
        ledger: { load: () => handoffRow, save: (_key, value) => { handoffRow = value; }, clear: () => { handoffRow = null; } },
        log: () => {},
      };
      let handoffRegistry = registerDesignGenJob(emptyGraphCapabilityRegistry(), {
        findSystem: async () => null,
        submit: async () => ({ jobId: 'handoff-job-1' }),
        poll: async () => ({ state: 'done', resultId: 'handoff-res-1' }),
        fetch: async () => ({ bytes: new Uint8Array([11, 12]), mime: 'application/octet-stream' }),
        cost: async () => ({ usd: 1, credits: null, payer: 'owner' }),
      }, handoffPorts, { pollMs: 1, timeoutMs: 100 });
      handoffRegistry = registerGraphCapabilityContract(handoffRegistry, {
        id: 'downstream.consume@1',
        input: { type: 'object', required: ['mediaRef'], properties: { mediaRef: { type: 'string' } } },
        output: { type: 'object' },
      });
      const handoffRequests: Array<{ mediaRef?: unknown }> = [];
      let downstreamVisited = false;
      let handoffConsumed = false;
      handoffRegistry = registerGraphCapabilityProviderDeclaration(handoffRegistry, {
        id: 'downstream-consumer',
        provides: ['downstream.consume@1'],
        tier: 'free',
        invoke: async context => {
          downstreamVisited = true;
          const payload = (context.nodeInput ?? context.input ?? {}) as { mediaRef?: unknown };
          handoffRequests.push({ mediaRef: payload.mediaRef });
          const bytes = [...readFileSync(handoffMediaFile)];
          handoffConsumed = payload.mediaRef === sourceMediaRef && JSON.stringify(bytes) === '[11,12]';
          return { ok: handoffConsumed, outcome: handoffConsumed ? 'ok' : 'fail', result: { handoffConsumed } };
        },
      });
      const handoffRun = await runGraph(handoffGraphFile, {
        runId: 'handoff-run',
        input: { ask: 'A shop' },
        quiet: true,
        deps: { root: join(workDir, 'state'), capabilityProviders: handoffRegistry },
      });
      const handoffObserved = {
        status: handoffRun.status,
        downstreamVisited,
        requests: handoffRequests,
        sourceMediaRef,
        handoffConsumed,
        cardCost: card.cost,
      };
      if (card.cost !== '$1.00' || handoffRun.status !== 'done' || !downstreamVisited || !handoffConsumed || handoffRequests.length !== 1 || handoffRequests[0]?.mediaRef !== sourceMediaRef) {
        return simWorldFailure(JSON.stringify({
          expected: { status: 'done', costShownBeforeExecution: '$1.00', downstreamVisited: true, deliveredMediaRef: sourceMediaRef, consumedBytes: '[11,12]' },
          observed: handoffObserved,
        }), 'cost was not shown before execution or the finished file was not delivered to the downstream node');
      }

      ctx.recorder.event('gen-job.empty-file', { rejected: true, submissions, designGraph: graph.status, mediaKinds: mediaKinds.map(k => k.kind), handoff: handoffRun.status });
      return await videoPaletteEvidence(workDir);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  },
}];
