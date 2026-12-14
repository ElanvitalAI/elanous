import { expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DashboardCardGrid } from './DashboardCardGrid';
import nextConfig from '../../../next.config';
import { simWorldScenarios } from '../../../../../src/ux-sim/sim-world/desktop/DESKTOP-DASHBOARD-CARD-GRID';
import { resolveSimKitPackRef } from '../../../../../src/ux-sim/simkit/pack-ref';
import { loadSimWorldPack, SIM_WORLD_PACK_ROOT } from '../../../../../src/ux-sim/sim-world/kernel';
import { readSimWorldExpectTable } from '../../../../../src/ux-sim/sim-world/expect-load';
import { join, resolve } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { formatChatCard, CHAT_CARD_CONTRACT, type ChatCard } from '../../../../../src/domains/chat-card';

test('webpack loads dashboard policy as text and preserves existing graph policies', () => {
  const config = { module: { rules: [] as Array<{ test: RegExp; type: string }> } };
  nextConfig.webpack!(config as never, {} as never);
  const rule = config.module.rules.find(rule => rule.test.test('/repo/src/domains/chat-card.policy.yaml'));
  expect(rule?.type).toBe('asset/source');
  expect(rule?.test.test('/repo/graphs/policies/pane-split.yaml')).toBe(true);
  expect(rule?.test.test('/repo/src/domains/other.policy.yaml')).toBe(false);
});

test('Next webpack compiles the dashboard policy into its actual text', async () => {
  const pwaRequire = createRequire(resolve('apps/pwa/package.json'));
  const webpack = pwaRequire('next/dist/compiled/webpack/bundle5')().webpack;
  const output = mkdtempSync(resolve('.dashboard-webpack-'));
  const policy = resolve('src/domains/chat-card.policy.yaml');
  try {
    const entry = join(output, 'entry.mjs');
    writeFileSync(entry, `import policy from ${JSON.stringify(policy)} with { type: 'text' }; export default policy;`);
    const config = nextConfig.webpack!({ mode: 'development', target: 'node', entry,
      output: { path: output, filename: 'policy.cjs', library: { type: 'commonjs2' } }, module: { rules: [] } } as never, {} as never);
    await new Promise<void>((resolveBuild, rejectBuild) => {
      webpack(config, (error: Error | null, stats: { hasErrors(): boolean; toString(options: object): string }) => {
        if (error) rejectBuild(error);
        else if (stats.hasErrors()) rejectBuild(new Error(stats.toString({ all: false, errors: true })));
        else resolveBuild();
      });
    });
    const module = { exports: {} };
    runInNewContext(readFileSync(join(output, 'policy.cjs'), 'utf8'), { module, exports: module.exports });
    expect((module.exports as { default: unknown }).default).toBe(readFileSync(policy, 'utf8'));
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('the registered desktop shard runs its green expectation through the real grid', async () => {
  const ref = 'desktop/DESKTOP-DASHBOARD-CARD-GRID';
  expect(resolveSimKitPackRef(ref)).toEqual({ ref, world: 'desktop', scenes: ['DESKTOP-DASHBOARD-CARD-GRID'], kind: 'shard' });
  const row = loadSimWorldPack('desktop', SIM_WORLD_PACK_ROOT).scenarios.find(row => row.id === 'DESKTOP-DASHBOARD-CARD-GRID');
  expect(row?.module).toBe('src/ux-sim/sim-world/desktop/DESKTOP-DASHBOARD-CARD-GRID.ts');
  expect(readSimWorldExpectTable(join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json')).entries[ref]?.expect).toBe('green');
  const events: unknown[] = [];
  const result = await simWorldScenarios[0]!.run({ recorder: { event: (_name: string, data: unknown) => events.push(data) } } as never);
  expect(result).toEqual({ ok: true });
  expect(events).toEqual([{ order: true, widths: true, refresh: true, linked: true, rendered: true, invalid: true }]);
});

const base = { card: CHAT_CARD_CONTRACT, kind: 'pr-status', version: 1 as const, source: { adapters: ['github'], at: 'now' }, actions: [],
  data: { number: 1, title: 'PR', url: 'https://example.com', state: 'open', head: { sha: '0123456789abcdef' },
    stages: ['review', 'checks', 'queue', 'merge'].map(id => ({ id, state: 'pending' })), links: [] } };
test('dashboard UI orders cards and delivers input to its group only', () => {
  const placements = [
    { size: 's', linkGroup: 'a' }, { size: 'm', linkGroup: 'b' }, { size: 'l', linkGroup: 'a' },
    { size: 'wide' }, { size: 's', linkGroup: 'a', pinned: true },
  ];
  const text = placements.map(placement => formatChatCard({ ...base, placement: { zone: 'dashboard', ...placement } } as ChatCard)).join('\n');
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<DashboardCardGrid messages={[{ id: 'm', role: 'assistant', text, timestamp: 0 }]} />); });
  const sections = tree.root.findAllByType('section');
  expect(sections.map(el => el.props['data-dashboard-width'])).toEqual([1, 1, 2, 3, 4]);
  let inputs = tree.root.findAllByType('input');
  act(() => inputs[0]!.props.onChange({ target: { value: 'ABC' } }));
  inputs = tree.root.findAllByType('input');
  expect(inputs.map(el => el.props.value)).toEqual(['ABC', 'ABC', '', 'ABC', '']);
  act(() => tree.unmount());
});


test('a small card occupies one policy column even without a wide card', () => {
  const text = formatChatCard({ ...base, placement: { zone: 'dashboard', size: 's' } } as ChatCard);
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<DashboardCardGrid messages={[{ id: 'small', role: 'assistant', text, timestamp: 0 }]} />); });
  expect(tree.root.findByProps({ 'data-dashboard-card-grid': true }).props.style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))');
  expect(tree.root.findByType('section').props.style.gridColumn).toBe('span 1');
  act(() => tree.unmount());
});

