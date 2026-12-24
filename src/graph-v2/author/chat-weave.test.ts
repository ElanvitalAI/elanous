// CANVAS-CHAT-TO-CANVAS — the chat tool is a core tool (every surface inherits it), the daemon doors read the kept draft
// and run the card's one retry through the same tool body; nothing here writes a graph version.
import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildCoreTools } from '../../domains/core-tools.js';
import { TOOL_EXTRA_GROUPS } from '../../agent/tool-profile.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../elanous-config-dir.js';
import { listActiveGraphVersions } from '../../graph-runner/graph-publish.js';
import { GRAPH_AUTHOR_DRAFT_ROUTE, handleGraphAuthorChatPost, handleGraphAuthorDraftGet } from '../../nexus/api/graph-author-handler.js';
import { AUTHOR_WEAVE_TOOL, authorWeaveFromChat, weaveDraftId } from './chat-weave.js';
import { parse, stringify } from 'yaml';
import { readFixture } from './scenarios.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const fresh = () => { const root = mkdtempSync(join(tmpdir(), 'chat-weave-')); roots.push(root); return root; };
// 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
const deps = (reply: string) => ({ callLLM: async () => reply, existingIds: () => new Set<string>(), maxAttempts: 1 });
const telegram = readFixture('telegram-link-to-slack.yaml');

test('author_weave is a core chat tool in the ops group, next to propose_schedule', () => {
  const core = buildCoreTools();
  expect(core.names.has(AUTHOR_WEAVE_TOOL)).toBe(true);
  expect(core.specs.find(spec => spec.name === AUTHOR_WEAVE_TOOL)?.parameters).toMatchObject({ required: ['request'] });
  expect(TOOL_EXTRA_GROUPS.ops.names).toContain('author_weave');
});

test('one line → a card with the graph shape and five checks; the draft is kept by content id and never applied', async () => {
  const root = fresh();
  const out = await authorWeaveFromChat({ request: ' 텔레그램 링크를 요약해서 슬랙에 ' }, { root, deps: deps(`\`\`\`yaml\n${telegram}\`\`\``) });
  if (!('weave' in out)) throw new Error(out.error);
  const card = out.weave;
  expect(card).toMatchObject({ request: '텔레그램 링크를 요약해서 슬랙에', graphId: 'telegram-link-to-slack', applicable: true, reasons: [] });
  expect(card.draftId).toBe(weaveDraftId(card.request, card.draftYaml));
  expect(card.nodeCount).toBe(card.nodes.length);
  expect(card.nodeCount).toBe((parse(telegram) as { nodes: unknown[] }).nodes.length);
  expect(card.edges.some(edge => edge.on)).toBe(true); // outcome map exits are edges on the card
  expect(Object.values(card.checks).every(check => check.pass)).toBe(true);
  expect(existsSync(join(root, 'graph-author', 'chat-drafts', `${card.draftId}.json`))).toBe(true);
  const got = handleGraphAuthorDraftGet(card.draftId, root);
  expect(got.status).toBe(200);
  expect(await got.json()).toEqual({ draftId: card.draftId, request: card.request, draftYaml: card.draftYaml, applicable: true });
  expect(Object.keys(listActiveGraphVersions(root))).toEqual([]);
});

