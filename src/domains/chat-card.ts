// DESKTOP-DIRECTOR-CHAT C3 (대표 12-09 17:3x «chat cards = widget contract + data adapter, not one seat's widgets») —
// `chat-card@1`: one contract every chat card declares (kind · version · fields · source · actions), one registry the
// chat reads, and the first new kind behind it: `pr-status` (title · stage chips review/checks/queue/merge · head ·
// links · actions). The data comes from adapters (src/domains/pr-status-adapters.ts): GitHub PR + CI for every user,
// an optional land-train add-on where one runs. Nothing here names a seat, a customer or a host. Labels are i18n keys
// (CHAT_CARD_STRINGS · en/ko); the renderer looks them up, the contract never carries display text of its own.
// A role profile (a project folder's chosen cards) is a list of kinds resolved against this registry.
// 대표 17:4x — the same contract drives the desktop dashboard zone (bottom right · collapsible grid): a card may carry a
// `placement` (zone chat|dashboard · size · refresh) and each kind declares the views it can draw (tile · sparkline · bar ·
// table · chips). The renderer for the dashboard zone consumes dashboard placements independently of director selection.

import { rolloutSummaryValid } from './office-rollout-card';
import policyText from './chat-card.policy.yaml' with { type: 'text' };
import { parse as parseYaml } from 'yaml';
import { viewOpenErrors, type ViewOpen } from './view-contract';

const policy = parseYaml(policyText) as { widths: Record<ChatCardSize, number>; defaultSize: ChatCardSize };
export const DASHBOARD_GRID_COLUMNS = policy.widths.wide;

export const CHAT_CARD_CONTRACT = 'chat-card@1' as const;
/** The answer-text carrier: a ```chat-card fence holding one JSON card. */
export const CHAT_CARD_FENCE = 'chat-card' as const;

export type ChatCardFieldType = 'text' | 'number' | 'link' | 'sha' | 'chips' | 'links' | 'table' | 'options' | 'time';
export interface ChatCardField { key: string; type: ChatCardFieldType; label: ChatCardStringKey; required?: boolean }
export type ChatCardActionKind = 'open' | 'send' | 'decide';
/** How an existing answer reaches the card: a fenced block language, a transcript block kind, or a bare link. */
export interface ChatCardEntry { fence?: string[]; block?: string; link?: 'html' | 'pdf' | 'image' }
export type ChatCardView = 'card' | 'number-tile' | 'sparkline' | 'bar' | 'table' | 'status-chips' | 'funnel' | 'map' | 'gauge' | 'heatmap';
export type ChatCardZone = 'chat' | 'dashboard';
export type ChatCardSize = 's' | 'm' | 'l' | 'wide';
/** Where a card shows: inline in the chat (default) or as a widget in the dashboard zone, with its size and refresh. */
/** `linkGroup`: picking a target (symbol · PR · host) in one widget/view switches every member of the same group (VIEW-STOCK-SPEC). */
export interface ChatCardPlacement { zone: ChatCardZone; size?: ChatCardSize; view?: ChatCardView; refreshSec?: number; pinned?: boolean; linkGroup?: string }
/** Refresh floor/ceiling for a dashboard widget (adapters read CLIs/the daemon — never faster than this). */
export const DASHBOARD_REFRESH_SEC = { min: 15, max: 3600, default: 60 } as const;
export interface ChatCardKindDecl {
  kind: string;
  version: 1;
  entry: ChatCardEntry;
  fields: ChatCardField[];
  /** Adapter ids that can fill this kind (first = default for every user; the rest are add-ons). */
  sources: string[];
  actions: ChatCardActionKind[];
  title: ChatCardStringKey;
  /** The views this kind can draw; the first is the chat default. A kind with no non-card view stays chat-only. */
  views: ChatCardView[];
}

export interface ChatCardAction {
  id: string;
  kind: ChatCardActionKind;
  label: ChatCardStringKey;
  /** open → an http(s) address (built-in browser beside the chat · system browser fallback). */
  href?: string;
  /** send → the text the chat sends as the next turn (never run by the card itself). */
  prompt?: string;
}
export interface ChatCardSource {
  /** Adapters that filled the card, in overlay order. */
  adapters: string[];
  at: string;
  /** Adapters that were asked and failed (the card still renders from the rest). */
  degraded?: Array<{ adapter: string; reason: string }>;
}
export interface ChatCard<T = Record<string, unknown>> {
  card: typeof CHAT_CARD_CONTRACT;
  kind: string;
  version: 1;
  data: T;
  source: ChatCardSource;
  actions: ChatCardAction[];
  placement?: ChatCardPlacement;
  /** Click → open (or focus) a view@1 tab in the top-right tab row (e.g. the release widget → its graph-run view). */
  opens?: ViewOpen;
}

