// DESKTOP-HOME-FIRST-SCREEN — the pure part of the desktop Home (내부 문서 `DESKTOP-EXPERIENCE` §4): the summary
// line, the health strip, the «Goes to … — reason» hint and the subscription meter rows, computed from what the daemon
// answered (GET /v1/desktop/home · GET /v1/usage · the session store · /v1/projects). No React here; tests read it directly.
// Nothing is invented: a panel whose source failed says so, and a missing source is not counted as «nothing».

/** The four status words and their theme tokens (DESKTOP-THEME-BRAND-POLISH defines --status-*; the rest is a fallback). */
export const STATUS_COLOR = {
  running: 'var(--status-running, var(--primary))',
  need: 'var(--status-need, var(--destructive))',
  ok: 'var(--status-ok, var(--primary))',
  idle: 'var(--status-idle, var(--muted-foreground))',
} as const;
export type StatusWord = keyof typeof STATUS_COLOR;

export interface HomeCard {
  id: string;
  title: string;
  why: string;
  options: { id: string; label: string }[];
  recommended: string | null;
  irreversible: boolean;
}
export interface HomeWork {
  id: string;
  kind: 'worker' | 'elan' | 'organ';
  title: string;
  step: string;
  body: string;
  since: string;
  needsYou: boolean;
  sessionId?: string | null;
  /** DESKTOP-ORGAN-WATCH-VIEW — the Work view route for this row (organs). */
  watch?: string;
}
/** DESKTOP-NOTICED-CROSS-PROJECT — one suggestion: a memory from another project, with where it came from and why. */
export interface HomeNoticed {
  id: string;
  title: string;
  proposal: string;
  category: 'decision' | 'failure' | 'artifact';
  matchedTerms: string[];
  sourceProject: { name: string };
  targetProject: { name: string; id: string | null };
  evidence: { source: string; excerpt: string };
}
type Panel<T> = { source: string | null; ok: boolean; items: T[]; total: number; error?: string; cell?: string };
export interface HomeBody {
  ok: true;
  at: string;
  needsYou: Panel<HomeCard> & { otherOpen?: number };
  working: { workers: Panel<HomeWork>; elans: Panel<HomeWork>; organs?: Panel<HomeWork> };
  noticed: Panel<HomeNoticed>;
}

export interface UsageRow {
  provider: string;
  account: string;
  subscription: { status: 'available'; remainingPercent: number; resetsInMs?: number | null } | { status: 'unavailable'; reason?: string };
}