test('keeps a symbol on its card when an earlier pinned card arrives', () => {
  const first = formatChatCard({ ...base, placement: { zone: 'dashboard', size: 's' } } as ChatCard);
  const second = formatChatCard({ ...base, data: { ...base.data, title: 'Pinned' }, placement: { zone: 'dashboard', size: 'm', pinned: true } } as ChatCard);
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<DashboardCardGrid messages={[{ id: 'first', role: 'assistant', text: first, timestamp: 0 }]} />); });
  act(() => tree.root.findByType('input').props.onChange({ target: { value: 'ABC' } }));
  act(() => tree.update(<DashboardCardGrid messages={[{ id: 'first', role: 'assistant', text: first, timestamp: 0 }, { id: 'second', role: 'assistant', text: second, timestamp: 1 }]} />));
  expect(tree.root.findAllByType('input').map(el => el.props.value)).toEqual(['', 'ABC']);
  act(() => tree.unmount());
});

test('shows a one-line reason for malformed dashboard placement and ignores user cards', () => {
  const bad = formatChatCard({ ...base, placement: { zone: 'dashboard', refreshSec: 'bad' } } as unknown as ChatCard);
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<DashboardCardGrid messages={[{ id: 'a', role: 'assistant', text: bad, timestamp: 0 }, { id: 'u', role: 'user', text: bad, timestamp: 1 }]} />); });
  const alerts = tree.root.findAllByProps({ role: 'alert' });
  expect(alerts).toHaveLength(1);
  expect(alerts[0]!.children.join('')).toBe('Invalid dashboard card: placement.refreshSec');
  act(() => tree.unmount());
});


test('reports malformed card JSON on one line', () => {
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<DashboardCardGrid messages={[{ id: 'invalid-json', role: 'assistant', text: '```chat-card\n{broken\n```', timestamp: 0 }]} />); });
  expect(tree.root.findByProps({ role: 'alert' }).children.join('')).toBe('Invalid dashboard card: card: invalid JSON');
  act(() => tree.unmount());
});

test('reads the assistant body even when non-text blocks exist', () => {
  const text = formatChatCard({ ...base, placement: { zone: 'dashboard', size: 's' } } as ChatCard);
  let tree!: ReactTestRenderer;
  act(() => { tree = create(<DashboardCardGrid messages={[{ id: 'mixed', role: 'assistant', text, timestamp: 0, blocks: [{ kind: 'thinking', text: 'working' }] } as never]} />); });
  expect(tree.root.findAllByType('section')).toHaveLength(1);
  act(() => tree.unmount());
});
