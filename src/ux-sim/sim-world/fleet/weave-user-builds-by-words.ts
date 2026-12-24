// WEAVE-USER-BUILDS-BY-WORDS (0.4.27 · P0) — one sentence gives a draft weave with two or more
// Elans, Play runs it at no cost, and one press makes it live. C2: the card shows what it will
// cost and which accounts it uses before that press. E1: a draft that would send, pay or delete
// stops at the person — authoring refuses it, the canvas apply refuses it, and a doored draft
// still pauses in Play until the person says yes.
import { authorWeaveFromChat, readWeaveDraft } from '../../../graph-v2/author/chat-weave.js';
import { previewWeaveLive } from '../../../graph-v2/author/live-preview.js';
import { handleWeavePlay } from '../../../nexus/api/weave-play-api.js';
import { handleGraphsV2 } from '../../../nexus/api/graphs-v2-api.js';
import { pinActiveGraph } from '../../../graph-v2/author/apply-history.js';
import type { SimWorldScenario } from '../types.js';

const doc = (id: string, purpose: string, nodes: string, edges: string): string => `apiVersion: elanous.dev/graph/v2
graph:
  id: ${id}
  version: 1.0.0
  layer: flow
  purpose: '${purpose}'
loop:
  root: workflow
  stage: live
  trigger:
    events: [chat.message.link]
entry: fetch
nodes:
  - { id: fetch, type: extract, requires: extract.item@1, with: { url: "$input.url" } }
${nodes}
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
  - { from: fetch, on: outcome, map: { ok: summary, fail: failed } }
${edges}
  - { from: polish, on: outcome, map: { ok: done, fail: failed } }
terminal: [done, failed]
`;

// C1 — two Elans, each naming the account it uses and its per-run cost.
const elans = (id: string): string => `  - id: summary
    type: agent
    account: llm-main
    costUsd: 0.02
    why: 'the page did not summarize'
  - id: polish
    type: agent
    account: codex-credits
    costUsd: 0.01
    why: 'the note did not polish'
`.replace('${id}', id);
const elanEdges = '  - { from: summary, on: outcome, map: { ok: polish, fail: failed } }\n';

// E1 — a draft that would send: a notify to a channel that is not the owner is an external
// effect, so it must stop at a person behind an approve door.
const sendElans = `  - id: summary
    type: agent
    account: llm-main
    costUsd: 0.02
    why: 'the page did not summarize'
  - id: polish
    type: agent
    account: codex-credits
    costUsd: 0.01
    why: 'the note did not polish'
`;
const sendNodes = (door: boolean): string => `${sendElans}${door ? `  - id: approve-send
    type: hitl
    hitl: { options: [{ key: y, exit: approved }, { key: N, exit: rejected, default: true }] }
` : ''}  - { id: notify, type: notify, requires: notify.channel@1, with: { to: team, channel: team, text: '요약 노트' } }
`;
const sendEdges = (door: boolean): string => door
  ? '  - { from: summary, on: outcome, map: { ok: approve-send, fail: failed } }\n  - { from: approve-send, on: outcome, map: { approved: notify, rejected: done } }\n  - { from: notify, on: outcome, map: { ok: polish, fail: failed } }\n'
  : '  - { from: summary, on: outcome, map: { ok: notify, fail: failed } }\n  - { from: notify, on: outcome, map: { ok: polish, fail: failed } }\n';

// Play assumptions travel as a parsed simkit-assumptions/v1 doc (never a YAML string).
const assumptions = (id: string, seed: number) => ({
  apiVersion: 'elanous.dev/simkit-assumptions/v1',
  graph: id,
  default: '기본',
  sets: [{
    name: '기본',
    seed,
    trigger: { url: 'https://example.test/post/1' },
    llm: 'stub',
    stubs: {
      'extract.item@1': { result: { title: '한 게시물', text: '읽을 만한 세 줄' } },
      'notify.channel@1': { ok: true, result: { ok: true } },
    },
  }],
});