export function greeting(hour: number): string {
  if (hour < 5) return 'Working late.';
  if (hour < 12) return 'Good morning.';
  if (hour < 18) return 'Good afternoon.';
  return 'Good evening.';
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Working now = workers and Elans in one list, newest first. */
export function workingNow(body: HomeBody): HomeWork[] {
  return [...body.working.workers.items, ...body.working.elans.items, ...(body.working.organs?.items ?? [])]
    .sort((a, b) => (Date.parse(b.since) || 0) - (Date.parse(a.since) || 0));
}

/** Panels whose source could not be read — they are shown as «could not load», not as empty. */
export function failedSources(body: HomeBody): string[] {
  const panels = [body.needsYou, body.noticed, body.working.workers, body.working.elans, ...(body.working.organs ? [body.working.organs] : [])];
  return panels.filter((panel) => !panel.ok && panel.source).map((panel) => panel.source as string);
}

/** «3 things are moving. 2 need a decision from you. Nothing is broken.» */
export function summaryLine(body: HomeBody, healthWarnings: number): string {
  const moving = workingNow(body).length;
  const decisions = body.needsYou.total;
  const workUnknown = !body.working.workers.ok || !body.working.elans.ok;
  const decisionsUnknown = !body.needsYou.ok;
  if (moving === 0 && decisions === 0 && healthWarnings === 0 && !workUnknown && !decisionsUnknown) return 'Nothing is running. Tell Elanous what to do.';
  const parts = [
    workUnknown ? 'Some activity could not be checked.' : moving === 0 ? 'Nothing is moving.' : `${plural(moving, 'thing is', 'things are')} moving.`,
    decisionsUnknown ? 'Decisions could not be checked.' : decisions === 0 ? 'Nothing needs you.' : `${plural(decisions, 'needs', 'need')} a decision from you.`,
    healthWarnings === 0 ? 'Nothing is broken.' : `${plural(healthWarnings, 'thing needs', 'things need')} a look.`,
  ];
  return parts.join(' ');
}

export interface HealthItem {
  id: string;
  label: string;
  status: StatusWord;
}

export type HomeReach = 'loading' | 'answered' | 'refused';

/** The health strip: Elanous itself · each subscription that reports a window · panels that could not load.
 *  No answer yet is loading, not a failure. Only a refused connection is the red line. */
export function healthStrip(body: HomeBody | null, usage: UsageRow[] | null, lowPercent: number, reach: HomeReach = 'answered'): HealthItem[] {
  const daemon: HealthItem = reach === 'loading'
    ? { id: 'daemon', label: 'Looking at what is going on…', status: 'idle' }
    : reach === 'refused' || (reach === 'answered' && !body)
      ? { id: 'daemon', label: 'Can\'t reach Elanous', status: 'need' }
      : { id: 'daemon', label: 'Elanous is running', status: 'ok' };
  const items: HealthItem[] = [daemon];
  for (const row of subscriptionRows(usage)) {
    items.push({ id: `sub-${row.name}`, label: `${row.name} ${row.percent}% left`, status: row.percent < lowPercent ? 'need' : 'ok' });
  }
  const failed = body ? failedSources(body) : [];
  if (failed.length > 0) items.push({ id: 'sources', label: `${plural(failed.length, 'panel', 'panels')} could not load`, status: 'need' });
  return items;
}

export const healthWarnings = (items: HealthItem[]): number => items.filter((item) => item.status === 'need').length;

const PROVIDER_NAMES: Record<string, string> = { codex: 'Codex', claude: 'Claude', anthropic: 'Claude', grok: 'Grok', openrouter: 'OpenRouter', zai: 'Z.ai', gemini: 'Gemini', agy: 'Gemini' };

/** Subscription windows that report a remaining share — one row per account («Codex», «Codex 2»). */
export function subscriptionRows(usage: UsageRow[] | null): { name: string; percent: number }[] {
  if (!usage) return [];
  return usage.flatMap((row) => {
    if (row.subscription.status !== 'available' || !Number.isFinite(row.subscription.remainingPercent)) return [];
    const base = PROVIDER_NAMES[row.provider] ?? row.provider;
    // The daemon labels accounts by number only (never a name or e-mail) — «Codex 2» when there are several.
    const number = (row.account ?? '').replace(/\D+/g, '');
    const name = number ? `${base} ${number}` : base;
    return [{ name, percent: Math.max(0, Math.min(100, Math.round(row.subscription.remainingPercent))) }];
  });
}

export interface RouteProject { id: string; name: string }
export interface RouteSession { id?: string; projectId?: string; updatedAt: string }

/** Only link an observed conversation, never a capsule or stale fanout identifier. */
export function workSession(item: HomeWork, sessions: RouteSession[]): string | null {
  return item.sessionId && sessions.some((session) => session.id === item.sessionId) ? item.sessionId : null;
}
export interface RouteHint { projectId: string | null; label: string; reason: string }

/** Where a Home message goes when the person did not pick: the project of the newest conversation from the last
 *  `recentMs`, else a plain chat. A pick always wins. Structured facts only (no reading of the text). */
export function routeHint(
  projects: RouteProject[],
  sessions: RouteSession[],
  picked: string | null | undefined,
  now: number,
  recentMs: number,
  /** The folder the desktop app has open (File → Open Folder as Project…) and when it was opened. */
  active?: { id: string; atMs: number } | null,
): RouteHint {
  const byId = new Map(projects.map((project) => [project.id, project]));
  if (picked === null) return { projectId: null, label: 'Chat', reason: 'you picked no project' };
  if (picked && byId.has(picked)) return { projectId: picked, label: byId.get(picked)!.name, reason: 'you picked this project' };
  if (picked) return { projectId: null, label: 'Chat', reason: 'the selected project is unavailable — choose a destination' };
  // A folder opened after the newest conversation is where the person is now — even with no conversation in it yet.
  const newestAt = Math.max(0, ...sessions.filter((session) => session.projectId && byId.has(session.projectId)).map((session) => Date.parse(session.updatedAt) || 0));
  if (active && byId.has(active.id) && active.atMs >= newestAt && now - active.atMs <= recentMs) {
    return { projectId: active.id, label: byId.get(active.id)!.name, reason: 'you just opened this folder' };
  }
  const newest = [...sessions]
    .filter((session) => session.projectId && byId.has(session.projectId))
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0))[0];
  if (newest && now - (Date.parse(newest.updatedAt) || 0) <= recentMs) {
    const project = byId.get(newest.projectId!)!;
    return { projectId: project.id, label: project.name, reason: 'your latest conversation is there' };
  }
  if (projects.length === 0) return { projectId: null, label: 'Chat', reason: 'no project yet — open a folder to add one' };
  return { projectId: null, label: 'Chat', reason: 'no recent project conversation' };
}

/** Project row status in the sidebar: one dot and one word. A conversation in the last `activeMs` = working. */
export function projectStatus(sessions: RouteSession[], now: number, activeMs: number): { status: StatusWord; word: string } {
  const recent = sessions.some((session) => now - (Date.parse(session.updatedAt) || 0) <= activeMs);
  return recent ? { status: 'running', word: 'working' } : { status: 'idle', word: 'idle' };
}

export function sinceLabel(iso: string, now: number): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '';
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

const NOTICED_KIND: Record<HomeNoticed['category'], string> = { failure: 'Lesson from a failure', decision: 'An earlier decision', artifact: 'Something you can reuse' };

/** The sentence a suggestion says: «<A> → <B> · <kind>». */
export function noticedHeadline(item: HomeNoticed): string {
  return `${item.sourceProject.name} → ${item.targetProject.name} · ${NOTICED_KIND[item.category]}`;
}

/** The one evidence line under a suggestion: the memory itself and the words that matched. */
export function noticedEvidence(item: HomeNoticed): string {
  const terms = item.matchedTerms.slice(0, 4).join(', ');
  return `${item.evidence.source === 'codex' ? 'Codex' : 'Claude'} in ${item.sourceProject.name}${terms ? ` · matches ${terms}` : ''}`;
}

export type NoticedFetcher = (path: string, init?: RequestInit) => Promise<Response>;

/** Use → B's memory · Ignore → never again. Throws the daemon's one-line English reason on failure. */
export async function actOnNoticed(fetcher: NoticedFetcher, id: string, action: 'use' | 'ignore', projectId?: string | null): Promise<void> {
  const res = await fetcher('/v1/desktop/noticed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, action, ...(projectId ? { projectId } : {}) }) });
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error || `Could not ${action} this suggestion (${res.status}).`);
  }
}

/** The Home read for the project the person has open: suggestions are for that project only. */
export function homePath(projectId: string | null): string {
  return projectId ? `/v1/desktop/home?project=${encodeURIComponent(projectId)}` : '/v1/desktop/home';
}
