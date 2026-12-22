// CANVAS-CHAT-TO-CANVAS — «채팅에서 말하면 캔버스가 그려진다» end to end on the production pieces (no shadow mode).
// The chat entry is the chat runtime's real turn (runChatTurnStreaming — what ChatPanel calls) over the daemon's own router
// (routeRequest · /v1/prompt/stream → the core `author_weave` tool → the author engine); only the LLM is the test fake at
// its boundary (the chat model asks for `author_weave` · the author model answers with the scenario fixture). The card is
// the block that turn produced. The canvas side goes through the PWA's real NexusClient over the same router: the draft
// door the editor's ?weaveDraft= open reads, and the v2 apply door Save calls. The person's clicks themselves (card link →
// editor route → canvas → Save) are driven in a DOM by apps/pwa/src/components/chat/chat-to-canvas.dom.test.tsx.
// A second pass per line starts with an earlier version already active: the canvas opens it as the base and apply makes a
// new version (a diff, not a blind overwrite). Edge = refusals and the one retry (engine seam).
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getActiveGraphVersion, listActiveGraphVersions } from '../../../graph-runner/graph-publish.js';
import { authorWeaveFromChat, readWeaveDraft, type WeaveDraftCard } from '../../../graph-v2/author/chat-weave.js';
import { AUTHOR_SCENARIOS, SEEDS, fakeReplies, readFixture } from '../../../graph-v2/author/scenarios.js';
import { handleGraphAuthorDraftGet } from '../../../nexus/api/graph-author-handler.js';
import { routeRequest } from '../../../nexus/api/http-server.js';
import { createDevProxyRuntimeRef } from '../../../nexus/api/admin-dev-proxy.js';
import { DaemonSessionHistory } from '../../../boot/daemon-runtime.js';
import { toolSurface } from '../../../boot/daemon-tools/index.js';
import { runChatTurnStreaming } from '../../../../apps/pwa/src/lib/chat-runtime.js';
import { DaemonClient } from '../../../../apps/pwa/src/lib/daemon-client.js';
import { createNexusClient } from '../../../../apps/pwa/src/nexus/client.js';
import { applyV2Draft, openChatDraft } from '../../../../apps/pwa/src/components/workflows/graph-v2-session.js';
import { getElanousConfigDirOverride, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { parse as parseYaml, stringify } from 'yaml';
import type { SimWorldScenario } from '../types.js';

/** The chat line's scenarios: a person types one line (no base graph · no selection). */
export const CHAT_SCENARIOS = AUTHOR_SCENARIOS.filter(s => !s.base && !s.scope);

// The author examples also exercise invalid drafts. For the apply path, supply a model answer
// with an explicit consent step before each unguarded external action (#46058).
const approvals = new Map([
  ['morning-market-brief', 'notify'], ['webhook-code-approve-notify', 'transform'],
  ['youtube-keyword-pdf', 'post'], ['image-gen-pdf-publish', 'publish'],
  ['weekly-report-mail', 'mail'], ['retry-then-human', 'notify'],
  ['n8n-import-attachment', 'send'], ['sketch-image-summary', 'reply'],
]);

function chatFixture(scenario: typeof CHAT_SCENARIOS[number]): string {
  const yaml = readFixture(scenario.fixture);
  const target = approvals.get(scenario.id);
  if (!target) return yaml;
  const doc = parseYaml(yaml);
  const id = `approve-${target}`;
  if (doc.entry === target) doc.entry = id;
  for (const edge of doc.edges) {
    if (edge.to === target) edge.to = id;
    for (const key of Object.keys(edge.map ?? {})) if (edge.map[key] === target) edge.map[key] = id;
  }
  if (doc.policy?.hitl) doc.policy.hitl.push(id);
  doc.nodes.push({ id, type: 'hitl', hitl: { options: [{ key: 'y', exit: 'approved' }, { key: 'N', exit: 'rejected', default: true }] } });
  doc.edges.push({ from: id, on: 'outcome', map: { approved: target, rejected: 'done' } });
  return stringify(doc);
}

export interface ChatCanvasRun { scenario: string; seed: number; turnToolCalled: boolean; card: boolean; applicable: boolean; drawn: boolean; unappliedBefore: boolean; applied: boolean; ok: boolean; why?: string }

const fakeDeps = (replies: readonly string[]) => {
  let calls = 0;
  // 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
  return { deps: { callLLM: async () => replies[Math.min(calls++, replies.length - 1)]!, existingIds: () => new Set<string>(), maxAttempts: 1 }, calls: () => calls };
};

const DAEMON = 'http://daemon.chat-to-canvas.sim';
const TOKEN = 'chat-to-canvas-owner';
/** The chat line marker the fake chat model answers with an `author_weave` call (a person asking for a Weave). */
const ASK = '위브 만들어 줘';
const FAKE_ENV = ['ELANOUS_TEST_FAKE_LLM', 'ELANOUS_TEST_FAKE_LLM_AS_PROVIDER', 'ELANOUS_TEST_FAKE_LLM_RESPONSE', 'ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES', 'ELANOUS_TEST_FAKE_LLM_TOOL_CALL'] as const;

/** One test-universe daemon: its real router behind fetch for DAEMON (the chat stream · the draft door · the v2 doors). */
async function withDaemon<T>(root: string, fakeAuthorReply: string, request: string, fn: () => Promise<T>): Promise<T> {
  const prior = getElanousConfigDirOverride();
  const env = Object.fromEntries(FAKE_ENV.map(k => [k, process.env[k]]));
  const originalFetch = globalThis.fetch;
  // The canvas door (v2 read · apply) takes the operator gate of «run»: the owner's own daemon has the operator area on.
  writeFileSync(join(root, 'config.json'), JSON.stringify({ operator: { enabled: true } }));
  setElanousConfigDir(root);
  process.env.ELANOUS_TEST_FAKE_LLM = '1';
  process.env.ELANOUS_TEST_FAKE_LLM_AS_PROVIDER = '1';
  process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = fakeAuthorReply;
  delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE_RULES;
  process.env.ELANOUS_TEST_FAKE_LLM_TOOL_CALL = JSON.stringify({ when: ASK, name: 'author_weave', args: { request } });
  const opts = { metaApi: { history: new DaemonSessionHistory({ diskDir: join(root, 'sessions') }), bearerToken: TOKEN, toolCwd: root, toolSurface: toolSurface('chat') } } as never;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(DAEMON)) return originalFetch(input, init);
    const req = input instanceof Request ? input : new Request(url, init);
    return (await routeRequest(req, opts, { requestIP: () => ({ address: '127.0.0.1' }) } as never, null, createDevProxyRuntimeRef()))
      ?? new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
  }) as typeof fetch;
  try { return await fn(); } finally {
    globalThis.fetch = originalFetch;
    for (const k of FAKE_ENV) { if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
    if (prior) setElanousConfigDir(prior); else resetElanousConfigDir();
  }
}

