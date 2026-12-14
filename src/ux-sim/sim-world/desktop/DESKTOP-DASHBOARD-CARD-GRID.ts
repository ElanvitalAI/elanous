import { CHAT_CARD_CONTRACT, DASHBOARD_REFRESH_SEC, dashboardCardGrid, changeDashboardSymbol } from '../../../domains/chat-card';
import policyText from '../../../domains/chat-card.policy.yaml' with { type: 'text' };
import { parse as parseYaml } from 'yaml';
const policy = parseYaml(policyText) as { widths: Record<'s' | 'm' | 'l' | 'wide', number> };
import type { SimWorldScenario } from '../types.js';
import { createRequire } from 'node:module';
const pwa = createRequire(new URL('../../../../apps/pwa/package.json', import.meta.url));
const { createElement } = pwa('react');
const { act, create } = pwa('react-test-renderer');
const componentPath = '../../../../apps/pwa/src/components/chat/DashboardCardGrid';
const { DashboardCardGrid } = await import(componentPath);

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'DESKTOP-DASHBOARD-CARD-GRID', title: 'Dashboard card placement and linking', async run(ctx) {
    const base = { card: CHAT_CARD_CONTRACT, kind: 'pr-status', version: 1, source: { adapters: ['github'], at: 'now' }, actions: [],
      data: { number: 1, title: 'PR', url: 'https://example.com', state: 'open', head: { sha: '0123456789abcdef' },
        stages: ['review', 'checks', 'queue', 'merge'].map(id => ({ id, state: 'pending' })), links: [] } };
    const sizes = ['s', 'm', 'l', 'wide', 's'] as const;
    const cards = sizes.map((size, i) => ({ ...base, placement: { zone: 'dashboard', size, pinned: i === sizes.length - 1,
      refreshSec: i === 0 ? DASHBOARD_REFRESH_SEC.min - 1 : i === sizes.length - 1 ? DASHBOARD_REFRESH_SEC.max + 1 : DASHBOARD_REFRESH_SEC.default, linkGroup: 'stocks' } }));
    const result = dashboardCardGrid(cards);
    if (!result.ok) return { ok: false, reason: result.reason, diff: result.reason };
    const linked = changeDashboardSymbol(result.cards, 0, 'ABC');
    const invalid = dashboardCardGrid([null]);
    const text = cards.map(card => `\`\`\`chat-card\n${JSON.stringify(card)}\n\`\`\``).join('\n');
    let tree: any;
    act(() => { tree = create(createElement(DashboardCardGrid, { messages: [{ id: 'sim', role: 'assistant', text, timestamp: 0 }] })); });
    const sections = tree.root.findAllByType('section');
    const widths = sections.map((section: any) => section.props['data-dashboard-width']);
    const refresh = sections.map((section: any) => section.props['data-refresh-sec']);
    act(() => tree.root.findAllByType('input')[0].props.onChange({ target: { value: 'ABC' } }));
    const symbols = tree.root.findAllByType('input').map((input: any) => input.props.value);
    act(() => tree.unmount());
    const malformed = { ...base, placement: { zone: 'dashboard', refreshSec: 'bad' } };
    const malformedText = `\`\`\`chat-card\n${JSON.stringify(malformed)}\n\`\`\``;
    act(() => { tree = create(createElement(DashboardCardGrid, { messages: [{ id: 'invalid', role: 'assistant', text: malformedText, timestamp: 0 }] })); });
    const alerts = tree.root.findAllByProps({ role: 'alert' });
    const errorLine = alerts.length === 1 ? alerts[0].children.join('') : '';
    act(() => tree.unmount());
    act(() => { tree = create(createElement(DashboardCardGrid, { messages: [{ id: 'invalid-json', role: 'assistant', text: '```chat-card\n{broken\n```', timestamp: 0 }] })); });
    const jsonAlerts = tree.root.findAllByProps({ role: 'alert' });
    const jsonErrorLine = jsonAlerts.length === 1 ? jsonAlerts[0].children.join('') : '';
    act(() => tree.unmount());
    const checks = {
      order: result.cards[0]?.card.placement?.pinned === true && result.cards.slice(1).map(c => c.card.placement?.size).join(',') === sizes.slice(0, -1).join(','),
      widths: result.cards.every(c => c.width === policy.widths[c.card.placement!.size!]),
      refresh: result.cards[0]?.card.placement?.refreshSec === DASHBOARD_REFRESH_SEC.max && result.cards[1]?.card.placement?.refreshSec === DASHBOARD_REFRESH_SEC.min,
      linked: linked.every(c => c.symbol === 'ABC'),
      rendered: widths.join(',') === [policy.widths.s, policy.widths.s, policy.widths.m, policy.widths.l, policy.widths.wide].join(',') && refresh[0] === DASHBOARD_REFRESH_SEC.max && symbols.every((symbol: string) => symbol === 'ABC'),
      invalid: !invalid.ok && !/[\r\n]/.test(invalid.reason) && errorLine === 'Invalid dashboard card: placement.refreshSec' && jsonErrorLine === 'Invalid dashboard card: card: invalid JSON',
    };
    ctx.recorder.event('dashboard.card.grid', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : { ok: false, reason: 'dashboard grid mismatch', diff: JSON.stringify(checks) };
  },
}];
