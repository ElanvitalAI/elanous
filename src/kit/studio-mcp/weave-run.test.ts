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
import { runStudioWeave } from './weave-run.js';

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
