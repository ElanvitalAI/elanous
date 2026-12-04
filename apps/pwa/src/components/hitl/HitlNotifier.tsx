'use client';
// DESKTOP-HITL-CARD — the OS notification surface: while the window is not focused, an open decision whose tier earns
// `os` (graphs/policies/desktop-hitl-card.yaml — first class) raises one system notification, tagged by its decision id;
// when the decision closes anywhere the notification is taken down. Clicking it brings the window back on the decision.
// The desktop app's renderer maps the Web Notification to the OS one; the phone's away case is the web push transport.
// Not mounted inside the right-panel Work view (?embed=desktop) — one window, one notifier.
import { useEffect, useRef } from 'react';
import { debugLog } from '@/lib/debug';
import { decisionHref, osNotificationPlan } from '@/lib/hitl-card';
import { useHitlDecisions } from './hitl-store';

export function HitlNotifier() {
  const { decisions, loaded } = useHitlDecisions();
  const shown = useRef(new Map<string, Notification>());
  useEffect(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') void Notification.requestPermission().catch(() => undefined);
  }, []);
  useEffect(() => {
    if (!loaded || typeof window === 'undefined' || typeof Notification === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('embed') === 'desktop') return;
    const focused = document.visibilityState === 'visible' && document.hasFocus();
    const plan = osNotificationPlan(decisions, new Set(shown.current.keys()), focused);
    for (const id of plan.close) { shown.current.get(id)?.close(); shown.current.delete(id); }
    if (Notification.permission !== 'granted') return;
    for (const d of plan.show) {
      try {
        const n = new Notification(`Needs you · ${d.title}`.slice(0, 120), { body: `${d.options.map((o) => o.label).join(' · ')}${d.dueAt ? ` — due ${new Date(d.dueAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}`, tag: `decision-${d.id}`, requireInteraction: true });
        n.onclick = () => { window.focus(); window.location.assign(`/app${decisionHref(d)}`); n.close(); };
        shown.current.set(d.id, n);
        debugLog('hitl.os-notification', { decision: d.id, tier: d.tier ?? 'untagged' });
      } catch { /* a platform without notifications — the badge and the card still show it */ }
    }
  }, [decisions, loaded]);
  return null;
}
