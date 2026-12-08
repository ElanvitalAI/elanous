// DESKTOP-APPS-FIND-RUN (대표 12-06 18:3x · DESKTOP-SHELL-REDESIGN §5h) — the page side of the desktop «Apps» screen and of the
// apps pinned under Apps in the side menu. Rules = src/maturity/desktop-apps.ts; the catalogue and the install are the
// daemon's (GET /v1/apps/catalog · POST /v1/apps/catalog/<id>/run · src/nexus/apps/app-catalog.ts). Running an app opens it
// in a cell of the chat page (one-shot request · cell-layout.ts requestOpenApp) and pins it under Apps (this device).
// ⛔ Nothing here reads `window` during render (static export · hydration).

import { parse } from 'yaml';
import appsPack from '../../../../graphs/policies/desktop-apps.yaml';
import {
  parseDesktopAppsPolicy,
  pushRecent,
  readRecent,
  type AppCard,
  type AppRow,
  type DesktopAppsPolicy,
  type RecentApp,
} from '../../../../src/maturity/desktop-apps';
import { cellLayoutPolicy, requestOpenApp } from './cell-layout';
import type { DaemonClient } from './daemon-client';

export function loadDesktopAppsPolicy(raw: unknown): DesktopAppsPolicy {
  return parseDesktopAppsPolicy(typeof raw === 'string' ? parse(raw) : raw);
}

export const DESKTOP_APPS: DesktopAppsPolicy = loadDesktopAppsPolicy(appsPack);

/** Fired on this window when the pinned list changes (the side menu reads it again). */
export const RECENT_APPS_EVENT = 'elanous:recent-apps';

type Client = Pick<DaemonClient, 'fetchResponse'>;
type StorageLike = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

export async function searchApps(client: Client, query: string): Promise<AppRow[]> {
  const res = await client.fetchResponse(`/v1/apps/catalog${query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''}`);
  if (!res.ok) throw new Error(`apps catalogue: ${res.status}`);
  const body = (await res.json()) as { rows?: AppRow[] };
  return Array.isArray(body.rows) ? body.rows : [];
}

export interface OpenApp { readonly id: string; readonly name: string; readonly icon: string; readonly entry: string }

export type RunOutcome =
  | { readonly kind: 'opened'; readonly app: AppCard; readonly open: OpenApp; readonly firstRun: boolean }
  | { readonly kind: 'consent'; readonly consent: string; readonly consentKey: string }
  | { readonly kind: 'error'; readonly message: string };

/**
 * Run = install the first time and record it. `accept` = the consentKey of the line the person agreed to (null = not asked
 * yet); when the app changed since, the daemon asks again with the new line.
 */
export async function runApp(client: Client, id: string, accept: string | null): Promise<RunOutcome> {
  let res: Response;
  try {
    res = await client.fetchResponse(`/v1/apps/catalog/${encodeURIComponent(id)}/run`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accept }),
    });
  } catch {
    return { kind: 'error', message: 'Could not reach Elanous on this computer. Try again in a moment.' };
  }
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (res.status === 409 && body?.error === 'consent-required' && typeof body.consent === 'string' && typeof body.consentKey === 'string') return { kind: 'consent', consent: body.consent, consentKey: body.consentKey };
  if (res.status === 404) return { kind: 'error', message: 'This app is no longer available.' };
  if (res.status === 422 && typeof body?.message === 'string') return { kind: 'error', message: body.message };
  if (!res.ok || !body?.open || !body.app) return { kind: 'error', message: 'The app could not start. Try again.' };
  return { kind: 'opened', app: body.app as AppCard, open: body.open as OpenApp, firstRun: body.firstRun === true };
}

/** Camera / microphone the app was allowed (the cell's frame asks for nothing else). */
export function frameAllow(permissions: readonly string[]): string[] {
  return permissions.filter((p) => p === 'camera' || p === 'microphone');
}

export function readRecentApps(storage: StorageLike | null, policy: DesktopAppsPolicy = DESKTOP_APPS): RecentApp[] {
  try { return readRecent(storage?.getItem(policy.recentStorageKey) ?? null, policy.recentMax); } catch { return []; }
}

/**
 * Opens an app the daemon has run: a one-shot request to the chat page (it opens the app in a cell and focuses it), the app
 * goes first in the pinned list, then the page goes to the chat page of the project (none = No project).
 */
export function openAppInCell(open: OpenApp, permissions: readonly string[], deps: {
  readonly storage: StorageLike | null;
  readonly projectId: string | null;
  readonly go: (url: string) => void;
  readonly notify?: () => void;
  readonly policy?: DesktopAppsPolicy;
}): string {
  const policy = deps.policy ?? DESKTOP_APPS;
  requestOpenApp(deps.storage, cellLayoutPolicy(), deps.projectId, { id: open.id, name: open.name, entry: open.entry, allow: frameAllow(permissions) });
  const next = pushRecent(readRecentApps(deps.storage, policy), { id: open.id, name: open.name, icon: open.icon, entry: open.entry }, policy.recentMax);
  try { deps.storage?.setItem(policy.recentStorageKey, JSON.stringify(next)); } catch { /* the pin is a convenience */ }
  deps.notify?.();
  const url = deps.projectId ? `/app/chat/?project=${encodeURIComponent(deps.projectId)}` : '/app/chat/';
  deps.go(url);
  return url;
}

export type RedeemOutcome = { readonly ok: true; readonly app: AppCard | null } | { readonly ok: false; readonly message: string };

/** «Paste a code or link someone shared» → the daemon asks the sharer's relay → the app lands in «Shared with you». */
export async function redeemSharedApp(client: Client, input: string): Promise<RedeemOutcome> {
  let res: Response;
  try {
    res = await client.fetchResponse('/v1/apps/catalog/redeem', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ input }) });
  } catch {
    return { ok: false, message: 'Could not reach Elanous on this computer. Try again in a moment.' };
  }
  const body = (await res.json().catch(() => null)) as { app?: AppCard | null; message?: unknown } | null;
  if (!res.ok) return { ok: false, message: typeof body?.message === 'string' ? body.message : 'This code could not be added.' };
  return { ok: true, app: body?.app ?? null };
}
