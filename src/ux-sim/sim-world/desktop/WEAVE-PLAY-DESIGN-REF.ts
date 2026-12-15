import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesignBoard, DESIGN_DEVICE_SPECS } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { playWeave } from '../../../graph-v2/play/play.js';
import { loadWeavePlayPolicy } from '../../../graph-v2/play/policy.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
interface View {
  props: Record<string, unknown>;
  findAllByType(type: string): View[];
  findAllByProps(props: Record<string, unknown>): View[];
}
interface Renderer { root: View; unmount(): void; }

const cell = 'WEAVE-PLAY-DESIGN-REF';
const yaml = `
graph_id: weave-play-design-output
version: 1
entry_node: gen-job
terminal_nodes: [done, failed]
nodes:
  - { node_id: gen-job, kind: capability, recipe: none, requires: extract.item@1, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
  - { node_id: failed, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: gen-job, on: outcome, map: { ok: done, fail: failed } }
`;

export const simWorldScenarios: readonly SimWorldScenario[] = [true, false].map((withMedia) => ({
  id: withMedia ? cell : `${cell}-MISSING-MEDIA`,
  title: withMedia ? 'A design output shows its thumbnail and opens its frame' : 'A missing media ref shows a reason',
  async run(ctx) {
    const { createElement } = requirePwa('react');
    const { act, create } = requirePwa('react-test-renderer');
    const pwa = '../../../../apps/pwa/src/components/';
    const [{ WeavePlayOutputs }, { DesignCanvasEditor }, { DaemonContext }] = await Promise.all([
      import(new URL(`${pwa}editor/WeavePlayPanel.tsx`, import.meta.url).href),
      import(new URL(`${pwa}design/DesignCanvasEditor.tsx`, import.meta.url).href),
      import(new URL(`${pwa}providers/DaemonProvider.tsx`, import.meta.url).href),
    ]);
    const root = mkdtempSync(join(tmpdir(), 'weave-play-design-'));
    let tree: Renderer | undefined;
    try {
      const policy = loadWeavePlayPolicy();
      const set = policy.sim.defaultSet;
      const boardId = 'board-draft';
      const frameId = 'frame-draft';
      const store = createDesignStore({ projectRoot: root });
      store.saveBoard(createDesignBoard({
        id: boardId, projectId: 'draft', title: 'Draft Designs', activeDevice: 'web', updatedAt: policy.sim.defaultClock,
        frames: ['frame-other', frameId].map((id) => ({
          id, title: id, stepId: null, ...DESIGN_DEVICE_SPECS.web, layers: [],
        })),
      }));
      const ref = store.outputReference(boardId, frameId, withMedia ? 'design/draft-preview.png' : undefined);
      if (!ref) throw new Error('design fixture frame was not saved');
      const play = await playWeave({
        root, yaml, policy,
        stored: {
          apiVersion: 'elanous.dev/simkit-assumptions/v1',
          graph: 'weave-play-design-output',
          default: set,
          sets: [{ name: set, stubs: { 'gen-job': { result: { designRef: ref } } } }],
        },
      });
      if (!play.ok || play.play.status !== 'done') return { ok: false, diff: play.ok ? play.play.status : play.error };
      const outputs = play.play.outputs;
      const client = {
        fetchResponse: async () => Response.json({ ok: true, board: store.loadBoard(boardId) }),
      };
      await act(async () => {
        tree = create(createElement(DaemonContext.Provider, { value: { client } },
          createElement(WeavePlayOutputs, { outputs })));
      });
      const preview = tree!.root.findAllByProps({ 'data-el': 'weave.play.output.design.thumbnail' });
      const links = tree!.root.findAllByType('a');
      const reasons = tree!.root.findAllByProps({ 'data-el': 'weave.play.output.design.reason' });
      const thumbnailFrame = preview[0]?.findAllByProps({ 'data-el': 'design.canvas.frame' })[0]?.props['data-frame-id'];
      const href = links[0]?.props.href;
      let openedFrame: unknown;
      if (typeof href === 'string') {
        const params = new URLSearchParams(href.split('?')[1]);
        const board = store.loadBoard(params.get('board') ?? '');
        if (board) {
          const openFrame = params.get('frame');
          await act(async () => {
            tree!.unmount();
            tree = create(createElement(DesignCanvasEditor, { board, frameId: openFrame, onSave: () => {} }));
          });
          openedFrame = tree!.root.findAllByProps({ 'data-el': 'design.canvas.frame' })[0]?.props['data-frame-id'];
        }
      }
      const observed = { outputs: outputs.map((o) => o.kind), thumbnails: preview.length, links: links.length, reasons: reasons.length, thumbnailFrame, openedFrame };
      ctx.recorder.event('weave.play.design.output', observed);
      const ok = outputs.length === 1 && outputs[0]?.kind === 'design' && (withMedia
        ? preview.length === 1 && links.length === 1 && reasons.length === 0 && thumbnailFrame === frameId && openedFrame === frameId
          && typeof href === 'string' && href.startsWith('/design/canvas?')
        : preview.length === 0 && links.length === 0 && reasons.length === 1);
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(observed) };
    } finally {
      if (tree) await act(async () => tree!.unmount());
      rmSync(root, { recursive: true, force: true });
    }
  },
}));
