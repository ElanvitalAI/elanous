// CANVAS-CHAT-TO-CANVAS — the chat side: tool output → `weave_draft` block → WeaveDraftCard (mini canvas · five checks ·
// open in Weave · «고쳐 줘» once) and the canvas side: the draft opens as an unapplied v2 session (openChatDraft) and every
// chat scenario fixture opens in the Weave canvas model (openWorkflowGraph — the model the canvas draws).
import { expect, test } from 'bun:test';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { pushWeaveDraftBlock, type ChatBlock } from '@/lib/chat-runtime';
import { isAuthorWeaveTool, weaveDraftFromOutput } from '@/lib/rich-widgets';
import { openWorkflowGraph } from '@/components/workflows/workflow-v2-model';
import { openChatDraft } from '@/components/workflows/graph-v2-session';
import { WeaveDraftCard, weaveDraftHref } from './WeaveDraftCard';
import type { WeaveDraftCard as WeaveDraft } from '../../../../../../src/graph-v2/author/chat-weave';

const SCENARIOS = join(import.meta.dir, '../../../../../../src/graph-v2/author/fixtures/scenarios');
const telegram = readFileSync(join(SCENARIOS, 'telegram-link-to-slack.yaml'), 'utf8');
const pass = { pass: true };
const green: WeaveDraft = {
  draftId: 'a'.repeat(20), graphId: 'telegram-link-to-slack', request: '텔레그램 링크를 요약해서 슬랙에', nodeCount: 4,
  nodes: [], edges: [], checks: { schema: pass, lint: pass, cap: pass, scope: pass, dryRun: pass }, applicable: true, reasons: [], draftYaml: telegram,
};
const red: WeaveDraft = { ...green, draftId: 'b'.repeat(20), graphId: null, nodeCount: 0, applicable: false, draftYaml: '',
  checks: { ...green.checks, schema: { pass: false, reason: 'not v2' }, dryRun: { pass: false, reason: 'schema validation required' } },
  reasons: ['schema: not v2', 'dryRun: schema validation required'] };

test('the tool output (as the chat sees it: a JSON string) becomes one weave_draft block; an error becomes its red line', () => {
  const blocks: ChatBlock[] = [];
  pushWeaveDraftBlock(blocks, 'author_weave', JSON.stringify({ weave: green }));
  pushWeaveDraftBlock(blocks, 'mcp__elanous__author_weave', { content: [{ type: 'text', text: JSON.stringify({ weave: green }) }] });
  pushWeaveDraftBlock(blocks, 'propose_schedule', JSON.stringify({ weave: { ...green, draftId: 'c'.repeat(20) } }));
  pushWeaveDraftBlock(blocks, 'author_weave', JSON.stringify({ error: 'Request must be 1–4000 characters.' }));
  expect(blocks).toEqual([{ kind: 'weave_draft', draft: green }, { kind: 'weave_draft_error', reason: 'Request must be 1–4000 characters.' }]);
  expect(isAuthorWeaveTool('author_weave_x')).toBe(false);
  expect(weaveDraftFromOutput({ weave: { ...green, draftId: '../x' } })).toBeNull();
  expect(weaveDraftFromOutput({ weave: { ...green, checks: { schema: pass } } })).toBeNull();
});

test('a passing card draws the small canvas, the node count, five green checks and the open-in-Weave link (brand key)', () => {
  const html = renderToStaticMarkup(<WeaveDraftCard initial={green} />);
  expect(html).toContain('data-weave-mini-canvas');
  expect(html).toContain('위브 초안');
  expect(html).toContain('노드 4개');
  expect(html.match(/data-weave-check="[a-zA-Z]+" data-pass="true"/g)).toHaveLength(5);
  expect(html).toContain(`href="${weaveDraftHref(green.draftId).replace(/&/g, '&amp;')}"`);
  expect(weaveDraftHref(green.draftId)).toBe(`/app/editor/?mode=workflow&weaveDraft=${green.draftId}`);
  expect(html).toContain('위브에서 열기');
  expect(html).not.toMatch(/워크플로|Workflow/u);
  expect(html).not.toContain('role="alert"');
});