test('an edit uses the stored draft and rejects changes outside the chosen card', async () => {
  const root = fresh();
  const first = await authorWeaveFromChat({ request: 'Create the flow' }, { root, deps: deps(`\`\`\`yaml\n${telegram}\`\`\``) });
  if (!('weave' in first)) throw new Error(first.error);
  const doc = parse(telegram) as { nodes: Array<{ id: string; label?: string }> };
  const [selected, outside] = doc.nodes;
  expect(outside).toBeDefined();
  outside!.label = 'Changed outside';
  const edit = await authorWeaveFromChat({ request: 'Change this card', draftId: first.weave.draftId, nodeId: selected!.id },
    { root, deps: deps(`\`\`\`yaml\n${stringify(doc)}\`\`\``) });
  expect('error' in edit && edit.error).toContain(`node:${outside!.id}`);
  expect('weave' in edit).toBe(false);
  expect(existsSync(join(root, 'graph-author', 'chat-drafts', `${weaveDraftId('Change this card', stringify(doc))}.json`))).toBe(false);
  expect(await authorWeaveFromChat({ request: 'Change it', draftId: first.weave.draftId, nodeId: 'missing' }, { root })).toEqual({ error: 'That card is not in the draft or does not match that name.' });
  const named = await authorWeaveFromChat({ request: 'Change it', draftId: first.weave.draftId, cardName: selected!.id }, { root, deps: deps(`\`\`\`yaml\n${telegram}\`\`\``) });
  expect('weave' in named && named.weave.checks.scope.pass).toBe(true);
  expect(await authorWeaveFromChat({ request: 'Change it', draftId: first.weave.draftId }, { root })).toEqual({ error: 'An edit needs both the draft and the chosen card.' });
});

test('duplicate card names ask for a choice without calling the author', async () => {
  const root = fresh();
  const doc = parse(telegram) as { nodes: Array<{ id: string; label?: string }> };
  doc.nodes[0]!.label = 'Send';
  doc.nodes[1]!.label = 'Send';
  const first = await authorWeaveFromChat({ request: 'Create' }, { root, deps: deps(`\`\`\`yaml\n${stringify(doc)}\`\`\``) });
  if (!('weave' in first)) throw new Error(first.error);
  let called = false;
  const out = await authorWeaveFromChat({ request: 'Change the Send card', draftId: first.weave.draftId, cardName: 'send' },
    { root, deps: { ...deps(''), callLLM: async () => { called = true; return ''; } } });
  expect('error' in out && out.error).toContain('Which card?');
  expect('error' in out && out.error).toContain(doc.nodes[0]!.id);
  expect('error' in out && out.error).toContain(doc.nodes[1]!.id);
  expect('error' in out && out.choice?.nodes.map(node => node.id)).toEqual([doc.nodes[0]!.id, doc.nodes[1]!.id]);
  expect(called).toBe(false);
});

test('the draft route only takes a 20-hex id; the chat retry door runs the same tool body (200 with weave or error)', async () => {
  expect(GRAPH_AUTHOR_DRAFT_ROUTE.exec('/v1/graphs/author/drafts/abc')?.[1]).toBe('abc');
  expect(GRAPH_AUTHOR_DRAFT_ROUTE.test('/v1/graphs/author/drafts/a/b')).toBe(false);
  const root = fresh();
  expect(handleGraphAuthorDraftGet('abc', root).status).toBe(404);
  const prior = getElanousConfigDirOverride();
  setElanousConfigDir(root);
  try {
    const ok = await handleGraphAuthorChatPost(new Request('http://d/v1/graphs/author/chat', { method: 'POST', body: JSON.stringify({ request: '텔레그램 링크를 요약해서 슬랙에', fix: ['schema: x'] }) }), deps(`\`\`\`yaml\n${telegram}\`\`\``));
    const body = await ok.json() as { weave?: { draftId: string; request: string } };
    expect(ok.status).toBe(200);
    expect(body.weave?.request).toBe('텔레그램 링크를 요약해서 슬랙에');
    expect(handleGraphAuthorDraftGet(body.weave!.draftId).status).toBe(200);
    const refused = await handleGraphAuthorChatPost(new Request('http://d/v1/graphs/author/chat', { method: 'POST', body: JSON.stringify({ request: '' }) }), deps('never'));
    expect(await refused.json()).toEqual({ error: 'Request must be 1–4000 characters.' });
    expect((await handleGraphAuthorChatPost(new Request('http://d/x', { method: 'POST', body: '[' }), deps('never'))).status).toBe(400);
  } finally { if (prior) setElanousConfigDir(prior); else resetElanousConfigDir(); }
});
