import { stringify } from 'yaml';
import { pinActiveGraph, readCanvasApplyHistory } from '../../../graph-v2/author/apply-history.js';
import { handleGraphsV2 } from '../../../nexus/api/graphs-v2-api.js';
import type { SimWorldScenario } from '../types.js';

const start = { id: 'start', type: 'gate' };
const order = { id: 'order', type: 'execute', action: 'order' };
const land = { id: 'land', type: 'execute', action: 'land', auto: true };
const verify = { id: 'verify', type: 'verify', gate: 'same-head' };
const approve = { id: 'approve', type: 'hitl', hitl: {
  options: [{ key: 'y', exit: 'approved' }, { key: 'N', exit: 'rejected', default: true }],
} };
const store = { id: 'store', type: 'store', with: { scope: 'shared', op: 'write' } };
const verbExit = (from: string, done: string) => ({
  from, on: 'outcome', map: { done, rework: 'stop', 'needs-human': 'stop', failed: 'stop' },
});

const humanDoorCases = [
  { slug: 'unflagged-order', nodes: [order], edges: [{ from: start.id, to: order.id }, verbExit(order.id, 'done')], refuse: order.id },
  { slug: 'auto-without-verification', nodes: [land], edges: [{ from: start.id, to: land.id }, verbExit(land.id, 'done')], refuse: land.id },
  { slug: 'notify-without-audience', nodes: [{ id: 'notify', type: 'notify', with: { text: 'hello' } }],
    edges: [{ from: start.id, to: 'notify' }, { from: 'notify', to: 'done' }], refuse: 'notify' },
  { slug: 'one-branch-approved', nodes: [approve, store],
    edges: [
      { from: start.id, on: 'outcome', map: { ok: approve.id, fail: store.id } },
      { from: approve.id, on: 'outcome', map: { approved: store.id, rejected: 'stop' } },
      { from: store.id, to: 'done' },
    ], refuse: store.id },
  { slug: 'verified-auto-order', nodes: [verify, { ...order, auto: true }], edges: [
    { from: start.id, to: verify.id }, verbExit(verify.id, order.id), verbExit(order.id, 'done'),
  ], refuse: order.id },
  { slug: 'wrong-verification', nodes: [{ id: verify.id, type: verify.type }, land], edges: [
    { from: start.id, to: verify.id }, verbExit(verify.id, land.id), verbExit(land.id, 'done'),
  ], refuse: land.id },
  { slug: 'same-head-landing', nodes: [verify, land], edges: [
    { from: start.id, to: verify.id }, verbExit(verify.id, land.id), verbExit(land.id, 'done'),
  ], refuse: undefined },
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-HUMAN-DOOR-APPLY-LINT',
  title: 'Canvas apply refuses six unapproved effect paths and admits verified auto landing',
  async run(ctx) {
    const opts = { root: ctx.universeRoot };
    for (const scene of humanDoorCases) {
      const id = `${scene.slug}-${ctx.seed}`;
      const doc = { apiVersion: 'elanous.dev/graph/v2',
        graph: { id, version: '1.0.0', layer: 'flow', purpose: scene.slug },
        entry: start.id, terminal: ['done', 'stop'] };
      const baseYaml = stringify({ ...doc, nodes: [start], edges: [{ from: start.id, to: 'done' }] });
      const nextYaml = stringify({ ...doc, nodes: [start, ...scene.nodes], edges: scene.edges });
      const path = `/v1/graphs/${id}/v2/apply`;
      const response = await handleGraphsV2('POST', path, new Request(`file://${path}`, {
        method: 'POST', body: JSON.stringify({ baseYaml, nextYaml, why: scene.slug }),
      }), opts);
      const body = await response.json() as { ok: boolean; issues?: Array<{ check: string; path: string; message: string }> };
      const active = pinActiveGraph(id, opts);
      const applies = readCanvasApplyHistory(id, opts).filter(row => row.action === 'apply').length;
      const refusal = body.issues?.find(issue => issue.check === 'human-door' && issue.path === `nodes.${scene.refuse}`
        && issue.message.includes('human approval'));
      ctx.recorder.event('weave.apply', { case: scene.slug, status: response.status, refusal, applies });
      const passed = scene.refuse
        ? response.status === 422 && body.issues?.length === 1 && refusal && !active && applies === 0
        : response.ok && body.ok && active?.yaml === nextYaml && applies === 1;
      if (!passed) return { ok: false, diff: `${scene.slug}: HTTP ${response.status}, applies=${applies}, ${JSON.stringify(body)}` };
    }
    return { ok: true };
  },
}];
