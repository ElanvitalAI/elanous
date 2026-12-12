/**
 * CANVAS-NODE-BODY-BRAIN proof (0.4.12 · ops-synthetic · WORKFLOW-CANVAS §6).
 * C1 — the inspector shows body · brain · effort with inheritance node → Elan → policy; Auto shows the routed choice and one
 *      «why» line from the pace router; the value lands in the node's `with:` (and survives the v2 YAML round trip).
 * E1 — pace router unavailable → «Auto (정책 기본)» with no guessed model.
 * U1 — a synthetic node with no with.brain → the inherited Auto label.
 * Sim — seeded synthetic (node · Elan · policy · router) worlds; every one checks the layer order and «no model from nowhere».
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import {
  AUTO_POLICY_LABEL, NODE_EFFORTS, ROUTER_ABSENT_WHY, resolveNodeBodyBrain, setNodeBodyBrain,
  type BodyBrainPolicy, type ElanPortsLike, type NodeEffort, type RoutedBrain,
} from './node-body-brain';
import { canvasNodeBodyBrain, fromYaml, setCanvasNodeBodyBrain, toYaml } from '../editor/graph-canvas-model';
import { WorkflowNodeEditor } from './WorkflowNodeEditor';
import { GraphCanvasEditor } from '../editor/GraphCanvasEditor';
import { QueryClient } from '@tanstack/react-query';
import { NexusProvider } from '@/nexus/hooks/use-nexus-context';
import type { NexusClient } from '@/nexus/client';
import { hostRoleValues } from '../../../../../src/loop-agent/v3/agent-ports';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ROLES = hostRoleValues() ?? ['build'];
// Synthetic catalog ids — the proof names no real model either.
const MODELS = ['catalog-a', 'catalog-b', 'catalog-c'];

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = <T,>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
const maybe = <T,>(r: () => number, make: () => T): T | undefined => (r() < 0.5 ? make() : undefined);

describe('C1 — node → Elan → policy, Auto shows the routed pick and why', () => {
  test('the node pin wins over the Elan and the policy', () => {
    const v = resolveNodeBodyBrain({
      node: { id: 'n', with: { body: { role: ROLES[0] }, brain: { model: 'catalog-a', effort: 'high' } } },
      elan: { body: { role: 'other' }, brain: { model: 'catalog-b', effort: 'low' } },
      policy: { effort: 'medium' },
      routed: { ok: true, id: 'catalog-c', why: 'cold window first' },
    });
    expect(v.body).toMatchObject({ value: ROLES[0], from: 'node', inherited: '노드' });
    expect(v.brain).toMatchObject({ value: 'catalog-a', from: 'node', routed: null, why: null });
    expect(v.effort).toMatchObject({ value: 'high', from: 'node' });
  });

  test('without a node pin the Elan\'s ports are inherited («엘란에서 받음»)', () => {
    const v = resolveNodeBodyBrain({ node: { id: 'n' }, elan: { body: { role: ROLES[0] }, brain: { model: 'catalog-b', effort: 'low' } } });
    expect(v.body).toMatchObject({ from: 'elan', inherited: '엘란에서 받음', label: `역할 ${ROLES[0]}` });
    expect(v.brain).toMatchObject({ value: 'catalog-b', from: 'elan' });
    expect(v.effort).toMatchObject({ value: 'low', from: 'elan' });
  });

  test('Auto brain shows the router pick and one why line', () => {
    const v = resolveNodeBodyBrain({ node: { id: 'n' }, policy: { effort: 'medium' }, routed: { ok: true, id: 'catalog-c', why: 'subscription · cold\n window first' } });
    expect(v.brain).toMatchObject({ value: null, from: 'policy', label: 'Auto → catalog-c', routed: 'catalog-c', why: 'subscription · cold window first' });
    expect(v.effort).toMatchObject({ value: 'medium', from: 'policy', inherited: '정책 기본' });
  });

  test('a router refusal is the why line and still names no model', () => {
    const v = resolveNodeBodyBrain({ node: {}, routed: { ok: false, refused: 'no brain can think here: every window at cap' } });
    expect(v.brain.label).toBe(AUTO_POLICY_LABEL);
    expect(v.brain.routed).toBeNull();
    expect(v.brain.why).toContain('every window at cap');
  });

  test('the pick lands in with: · Auto removes the key · an all-Auto node carries no with:', () => {
    const n0 = { id: 'n', kind: 'agent' };
    const n1 = setNodeBodyBrain(n0, { body: { role: ROLES[0]! }, model: 'catalog-a', effort: 'high' });
    expect(n1.with).toEqual({ body: { role: ROLES[0] }, brain: { model: 'catalog-a', effort: 'high' } });
    expect(n0).toEqual({ id: 'n', kind: 'agent' });
    const n2 = setNodeBodyBrain(n1, { model: 'auto' });
    expect(n2.with).toEqual({ body: { role: ROLES[0] }, brain: { effort: 'high' } });
    const n3 = setNodeBodyBrain(n2, { body: 'auto', effort: 'auto' });
    expect('with' in n3).toBe(false);
    expect(() => setNodeBodyBrain(n0, { body: { role: 'Host.Name.Example' } })).toThrow();
  });

  test('sibling keys survive · a non-map with: is refused, not replaced', () => {
    const n = { id: 'n', with: { prompt: 'keep', body: { role: ROLES[0], note: 'keep' }, brain: { effort: 'low', extra: 1 } } };
    const out = setNodeBodyBrain(n, { body: 'auto', effort: 'auto' });
    expect(out.with).toEqual({ prompt: 'keep', body: { note: 'keep' }, brain: { extra: 1 } });
    expect(() => setNodeBodyBrain({ with: 'raw text' }, { effort: 'high' })).toThrow();
    expect(() => setNodeBodyBrain({ with: { brain: 'x' } }, { effort: 'high' })).toThrow();
    expect(() => setNodeBodyBrain({ with: { body: 'x' } }, { body: 'auto' })).toThrow();
  });

  test('v2 canvas: with: lives beside the canvas fields and survives toYaml → fromYaml', () => {
    const yaml = 'graph_id: demo\nversion: 1\nentry_node: a\nterminal_nodes: [done]\nnodes:\n  - node_id: a\n    kind: agent\n    recipe: read-only\n    max_visits: 1\n  - node_id: done\n    kind: observe\n    recipe: read-only\n    max_visits: 1\nedges:\n  - from: a\n    to: done\n';
    const g = setCanvasNodeBodyBrain(fromYaml(yaml), 'a', { effort: 'low', body: { role: ROLES[0]! } });
    const back = fromYaml(toYaml(g));
    const a = back.nodes.find((n) => n.id === 'a')!;
    expect(a.extra?.with).toEqual({ body: { role: ROLES[0] }, brain: { effort: 'low' } });
    expect(canvasNodeBodyBrain(a).effort).toMatchObject({ value: 'low', from: 'node' });
    const cleared = setCanvasNodeBodyBrain(back, 'a', { body: 'auto', effort: 'auto' });
    expect(cleared.nodes.find((n) => n.id === 'a')!.extra).toBeUndefined();
    expect(toYaml(cleared)).not.toContain('with:');
  });

  test('v2 canvas node panel: the fold writes through setCanvasNodeBodyBrain and the YAML reopens with it', () => {
    expect(typeof GraphCanvasEditor).toBe('function');
    const yaml = 'graph_id: demo\nversion: 1\nentry_node: a\nterminal_nodes: [a]\nnodes:\n  - node_id: a\n    kind: agent\n    recipe: read-only\n    max_visits: 1\n    with:\n      prompt: keep\nedges: []\n';
    const g = setCanvasNodeBodyBrain(fromYaml(yaml), 'a', { model: 'catalog-b' });
    const reopened = fromYaml(toYaml(g)).nodes[0]!;
    expect(reopened.extra?.with).toEqual({ prompt: 'keep', brain: { model: 'catalog-b' } });
    expect(canvasNodeBodyBrain(reopened, { routed: { ok: true, id: 'catalog-c', why: 'x' } }).brain).toMatchObject({ value: 'catalog-b', from: 'node', routed: null });
  });

  test('the inspector fold renders the three rows and writes the pick into with:', () => {
    const committed: Array<{ nodes?: Array<Record<string, unknown>> }> = [];
    const definition = { name: 'w', nodes: [{ id: 'step-1', prompt: 'hi' }] };
    let r!: ReturnType<typeof create>;
    act(() => {
      r = create(createElement(WorkflowNodeEditor, {
        definition, nodeId: 'step-1', onChange: (next) => { committed.push(next as never); }, onClose: () => {}, onDelete: () => {},
        bodyBrain: { roles: ROLES, models: MODELS, routed: { ok: true, id: 'catalog-b', why: 'cold window first' }, policy: { effort: 'medium' } },
      }), { createNodeMock: () => ({ focus() {}, setSelectionRange() {}, selectionStart: 0, selectionEnd: 0 }) });
    });
    const flat = (n: unknown): string => typeof n === 'string' ? n : n && typeof n === 'object' && 'children' in n ? (n as { children: unknown[] }).children.map(flat).join(' ') : '';
    const text = (id: string) => flat(r.root.findByProps({ 'data-testid': id }));
    expect(text('node-brain')).toContain('Auto → catalog-b');
    expect(text('node-brain-why')).toContain('cold window first');
    expect(text('node-effort')).toContain('정책 기본');
    const effort = r.root.findByProps({ 'aria-label': 'effort' });
    act(() => effort.props.onChange({ target: { value: 'high' } }));
    expect(committed.at(-1)?.nodes?.[0]?.with).toEqual({ brain: { effort: 'high' } });
    act(() => r.unmount());
  });
});

describe('BODY-BRAIN-FEED — the fold reads GET /v1/brain/choices when its caller gives no lists', () => {
  test('roles · models offered from the feed · Auto = the door pick for the node kind · not-a-door-role → policy default with the feed why', async () => {
    const asked: Array<string | undefined> = [];
    const client = {
      baseUrl: 'http://localhost',
      getBrainChoices: async (role?: string) => {
        asked.push(role);
        return role === 'review'
          ? { roles: ROLES, models: MODELS, brainRoles: ['review'], role, routed: { ok: true, id: 'catalog-b', why: 'cold window first' }, routedWhy: null, problems: [] }
          : { roles: ROLES, models: MODELS, brainRoles: ['review'], role: role ?? null, routed: null, routedWhy: `«${role}» 는 두뇌 문 역할이 아니다 — 정책 기본`, problems: [] };
      },
    } as unknown as NexusClient;
    const flat = (n: unknown): string => typeof n === 'string' ? n : n && typeof n === 'object' && 'children' in n ? (n as { children: unknown[] }).children.map(flat).join(' ') : '';
    for (const [kind, want, why] of [['review', 'Auto → catalog-b', 'cold window first'], ['agent', AUTO_POLICY_LABEL, '두뇌 문 역할이 아니다']] as const) {
      const definition = { name: 'w', nodes: [{ id: 'step-1', prompt: 'hi', kind }] };
      let r!: ReturnType<typeof create>;
      await act(async () => {
        r = create(createElement(NexusProvider, { client, queryClient: new QueryClient() },
          createElement(WorkflowNodeEditor, { definition, nodeId: 'step-1', onChange: () => {}, onClose: () => {}, onDelete: () => {} })),
          { createNodeMock: () => ({ focus() {}, setSelectionRange() {}, selectionStart: 0, selectionEnd: 0 }) });
      });
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
      expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).toContain(want);
      expect(flat(r.root.findByProps({ 'data-testid': 'node-brain-why' }))).toContain(why);
      const body = r.root.findByProps({ 'aria-label': '몸' });
      expect(body.findAllByType('option').map((o) => o.props.value)).toEqual(['auto', ...ROLES]);
      const brain = r.root.findByProps({ 'aria-label': '두뇌' });
      expect(brain.findAllByType('option').map((o) => o.props.value)).toEqual(['auto', ...MODELS]);
      await act(async () => r.unmount());
    }
    expect(asked).toEqual(['review', 'agent']);
  });
});

describe('BODY-BRAIN-FEED review r1 — the Auto pick belongs to the kind it was asked for', () => {
  test('switching to a node of another kind whose ask fails shows «Auto (정책 기본)», not the earlier pick', async () => {
    const client = {
      baseUrl: 'http://localhost',
      getBrainChoices: async (role?: string) => {
        if (role !== 'review') throw new Error('door down');
        return { roles: ROLES, models: MODELS, brainRoles: ['review'], role, routed: { ok: true, id: 'catalog-b', why: 'cold window first' }, routedWhy: null, problems: [] };
      },
    } as unknown as NexusClient;
    const flat = (n: unknown): string => typeof n === 'string' ? n : n && typeof n === 'object' && 'children' in n ? (n as { children: unknown[] }).children.map(flat).join(' ') : '';
    const definition = { name: 'w', nodes: [{ id: 'a', prompt: 'hi', kind: 'review' }, { id: 'b', prompt: 'hi', kind: 'agent' }] };
    const qc = new QueryClient();
    const el = (nodeId: string) => createElement(NexusProvider, { client, queryClient: qc },
      createElement(WorkflowNodeEditor, { definition, nodeId, onChange: () => {}, onClose: () => {}, onDelete: () => {} }));
    let r!: ReturnType<typeof create>;
    await act(async () => { r = create(el('a'), { createNodeMock: () => ({ focus() {}, setSelectionRange() {}, selectionStart: 0, selectionEnd: 0 }) }); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).toContain('Auto → catalog-b');
    await act(async () => { r.update(el('b')); });
    expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).not.toContain('catalog-b');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).toContain(AUTO_POLICY_LABEL);
    expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).not.toContain('catalog-b');
    // review answered → agent asked (in flight) → back to review (in flight) → no earlier review answer before it settles
    await act(async () => { r.update(el('a')); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).toContain('Auto → catalog-b');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const slow = client.getBrainChoices!;
    (client as { getBrainChoices: typeof slow }).getBrainChoices = async (role?: string) => { await gate; return slow(role); };
    await act(async () => { r.update(el('b')); });
    await act(async () => { r.update(el('a')); });
    expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).not.toContain('catalog-b');
    await act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 10)); });
    expect(flat(r.root.findByProps({ 'data-testid': 'node-brain' }))).toContain('Auto → catalog-b');
    await act(async () => r.unmount());
  });
});

describe('E1 — pace router unavailable', () => {
  test('«Auto (정책 기본)» with no guessed model', () => {
    for (const routed of [undefined, null]) {
      const v = resolveNodeBodyBrain({ node: { id: 'n' }, policy: { effort: 'low' }, routed });
      expect(v.brain).toMatchObject({ value: null, label: AUTO_POLICY_LABEL, routed: null, why: ROUTER_ABSENT_WHY, from: 'policy' });
      expect(JSON.stringify(v)).not.toMatch(/catalog-/);
    }
  });

  test('the model file holds no model id and no host literal', () => {
    const src = readFileSync(join(import.meta.dir, 'node-body-brain.ts'), 'utf8');
    expect(src).not.toMatch(/\b(gpt|claude|gemini|opus|sonnet|haiku|grok|glm|terra|luna|sol)[-_.\d]/iu);
    expect(src).not.toMatch(/\b(msb\d|mshq|mbp\w*|gcp\d|aws\d)\b/u);
  });
});

describe('U1 — synthetic node with no with.brain', () => {
  test('→ inherited Auto label', () => {
    const v = resolveNodeBodyBrain({ node: { id: 'synthetic', kind: 'agent', with: { other: 1 } } });
    expect(v.brain).toMatchObject({ label: AUTO_POLICY_LABEL, from: 'policy', inherited: '정책 기본', value: null });
    expect(v.body.label).toBe(AUTO_POLICY_LABEL);
    expect(v.effort.label).toBe(AUTO_POLICY_LABEL);
    expect(v.issues).toEqual([]);
  });

  test('a malformed with: is inherited past and reported, not used', () => {
    const v = resolveNodeBodyBrain({ node: { with: { body: { role: 'Bad Role' }, brain: { effort: 'max', model: '' } } }, elan: { brain: { effort: 'low' } } });
    expect(v.body.from).toBe('policy');
    expect(v.effort).toMatchObject({ value: 'low', from: 'elan' });
    expect(v.issues.length).toBe(3);
  });
});

export const SIM_SEEDS = 200;
describe(`sim — ${SIM_SEEDS} seeded synthetic worlds`, () => {
  test('layer order holds and a shown model always has a source', () => {
    let pass = 0;
    for (let seed = 1; seed <= SIM_SEEDS; seed++) {
      const r = rng(seed);
      const nodeWith = maybe(r, () => ({
        ...(r() < 0.5 ? { body: { role: pick(r, ROLES) } } : {}),
        ...(r() < 0.6 ? { brain: { ...(r() < 0.5 ? { model: pick(r, MODELS) } : {}), effort: pick(r, NODE_EFFORTS) as NodeEffort } } : {}),
      }));
      const elan: ElanPortsLike | undefined = maybe(r, () => ({
        ...(r() < 0.5 ? { body: { role: pick(r, ROLES) } } : {}),
        ...(r() < 0.5 ? { brain: { ...(r() < 0.5 ? { model: pick(r, MODELS) } : {}), ...(r() < 0.5 ? { effort: pick(r, NODE_EFFORTS) } : {}) } } : {}),
      }));
      const policy: BodyBrainPolicy | undefined = maybe(r, () => ({ effort: pick(r, NODE_EFFORTS) }));
      const routed: RoutedBrain | null | undefined = pick(r, [undefined, null, { ok: true as const, id: pick(r, MODELS), why: `seed ${seed}` }, { ok: false as const, refused: 'all out' }]);
      const node = { id: `n${seed}`, ...(nodeWith ? { with: nodeWith } : {}) };
      const v = resolveNodeBodyBrain({ node, elan, policy, routed });

      const wantModel = nodeWith?.brain?.model ?? elan?.brain?.model ?? null;
      const wantFrom = nodeWith?.brain?.model ? 'node' : elan?.brain?.model ? 'elan' : 'policy';
      const wantEffort = nodeWith?.brain?.effort ?? elan?.brain?.effort ?? policy?.effort ?? null;
      const wantBody = nodeWith?.body?.role ?? elan?.body?.role ?? null;
      const ok = v.brain.value === wantModel && v.brain.from === wantFrom && v.effort.value === wantEffort && v.body.value === wantBody
        && (wantModel !== null || (routed && routed.ok ? v.brain.routed === routed.id && v.brain.why === `seed ${seed}` : v.brain.routed === null && v.brain.label === AUTO_POLICY_LABEL))
        // round trip: writing the resolved node pick back changes nothing
        && JSON.stringify(setNodeBodyBrain(node, {}).with ?? null) === JSON.stringify(nodeWith && Object.keys(nodeWith).length ? nodeWith : null);
      expect({ seed, ok }).toEqual({ seed, ok: true });
      if (ok) pass++;
    }
    expect(pass).toBe(SIM_SEEDS);
  });
});
