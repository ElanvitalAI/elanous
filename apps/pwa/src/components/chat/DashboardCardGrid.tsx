'use client';

import { useMemo, useState } from 'react';
import { changeDashboardSymbol, dashboardCardGrid, DASHBOARD_GRID_COLUMNS, type DashboardGridCard } from '../../../../../src/domains/chat-card';
import type { ChatMessage } from '@/lib/chat-runtime';

export function DashboardCardGrid({ messages }: { messages: ChatMessage[] }) {
  const extracted = useMemo(() => {
    const cards: unknown[] = [];
    const errors: string[] = [];
    const identities = new Map<unknown, string>();
    for (const message of messages) {
      if (message.role !== 'assistant') continue;
      const text = [message.text, ...(message.blocks ?? []).flatMap(block => block.kind === 'text' && block.text !== message.text ? [block.text] : [])].join('\n');
      let ordinal = 0;
      for (const match of text.matchAll(/```chat-card[ \t]*\r?\n([\s\S]*?)\r?\n```/g)) {
        const identity = `${message.id}:${ordinal++}`;
        let value: unknown;
        try { value = JSON.parse(match[1]!); } catch { errors.push('card: invalid JSON'); continue; }
        if (!value || typeof value !== 'object' || !('placement' in value) || !value.placement || typeof value.placement !== 'object' || !('zone' in value.placement) || value.placement.zone !== 'dashboard') continue;
        const checked = dashboardCardGrid([value]);
        if (checked.ok) { cards.push(value); identities.set(checked.cards[0]!.card.data, identity); } else errors.push(checked.reason);
      }
    }
    const result = dashboardCardGrid(cards);
    return { cards: result.ok ? result.cards : [], errors, identities };
  }, [messages]);
  const [symbols, setSymbols] = useState<Record<string, string>>({});
  if (!extracted.cards.length && !extracted.errors.length) return null;
  const ids = extracted.cards.map(item => extracted.identities.get(item.card.data)!);
  const cards: DashboardGridCard[] = extracted.cards.map((item, i) => ({ ...item, symbol: symbols[ids[i]!] }));
  return <aside aria-label="Dashboard cards" className="shrink-0 border-t p-2">
    {extracted.errors.map((reason, i) => <p role="alert" key={i}>Invalid dashboard card: {reason}</p>)}
    <div data-dashboard-card-grid style={{ display: 'grid', gridTemplateColumns: `repeat(${DASHBOARD_GRID_COLUMNS}, minmax(0, 1fr))`, gap: '0.5rem' }}>
      {cards.map((item, i) => <section key={ids[i]} data-dashboard-card={item.card.kind} data-dashboard-width={item.width} data-refresh-sec={item.card.placement?.refreshSec} style={{ gridColumn: `span ${item.width}`, minWidth: 0 }} className="rounded border p-2">
        <strong>{String(item.card.data.title ?? item.card.kind)}</strong>
        <label className="block">Symbol <input aria-label={`Symbol ${i + 1}`} value={item.symbol ?? ''} onChange={event => {
          const updated = changeDashboardSymbol(cards, i, event.target.value);
          setSymbols(Object.fromEntries(updated.flatMap((card, index) => card.symbol === undefined ? [] : [[ids[index]!, card.symbol]])));
        }} /></label>
      </section>)}
    </div>
  </aside>;
}
