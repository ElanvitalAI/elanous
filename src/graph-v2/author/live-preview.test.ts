// WEAVE-USER-BUILDS-BY-WORDS — C2: the person sees what it will cost and which accounts it uses
// before the first live run. The draft card carries the declared live plan of its Elans: the
// per-run `costUsd` each agent node estimates, added up, and the distinct `account`s they use.
import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { previewWeaveLive } from './live-preview.js';
import { authorWeaveFromChat } from './chat-weave.js';

// A one-sentence draft of two Elans — each agent names the account it uses and its per-run cost.
const TWO_ELANS = `apiVersion: elanous.dev/graph/v2
graph:
  id: weave-live-two-elans
  version: 1.0.0
  layer: flow
  purpose: 'One sentence: read a link, summarize it, and polish the short note'
loop:
  root: workflow
  stage: live
  trigger:
    events: [chat.message.link]
entry: fetch
nodes:
  - { id: fetch, type: extract, requires: extract.item@1, with: { url: "$input.url" } }
  - id: summary
    type: agent
    account: llm-main
    costUsd: 0.02
    why: 'the page did not summarize'
  - id: polish
    type: agent
    account: codex-credits
    costUsd: 0.01
    why: 'the note did not polish'
  - { id: done, type: gate }
  - { id: failed, type: gate }
edges:
  - { from: fetch, on: outcome, map: { ok: summary, fail: failed } }
  - { from: summary, on: outcome, map: { ok: polish, fail: failed } }
  - { from: polish, on: outcome, map: { ok: done, fail: failed } }
terminal: [done, failed]
`;

test('previewWeaveLive adds up the per-run cost each Elan declares and lists the accounts it uses', () => {
  const preview = previewWeaveLive(TWO_ELANS);
  expect(preview.elans).toBe(2);
  expect(preview.costUsd).toBe(0.03);
  expect(preview.accounts).toEqual(['codex-credits', 'llm-main']);
  expect(preview.missing).toEqual([]);
});

test('an Elan that stays silent (no account, no costUsd) is flagged — never guessed', () => {
  const silent = TWO_ELANS
    .replace('    account: llm-main\n', '')
    .replace('    costUsd: 0.02\n', '');
  const preview = previewWeaveLive(silent);
  expect(preview.elans).toBe(2);
  expect(preview.costUsd).toBe(0.01);
  expect(preview.accounts).toEqual(['codex-credits']);
  expect(preview.missing).toEqual([{ node: 'summary', account: null, costUsd: null }]);
});

test('a text that is not a weave (or not YAML at all) previews as nothing live', () => {
  const empty = { elans: 0, costUsd: 0, accounts: [], missing: [] };
  expect(previewWeaveLive('')).toEqual(empty);
  expect(previewWeaveLive('not: [a weave')).toEqual(empty);
  expect(previewWeaveLive('apiVersion: elanous.dev/graph/v2\ngraph: { id: x }\nnodes: []\n')).toEqual(empty);
});

test('the chat card carries the live preview — the person sees cost and accounts before the first live run', async () => {
  const root = mkdtempSync(join(tmpdir(), 'weave-live-preview-'));
  try {
    const answer = await authorWeaveFromChat(
      { request: '링크를 읽어 두 엘란이 요약하고 다듬는 위브를 한 줄로 지어줘' },
      { root, deps: { callLLM: async () => `\`\`\`yaml\n${TWO_ELANS}\n\`\`\`` } },
    );
    if (!('weave' in answer)) throw new Error(`authoring failed: ${JSON.stringify(answer).slice(0, 300)}`);
    expect(answer.weave.applicable).toBe(true);
    expect(answer.weave.live).toEqual({ elans: 2, costUsd: 0.03, accounts: ['codex-credits', 'llm-main'], missing: [] });
    // The kept draft previews the same when it is read back (the canvas re-opens it by id).
    const preview = previewWeaveLive(answer.weave.draftYaml);
    expect(preview.costUsd).toBe(answer.weave.live!.costUsd);
    expect(preview.accounts).toEqual(answer.weave.live!.accounts);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});