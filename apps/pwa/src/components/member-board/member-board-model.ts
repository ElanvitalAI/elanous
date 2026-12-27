import { projectMiniBoard, type MiniBoardCard } from '@/lib/mini-board-projection';
import type { BoardColumn, TaskCardEntry } from '@/lib/task-card-model';

export type MemberBoardState = 'proposed' | 'approved' | 'developing' | 'testing' | 'deployed' | 'taken-down' | 'failed';

export interface MemberBoardAttachment {
  kind: 'diagram' | 'diagram-source' | 'pdf' | 'html';
  title: string;
  url: string;
  mime: string;
  sha256: string;
  producedBy: string;
}

export interface MemberBoardCard {
  id: string;
  memberId: string;
  title: string;
  state: MemberBoardState;
  progress?: string;
  summary?: string;
  reason?: string;
  runId?: string;
  resultUrl?: string;
  publicUrl?: string;
  appSlug?: string;
  retryable?: boolean;
  attachments?: MemberBoardAttachment[];
  updatedAt?: string;
}

export interface BriefingTopic { title?: string; summary?: string; scrapIds?: string[]; }
export interface BriefingCard {
  id?: string;
  memberId: string;
  day?: string;
  runId?: string;
  sourceScrapIds?: string[];
  topics?: BriefingTopic[];
  todos?: Array<string | { text?: string }>;
}

/** Only a second, owner-scoped read can attest which sources belong to a listed briefing. */
export function recheckedBriefing(listed: BriefingCard, detail: unknown, memberId: string): BriefingCard {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return listed;
  const row = detail as Partial<BriefingCard>;
  if (!listed.id || row.id !== listed.id || row.memberId !== memberId || listed.memberId !== memberId
    || row.day !== listed.day || (listed.runId && row.runId !== listed.runId)) return listed;
  const sources = Array.isArray(row.topics)
    ? row.topics.flatMap(topic => Array.isArray(topic?.scrapIds) ? topic.scrapIds : [])
      .filter((id): id is string => typeof id === 'string' && !!id.trim())
    : [];
  if (!sources.length) return listed;
  return { ...row, runId: listed.runId && row.runId === listed.runId ? row.runId : undefined,
    sourceScrapIds: [...new Set(sources)] } as BriefingCard;
}

export const MINI_BOARD_COLUMNS: readonly { id: BoardColumn; label: string }[] = [
  { id: 'steward', label: '제안' },
  { id: 'landing', label: '승인' },
  { id: 'execution', label: '개발 중' },
  { id: 'release', label: '시험' },
  { id: 'done', label: '배포됨' },
];

const sectionForState: Record<MemberBoardState, TaskCardEntry['section']> = {
  proposed: 'intake', approved: 'landing', developing: 'workspace', testing: 'release', deployed: 'release', 'taken-down': 'release', failed: 'release',
};

/** Adapt the member API response to the shared JSON event contract; #36158 owns projection semantics. */
export function memberBoardEvents(card: MemberBoardCard): TaskCardEntry[] {
  const parsedAt = card.updatedAt ? Date.parse(card.updatedAt) : NaN;
  const ts = Number.isFinite(parsedAt) ? parsedAt : 0;
  const current: TaskCardEntry = {
    ts,
    taskId: card.id,
    section: sectionForState[card.state],
    owner: 'member board API',
    key: `member-board:${card.id}:${card.state}:${card.updatedAt ?? ''}`,
    ...(card.runId ? { runId: card.runId.replace(/^run-/, '') } : {}),
    data: {
      title: card.title,
      ...((card.summary?.trim() || (card.state === 'failed' ? card.reason?.trim() : undefined) || card.progress?.trim() || card.reason?.trim())
        ? { summary: card.summary?.trim() || (card.state === 'failed' ? card.reason?.trim() : undefined) || card.progress?.trim() || card.reason?.trim() }
        : {}),
      ...(card.progress ? { progress: card.progress } : {}),
      ...(card.reason ? { reason: card.reason } : {}),
      ...(card.state === 'deployed' ? { status: 'done', ...((card.resultUrl || card.publicUrl) ? { resultUrl: card.resultUrl || card.publicUrl } : {}) }
        : card.state === 'taken-down' ? { status: 'done', summary: 'The published page was taken down' }
        : card.state === 'failed' ? { status: 'failed' } : card.state === 'testing' ? { status: 'testing' } : {}),
    },
  };
  if (card.state === 'proposed') return [current];
  const title: TaskCardEntry = {
    ts, taskId: card.id, section: 'intake', owner: 'member board API',
    key: `member-board:${card.id}:title`, data: { title: card.title },
  };
  return [title, current];
}

