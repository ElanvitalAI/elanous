// DESKTOP-HITL-CARD — the page side of «one decision, three surfaces»: the inline tile card and the Work Needs you card
// (HitlCard.tsx), the rail badge and the right-panel Work tab count, and the OS notification while the window is not
// focused. Pure rules here (tests read them directly); numbers = graphs/policies/desktop-hitl-card.yaml `page` (the same
// file the daemon reads for tiers). A decision's tier and surfaces come from the daemon (GET /v1/decisions?status=open).

import { parse } from 'yaml';
import hitlPack from '../../../../graphs/policies/desktop-hitl-card.yaml';
import type { OpenDecision } from './decisions-api';

export interface HitlSurfaces { badge: boolean; os: boolean; push: boolean; telegram: boolean }
export type HitlDecision = OpenDecision & { tier?: string; surfaces?: HitlSurfaces; ask?: { organ: string; node: string } };

export interface HitlPagePolicy { readonly pollVisibleMs: number; readonly pollHiddenMs: number; readonly pulseMs: number; readonly approvalMaxAgeMs: number }

const positiveInt = (value: unknown, field: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error(`desktop-hitl-card: ${field} must be a positive integer`);
  return value;
};

/** The pack as the bundler hands it over: webpack gives the YAML text (asset/source), bun test the parsed object. */
export function parseHitlPagePolicy(raw: unknown): HitlPagePolicy {
  const doc = (typeof raw === 'string' ? parse(raw) : raw) as { version?: unknown; page?: Record<string, unknown> } | null;
  if (!doc || typeof doc !== 'object' || doc.version !== 1) throw new Error('desktop-hitl-card: version must be 1');
  const p = doc.page;
  if (!p || typeof p !== 'object') throw new Error('desktop-hitl-card: page must be a map');
  return { pollVisibleMs: positiveInt(p.poll_visible_ms, 'page.poll_visible_ms'), pollHiddenMs: positiveInt(p.poll_hidden_ms, 'page.poll_hidden_ms'), pulseMs: positiveInt(p.pulse_ms, 'page.pulse_ms'),
    approvalMaxAgeMs: positiveInt(p.approval_max_age_hours, 'page.approval_max_age_hours') * 3_600_000 };
}

let cached: HitlPagePolicy | null = null;
export function hitlPagePolicy(): HitlPagePolicy {
  cached ??= parseHitlPagePolicy(hitlPack);
  return cached;
}

/** A decision with no surfaces from the daemon (an older daemon) is treated as first class: every surface. */
export const surfacesOf = (d: HitlDecision): HitlSurfaces => d.surfaces ?? { badge: true, os: true, push: true, telegram: true };

/** The rail badge / Work tab count: open decisions whose tier earns a badge. */
export function hitlBadgeCount(decisions: readonly HitlDecision[]): number {
  return decisions.filter((d) => surfacesOf(d).badge).length;
}

/** The line the right-panel Work view prints for the desktop strip badge (apps/desktop right-panel.ts reads it). */
export const workBadgeLine = (count: number): string => `elanous-work-badge ${Math.max(0, Math.floor(count))}`;

/** The default option: the recommendation when there is one, else the first option. */
export function defaultChoice(d: Pick<OpenDecision, 'options' | 'recommendation'>): string | null {
  const r = d.recommendation;
  if ('option' in r && d.options.some((o) => o.id === r.option)) return r.option;
  return d.options[0]?.id ?? null;
}

/** «Due in 24 min» · «Due in 2 h 5 min» · «Overdue 3 min» · null without a deadline (English product text). */
export function deadlineLabel(dueAt: string | null | undefined, now: Date): string | null {
  if (!dueAt) return null;
  const due = Date.parse(dueAt);
  if (!Number.isFinite(due)) return null;
  const minutes = Math.round((due - now.getTime()) / 60_000);
  const span = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
  if (minutes < 0) return `Overdue ${span(-minutes)}`;
  if (minutes === 0) return 'Due now';
  return `Due in ${span(minutes)}`;
}

/** The OS notification plan: show the new open decisions that earn one (only while the window is not focused), close the
 *  ones that are no longer open. `shown` = the ids that have a notification up. */
export function osNotificationPlan(decisions: readonly HitlDecision[], shown: ReadonlySet<string>, focused: boolean): { show: HitlDecision[]; close: string[] } {
  const open = new Set(decisions.map((d) => d.id));
  return {
    show: focused ? [] : decisions.filter((d) => surfacesOf(d).os && !shown.has(d.id)),
    close: [...shown].filter((id) => !open.has(id)),
  };
}

/** Where a decision opens: its organ's Work board when it is an Elan ask, else Home (its «Needs you» list). */
export function decisionHref(d: HitlDecision): string {
  return d.ask ? `/work?organ=${encodeURIComponent(d.ask.organ)}&decision=${encodeURIComponent(d.id)}` : `/home?decision=${encodeURIComponent(d.id)}`;
}