// ── pr-status ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type PrStageId = 'review' | 'checks' | 'queue' | 'merge';
export type PrStageState = 'pass' | 'fail' | 'pending' | 'blocked' | 'none' | 'skip';
export interface PrStage { id: PrStageId; state: PrStageState; detail?: string }
export interface PrStatusData {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  head: { sha: string; ref?: string };
  stages: PrStage[];
  links: Array<{ label: ChatCardStringKey; href: string }>;
  /** One line from an add-on adapter («next: …»); plain text, never markup. */
  note?: string;
}
export const PR_STAGES: readonly PrStageId[] = ['review', 'checks', 'queue', 'merge'];
const STAGE_STATES: readonly PrStageState[] = ['pass', 'fail', 'pending', 'blocked', 'none', 'skip'];

// ── i18n ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
export const CHAT_CARD_STRINGS = {
  'rollout.title': { en: 'Office rollout', ko: 'Office rollout' },
  'rollout.targets': { en: 'Targets', ko: 'Targets' },
  'rollout.unreachable': { en: 'Unreachable targets', ko: 'Unreachable targets' },
  'rollout.minutes': { en: 'Expected minutes', ko: 'Expected minutes' },
  'rollout.human': { en: 'Human steps', ko: 'Human steps' },
  'rollout.none': { en: 'None', ko: 'None' },
  'rollout.empty': { en: 'Nothing to do', ko: 'Nothing to do' },
  'rollout.install': { en: 'Install', ko: 'Install' },
  'rollout.doctor': { en: 'Doctor', ko: 'Doctor' },
  'rollout.login': { en: 'Sign in', ko: 'Sign in' },
  'rollout.code': { en: 'Apply benefit code', ko: 'Apply benefit code' },
  'rollout.first-screen': { en: 'First screen', ko: 'First screen' },
  'rollout.receipt': { en: 'Receipt', ko: 'Receipt' },
  'rollout.secure-desktop': { en: 'UAC / secure desktop: needs human', ko: 'UAC / secure desktop: needs human' },
  'rollout.start': { en: 'Start rollout', ko: 'Start rollout' },
  'rollout.continue': { en: 'Continue with unreachable targets', ko: 'Continue with unreachable targets' },
  'rollout.abort': { en: 'Abort', ko: 'Abort' },
  'rollout.started': { en: 'Rollout started', ko: 'Rollout started' },
  'rollout.aborted': { en: 'Rollout aborted', ko: 'Rollout aborted' },
  'rollout.failed': { en: 'Start could not be confirmed. Reopen the plan to check its receipt.', ko: 'Start could not be confirmed. Reopen the plan to check its receipt.' },
  'rollout.unavailable': { en: 'Rollout service unavailable', ko: 'Rollout service unavailable' },

  'card.decision.title': { en: 'Decision', ko: '결정' },
  'card.harness.title': { en: 'Harness run', ko: '하니스 실행' },
  'card.sheet.title': { en: 'Table', ko: '표' },
  'card.html.title': { en: 'Page', ko: '페이지' },
  'rollout.avBlocked': { en: 'Antivirus blocked setup. Ask an administrator to review the detection.', ko: '백신이 설치를 차단했습니다. 관리자에게 탐지 검토를 요청하세요.' },
  'card.status-list.title': { en: 'Status list', ko: '상태 목록' },
  'card.pr-status.title': { en: 'PR status', ko: 'PR 상태' },
  'field.title': { en: 'Title', ko: '제목' },
  'field.head': { en: 'Head', ko: '헤드' },
  'field.links': { en: 'Links', ko: '링크' },
  'field.stages': { en: 'Stages', ko: '단계' },
  'field.state': { en: 'State', ko: '상태' },
  'field.note': { en: 'Next', ko: '다음' },
  'field.options': { en: 'Options', ko: '선택지' },
  'field.deadline': { en: 'Deadline', ko: '기한' },
  'field.rows': { en: 'Rows', ko: '행' },
  'field.address': { en: 'Address', ko: '주소' },
  'field.items': { en: 'Items', ko: '항목' },
  'stage.review': { en: 'Review', ko: '리뷰' },
  'stage.checks': { en: 'Checks', ko: '검사' },
  'stage.queue': { en: 'Queue', ko: '대기열' },
  'stage.merge': { en: 'Merge', ko: '병합' },
  'state.pass': { en: 'Passed', ko: '통과' },
  'state.fail': { en: 'Failed', ko: '실패' },
  'state.pending': { en: 'Waiting', ko: '대기' },
  'state.blocked': { en: 'Blocked', ko: '막힘' },
  'state.none': { en: 'Not started', ko: '시작 전' },
  'state.skip': { en: 'Not used', ko: '사용 안 함' },
  'link.pr': { en: 'Pull request', ko: 'PR' },
  'link.checks': { en: 'Checks', ko: '검사 결과' },
  'action.open-pr': { en: 'Open PR', ko: 'PR 열기' },
  'action.open-checks': { en: 'Open checks', ko: '검사 열기' },
  'action.ask-why': { en: 'Why is it waiting?', ko: '왜 기다리나?' },
  'action.decide': { en: 'Choose', ko: '선택' },
  'widget.repo-prs.title': { en: 'Open PRs', ko: '열린 PR' },
  'widget.ci-status.title': { en: 'CI status', ko: 'CI 상태' },
  'widget.merge-rate.title': { en: 'Merges per hour', ko: '시간당 병합' },
  'widget.app-version.title': { en: 'App version', ko: '앱 버전' },
  'widget.subscription-usage.title': { en: 'Subscription usage', ko: '구독 사용량' },
  'widget.fleet.title': { en: 'Fleet', ko: '함대' },
  'widget.pipeline-flow.title': { en: 'Pipeline load', ko: '파이프라인 작업량' },
  'widget.hands.title': { en: 'Workers', ko: '손 상태' },
  'widget.inbox.title': { en: 'Unanswered mail', ko: '미답 우편' },
  'widget.organs.title': { en: 'Agent organs', ko: '기관 상태' },
  'widget.health.title': { en: 'Health summary', ko: '건강 요약' },
  'field.value': { en: 'Value', ko: '값' },
  'field.target': { en: 'Target', ko: '목표' },
  'field.series': { en: 'Trend', ko: '추이' },
  'widget.release-run.title': { en: 'Current release', ko: '현재 발행' },
  'view.rtcu-replay.title': { en: 'View process', ko: 'View process' },
  'view.office.title': { en: 'Office', ko: 'Office' },
  'view.office.devices': { en: 'Devices', ko: 'Devices' },
  'view.office.health': { en: 'Health', ko: 'Health' },
  'view.office.readiness': { en: 'Readiness', ko: 'Readiness' },
  'view.office.currentJob': { en: 'Current job', ko: 'Current job' },
  'view.office.jobs': { en: 'Recent office jobs', ko: 'Recent office jobs' },
  'view.office.sentence': { en: 'Describe an office job', ko: 'Describe an office job' },
  'view.office.start': { en: 'Start job', ko: 'Start job' },
  'view.office.empty': { en: 'Add PCs to your device ledger to get started.', ko: 'Add PCs to your device ledger to get started.' },
  'view.office.human': { en: 'Needs human', ko: 'Needs human' },
  'view.office.card': { en: 'Open card', ko: 'Open card' },
  'view.office.unknown': { en: 'Unknown', ko: 'Unknown' },
  'view.office.unavailable': { en: 'Office jobs are not connected yet.', ko: 'Office jobs are not connected yet.' },
  'view.office.loadError': { en: 'Office data is unavailable. Try again.', ko: 'Office data is unavailable. Try again.' },
  'view.office.sendError': { en: 'The job could not be started. Check recent jobs before retrying.', ko: 'The job could not be started. Check recent jobs before retrying.' },
  'view.office.loading': { en: 'Loading office…', ko: 'Loading office…' },
  'view.office.refresh': { en: 'Refresh', ko: 'Refresh' },
  'view.office.ready': { en: 'Ready', ko: 'Ready' },
  'view.office.blocked': { en: 'Blocked', ko: 'Blocked' },
  'view.office.healthy': { en: 'Healthy', ko: 'Healthy' },
  'view.office.unhealthy': { en: 'Unhealthy', ko: 'Unhealthy' },
  'view.office.reserved': { en: 'Reserved', ko: 'Reserved' },
  'view.office.queued': { en: 'Queued', ko: 'Queued' },
  'view.office.running': { en: 'Running', ko: 'Running' },
  'view.office.done': { en: 'Done', ko: 'Done' },
  'view.office.failed': { en: 'Failed', ko: 'Failed' },
  'view.office.noJobs': { en: 'No recent office jobs.', ko: 'No recent office jobs.' },
  'view.fleet.title': { en: 'Fleet', ko: '함대' },
  'view.fleet.output': { en: 'Usable output / GB·h', ko: '유효 산출물 / GB·h' },
  'view.fleet.memory': { en: 'Memory', ko: '메모리' },
  'view.fleet.disk': { en: 'Disk', ko: '디스크' },
  'view.fleet.share': { en: 'Subagent job share', ko: '서브에이전트 작업 비율' },
  'view.fleet.landings': { en: 'Landings / h', ko: '시간당 착지' },
  'view.fleet.empty': { en: 'No live capsules', ko: '실행 중인 캡슐이 없습니다' },
  'view.fleet.capsule': { en: 'Capsule', ko: '캡슐' },
  'view.fleet.level': { en: 'Level', ko: '격리 수준' },
  'view.fleet.body': { en: 'Body', ko: '실행체' },
  'view.fleet.host': { en: 'Host', ko: '호스트' },
  'view.fleet.verb': { en: 'Verb', ko: '동작' },
  'view.fleet.elapsed': { en: 'Elapsed', ko: '경과' },
  'view.fleet.online': { en: 'Online', ko: '온라인' },
  'view.fleet.offline': { en: 'Offline', ko: '오프라인' },
  'view.fleet.unknown': { en: 'Unobserved', ko: '미관측' },
  'view.fleet.observed': { en: 'Observed', ko: '관측 시각' },
  'view.fleet.unmeasured': { en: 'Not measured', ko: '미측정' },
  'view.fleet.refresh': { en: 'Refresh', ko: '새로고침' },
  'view.fleet.unavailable': { en: 'Fleet unavailable. Retry with Refresh.', ko: '함대를 불러올 수 없습니다. 새로고침으로 다시 시도하세요.' },
  'view.fleet.loading': { en: 'Loading fleet…', ko: '함대를 불러오는 중…' },
  'view.graph-run.title': { en: 'Graph run', ko: '그래프 런' },
  'view.browser.title': { en: 'Browser', ko: '브라우저' },
  'view.feed.title': { en: 'News', ko: '뉴스' },
  'view.stock.title': { en: 'Stock', ko: '종목' },
  'view.market.title': { en: 'Market', ko: '시장' },
  'view.screener.title': { en: 'Screener', ko: '스크리닝' },
  'widget.quote.title': { en: 'Quote', ko: '시세' },
  'widget.regime-gauge.title': { en: 'Market regime', ko: '시장 국면' },
  'widget.world-map.title': { en: 'World map', ko: '세계 지도' },
  'widget.screener-count.title': { en: 'Screener hits', ko: '스크리닝 결과 수' },
  'preset.personal': { en: 'Personal', ko: '개인' },
  'preset.hq-director': { en: 'HQ director', ko: '본부 지휘' },
  'adapter.github': { en: 'GitHub PR + CI', ko: 'GitHub PR + CI' },
  'adapter.land-train': { en: 'Land train', ko: '착지 열차' },
} as const satisfies Record<string, { en: string; ko: string }>;
export type ChatCardStringKey = keyof typeof CHAT_CARD_STRINGS;
export type ChatCardLocale = 'en' | 'ko';

