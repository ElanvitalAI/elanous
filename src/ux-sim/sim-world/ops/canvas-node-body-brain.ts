import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parse } from 'yaml';
import { fromYaml, setCanvasNodeBodyBrain, toYaml } from '../../../../apps/pwa/src/components/editor/graph-canvas-model.js';
import type { BodyBrainChoice } from '../../../../apps/pwa/src/components/workflows/node-body-brain.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CANVAS-NODE-BODY-BRAIN',
  title: 'Node inspector inherits routing, explains Auto and saves overrides in YAML',
  async run(ctx) {
    const file = join(ctx.universeRoot, 'workflow.yaml');
    writeFileSync(file, `graph_id: sample
version: 1
entry_node: step
terminal_nodes: [step]
nodes:
  - node_id: step
    kind: agent
    recipe: read-only
    max_visits: 1
    with: { prompt: keep }
edges: []
`);
    const reopen = () => fromYaml(readFileSync(file, 'utf8'));
    const save = (choice: BodyBrainChoice) =>
      writeFileSync(file, toYaml(setCanvasNodeBodyBrain(reopen(), 'step', choice)));

    // Resolve React beside the PWA so the fold and its renderer share the same hooks.
    const pwa = new URL('../../../../apps/pwa/', import.meta.url);
    const load = createRequire(new URL('package.json', pwa));
    const { createElement, act } = load('react');
    const { create } = load('react-test-renderer');
    const { NodeBodyBrainFold } = await import(new URL('src/components/workflows/NodeBodyBrainFold.tsx', pwa).href);
    const policy = { body: { role: 'pool' }, effort: 'medium' };
    const routed = { ok: true, id: 'synthetic-route', why: 'Available capacity\n  in this window' };
    const elan = { body: { role: 'worker' }, brain: { model: 'synthetic-elan', effort: 'low' } };
    const render = (context: object) => createElement(NodeBodyBrainFold, {
      node: reopen().nodes[0]!.extra, onPick: save,
      context: { roles: ['custom'], models: ['synthetic-pin'], policy, ...context },
    });
    let panel: ReturnType<typeof create>;
    await act(async () => { panel = create(render({ routed })); });
    const row = (id: string) => panel.root.findByProps({ 'data-testid': 'node-' + id });
    const check = (id: string, label: string, source: string) => {
      assert.deepEqual(row(id).findAllByType('span').slice(1).map((span: { children: string[] }) => span.children.join('')), [label, source]);
    };
    const show = async (context: object) => act(async () => { panel.update(render(context)); });
    const pick = async (id: string, value: string) => {
      await act(async () => { row(id).findByType('select').props.onChange({ target: { value } }); });
      await show({ elan, routed });
    };
    try {
      for (const id of ['body', 'brain', 'effort']) assert.equal(row(id).findByType('select').props.value, 'auto');
      check('body', '역할 pool', '정책 기본');
      check('brain', 'Auto → synthetic-route', '정책 기본');
      check('effort', 'medium', '정책 기본');
      assert.equal(row('brain-why').children.join(''), '왜: Available capacity in this window');
      ctx.recorder.event('auto', { why: row('brain-why').children.join('') });
      await show({});
      check('brain', 'Auto (정책 기본)', '정책 기본');
      await show({ elan, routed });
      check('body', '역할 worker', '엘란에서 받음');
      check('brain', 'synthetic-elan', '엘란에서 받음');
      check('effort', 'low', '엘란에서 받음');
      await pick('body', 'custom');
      await pick('brain', 'synthetic-pin');
      await pick('effort', 'high');
      check('body', '역할 custom', '노드');
      check('brain', 'synthetic-pin', '노드');
      check('effort', 'high', '노드');
      const saved = parse(readFileSync(file, 'utf8')).nodes[0].with;
      assert.deepEqual(saved, { prompt: 'keep', body: { role: 'custom' }, brain: { model: 'synthetic-pin', effort: 'high' } });
      ctx.recorder.event('saved', { with: saved });
      await pick('brain', 'auto');
      check('brain', 'synthetic-elan', '엘란에서 받음');
      assert.deepEqual(reopen().nodes[0]!.extra?.with, { prompt: 'keep', body: { role: 'custom' }, brain: { effort: 'high' } });
      return { ok: true };
    } finally {
      await act(async () => { panel.unmount(); });
    }
  },
}];