test('a failed card is a red line with reasons; «고쳐 줘» re-asks once with those reasons and takes the new card', async () => {
  const calls: Array<{ path: string; body: unknown }> = [];
  const next: WeaveDraft = { ...red, draftId: 'd'.repeat(20), reasons: ['lint: still bad'] };
  const client = { fetchJson: async (path: string, init: RequestInit) => { calls.push({ path, body: JSON.parse(String(init.body)) }); return { weave: next }; } };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><WeaveDraftCard initial={red} /></DaemonContext.Provider>); });
  const card = () => view.root.findByProps({ 'data-elanous-weave-draft-card': true });
  expect(card().props['data-status']).toBe('failed');
  expect(JSON.stringify(view.toJSON())).toContain('schema: not v2');
  expect(view.root.findAllByProps({ 'data-weave-open': true })).toHaveLength(0); // nothing to open
  const fix = view.root.findByProps({ 'data-weave-fix': true });
  await act(async () => { await fix.props.onClick(); });
  expect(calls).toEqual([{ path: '/v1/graphs/author/chat', body: { request: red.request, fix: red.reasons } }]);
  expect(card().props['data-draft-id']).toBe(next.draftId);
  expect(view.root.findByProps({ 'data-weave-fix': true }).props.disabled).toBe(true); // one retry (§7a)
  await act(async () => { await view.root.findByProps({ 'data-weave-fix': true }).props.onClick(); });
  expect(calls).toHaveLength(1);
  await act(async () => view.unmount());
});

test('«고쳐 줘» that fails in transport (no author answer) keeps its one retry; the next click reaches the author', async () => {
  let calls = 0;
  const next: WeaveDraft = { ...green, draftId: 'e'.repeat(20), draftYaml: '' }; // no canvas mount under the test renderer (#23099)
  const client = { fetchJson: async () => { calls++; if (calls === 1) throw new Error('network down'); return { weave: next }; } };
  let view!: ReturnType<typeof create>;
  await act(async () => { view = create(<DaemonContext.Provider value={{ client } as never}><WeaveDraftCard initial={red} /></DaemonContext.Provider>); });
  await act(async () => { await view.root.findByProps({ 'data-weave-fix': true }).props.onClick(); });
  expect(JSON.stringify(view.toJSON())).toContain('network down');
  expect(view.root.findByProps({ 'data-weave-fix': true }).props.disabled).toBe(false);
  await act(async () => { await view.root.findByProps({ 'data-weave-fix': true }).props.onClick(); });
  expect(calls).toBe(2);
  expect(view.root.findByProps({ 'data-elanous-weave-draft-card': true }).props['data-status']).toBe('ready');
  await act(async () => view.unmount());
});

test('«Open in Weave»: the kept draft opens unapplied — new graph = draft as base · stored graph = its active version as base', async () => {
  const base = { listGraphsV2: async () => ({ graphs: [] }), getGraphV2History: async () => ({ id: '', rows: [] }), applyGraphV2: async () => { throw new Error('never applies'); },
    rollbackGraphV2: async () => { throw new Error('never'); }, importGraphDrop: async () => { throw new Error('never'); },
    getGraphAuthorDraft: async (id: string) => ({ draftId: id, request: green.request, draftYaml: telegram }) };
  const fresh = await openChatDraft({ ...base, getGraphV2: async () => { throw Object.assign(new Error('nf'), { status: 404 }); } } as never, green.draftId);
  expect(fresh).toEqual({ draftYaml: telegram, request: green.request, session: { id: 'telegram-link-to-slack', baseYaml: telegram, hash: null } });
  const storedYaml = telegram.replace('purpose:', 'purpose: older ·');
  const stored = await openChatDraft({ ...base, getGraphV2: async () => ({ id: 'telegram-link-to-slack', hash: 'h1', yaml: storedYaml }) } as never, green.draftId);
  expect(stored?.session).toEqual({ id: 'telegram-link-to-slack', baseYaml: storedYaml, hash: 'h1' });
  expect(await openChatDraft({ ...base, getGraphAuthorDraft: undefined } as never, green.draftId)).toBeNull();
});

test('every chat scenario fixture opens in the Weave canvas model with every node drawn', () => {
  const files = readdirSync(SCENARIOS).filter(f => f.endsWith('.yaml') && f !== 'scope-base.yaml' && f !== 'scope-parallel.yaml');
  // 출처: src/graph-v2/author/fixtures/scenarios — 13 fixtures less the two scope fixtures (base · parallel)
  expect(files).toHaveLength(11);
  for (const file of files) {
    const yaml = readFileSync(join(SCENARIOS, file), 'utf8');
    const model = openWorkflowGraph(yaml);
    expect(model?.nodes.length, file).toBe((Bun.YAML.parse(yaml) as { nodes: unknown[] }).nodes.length);
  }
});