/** The label for a key in a locale (`ko-KR` → ko · anything else → en); an unknown key reads as itself. */
export function chatCardLabel(key: string, locale: string = 'en'): string {
  const row = (CHAT_CARD_STRINGS as Record<string, { en: string; ko: string } | undefined>)[key];
  if (!row) return key;
  return locale.toLowerCase().startsWith('ko') ? row.ko : row.en;
}

// ── registry ─────────────────────────────────────────────────────────────────────────────────────────────────────────
/** Every chat card declares itself here — the existing ones by the way an answer already reaches them, plus pr-status. */
export const CHAT_CARD_REGISTRY: readonly ChatCardKindDecl[] = [
  { kind: 'office-rollout', version: 1, title: 'rollout.title', entry: { fence: [CHAT_CARD_FENCE] },
    sources: ['office-rollout-plan'], actions: ['decide'], views: ['card'],
    fields: [{ key: 'targetCount', type: 'number', label: 'rollout.targets', required: true }] },
  { kind: 'decision', version: 1, title: 'card.decision.title', entry: { fence: ['decision'] }, sources: ['decisions-ledger'], actions: ['decide'], views: ['card'],
    fields: [{ key: 'title', type: 'text', label: 'field.title', required: true }, { key: 'options', type: 'options', label: 'field.options', required: true },
      { key: 'deadline', type: 'time', label: 'field.deadline', required: true }] },
  { kind: 'harness-ask', version: 1, title: 'card.harness.title', entry: { block: 'harness_ask' }, sources: ['harness'], actions: ['open'], views: ['card'],
    fields: [{ key: 'title', type: 'text', label: 'field.title' }, { key: 'state', type: 'text', label: 'field.state', required: true }] },
  { kind: 'sheet', version: 1, title: 'card.sheet.title', entry: { fence: ['csv', 'tsv'] }, sources: ['answer-text'], actions: [], views: ['card', 'table'],
    fields: [{ key: 'rows', type: 'table', label: 'field.rows', required: true }] },
  { kind: 'html', version: 1, title: 'card.html.title', entry: { block: 'html', link: 'html' }, sources: ['answer-text'], actions: ['open'], views: ['card'],
    fields: [{ key: 'href', type: 'link', label: 'field.address', required: true }] },
  { kind: 'status-list', version: 1, title: 'card.status-list.title', entry: { fence: ['elanous-card'] }, sources: ['daemon-tool', 'office-rollout'], actions: ['open'], views: ['card', 'table'],
    fields: [{ key: 'items', type: 'table', label: 'field.items', required: true }] },
  { kind: 'pr-status', version: 1, title: 'card.pr-status.title', entry: { fence: [CHAT_CARD_FENCE] }, sources: ['github', 'land-train'], actions: ['open', 'send'], views: ['card', 'status-chips'],
    fields: [{ key: 'title', type: 'text', label: 'field.title', required: true }, { key: 'stages', type: 'chips', label: 'field.stages', required: true },
      { key: 'head', type: 'sha', label: 'field.head', required: true }, { key: 'links', type: 'links', label: 'field.links' },
      { key: 'note', type: 'text', label: 'field.note' }] },
  // Dashboard widgets (대표 17:4x) — data shapes are checked by their renderer PR; here they declare entry · sources · views.
  // Health summary (대표 17:5x) — one traffic-light line + the top open anomalies (what · how long · owner · due · in progress),
  // merged from sources that already exist, one row per incident key. Personal edition = user-side anomalies only.
  { kind: 'health-summary', version: 1, title: 'widget.health.title', entry: { fence: [] }, actions: ['open', 'send'], views: ['status-chips', 'table'],
    sources: ['app-daemon', 'app-update', 'brain-usage', 'login', 'bottleneck', 'op-kpi', 'ceo-tick', 'loops', 'hands', 'world-ledger', 'job-capacity', 'main-ci'],
    fields: [{ key: 'counts', type: 'chips', label: 'field.state', required: true }, { key: 'items', type: 'table', label: 'field.items', required: true }] },
  ...([
    ['repo-prs', 'widget.repo-prs.title', ['github'], ['number-tile', 'sparkline']],
    ['ci-status', 'widget.ci-status.title', ['github'], ['status-chips', 'number-tile']],
    ['merge-rate', 'widget.merge-rate.title', ['github', 'fed-kpi'], ['number-tile', 'sparkline', 'bar']],
    ['release-run', 'widget.release-run.title', ['release-graph', 'graph-runs'], ['number-tile', 'status-chips']],
    ['app-version', 'widget.app-version.title', ['app-update'], ['number-tile']],
    ['subscription-usage', 'widget.subscription-usage.title', ['brain-usage'], ['bar', 'table']],
    ['fleet', 'widget.fleet.title', ['world-ledger', 'job-capacity'], ['status-chips', 'table', 'number-tile']],
    ['pipeline-flow', 'widget.pipeline-flow.title', ['fed-kpi', 'land-train'], ['funnel', 'bar']],
    ['hands', 'widget.hands.title', ['world-ledger'], ['status-chips', 'number-tile']],
    ['inbox', 'widget.inbox.title', ['mail'], ['number-tile', 'table']],
    ['organs', 'widget.organs.title', ['world-ledger'], ['status-chips', 'table']],
    // Stock family widgets (VIEW-STOCK-SPEC-1209) — market-data adapter plugins; no HQ code.
    ['quote', 'widget.quote.title', ['market-data', 'kr-market'], ['number-tile', 'sparkline']],
    ['regime-gauge', 'widget.regime-gauge.title', ['market-data', 'cross-asset'], ['gauge', 'number-tile']],
    ['world-map', 'widget.world-map.title', ['market-data'], ['map']],
    ['screener-count', 'widget.screener-count.title', ['universe', 'market-data'], ['number-tile']],
  ] as const).map(([kind, title, sources, views]): ChatCardKindDecl => ({ kind, version: 1, title, entry: { fence: [] }, sources: [...sources],
    actions: ['open', 'send'], views: [...views], fields: [{ key: 'value', type: 'number', label: 'field.value' },
      { key: 'target', type: 'number', label: 'field.target' }, { key: 'series', type: 'table', label: 'field.series' }] })),
];

