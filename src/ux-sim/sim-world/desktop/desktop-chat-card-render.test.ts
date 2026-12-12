import { describe, expect, test } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHAT_CARD_CONTRACT, CHAT_CARD_FENCE, formatChatCard, type ChatCard, type PrStatusData } from '../../../domains/chat-card';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './desktop-chat-card-render.js';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: object) => unknown };
const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const { ChatMessageView } = await import(viewModule);

const SAMPLE_CARD: ChatCard<PrStatusData> = {
  card: CHAT_CARD_CONTRACT,
  kind: 'pr-status',
  version: 1,
  data: {
    number: 44706,
    title: 'Add chat-card@1 renderer',
    url: 'https://github.com/acme/elanous/pull/44706',
    state: 'open',
    head: { sha: '0123456789abcdef', ref: 'feat/chat-card' },
    stages: [
      { id: 'review', state: 'pass', detail: 'round 1' },
      { id: 'checks', state: 'pending', detail: '1/2' },
      { id: 'queue', state: 'skip' },
      { id: 'merge', state: 'pending' },
    ],
    links: [
      { label: 'link.pr', href: 'https://github.com/acme/elanous/pull/44706' },
      { label: 'link.checks', href: 'https://github.com/acme/elanous/pull/44706/checks' },
    ],
    note: 'waiting on CI checks',
  },
  source: { adapters: ['github'], at: '2026-12-09T20:40:00.000Z' },
  actions: [
    { id: 'open-pr', kind: 'open', label: 'action.open-pr', href: 'https://github.com/acme/elanous/pull/44706' },
  ],
};

function renderAnswer(text: string): string {
  return renderToStaticMarkup(createElement(ChatMessageView, {
    message: { id: 'm-card', role: 'assistant', text, timestamp: Date.parse('2026-12-09T20:40:00.000Z') },
  }));
}

describe('desktop/DESKTOP-CHAT-CARD-RENDER', () => {
  test('renders pr-status card (title, stage chips, links) from ```chat-card fence', () => {
    const html = renderAnswer(`Here is the PR:\n\n${formatChatCard(SAMPLE_CARD)}\n`);
    expect(html).toContain('data-elanous-chat-card="pr-status"');
    expect(html).toContain('Add chat-card@1 renderer');
    expect(html).toContain('data-elanous-pr-stage="review"');
    expect(html).toContain('data-elanous-pr-stage="checks"');
    expect(html).toContain('data-elanous-pr-stage="queue"');
    expect(html).toContain('data-elanous-pr-stage="merge"');
    expect(html).toContain('https://github.com/acme/elanous/pull/44706');
    expect(html).not.toContain('language-chat-card');
  });

  test('the same user-supplied card stays raw in text and text blocks', () => {
    const text = formatChatCard(SAMPLE_CARD);
    for (const blocks of [undefined, [{ kind: 'text', text }]]) {
      const html = renderToStaticMarkup(createElement(ChatMessageView, {
        message: { id: 'user-card', role: 'user', text, blocks, timestamp: 0 },
      }));
      expect(html).toContain('<pre');
      expect(html).toContain('language-chat-card');
      expect(html).toContain('&quot;card&quot;');
      expect(html).toContain('Add chat-card@1 renderer');
      expect(html).not.toContain('data-elanous-chat-card=');
      expect(html).not.toContain('data-elanous-pr-stage=');
      expect(html).not.toContain('data-elanous-chat-card-reason=');
    }
  });

  test('falls back to raw code block + one-line reason when required fields are missing', () => {
    const incomplete = {
      card: CHAT_CARD_CONTRACT,
      kind: 'pr-status',
      version: 1,
      data: { number: 44706, state: 'open' },
      source: { adapters: ['github'], at: '2026-12-09T20:40:00.000Z' },
      actions: [],
    };
    const html = renderAnswer(`\`\`\`${CHAT_CARD_FENCE}\n${JSON.stringify(incomplete)}\n\`\`\``);
    expect(html).not.toContain('data-elanous-chat-card="pr-status"');
    expect(html).toContain('language-chat-card');
    expect(html).toContain('data-elanous-chat-card-reason=');
  });

  test('keeps raw code block when kind is not in the registry', () => {
    const unknown = {
      card: CHAT_CARD_CONTRACT,
      kind: 'unregistered-kind',
      version: 1,
      data: { title: 'Unknown' },
      source: { adapters: ['custom'], at: '2026-12-09T20:40:00.000Z' },
      actions: [],
    };
    const html = renderAnswer(`\`\`\`${CHAT_CARD_FENCE}\n${JSON.stringify(unknown)}\n\`\`\``);
    expect(html).not.toContain('data-elanous-chat-card=');
    expect(html).not.toContain('data-elanous-chat-card-reason=');
    expect(html).toContain('language-chat-card');
  });

  test('falls back safely with one-line reason on malformed JSON without throwing', () => {
    const html = renderAnswer(`\`\`\`${CHAT_CARD_FENCE}\n{not valid json\n\`\`\``);
    expect(html).not.toContain('data-elanous-chat-card=');
    expect(html).toContain('language-chat-card');
    expect(html).toContain('data-elanous-chat-card-reason=');
  });

  test('sim scenario runs cleanly across 3 seeds and matches shard pack/expect files', async () => {
    const pack = readFileSync(new URL('../../worlds/packs/desktop/desktop-chat-card-render.yaml', import.meta.url), 'utf8');
    const expectations = JSON.parse(readFileSync(new URL('../../worlds/expect/desktop/desktop-chat-card-render.json', import.meta.url), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(pack).toContain('id: DESKTOP-CHAT-CARD-RENDER');
    expect(expectations.entries['desktop/DESKTOP-CHAT-CARD-RENDER']?.expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: Array<{ name: string; data: unknown }> = [];
      const outcome = await simWorldScenarios[0]!.run({ seed, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
      expect(outcome).toEqual({ ok: true });
      expect(events).not.toEqual([]);
    }
  });

  test('U1: isolated CLI sim world run desktop --only DESKTOP-CHAT-CARD-RENDER passes for 3 seeds', async () => {
    const root = mkdtempSync(join(tmpdir(), 'chat-card-render-'));
    try {
      for (const seed of [1, 2, 3]) {
        const runId = `chat-card-${seed}`;
        const result = await simCli(
          ['sim', 'world', 'run', 'desktop', '--only', 'DESKTOP-CHAT-CARD-RENDER', '--seed', String(seed), '--run-id', runId],
          { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 },
        );
        expect(result.exitCode).toBe(0);
        const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
        expect(summary.ok).toBe(true);
        expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([['DESKTOP-CHAT-CARD-RENDER', 'pass']]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000);
});

const validCard = JSON.stringify(SAMPLE_CARD);
function renderCard(raw: string): string {
  return renderAnswer(`\`\`\`${CHAT_CARD_FENCE}\n${raw}\n\`\`\``);
}

describe("chat-card unsafe input", () => {
  test("rejects a javascript URL and retains the fenced source", () => {
    const card = JSON.parse(validCard);
    card.data.url = "javascript:alert(1)";
    const html = renderCard(JSON.stringify(card));
    expect(html).toContain("Invalid chat-card:");
    expect(html).toContain("data.url");
    expect(html).toContain("<pre");
    expect(html).not.toContain('href="javascript:');
  });
  test("invalid JSON gets a reason and the original code", () => {
    const html = renderCard('{broken');
    expect(html).toContain("Invalid chat-card: invalid JSON");
    expect(html).toContain('{broken');
    expect(html).toContain('<pre');
  });
});
