import { expect, test } from 'bun:test';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simCli } from '../../in-process-cli.js';
import { simWorldScenarios } from './chat-action-timeline-wired.js';
import type { ChatBlock } from '../../../../apps/pwa/src/lib/chat-runtime';

const requirePwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = requirePwa('react') as { createElement: (component: unknown, props: object) => unknown };
const { renderToStaticMarkup } = requirePwa('react-dom/server') as { renderToStaticMarkup: (element: unknown) => string };
const viewModule = '../../../../apps/pwa/src/components/chat/ChatMessage.tsx';
const { ChatMessageView } = await import(viewModule);
const blocks = [
  { kind: 'tool_use', id: 'a', name: 'read', status: 'done' },
  { kind: 'tool_use', id: 'b', name: 'search', status: 'running' },
  { kind: 'tool_use', id: 'c', name: 'write', status: 'error' },
] as const;
function render(items: readonly ChatBlock[]) {
  return renderToStaticMarkup(createElement(ChatMessageView, { message: { id: 'm', role: 'assistant', text: '', timestamp: 0, blocks: [...items] } }));
}
test('three consecutive tools render a timeline with three statuses', () => {
  const html = render(blocks);
  expect((html.match(/data-elanous-work-timeline=/g) ?? []).length).toBe(1);
  expect((html.match(/data-elanous-timeline-line=/g) ?? []).length).toBe(3);
  for (const status of ['done', 'running', 'error']) expect(html).toContain(`data-elanous-tool-status="${status}"`);
});
test('single tool remains a pill', () => {
  const html = render([blocks[0]]);
  expect(html).toContain('data-elanous-block-kind="tool_use"');
  expect(html).not.toContain('data-elanous-work-timeline=');
});
test('separated groups preserve order and browser captures become thumbnails', () => {
  const html = render([
    { ...blocks[0], browser: { capture: 'data:image/png;base64,AA==' } }, blocks[1],
    { kind: 'text', text: 'separator' }, blocks[2],
    { kind: 'text', text: 'next separator' }, blocks[0], blocks[1],
  ]);
  expect((html.match(/data-elanous-work-timeline=/g) ?? []).length).toBe(2);
  expect((html.match(/data-elanous-block-kind="tool_use"/g) ?? []).length).toBe(1);
  expect(html).toContain('src="data:image/png;base64,AA=="');
  expect(html.indexOf('separator')).toBeLessThan(html.indexOf('data-elanous-block-kind="tool_use"'));
  expect(html.indexOf('data-elanous-block-kind="tool_use"')).toBeLessThan(html.indexOf('next separator'));
});
test('all three scenes run through the isolated tree CLI for three seeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'chat-timeline-cli-'));
  try {
    for (const scene of simWorldScenarios) for (const seed of [1, 2, 3]) {
      const runId = `${scene.id.toLowerCase()}-${seed}`;
      const result = await simCli(['sim', 'world', 'run', 'desktop', '--only', scene.id, '--seed', String(seed), '--run-id', runId],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
      expect(result.exitCode).toBe(0);
      const summary = JSON.parse(readFileSync(join(root, 'sim-world', runId, 'summary.json'), 'utf8'));
      expect(summary.ok).toBe(true);
      expect(summary.scenarios.map((row: { scenario: string; verdict: string }) => [row.scenario, row.verdict])).toEqual([[scene.id, 'pass']]);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 300_000);

test('registered scenes use the real renderer and observer for three seeds', async () => {
  const pack = readFileSync(new URL('../../worlds/packs/desktop/chat-action-timeline-wired.yaml', import.meta.url), 'utf8');
  const expectations = JSON.parse(readFileSync(new URL('../../worlds/expect/desktop/chat-action-timeline-wired.json', import.meta.url), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['CHAT-TIMELINE-WIRED', 'CHAT-TIMELINE-SINGLE-PILL', 'CHAT-TIMELINE-EVENT']);
  for (const scene of simWorldScenarios) {
    expect(pack).toContain(`id: ${scene.id}`);
    expect(expectations.entries[`desktop/${scene.id}`]?.expect).toBe('green');
    for (const seed of [1, 2, 3]) {
      const events: unknown[] = [];
      const outcome = await scene.run({ seed, recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
      expect(outcome).toEqual({ ok: true });
      expect(events).toHaveLength(1);
    }
  }
});