export function chatCardKind(kind: string, registry: readonly ChatCardKindDecl[] = CHAT_CARD_REGISTRY): ChatCardKindDecl | undefined {
  return registry.find(d => d.kind === kind);
}

/** The registry entry that owns a fenced block language (```decision → decision · ```csv → sheet …). */
export function chatCardKindOfFence(language: string, registry: readonly ChatCardKindDecl[] = CHAT_CARD_REGISTRY): ChatCardKindDecl | undefined {
  const lang = language.trim().toLowerCase();
  return lang === CHAT_CARD_FENCE ? undefined : registry.find(d => d.entry.fence?.includes(lang));
}

/** A role profile (a project folder's chosen cards) → the kinds this build knows, in order · the rest named, not guessed. */
export function resolveCardProfile(kinds: readonly string[], registry: readonly ChatCardKindDecl[] = CHAT_CARD_REGISTRY): { kinds: ChatCardKindDecl[]; unknown: string[] } {
  const out: ChatCardKindDecl[] = []; const unknown: string[] = [];
  for (const k of [...new Set(kinds)]) { const d = chatCardKind(k, registry); if (d) out.push(d); else unknown.push(k); }
  return { kinds: out, unknown };
}

/** Dashboard presets — a starting widget set the user then adds to, removes from, reorders and resizes. «personal» works
 *  for any user (GitHub · app · subscriptions); «hq-director» adds widgets whose adapters only exist where a fleet runs. */