/** One chat line in one test-universe root: the chat runtime's real turn → its weave_draft block → the canvas's draft open
 *  and apply through the PWA client. `stored` = a version of the same graph already active before the chat. */
export async function runChatToCanvas(scenario: typeof CHAT_SCENARIOS[number], seed: number, root: string, stored?: string): Promise<ChatCanvasRun & { baseWasStored?: boolean; newHash?: boolean }> {
  const base = { scenario: scenario.id, seed, turnToolCalled: false, card: false, applicable: false, drawn: false, unappliedBefore: false, applied: false };
  return withDaemon(root, fakeReplies(chatFixture(scenario), seed)[0]!, scenario.request, async () => {
    const canvas = createNexusClient({ baseUrl: DAEMON, token: TOKEN, timeoutMs: 0 });
    let storedHash: string | null = null;
    if (stored) storedHash = (await applyV2Draft(canvas, null, stored, 'earlier version')).response.hash;
    const turn = await runChatTurnStreaming(`${scenario.request} — ${ASK}`, {
      client: new DaemonClient({ baseUrl: DAEMON, token: TOKEN, provider: '' }), sessionId: `chat-to-canvas-${scenario.id}-${seed}`, provider: '', setSessionId: () => {},
    } as never);
    const blocks = turn.message.blocks ?? [];
    const turnToolCalled = blocks.some(b => b.kind === 'tool_use' && (b as { name?: string }).name === 'author_weave');
    const card = blocks.find((b): b is Extract<typeof b, { kind: 'weave_draft' }> => b.kind === 'weave_draft')?.draft;
    if (!card) return { ...base, turnToolCalled, ok: false, why: `no card from the chat turn: ${blocks.map(b => b.kind).join(',')}` };
    const id = card.graphId;
    const activeBefore = id ? getActiveGraphVersion(id, root) : null;
    const unappliedBefore = !!id && (stored ? activeBefore?.activeVersion === storedHash : activeBefore === null);
    // The editor's ?weaveDraft= open: the kept draft opens as an unapplied session (base = the stored version if any).
    const opened = await openChatDraft(canvas, card.draftId);
    const drawn = !!opened && opened.draftYaml === card.draftYaml && (parseYaml(opened.draftYaml) as { nodes?: unknown[] }).nodes?.length === card.nodeCount && card.nodeCount > 0;
    const baseWasStored = stored ? opened?.session?.hash === storedHash && opened.session.baseYaml !== card.draftYaml : opened?.session?.hash === null;
    let applied = false;
    let newHash = false;
    if (card.applicable && id && opened) {
      const result = await applyV2Draft(canvas, opened.session, opened.draftYaml, `chat: ${card.request}`);
      const after = getActiveGraphVersion(id, root);
      applied = after !== null && result.session.baseYaml === card.draftYaml;
      newHash = !!after && after.activeVersion !== storedHash && after.activeVersion === result.session.hash;
    }
    const ok = turnToolCalled && card.applicable && drawn && unappliedBefore && applied && baseWasStored && (!stored || newHash);
    return { ...base, turnToolCalled, card: true, applicable: card.applicable, drawn, unappliedBefore, applied, baseWasStored, newHash, ok,
      ...(ok ? {} : { why: card.applicable ? `tool=${turnToolCalled} drawn=${drawn} before=${unappliedBefore} base=${baseWasStored} applied=${applied} new=${newHash}` : card.reasons.join('; ') }) };
  });
}