const api = async <T>(method: string, path: string, body: unknown, root: string): Promise<T> => {
  const req = new Request(`file://${path}`, { method, body: JSON.stringify(body) });
  const res = method === 'POST' && path.endsWith('/play')
    ? await handleWeavePlay(method, path, req, { root })
    : await handleGraphsV2(method, path, req, { root });
  return await res.json() as T;
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-USER-BUILDS-BY-WORDS',
  title: 'One sentence gives a draft weave with two or more Elans, Play runs it at no cost, and one press makes it live',
  async run(ctx) {
    const root = ctx.universeRoot;
    const twoElanId = `weave-live-two-elans-${ctx.seed}`;
    const sendId = `weave-live-send-note-${ctx.seed}`;
    const results: Record<string, boolean> = {};

    // C1 — one sentence gives a draft weave with two or more Elans.
    const draftYaml = doc(twoElanId, 'One sentence: read a link, summarize it, and polish the short note', elans(twoElanId), elanEdges);
    const answer = await authorWeaveFromChat(
      { request: '링크를 읽어 두 엘란이 요약하고 다듬는 위브를 한 줄로 지어줘' },
      { root, deps: { callLLM: async () => `\`\`\`yaml\n${draftYaml}\n\`\`\`` } },
    );
    if (!('weave' in answer)) return { ok: false, diff: `two-Elan authoring failed: ${JSON.stringify(answer).slice(0, 300)}` };
    const card = answer.weave;
    results.c1Draft = card.applicable === true
      && card.nodeCount >= 5
      && card.nodes.filter(n => n.type === 'agent').length >= 2
      && card.graphId === twoElanId;

    // C2 — the person sees what it will cost and which accounts it uses before the first live run.
    const reopened = readWeaveDraft(card.draftId, root);
    if (!reopened) return { ok: false, diff: `draft ${card.draftId} not found under the run root` };
    const preview = previewWeaveLive(reopened.draftYaml);
    results.c2Card = card.live?.costUsd === 0.03
      && card.live?.accounts.join(',') === 'codex-credits,llm-main'
      && card.live?.missing.length === 0
      && preview.costUsd === card.live.costUsd
      && preview.accounts.join(',') === card.live.accounts.join(',');

    // C1 — Play runs it at no cost.
    const play = await api<{ ok: boolean; error?: string; play?: { status?: string; costUsd?: number; llmCalls?: { live?: number }; outputs?: Array<{ contract?: string }> } }>(
      'POST', `/v1/graphs/${twoElanId}/play`,
      { yaml: card.draftYaml, universe: 'sim', assumptions: assumptions(twoElanId, ctx.seed) }, root);
    results.c1Play = play.ok === true
      && play.play?.status === 'done'
      && play.play.costUsd === 0
      && play.play.llmCalls?.live === 0;

    // C1 — one press makes it live (the canvas apply door is a person's press).
    const base = doc(twoElanId, 'One sentence: read a link, summarize it, and polish the short note', '  - { id: summary, type: gate }\n  - { id: polish, type: gate }\n', '  - { from: summary, on: outcome, map: { ok: polish, fail: failed } }\n');
    const apply = await api<{ ok: boolean; issues?: Array<{ check?: string }>; active?: { yaml?: string } }>(
      'POST', `/v1/graphs/${twoElanId}/v2/apply`,
      { baseYaml: base, nextYaml: card.draftYaml, why: 'WEAVE-USER-BUILDS-BY-WORDS scene press' }, root);
    const active = pinActiveGraph(twoElanId, { root });
    results.c1Press = apply.ok === true && active?.yaml === card.draftYaml;

    // E1 — a draft that would send stops at the person, three ways.
    const undoorYaml = doc(sendId, 'One sentence: read a link and post the note to the team channel', sendNodes(false), sendEdges(false));
    const refused = await authorWeaveFromChat(
      { request: '링크를 읽어 팀 채널에 노트를 올리는 위브를 한 줄로 지어줘' },
      { root, deps: { callLLM: async () => `\`\`\`yaml\n${undoorYaml}\n\`\`\`` } },
    );
    results.e1Author = 'weave' in refused && refused.weave.applicable === false;

    const refusedApply = await api<{ ok: boolean; issues?: Array<{ check?: string }> }>(
      'POST', `/v1/graphs/${sendId}/v2/apply`,
      { baseYaml: undoorYaml, nextYaml: undoorYaml, why: 'undoor apply must refuse' }, root);
    results.e1Apply = refusedApply.ok === false;

    const dooredYaml = doc(sendId, 'One sentence: read a link and post the note to the team channel', sendNodes(true), sendEdges(true));
    const doored = await authorWeaveFromChat(
      { request: '링크를 읽어 승인 뒤 팀 채널에 노트를 올리는 위브를 한 줄로 지어줘' },
      { root, deps: { callLLM: async () => `\`\`\`yaml\n${dooredYaml}\n\`\`\`` } },
    );
    if (!('weave' in doored) || doored.weave.applicable !== true) {
      return { ok: false, diff: `doored draft refused: ${JSON.stringify(doored).slice(0, 300)}` };
    }
    const sent = await api<{ ok: boolean; error?: string; play?: { status?: string; outputs?: Array<{ contract?: string }> } }>(
      'POST', `/v1/graphs/${sendId}/play`,
      { yaml: doored.weave.draftYaml, universe: 'sim', assumptions: assumptions(sendId, ctx.seed) }, root);
    results.e1Play = sent.ok === true
      && sent.play?.status === 'needs-human'
      && !(sent.play.outputs ?? []).some(o => o.contract === 'notify.channel@1');

    const all = Object.values(results).every(Boolean);
    ctx.recorder.event('weave built by words', { ...results, all, seed: ctx.seed });
    if (!all) return { ok: false, diff: `WEAVE-USER-BUILDS-BY-WORDS red: ${JSON.stringify(results)}` };
    return { ok: true };
  },
}];