export interface DashboardWidget { kind: string; placement: ChatCardPlacement; opens?: ViewOpen }
export const DASHBOARD_PRESETS: Readonly<Record<'personal' | 'hq-director', { label: ChatCardStringKey; widgets: DashboardWidget[] }>> = {
  personal: { label: 'preset.personal', widgets: [
    { kind: 'health-summary', placement: { zone: 'dashboard', size: 'wide', view: 'status-chips', refreshSec: 60, pinned: true } },
    { kind: 'repo-prs', placement: { zone: 'dashboard', size: 's', view: 'number-tile', refreshSec: 300 } },
    { kind: 'ci-status', placement: { zone: 'dashboard', size: 's', view: 'status-chips', refreshSec: 120 } },
    { kind: 'merge-rate', placement: { zone: 'dashboard', size: 'm', view: 'sparkline', refreshSec: 300 } },
    { kind: 'app-version', placement: { zone: 'dashboard', size: 's', view: 'number-tile', refreshSec: 3600 } },
    { kind: 'subscription-usage', placement: { zone: 'dashboard', size: 'm', view: 'bar', refreshSec: 300 } },
  ] },
  'hq-director': { label: 'preset.hq-director', widgets: [
    { kind: 'health-summary', placement: { zone: 'dashboard', size: 'wide', view: 'table', refreshSec: 30, pinned: true } },
    { kind: 'merge-rate', placement: { zone: 'dashboard', size: 'm', view: 'sparkline', refreshSec: 60 }, opens: { view: 'graph-run', params: { graph: 'land', run: 'latest' } } },
    { kind: 'release-run', placement: { zone: 'dashboard', size: 's', view: 'number-tile', refreshSec: 60 }, opens: { view: 'graph-run', params: { graph: 'release', run: 'current' } } },
    { kind: 'pipeline-flow', placement: { zone: 'dashboard', size: 'wide', view: 'funnel', refreshSec: 60 } },
    { kind: 'fleet', opens: { view: 'fleet', params: {} }, placement: { zone: 'dashboard', size: 'm', view: 'status-chips', refreshSec: 60 } },
    { kind: 'hands', placement: { zone: 'dashboard', size: 's', view: 'status-chips', refreshSec: 60 } },
    { kind: 'subscription-usage', placement: { zone: 'dashboard', size: 'm', view: 'bar', refreshSec: 300 } },
    { kind: 'app-version', placement: { zone: 'dashboard', size: 's', view: 'number-tile', refreshSec: 600 } },
    { kind: 'organs', placement: { zone: 'dashboard', size: 's', view: 'status-chips', refreshSec: 120 } },
    { kind: 'inbox', placement: { zone: 'dashboard', size: 's', view: 'number-tile', refreshSec: 120 } },
  ] },
};