/** Seeds through the chat entry = one-reply fixture variants (0 plain fence · 1 prose around a re-serialized fence); the
 *  engine's own one-retry variant (seed 2) is the author scenarios' (CANVAS-CHAT-AUTHOR). Each line also runs once with
 *  an earlier version of the same graph already active (the canvas opens it as the base → [적용] = a diff, new version). */
export const CHAT_SEEDS = SEEDS.filter(seed => seed !== 2);
export async function runChatToCanvasSeeds(): Promise<{ total: number; pass: number; runs: ChatCanvasRun[] }> {
  const runs: ChatCanvasRun[] = [];
  for (const scenario of CHAT_SCENARIOS) {
    for (const seed of CHAT_SEEDS) {
      const root = mkdtempSync(join(tmpdir(), 'chat-to-canvas-'));
      try { runs.push(await runChatToCanvas(scenario, seed, root)); } finally { rmSync(root, { recursive: true, force: true }); }
    }
    const root = mkdtempSync(join(tmpdir(), 'chat-to-canvas-stored-'));
    const fixture = chatFixture(scenario);
    const earlier = fixture.replace(/purpose: ([^}\n]+)/, 'purpose: earlier $1');
    try { runs.push({ ...await runChatToCanvas(scenario, 0, root, earlier), seed: -1 }); } finally { rmSync(root, { recursive: true, force: true }); }
  }
  return { total: runs.length, pass: runs.filter(r => r.ok).length, runs };
}