/** Project verified member cards together so duplicate task events fold consistently. */
export function projectMemberBoardCards(cards: readonly MemberBoardCard[]): Record<BoardColumn, MiniBoardCard[]> {
  return projectMiniBoard(cards.flatMap(memberBoardEvents)).columns;
}

export function rowsFromApi<T>(value: unknown, key: 'cards' | 'briefings'): T[] {
  if (Array.isArray(value)) return value as T[];
  if (!value || typeof value !== 'object') return [];
  const object = value as Record<string, unknown>;
  const rows = object[key] ?? object.items;
  return Array.isArray(rows) ? rows as T[] : [];
}

export function rowsForVerifiedMember<T extends { memberId?: unknown }>(rows: readonly T[], memberId: string): T[] {
  return rows.filter((row) => row.memberId === memberId);
}

export function todayInSeoul(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}


export type AppVersionHistoryTrigger = 'agent-turn' | 'deploy' | 'edit' | 'restore';

export interface AppVersionHistoryItem {
  readonly appId: string;
  readonly versionId: string;
  readonly eventId: string;
  readonly occurredAt: string;
  readonly environment: 'simulation' | 'live';
  readonly fingerprint: string;
  readonly receiptId: string;
  readonly trigger: AppVersionHistoryTrigger;
  readonly summary: string;
  readonly thumbnailObjectKey: string;
}

export const APP_VERSION_TRIGGER_LABELS: Readonly<Record<AppVersionHistoryTrigger, string>> = {
  'agent-turn': '에이전트 턴',
  deploy: '배포',
  edit: '직접 편집',
  restore: '되돌리기',
};

const VALID_VERSION_TRIGGERS: readonly AppVersionHistoryTrigger[] = ['agent-turn', 'deploy', 'edit', 'restore'];

/** Fail-closed filter: retain only checkpoints bound to the verified member appSlug and canonical thumbnail path. */
export function versionsForVerifiedApp(value: unknown, appSlug: string): AppVersionHistoryItem[] {
  const rawList = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { versions?: unknown }).versions)
      ? (value as { versions: unknown[] }).versions
      : [];
  const items: AppVersionHistoryItem[] = [];
  for (const candidate of rawList) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
    const row = candidate as Record<string, unknown>;
    if (
      row.appId !== appSlug
      || typeof row.versionId !== 'string' || !row.versionId.trim()
      || typeof row.eventId !== 'string' || !row.eventId.trim()
      || typeof row.occurredAt !== 'string' || !row.occurredAt.trim()
      || (row.environment !== 'live' && row.environment !== 'simulation')
      || typeof row.fingerprint !== 'string' || !row.fingerprint.trim()
      || typeof row.receiptId !== 'string' || !row.receiptId.trim()
      || !VALID_VERSION_TRIGGERS.includes(row.trigger as AppVersionHistoryTrigger)
      || typeof row.summary !== 'string' || !row.summary.trim()
      || typeof row.thumbnailObjectKey !== 'string'
    ) continue;
    const expectedKey = `apps/${appSlug}/versions/${row.versionId}/${row.fingerprint}/${row.receiptId}.png`;
    if (row.thumbnailObjectKey !== expectedKey) continue;
    items.push({
      appId: appSlug,
      versionId: row.versionId,
      eventId: row.eventId,
      occurredAt: row.occurredAt,
      environment: row.environment,
      fingerprint: row.fingerprint,
      receiptId: row.receiptId,
      trigger: row.trigger as AppVersionHistoryTrigger,
      summary: row.summary.trim(),
      thumbnailObjectKey: row.thumbnailObjectKey,
    });
  }
  return items.sort((left, right) => right.occurredAt.localeCompare(left.occurredAt));
}

/** Resolve the currently installed live versionId from verified checkpoints (falls back to newest checkpoint). */
export function resolveInstalledVersionId(versions: readonly AppVersionHistoryItem[]): string | null {
  return versions.find((item) => item.environment === 'live')?.versionId
    ?? versions[0]?.versionId
    ?? null;
}

/** Delay to the next Seoul calendar day, independent of the browser host timezone. */
export function msUntilNextSeoulMidnight(now = new Date()): number {
  const [year, month, day] = todayInSeoul(now).split("-").map(Number);
  const nextMidnightUtc = Date.UTC(year, month - 1, day + 1) - 9 * 60 * 60 * 1000;
  return Math.max(1, nextMidnightUtc - now.getTime());
}