// ── validation ───────────────────────────────────────────────────────────────────────────────────────────────────────
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isHttp = (v: unknown): v is string => typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v);
const isKey = (v: unknown): v is ChatCardStringKey => typeof v === 'string' && v in CHAT_CARD_STRINGS;

function prStatusErrors(d: unknown): string[] {
  if (!isObj(d)) return ['data: not an object'];
  const e: string[] = [];
  if (!Number.isSafeInteger(d.number) || (d.number as number) <= 0) e.push('data.number');
  if (typeof d.title !== 'string' || !d.title.trim()) e.push('data.title');
  if (!isHttp(d.url)) e.push('data.url');
  if (!['open', 'draft', 'merged', 'closed'].includes(d.state as string)) e.push('data.state');
  if (!isObj(d.head) || typeof d.head.sha !== 'string' || !/^[0-9a-f]{7,40}$/.test(d.head.sha)) e.push('data.head.sha');
  if (!Array.isArray(d.stages) || d.stages.length !== PR_STAGES.length
    || !d.stages.every((s, i) => isObj(s) && s.id === PR_STAGES[i] && STAGE_STATES.includes(s.state as PrStageState)
      && (s.detail === undefined || typeof s.detail === 'string'))) e.push('data.stages');
  if (!Array.isArray(d.links) || !d.links.every(l => isObj(l) && isKey(l.label) && isHttp(l.href))) e.push('data.links');
  if (d.note !== undefined && (typeof d.note !== 'string' || /[\r\n]/.test(d.note))) e.push('data.note');
  return e;
}

