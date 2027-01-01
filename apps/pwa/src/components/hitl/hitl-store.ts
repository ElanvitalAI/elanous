'use client';
// DESKTOP-HITL-CARD — one shared poll of the open decisions for the whole page (rail badge · Needs you cards · inline tile
// cards · OS notifications): the first subscriber starts it, the last one stops it; visible pages poll faster than hidden
// ones (graphs/policies/desktop-hitl-card.yaml page.poll_*). An answer here closes it on this page at once
// (closeHitlLocally); other pages and devices close on their next poll.
import { useContext, useEffect, useSyncExternalStore } from 'react';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { debugLog } from '@/lib/debug';
import { isOwnerDecision, readOpenDecisions } from '@/lib/decisions-api';
import { createGraphApprovalsApi, type GraphApproval } from '@/lib/graph-approvals-api';
import { hitlBadgeCount, hitlPagePolicy, workBadgeLine, type HitlDecision } from '@/lib/hitl-card';
import type { DaemonClient } from '@/lib/daemon-client';

type Snapshot = { readonly decisions: readonly HitlDecision[]; readonly loaded: boolean; readonly headquarters: boolean; readonly past: boolean; readonly approvals: readonly GraphApproval[] };
const EMPTY: Snapshot = { decisions: [], loaded: false, headquarters: false, past: false, approvals: [] };
let snapshot: Snapshot = EMPTY;
/** Answered on this page: a list read that started before the answer must not bring the card back. */
const closed = new Set<string>();
let answersFor: Pick<DaemonClient, 'fetchResponse'> | null = null;
const listeners = new Set<() => void>();
let client: Pick<DaemonClient, 'fetchResponse'> | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let users = 0;
let lastBadge = -1;
// A later read is authoritative, even when an earlier request finishes after it.
let pollSequence = 0;

function emit(next: Snapshot): void {
  snapshot = next;
  for (const l of listeners) l();
  // The right-panel Work view (?embed=desktop) tells the desktop strip its count (apps/desktop right-panel.ts reads it).
  const count = hitlBadgeCount(next.decisions);
  if (count !== lastBadge && typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embed') === 'desktop') console.log(workBadgeLine(count));
  lastBadge = count;
}

/** A run left waiting past the policy's age is not listed or counted; one that says no start time stays. */
const stillWaiting = (items: readonly GraphApproval[]): readonly GraphApproval[] =>
  items.filter((item) => !(Date.now() - Date.parse(item.since) > hitlPagePolicy().approvalMaxAgeMs));

async function poll(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!client) return;
  const asked = client;
  const sequence = ++pollSequence;
  try {
    const read = await readOpenDecisions(asked);
    // The approvals are asked only where the headquarters page shows them; a failed read keeps the last ones.
    const approvals = read.headquarters
      ? await createGraphApprovalsApi({ client: asked }).list(true).then((r) => r.items, () => snapshot.approvals).then(stillWaiting)
      : [];
    if (asked !== client || sequence !== pollSequence) return;
    const decisions = (read.decisions as HitlDecision[]).filter((d) => !closed.has(d.id));
    const before = new Set(snapshot.decisions.map((d) => d.id));
    if (!snapshot.loaded || decisions.length !== snapshot.decisions.length || decisions.some((d) => !before.has(d.id))) {
      debugLog('hitl.decisions', { open: decisions.length, badge: hitlBadgeCount(decisions) });
    }
    emit({ decisions, loaded: true, headquarters: read.headquarters, past: read.past, approvals });
  } catch { /* the daemon may be away — keep the last answer and try again */ }
  if (sequence === pollSequence && users > 0) {
    const p = hitlPagePolicy();
    timer = setTimeout(() => void poll(), typeof document !== 'undefined' && document.hidden ? p.pollHiddenMs : p.pollVisibleMs);
  }
}

/** Re-read now (after an answer elsewhere on the page, or when the page comes back to the front). */
export function refreshHitl(): void { void poll(); }

/** Drop a decision on this page the moment it is answered here (the next poll confirms). */
export function closeHitlLocally(id: string): void {
  closed.add(id);
  emit({ ...snapshot, decisions: snapshot.decisions.filter((d) => d.id !== id) });
}

/** Outside a daemon (a bare render · a test without the provider) nothing is polled and nothing is shown. */
export function useHitlDecisions(): Snapshot {
  const c = useContext(DaemonContext)?.client ?? null;
  useEffect(() => {
    if (!c) return;
    // Another daemon (or signed out): nothing of the last one stays on the screen.
    const another = answersFor !== c;
    if (another) { answersFor = c; closed.clear(); if (snapshot !== EMPTY) emit(EMPTY); }
    client = c;
    users += 1;
    // Another connection is read at once, even while a screen of the last one is still up.
    if (another || users === 1) void poll();
    const onVisible = () => { if (!document.hidden) void poll(); };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    return () => {
      users -= 1;
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      if (users === 0 && timer) { clearTimeout(timer); timer = null; }
    };
  }, [c]);
  // Not even for one frame: what another connection read is never drawn under this one (the effect above resets it too late).
  return useSyncExternalStore((l) => { listeners.add(l); return () => { listeners.delete(l); }; }, () => (c !== null && answersFor === c ? snapshot : EMPTY), () => EMPTY);
}

/** The open decision an Elan's unit waits on — the inline tile card finds its decision by organ ⊕ node. */
export function useHitlDecisionFor(organ: string | null | undefined, node: string | null | undefined): HitlDecision | null {
  const { decisions } = useHitlDecisions();
  if (!organ || !node) return null;
  return decisions.find((d) => d.ask?.organ === organ && d.ask?.node === node) ?? null;
}

/** HQ-MENU — what the «Headquarters» entry and its page show: the owner's open decisions and the waiting approvals. The questions of
 *  headquarters' own graphs are on the page, for operations; the count on the entry is what waits for the owner. */
export function useHeadquarters(): Snapshot & { readonly ownerDecisions: readonly HitlDecision[]; readonly count: number } {
  const state = useHitlDecisions();
  const ownerDecisions = state.decisions.filter(isOwnerDecision);
  return { ...state, ownerDecisions, count: ownerDecisions.length + state.approvals.filter((a) => !a.operations).length };
}
