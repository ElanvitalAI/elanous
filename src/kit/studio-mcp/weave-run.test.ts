import { expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parse, stringify } from 'yaml';
import { emptyGraphCapabilityRegistry, registerGraphCapabilityContract, registerGraphCapabilityProviderDeclaration } from '../../graph-runner/capabilities.js';
import studio from '../../../graphs/policies/studio-mcp.yaml';
import setup from '../../../graphs/policies/booth-studio-strings/setup.yaml';
import { createCanvas, input } from '../../../apps/desktop/src/atelier-canvas/canvas-model.js';
import { canvasRunDocument } from '../../../apps/desktop/src/atelier-canvas/canvas-weave.js';
import { restartStudioWeave, runStudioWeave } from './weave-run.js';
import { isStudioRecord } from './app-bridge.js';

test('real graph lifecycle, refusal and cancellation stay scoped to the run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-test-'));
  const root = join(dir, 'state');
  const model = createCanvas();
  input(model, 'nurion');
  model.selected = 'image';
  const doc = canvasRunDocument(model, { selectedOnly: true });
  try {
    for (const mode of ['done', 'failed', 'stopped']) {
      const events: string[] = [];
      const controller = new AbortController();
      const { cards } = await runStudioWeave({ ...doc, root, signal: controller.signal,
        ctxFor: signal => ({ cwd: root, signal, locale: 'en',
          runner: { async run() { throw Error('unexpected'); } },
          imageRunner: { async run(_, received) {
            if (mode === 'stopped') {
              controller.abort();
              received.throwIfAborted();
            }
            return mode === 'failed' ? { refused: 'no-credit' } : { png_path: 'demo.png', seconds: 0 };
          } },
        }),
        onCard: (id, card) => { events.push(id + '.' + card.state); },
      });
      expect(events).toEqual(['image.running', 'image.' + mode]);
      if (mode === 'done') expect(cards.image).toMatchObject({ result: { png_path: 'demo.png' } });
      if (mode === 'failed') expect(cards.image.reason).toBe(setup.locales.en['setup.imageMissing']);
    }
    expect(readdirSync(dir)).toEqual(['state']);
    expect(readdirSync(join(root, studio.weave.run_folder))).toHaveLength(3);
    expect(readdirSync(join(root, 'graph-runs'))).toContain('canvas');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function imageRun(root: string) {
  const model = createCanvas();
  input(model, 'nurion');
  model.selected = 'image';
  return { ...canvasRunDocument(model, { selectedOnly: true }), root,
    ctxFor: (signal: AbortSignal) => ({ cwd: root, signal,
      runner: { async run() { throw Error('unexpected'); } },
      imageRunner: { async run() { return { png_path: 'demo.png', seconds: 0 }; } },
    }),
  };
}

test('without extraProviders the studio image keeps its lifecycle and output', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-test-'));
  try {
    const events: string[] = [];
    const { cards } = await runStudioWeave({ ...imageRun(root),
      onCard: (id, card) => events.push(id + '.' + card.state),
    });
    expect(events).toEqual(['image.running', 'image.done']);
    expect(cards.image).toMatchObject({ state: 'done', result: { png_path: 'demo.png' } });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('extraProviders completes a foreign node and returns its output only in that run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-test-'));
  try {
    const doc = imageRun(root);
    const graph = parse(doc.yaml);
    const id = 'fixture.render@1';
    graph.nodes[0].requires = id;
    const run = { ...doc, yaml: stringify(graph) };
    const calls: string[] = [];
    const registry = registerGraphCapabilityContract(emptyGraphCapabilityRegistry(), {
      id, input: { type: 'object' }, output: { type: 'object' },
    });
    const extraProviders = registerGraphCapabilityProviderDeclaration(registry, {
      id: 'fixture-render', provides: [id], tier: 'free',
      invoke({ nodeId }) {
        calls.push(nodeId);
        return { ok: true, outcome: 'ok', result: { png_path: 'fixture.png' } };
      },
    });
    const { cards } = await runStudioWeave({ ...run, extraProviders });
    expect(calls).toEqual(['image']);
    expect(cards.image).toEqual({ state: 'done', result: { png_path: 'fixture.png' } });
    expect((await runStudioWeave(run)).cards.image.state).toBe('failed');
    expect(calls).toEqual(['image']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('restart keeps earlier results and runs the changed step and its successors only', async () => {
  const root = mkdtempSync(join(tmpdir(), 'studio-restart-'));
  const graph = stringify({
    apiVersion: 'elanous.dev/graph/v2', graph: { id: 'restart-test', version: '1.0.0', layer: 'flow', purpose: 'Test restart' },
    entry: 'first', nodes: [
      { id: 'first', type: 'extract', requires: 'fixture.first@1', with: {} },
      { id: 'second', type: 'extract', requires: 'fixture.second@1', with: { asset: '$first.result.asset', text: '$input.text' } },
      { id: 'third', type: 'extract', requires: 'fixture.third@1', with: { text: '$second.result.text' } },
    ], edges: [
      { from: 'first', on: 'outcome', map: { ok: 'second', fail: 'failed' } },
      { from: 'second', on: 'outcome', map: { ok: 'third', fail: 'failed' } },
      { from: 'third', on: 'outcome', map: { ok: 'done', fail: 'failed' } },
    ], terminal: ['done', 'failed'],
  });
  const calls: string[] = [];
  let registry = emptyGraphCapabilityRegistry();
  for (const name of ['first', 'second', 'third']) {
    const id = `fixture.${name}@1` as const;
    registry = registerGraphCapabilityContract(registry, { id, input: { type: 'object' }, output: { type: 'object' } });
    registry = registerGraphCapabilityProviderDeclaration(registry, { id: `fixture-${name}`, provides: [id], tier: 'free',
      invoke({ input }) {
        calls.push(name);
        return { ok: true, outcome: 'ok', result: name === 'first' ? { asset: 'shelf:chair' } : { ...(isStudioRecord(input) ? input : {}) } };
      },
    });
  }
  const options = { yaml: graph, root, ctxFor: () => ({ cwd: root, runner: { async run() { throw Error('unexpected'); } } }), extraProviders: registry };
  try {
    const first = await runStudioWeave({ ...options, input: { text: 'before' } });
    expect(first.status).toBe('done');
    expect(calls).toEqual(['first', 'second', 'third']);
    calls.length = 0;
    const next = await runStudioWeave({ ...options, input: { text: 'after' }, from: 'second', previous: first.cards });
    expect(next.status).toBe('done');
    expect(calls).toEqual(['second', 'third']);
    expect(next.cards.third.result).toMatchObject({ text: 'after' });
    expect(next.cards.second.result).toMatchObject({ asset: 'shelf:chair' });
    expect(() => restartStudioWeave(graph, {}, 'second', {})).toThrow('Earlier weave results are missing');
    expect(() => restartStudioWeave(graph, {}, 'unknown', first.cards)).toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Pavilion template uses registered app commands and restarting the panel does not place again', async () => {
  const { readFile, writeFile } = await import('node:fs/promises');
  const { studioResultPath, writeStudioJson } = await import('./app-bridge.js');
  const root = mkdtempSync(join(tmpdir(), 'pavilion-weave-'));
  const executable = join(root, 'app');
  const yaml = await readFile(new URL('../../../graphs/atelier-pavilion/one-run.yaml', import.meta.url), 'utf8');
  await writeFile(executable, '', { mode: 0o700 });
  const calls: Array<{ id: string; args: Record<string, unknown> }> = [];
  const input = { asset: 'shelf:reception-counter', panel_text: 'Spring', panel: 'back',
    promo: { event: 'Spring', dates: 'January', place: 'Hall', booth_no: 'A1', line: 'Visit us' } };
  const ctxFor = (signal: AbortSignal) => ({ cwd: root, signal, runner: { async run(): Promise<never> { throw Error('unexpected'); } },
    appBridge: { home: root, platform: 'linux' as const, ownerExecutable: executable, async launch(_path: string, argv: string[]) {
      const request = JSON.parse(await readFile(argv[1], 'utf8'));
      calls.push({ id: request.id, args: request.args });
      const result = request.id === 'booth.place' ? { id: 'shelf', wall: 'center', size_m: [1, 1, 1], position_m: [0, 0, 0] }
        : request.id === 'panel.generate' ? { panel_id: 'back', png_path: 'panel.png' }
          : request.id === 'booth.render' ? { png_path: `${request.args.view}.png` } : { ready: true };
      await writeStudioJson(studioResultPath(argv[1]), result);
    } } });
  try {
    const first = await runStudioWeave({ yaml, root, input, ctxFor });
    expect(first.status).toBe('done');
    expect(calls.map(c => c.id)).toEqual(['booth.place', 'panel.generate', 'booth.render', 'booth.render', 'booth.render', 'promo.make']);
    expect(calls.filter(c => c.id === 'booth.render').map(c => c.args.view)).toEqual(['corner', 'front', 'top']);
    calls.length = 0;
    const again = await runStudioWeave({ yaml, root, input: { ...input, panel_text: 'Summer' }, ctxFor, from: 'panel', previous: first.cards });
    expect(again.status).toBe('done');
    expect(calls.map(c => c.id)).toEqual(['panel.generate', 'booth.render', 'booth.render', 'booth.render', 'promo.make']);
    expect(calls[0].args.text).toBe('Summer');
    expect(calls[0].args.background).toBe('gradient');
    calls.length = 0;
    const controller = new AbortController();
    const stopped = await runStudioWeave({ yaml, root, input, ctxFor, signal: controller.signal,
      onCard(id, card) { if (id === 'panel' && card.state === 'done') controller.abort(); },
    });
    expect(stopped.cards.panel.state).toBe('done');
    expect(calls.map(c => c.id)).toEqual(['booth.place', 'panel.generate']);
    calls.length = 0;
    const resumed = await runStudioWeave({ yaml, root, input, ctxFor, from: 'corner', previous: stopped.cards });
    expect(resumed.status).toBe('done');
    expect(calls.map(c => c.id)).toEqual(['booth.render', 'booth.render', 'booth.render', 'promo.make']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