function placementErrors(p: unknown, decl: ChatCardKindDecl | undefined): string[] {
  if (!isObj(p) || !['chat', 'dashboard'].includes(p.zone as string)) return ['placement.zone'];
  const e: string[] = [];
  if (p.size !== undefined && !['s', 'm', 'l', 'wide'].includes(p.size as string)) e.push('placement.size');
  if (p.view !== undefined && !(decl?.views ?? []).includes(p.view as ChatCardView)) e.push('placement.view');
  if (p.refreshSec !== undefined && (!Number.isInteger(p.refreshSec) || (p.refreshSec as number) < DASHBOARD_REFRESH_SEC.min
    || (p.refreshSec as number) > DASHBOARD_REFRESH_SEC.max)) e.push('placement.refreshSec');
  if (p.pinned !== undefined && typeof p.pinned !== 'boolean') e.push('placement.pinned');
  if (p.linkGroup !== undefined && (typeof p.linkGroup !== 'string' || !/^[A-Za-z0-9-]{1,24}$/.test(p.linkGroup))) e.push('placement.linkGroup');
  if (p.zone === 'dashboard' && decl && !decl.views.some(v => v !== 'card')) e.push('placement.zone: chat-only kind');
  return e;
}

const DATA_CHECKS: Record<string, (data: unknown) => string[]> = { 'pr-status': prStatusErrors, 'office-rollout': d => rolloutSummaryValid(d) ? [] : ['data.rollout'] };

