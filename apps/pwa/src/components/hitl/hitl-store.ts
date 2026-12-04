'use client';
// DESKTOP-HITL-CARD — one shared poll of the open decisions for the whole page (rail badge · Needs you cards · inline tile
// cards · OS notifications): the first subscriber starts it, the last one stops it; visible pages poll faster than hidden
// ones (graphs/policies/desktop-hitl-card.yaml page.poll_*). An answer here closes it on this page at once
// (closeHitlLocally); other pages and devices close on their next poll.
import { useContext, useEffect, useSyncExternalStore } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { listOpenDecisions } from '@/lib/decisions-api';
import { hitlBadgeCount, hitlPagePolicy, workBadgeLine, type HitlDecision } from '@/lib/hitl-card';
import type { DaemonClient } from '@/lib/daemon-client';

type Snapshot = { readonly decisions: readonly HitlDecision[]; readonly loaded: boolean };
let snapshot: Snapshot = { decisions: [], loaded: false };
const listeners = new Set<() => void>();
let client: Pick<DaemonClient, 'fetchResponse'> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let users = 0;
let lastBadge = -1;

function emit(next: Snapshot): void {
  snapshot = next;
  for (const l of listeners) l();
  // The right-panel Work view (?embed=desktop) tells the desktop strip its count (apps/desktop right-panel.ts reads it).
  const count = hitlBadgeCount(next.decisions);
  if (count !== lastBadge && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embed') === 'desktop') console.log(workBadgeLine(count));
  lastBadge = count;
}

async function poll(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!client) return;
  try {
    const decisions = await listOpenDecisions(client) as HitlDecision[];
    const before = new Set(snapshot.decisions.map((d) => d.id));
    if (!snapshot.loaded || decisions.length !== snapshot.decisions.length || decisions.some((d) => !before.has(d.id))) {
      debugLog('hitl.decisions', { open: decisions.length, badge: hitlBadgeCount(decisions) });
    }
    emit({ decisions, loaded: true });
  } catch { /* the daemon may be away — keep the last answer and try again */ }
  if (users > 0) {
    const p = hitlPagePolicy();
    timer = setTimeout(() => void poll(), typeof document !== 'undefined' && document.hidden ? p.pollHiddenMs : p.pollVisibleMs);
  }
}

/** Re-read now (after an answer elsewhere on the page, or when the page comes back to the front). */
export function refreshHitl(): void { void poll(); }

/** Drop a decision on this page the moment it is answered here (the next poll confirms). */
export function closeHitlLocally(id: string): void {
  emit({ ...snapshot, decisions: snapshot.decisions.filter((d) => d.id !== id) });
}

/** Outside a daemon (a bare render · a test without the provider) nothing is polled and nothing is shown. */
export function useHitlDecisions(): Snapshot {
  const c = useContext(DaemonContext)?.client ?? null;
  useEffect(() => {
    if (!c) return;
    client = c;
    users += 1;
    if (users === 1) void poll();
    const onVisible = () => { if (!document.hidden) void poll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      users -= 1;
      document.removeEventListener('visibilitychange', onVisible);
      if (users === 0 && timer) { clearTimeout(timer); timer = null; }
    };
  }, [c]);
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => snapshot, () => snapshot);
}

/** The open decision an Elan's unit waits on — the inline tile card finds its decision by organ ⊕ node. */
export function useHitlDecisionFor(organ: string | null | undefined, node: string | null | undefined): HitlDecision | null {
  const { decisions } = useHitlDecisions();
  if (!organ || !node) return null;
  return decisions.find((d) => d.ask?.organ === organ && d.ask?.node === node) ?? null;
}
