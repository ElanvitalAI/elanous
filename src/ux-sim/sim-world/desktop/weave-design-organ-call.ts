// WEAVE-DESIGN-ORGAN-CALL — Weave calls elanous-design organ for a validated Design link and preserves needs-human without applying
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { createDesignBoard, type DesignBoard } from '../../../design/design-model.js';
import { createDesignStore } from '../../../design/design-store.js';
import { runGraph } from '../../../graph-runner/runner.js';
import { createOrganUnitHandler } from '../../../graph-runner/runner/organ-unit.js';
import { runAggregate } from '../../../kit/elan-organ/aggregate-package.js';
import type { ArtifactEnvelope } from '../../../kit/elan-organ/artifact.js';
import type { LiveElanEnd, LiveOrganDeps } from '../../../kit/elan-organ/live.js';
import type { OrganSpec } from '../../../kit/elan-organ/spec.js';
import { emptyBoard, organTick, type OrganState } from '../../../kit/elan-organ/tick.js';
import { handleDesignBoards } from '../../../nexus/api/design-boards.js';
import type { SimWorldScenario } from '../types.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const ORGAN_YAML_PATH = resolve(import.meta.dir, '../../../../graphs/loop-agents/_organs/elanous-design/organ.yaml');

const WEAVE_YAML = `apiVersion: elanous.dev/graph/v2
graph: { id: weave-design-organ-call, version: 1.0.0, layer: flow, purpose: Call elanous-design organ and open its Design link }
policy: { hitl: [ask] }
entry: draw
nodes:
  - id: draw
    type: subgraph
    call: organ:elanous-design@^1
    budget: { inner_steps: 4 }
  - id: ask
    type: hitl
    with: { approval: "Designer input needed before applying." }
    hitl:
      options:
        - { key: y, exit: apply }
        - { key: N, exit: stop, default: true }
  - id: apply
    type: gate
edges:
  - { from: draw, on: outcome, map: { done: done, needs-human: ask, failed: failed } }
  - { from: ask, on: outcome, map: { apply: apply, stop: failed } }
  - { from: apply, on: outcome, map: { ok: done, failed: failed } }
terminal: [done, failed]
`;