export function validateChatCard(value: unknown, registry: readonly ChatCardKindDecl[] = CHAT_CARD_REGISTRY): { ok: true; card: ChatCard } | { ok: false; errors: string[] } {
  if (!isObj(value)) return { ok: false, errors: ['not an object'] };
  const e: string[] = [];
  if (value.card !== CHAT_CARD_CONTRACT) e.push('card');
  const decl = typeof value.kind === 'string' ? chatCardKind(value.kind, registry) : undefined;
  if (!decl) e.push('kind');
  if (value.version !== 1) e.push('version');
  const src = value.source;
  if (!isObj(src) || !Array.isArray(src.adapters) || !src.adapters.every(a => typeof a === 'string') || typeof src.at !== 'string') e.push('source');
  else if (decl && !src.adapters.every(a => decl.sources.includes(a as string))) e.push('source.adapters');
  if (!Array.isArray(value.actions) || !value.actions.every(a => isObj(a) && typeof a.id === 'string' && isKey(a.label)
    && (decl?.actions ?? []).includes(a.kind as ChatCardActionKind)
    && (a.kind !== 'open' || isHttp(a.href)) && (a.kind !== 'send' || (typeof a.prompt === 'string' && !!a.prompt.trim())))) e.push('actions');
  if (value.opens !== undefined) e.push(...viewOpenErrors(value.opens));
  if (value.placement !== undefined) e.push(...placementErrors(value.placement, decl));
  const check = decl ? DATA_CHECKS[decl.kind] : undefined;
  if (check) e.push(...check(value.data)); else if (!isObj(value.data)) e.push('data');
  return e.length ? { ok: false, errors: e } : { ok: true, card: value as unknown as ChatCard };
}

export function formatChatCard<T>(card: ChatCard<T>): string {
  return `\`\`\`${CHAT_CARD_FENCE}\n${JSON.stringify(card)}\n\`\`\``;
}

/** Every valid ```chat-card block in an answer; a malformed block stays ordinary markdown (not returned). */
export function parseChatCards(text: string, registry: readonly ChatCardKindDecl[] = CHAT_CARD_REGISTRY): ChatCard[] {
  const out: ChatCard[] = [];
  for (const m of text.matchAll(/```chat-card[ \t]*\r?\n([\s\S]*?)\r?\n```/g)) {
    try { const r = validateChatCard(JSON.parse(m[1]!), registry); if (r.ok) out.push(r.card); } catch { /* not a card */ }
  }
  return out;
}

export interface DashboardGridCard { card: ChatCard; width: number; symbol?: string }
/** Validate dashboard placements before sizing and ordering them; malformed cards return a single-line reason. */
export function dashboardCardGrid(input: unknown): { ok: true; cards: DashboardGridCard[] } | { ok: false; reason: string } {
  if (!Array.isArray(input)) return { ok: false, reason: 'cards: expected array' };
  const cards: DashboardGridCard[] = [];
  for (const item of input) {
    if (!isObj(item)) return { ok: false, reason: 'card: expected object' };
    if (!isObj(item.placement) || item.placement.zone !== 'dashboard') return { ok: false, reason: 'placement.zone: expected dashboard' };
    const placement = { ...item.placement };
    if (typeof placement.refreshSec === 'number' && Number.isInteger(placement.refreshSec)) {
      placement.refreshSec = Math.max(DASHBOARD_REFRESH_SEC.min, Math.min(DASHBOARD_REFRESH_SEC.max, placement.refreshSec));
    }
    const checked = validateChatCard({ ...item, placement });
    if (!checked.ok) return { ok: false, reason: checked.errors.join(', ').replace(/[\r\n]+/g, ' ') };
    const size = checked.card.placement?.size ?? policy.defaultSize;
    cards.push({ card: checked.card, width: policy.widths[size] });
  }
  cards.sort((a, b) => Number(b.card.placement?.pinned === true) - Number(a.card.placement?.pinned === true));
  return { ok: true, cards };
}

export function changeDashboardSymbol(cards: DashboardGridCard[], index: number, symbol: string): DashboardGridCard[] {
  const selected = cards[index];
  if (!selected) return cards;
  const group = selected.card.placement?.linkGroup;
  return cards.map((card, i) => (i === index || (group && card.card.placement?.linkGroup === group)) && card.symbol !== symbol
    ? { ...card, symbol } : card);
}
