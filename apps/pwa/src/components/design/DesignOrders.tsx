'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DaemonClient } from '@/lib/daemon-client';
import { withProject } from '@/lib/design/design-project';
import { useWords } from '@/lib/screen-words';

type Order = { id: string; state: string; began?: string; previous?: string; boardId?: string };
type Client = Pick<DaemonClient, 'fetchResponse'>;

const BUTTON = 'rounded border border-border px-2 py-1 text-sm disabled:opacity-50';
const LOOK_AGAIN_MS = 5_000; // Source: a design takes minutes (atelier orders, 12-24); one light read every five seconds shows the end soon enough
const local = (at: string) => { const date = new Date(at); return Number.isNaN(date.getTime()) ? '' : date.toLocaleString(); };

export function DesignOrdersView({ orders, busy, error, onRetry }: { orders: readonly Order[]; busy: boolean; error: string; onRetry: (id: string) => void }) {
  const t = useWords();
  const retried = new Set(orders.map(order => order.previous).filter(Boolean));
  return <div data-el="design.orders" className="space-y-1 text-sm">
    {error && <p role="alert">{t(error)}</p>}
    {orders.map(order => <div key={order.id} data-el="design.order" className="flex flex-wrap items-center gap-2">
      {order.state === 'stopped' ? retried.has(order.id) ? <span>{t('Stopped. It was made again.')}</span>
        : <><span>{t('Stopped. Make it again?')}</span><button type="button" className={BUTTON} disabled={busy} onClick={() => onRetry(order.id)}>{t('Make it again')}</button></>
        : order.state === 'running' || order.state === 'queued' ? <span>{t('Making your design.')}</span>
        : order.state === 'done' && order.boardId ? <Link className="underline underline-offset-4" href={withProject(`/design/board?id=${encodeURIComponent(order.boardId)}`)}>{t('Open the draft')}</Link>
        : order.state === 'failed' ? <span>{t('Design could not be made.')}</span>
        : <span>{t('Order status is not known.')}</span>}
      {order.began && <time dateTime={order.began} className="text-muted-foreground">{local(order.began)}</time>}
    </div>)}
  </div>;
}

/** Reading and refreshing never order a design; only explicit button handlers send a start or retry. */
export function DesignOrders({ client, boardId }: { client: Client; boardId: string }) {
  const t = useWords();
  const [orders, setOrders] = useState<Order[]>([]);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const locked = useRef(false);
  const call = useCallback(async (body: Record<string, string>) => {
    const response = await client.fetchResponse(withProject(`/v1/design/boards/${encodeURIComponent(boardId)}`), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const value = await response.json() as { ok?: boolean; reason?: string; orders?: Order[] };
    if (!response.ok || value.ok !== true) throw new Error(value.reason || 'Order status is not known.');
    return value;
  }, [client, boardId]);
  const refresh = useCallback(async () => {
    try { const value = await call({ action: 'design-order-list' }); if (!Array.isArray(value.orders)) throw new Error('Order status is not known.'); setOrders(value.orders); setError(''); }
    catch { setError('Order status is not known.'); }
  }, [call]);
  useEffect(() => { void refresh(); }, [refresh]);
  const making = orders.some(order => order.state === 'running' || order.state === 'queued');
  useEffect(() => {
    if (!making) return;
    const timer = setInterval(() => void refresh(), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [making, refresh]);
  const send = async (body: Record<string, string>) => {
    if (locked.current) return;
    locked.current = true; setBusy(true); setError('');
    try { await call(body); await refresh(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Order status is not known.'); }
    finally { locked.current = false; setBusy(false); }
  };
  return <section aria-label={t('Design orders')} className="space-y-2 rounded-lg border p-4">
    <label className="flex flex-col gap-1 text-sm">{t('Describe your design')} <input className="rounded border border-border bg-background px-2 py-1" value={ask} onChange={event => setAsk(event.target.value)} /></label>
    <button type="button" className={BUTTON} disabled={busy || !ask.trim()} onClick={() => void send({ action: 'design-order-start', ask: ask.trim() })}>{t('Make design')}</button>
    {' '}<button type="button" className={BUTTON} disabled={busy} onClick={() => void refresh()}>{t('Refresh orders')}</button>
    <DesignOrdersView orders={orders} busy={busy} error={error} onRetry={id => void send({ action: 'design-order-retry', orderId: id })} />
  </section>;
}