function fakeOrganDeps(
  spec: OrganSpec,
  stateRoot: string,
  mode: 'valid' | 'needs-human' | 'missing-ref',
  boardId: string,
  frameId: string,
  seen: { applyCalls: number },
): LiveOrganDeps {
  let state: OrganState | null = null;
  let board = emptyBoard();
  let minutes = 0;
  const t0 = Date.parse('2026-12-23T00:00:00.000Z');
  return {
    door: {
      async open(_need, _brain, start) {
        const handle = await start();
        return 'refused' in handle ? handle : { body: `body:${handle.elan}`, handle };
      },
      release() {},
    },
    async start(req) {
      if (mode === 'needs-human') {
        const end: LiveElanEnd = { verdict: 'failed', reason: 'designer input needed', artifacts: [] };
        return { elan: `elan-${req.lease}`, done: Promise.resolve(end) };
      }
      const facts: Record<string, string | number | boolean> =
        mode === 'valid'
          ? { drafts: 2, boardId, frameId, projectId: 'shop' }
          : { drafts: 2 };
      const artifact: ArtifactEnvelope = {
        apiVersion: 'elanous/elan-artifact@1',
        id: 'canvas.drafts',
        kind: 'package',
        title: 'Design drafts',
        path: `.elanous/design/boards/${boardId}.json`,
        producedBy: { elan: req.lease, template: req.template, role: req.role },
        version: 1,
        facts,
      };
      const end: LiveElanEnd = { verdict: 'done', reason: 'ok', artifacts: [artifact] };
      return { elan: `elan-${req.lease}`, done: Promise.resolve(end) };
    },
    brainOf: () => ({ declared: null, grade: null, route: 'fake-route', family: 'fake', channel: 'native', model: 'fake:brain', skipped: [] }),
    async tick(facts, now, deps) {
      const next = await organTick(spec, state, facts, board, now, deps);
      state = next.state;
      board = next.board;
      return next;
    },
    emit() {},
    human: {
      ask: (q) => ({ id: `card:${q.node}`, options: q.choices.map((c) => ({ key: c.key, label: c.label })) }),
      answer: () => null,
    },
    aggregate: (input) => runAggregate({ ...input, root: stateRoot }),
    markBlockedNotified(_gen, unit, decision) {
      const u = state?.units[unit];
      if (u?.retry) u.retry.notification = decision;
    },
    now: () => new Date(t0 + minutes * 60_000),
    async sleep(ms) {
      minutes += Math.max(1, Math.round(ms / 60_000));
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WEAVE-DESIGN-ORGAN-CALL',
    title: 'Weave calls elanous-design organ for a validated Design link and preserves needs-human without applying',
    async run(ctx) {
      const root = join(ctx.universeRoot, 'workspace');
      const projectRoot = join(ctx.universeRoot, 'project');
      const stateRoot = join(ctx.universeRoot, 'state');
      mkdirSync(join(root, 'organs', 'elanous-design'), { recursive: true });
      writeFileSync(join(root, 'organs', 'elanous-design', 'organ.yaml'), readFileSync(ORGAN_YAML_PATH, 'utf8'));
      writeFileSync(join(root, 'recipes.yaml'), '{}\n');
      const graphPath = join(root, 'weave.yaml');
      writeFileSync(graphPath, WEAVE_YAML);

      const boardId = `design-${ctx.seed}`;
      const frameId = 'draft-frame';
      const store = createDesignStore({ projectRoot });
      store.saveBoard(createDesignBoard({
        id: boardId,
        projectId: 'shop',
        title: 'Landing Draft',
        updatedAt: '2026-12-23T00:00:00Z',
        frames: [
          {
            id: frameId,
            title: 'Draft A',
            stepId: null,
            device: 'web',
            width: 800,
            height: 600,
            layers: [{ id: 'hero-title', kind: 'text', name: 'Hero Title', tokenRefs: {} }],
          },
        ],
      }));

      const runCase = async (mode: 'valid' | 'needs-human' | 'missing-ref') => {
        const seen = { applyCalls: 0 };
        const handler = createOrganUnitHandler({
          deps: (spec) => fakeOrganDeps(spec, stateRoot, mode, boardId, frameId, seen),
          tickEveryMs: 60_000,
        });
        const state = await runGraph(graphPath, {
          runId: `w-${ctx.seed}-${mode}`,
          quiet: true,
          input: {
            ask: 'Design a landing page',
            context: { design_link: true, drafts: [{ id: 'u1', role: 'canvas', title: 'Landing draft' }] },
          },
          deps: { root: stateRoot, inProcessHandlers: { 'organ-unit': handler } },
        });
        const node = state.nodes[0];
        const out = typeof node?.output === 'string'
          ? (JSON.parse(node.output) as { outcome: string; result: { designLink?: string; package?: unknown } })
          : null;
        return { state, node, out, seen };
      };

      // C1: done exit with 1 validated Design link, openable through Design API + UI + DesignHome
      const valid = await runCase('valid');
      assert.ok(valid.out, `design node missing output (valid): ${valid.state.status} err=${valid.node?.error ?? 'none'}`);
      assert.equal(valid.out.outcome, 'done');
      assert.equal(valid.state.path.at(-1), 'done');
      const link = valid.out.result.designLink;
      assert.equal(link, `/design/canvas?board=${encodeURIComponent(boardId)}&frame=${encodeURIComponent(frameId)}&project=shop`);

      const route = new URL(link, 'http://desktop.test');
      const { getDesignBoard, listDesignBoards } = requirePwa('./src/lib/design/design-boards-client.ts');
      const client = {
        fetchResponse(path: string) {
          const url = new URL(path, 'http://daemon.test');
          return handleDesignBoards(new Request(url), url.pathname, {
            projectFolder: (projectId) => (projectId === 'shop' ? projectRoot : null),
          });
        },
      };
      const opened: { ok: true; board: DesignBoard } | { ok: false; reason: string } = await getDesignBoard(
        client,
        route.searchParams.get('board'),
        route.searchParams.get('project'),
      );
      assert.ok(opened.ok, JSON.stringify(opened));

      const { createElement } = requirePwa('react');
      const { renderToStaticMarkup } = requirePwa('react-dom/server');
      const { DesignCanvasEditor } = requirePwa('./src/components/design/DesignCanvasEditor.tsx');
      const canvasHtml = renderToStaticMarkup(
        createElement(DesignCanvasEditor, { board: opened.board, frameId: route.searchParams.get('frame') }),
      );
      assert.ok(canvasHtml.includes(`data-frame-id="${frameId}"`) && canvasHtml.includes('Hero Title'), canvasHtml);

      const listed = await listDesignBoards(client, 'shop');
      assert.ok(listed.boards.some((b: { id: string }) => b.id === boardId), JSON.stringify(listed));
      const { DesignHomeView } = requirePwa('./src/components/design/DesignHome.tsx');
      const homeHtml = renderToStaticMarkup(createElement(DesignHomeView, { boards: listed.boards, reason: listed.reason }));
      assert.ok(homeHtml.includes(`data-el="design.home.recent.${boardId}"`), homeHtml);

      // E1: needs-human routes to Weave human node with 0 external effects (no apply, no link)
      const needsHuman = await runCase('needs-human');
      assert.ok(needsHuman.out, `design node missing output (needs-human): ${needsHuman.state.status} err=${needsHuman.node?.error ?? 'none'}`);
      assert.equal(needsHuman.out.outcome, 'needs-human');
      assert.equal(needsHuman.out.result.designLink, undefined);
      assert.ok(needsHuman.state.path.includes('ask'), JSON.stringify(needsHuman.state.path));
      assert.ok(!needsHuman.state.path.includes('apply'), JSON.stringify(needsHuman.state.path));
      assert.equal(needsHuman.seen.applyCalls, 0);

      // E2: done without a usable board/frame reference never reports done
      const missingRef = await runCase('missing-ref');
      assert.notEqual(missingRef.out?.outcome, 'done');
      assert.notEqual(missingRef.state.path.at(-1), 'done');
      assert.equal(missingRef.out?.result.designLink, undefined);
      assert.equal(missingRef.state.status, 'failed');

      ctx.recorder.event('desktop.weave-design-organ-call', {
        boardId,
        frameId,
        link,
        needsHumanPath: needsHuman.state.path,
        applyCalls: needsHuman.seen.applyCalls,
      });
      return { ok: true };
    },
  },
];