/** Edges: a failed draft is a red card (never applied) · «고쳐 줘» carries the reasons once · same answer = same draft ·
 *  unknown/malformed draft ids are 404 · an over-long line is refused before the engine runs. */
export async function runChatToCanvasEdges(root: string): Promise<Record<string, boolean>> {
  const bad = fakeDeps(['[invalid']);
  const failed = await authorWeaveFromChat({ request: '텔레그램 링크를 요약해서 슬랙에' }, { root, deps: bad.deps });
  const red = 'weave' in failed ? failed.weave : null;
  const prompts: string[] = [];
  const telegram = readFixture('telegram-link-to-slack.yaml');
  const fixed = await authorWeaveFromChat({ request: '텔레그램 링크를 요약해서 슬랙에', fix: red?.reasons ?? [] },
    { root, deps: { callLLM: async (prompt: string) => { prompts.push(prompt); return `\`\`\`yaml\n${telegram}\`\`\``; }, existingIds: () => new Set<string>(), maxAttempts: 1 } });
  const green: WeaveDraftCard | null = 'weave' in fixed ? fixed.weave : null;
  const again = await authorWeaveFromChat({ request: '텔레그램 링크를 요약해서 슬랙에', fix: red?.reasons ?? [] },
    { root, deps: { callLLM: async () => `\`\`\`yaml\n${telegram}\`\`\``, existingIds: () => new Set<string>(), maxAttempts: 1 } });
  const files = readdirSync(join(root, 'graph-author', 'chat-drafts')).filter(f => f.endsWith('.json'));
  const tooLong = await authorWeaveFromChat({ request: 'x'.repeat(4001) }, { root, deps: bad.deps });
  return {
    redCard: !!red && !red.applicable && red.checks.schema.pass === false && red.reasons.length > 0,
    retryCarriesReasons: !!green && green.applicable && prompts.some(p => p.includes('Fix these validation failures:') && red!.reasons.some(r => p.includes(r))),
    cardKeepsOwnLine: green?.request === '텔레그램 링크를 요약해서 슬랙에',
    sameAnswerSameDraft: 'weave' in again && again.weave.draftId === green?.draftId && files.filter(f => f.startsWith(green!.draftId)).length === 1,
    unknownId404: handleGraphAuthorDraftGet('0'.repeat(20), root).status === 404,
    malformedId404: handleGraphAuthorDraftGet('../../etc', root).status === 404 && readWeaveDraft('ABC', root) === null,
    tooLongRefused: 'error' in tooLong && bad.calls() === 2,
    nothingApplied: Object.keys(listActiveGraphVersions(root)).length === 0,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'CANVAS-CHAT-TO-CANVAS', title: 'A chat line draws a Weave draft card, opens on the canvas, applies only through the canvas door',
    async run(ctx) {
      const result = await runChatToCanvasSeeds();
      ctx.recorder.event('chat-to-canvas.seeds', { total: result.total, pass: result.pass, failed: result.runs.filter(r => !r.ok).map(r => `${r.scenario}#${r.seed}: ${r.why}`) });
      return result.total > 0 && result.pass === result.total ? { ok: true } : { ok: false, diff: `${result.pass}/${result.total} chat lines reached the canvas` };
    } },
  { id: 'CANVAS-CHAT-TO-CANVAS-EDGE', title: 'Red card, one retry with reasons, same draft once, 404 ids, long line refused, nothing applied',
    async run(ctx) {
      const root = mkdtempSync(join(tmpdir(), 'chat-to-canvas-edge-'));
      try {
        const edges = await runChatToCanvasEdges(root);
        ctx.recorder.event('chat-to-canvas.edges', edges);
        const failed = Object.entries(edges).filter(([, v]) => !v).map(([k]) => k);
        return failed.length ? { ok: false, diff: `edges failed: ${failed.join(', ')}` } : { ok: true };
      } finally { rmSync(root, { recursive: true, force: true }); }
    } },
];
