import type { Command } from 'commander';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROJECT_ANCHOR_LAST_SESSION_FILE as LAST_SESSION_FILE } from '../prompt-library/universal-preamble.js';
import { planSeatClose, readKnownSeatIds, recordSeatClose, type SeatCloseShare } from './seat-close.js';
import { redactSecretText } from '../debug/log.js';
import { defaultMsgStorePath, readUnreadCount } from '../msg/msg-store.js';
import { parseKnowhowItems, splitKnowhow } from '../seat-loop/seat-knowhow.js';
import { scopeStopWarnings } from '../seat-scope/stop-expiry.js';
import { auditSeatContracts, contractCardRows, contractLine, liveContractInputs, liveSeatContract, pruneCandidates, renameTargetName, type SeatContract } from '../kit/seat-area/contract.js';
import { kindOfCommand } from '../els/foreground.js';
import { shellExecsAgent } from '../els/core.js';

export const SEAT_ROLES = ['OP', 'TC', 'MK', 'UX'] as const;
export type SeatRole = typeof SEAT_ROLES[number];
export const SEAT_AGENTS = ['codex', 'elanous', 'claude'] as const;
export type SeatAgent = typeof SEAT_AGENTS[number];
export const SEAT_QUICKSTART_MANUAL = join('docs', 'manual', 'MANUAL-seat-agent-quickstart-2026-10-12.md');
export const SEAT_TRUST_LADDER = '신뢰 사다리: 지시 > 코드 > 문서 > 기억 — 어긋나면 앞이 이긴다';
export const SEAT_TACIT_TOP_N = 5;

const MAX_FIELD = 160;
const MAX_ROWS = 12;
const clean = (value: unknown): string => redactSecretText(String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim()).slice(0, MAX_FIELD);
const safeObject = (value: unknown, keys: readonly string[]): Record<string, string> => {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Object.fromEntries(keys.filter(key => source[key] !== undefined && source[key] !== null).map(key => [key, clean(source[key])]));
};

function isRegularSeatPath(home: string, root: string, path: string): boolean {
  const suffix = relative(root, path);
  if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || suffix.startsWith(sep)) return false;
  if (!lstatSync(home).isDirectory()) return false;
  let parent = home;
  for (const part of relative(home, dirname(path)).split(sep).filter(Boolean)) {
    parent = join(parent, part);
    if (!lstatSync(parent).isDirectory()) return false;
  }
  return lstatSync(path).isFile();
}

function metadata(home: string, root: string, path: string, kind: 'markdown' | 'tsv' | 'memory'): { source: string; updated: string; rows: string[]; reason?: string } {
  if (!existsSync(path)) return { source: path, updated: '미상', rows: [], reason: '미관측: 파일 없음' };
  try {
    if (!isRegularSeatPath(home, root, path)) return { source: path, updated: '미상', rows: [], reason: '미관측: 일반 경로가 아님' };
    const updated = statSync(path).mtime.toISOString();
    const text = readFileSync(path, 'utf8').slice(0, 256_000);
    let rows: string[] = [];
    if (kind === 'tsv') {
      const headers = (text.split(/\r?\n/, 1)[0] ?? '').split('\t');
      const allowed = kind === 'tsv' && path.endsWith('harvest-claims.tsv') ? ['pr', 'claimer', 'at', 'status'] : ['at', 'what', 'then'];
      const indexes = allowed.map(key => headers.indexOf(key));
      rows = text.split(/\r?\n/).slice(1).filter(Boolean).slice(0, MAX_ROWS).map(line => {
        const cells = line.split('\t');
        return allowed.map((key, i) => indexes[i] < 0 ? '' : `${key}=${clean(cells[indexes[i]])}`).filter(Boolean).join(' · ');
      }).filter(Boolean);
    } else if (kind === 'memory') {
      rows = text.split(/\r?\n/).filter(line => /^#{1,6}\s/.test(line)).slice(0, MAX_ROWS).map(line => clean(line.replace(/^#+\s*/, '')));
    } else {
      rows = text.split(/\r?\n/).filter(line => (/^#{1,6}\s/.test(line) || /^(?:[-*]\s*)?(?:from|발신|시각|at)\s*[:：]/i.test(line)) && !/[`$;|<>]/.test(line)).slice(0, MAX_ROWS).map(line => {
        const from = line.match(/^(?:[-*]\s*)?(?:from|발신)\s*[:：]\s*(OP|TC|MK|UX)\b/i);
        if (/^(?:[-*]\s*)?(?:from|발신)\s*[:：]/i.test(line)) return from ? `From: ${from[1]!.toUpperCase()}` : '';
        return clean(line.replace(/^#{1,6}\s*/, ''));
      }).filter(Boolean);
    }
    return { source: path, updated, rows, ...(rows.length ? {} : { reason: '미관측: 허용된 메타데이터 없음' }) };
  } catch {
    return { source: path, updated: '미상', rows: [], reason: '미관측: 읽기 실패' };
  }
}

function contextFacts(snapshot: unknown): string[] {
  const root = snapshot !== null && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot as Record<string, unknown> : {};
  const facts: string[] = [];
  const sourceFacts = Array.isArray(root.facts) ? root.facts as unknown[] : [];
  for (const item of sourceFacts.slice(0, MAX_ROWS)) {
    const value = item !== null && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {};
    const keys = value.kind === 'cell' ? ['id', 'status', 'owner', 'version', 'source']
      : value.kind === 'seat' ? ['seat', 'at', 'status', 'id', 'source']
      : value.kind === 'run' ? ['phase', 'elapsed', 'source'] : [];
    const values = safeObject(value, keys);
    if (Object.keys(values).length) facts.push(`${clean(value.kind)}: ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  }
  const sourceEvents = Array.isArray(root.events) ? root.events as unknown[] : [];
  for (const item of sourceEvents.slice(0, MAX_ROWS)) {
    const values = safeObject(item, ['at', 'kind', 'source', 'summary']);
    if (Object.keys(values).length) facts.push(`event: ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  }
  return facts.slice(0, MAX_ROWS);
}

export type SeatBootSection = { title: string; source: string; updated: string; rows: readonly string[]; reason?: string };

/** `facts === null` 이면 contextNow 절을 «생략»한다(TUI 부트 카드 — 턴 경로에서 버스를 안 읽는다). */
export function renderSeatBootCard(seat: string, sections: ReadonlyArray<SeatBootSection>, facts: readonly string[] | null, contextUpdated = '미상'): string {
  const out = facts === null
    ? [`# ${seat} 자리 부팅 카드`]
    : [`# ${seat} 자리 부팅 카드`, '', '## 현재 구조화 관측', '출처: elanous://context-now', `갱신: ${clean(contextUpdated)}`, ...(facts.length ? facts.map(row => `- ${clean(row)}`) : ['- 미관측: contextNow 구조화 facts/events 없음'])];
  for (const section of sections) out.push('', `## ${section.title}`, `출처: ${clean(section.source)}`, `갱신: ${clean(section.updated)}`, ...(section.rows.length ? section.rows.map(row => `- ${clean(row)}`) : [`- ${clean(section.reason ?? '미관측')}`]));
  return out.join('\n');
}

/** 자리의 현재 역할 선언 한 줄만 부트 카드에 싣는다. 긴 지시문 본문은 카드로 복사하지 않는다. */
function seatRoleSection(home: string, seat: string): { source: string; updated: string; rows: readonly string[]; reason?: string } {
  const root = join(home, 'elanous-hq');
  const path = join(root, 'seats', seat, 'AGENTS.local.md');
  if (!existsSync(path)) return { source: path, updated: '미상', rows: [], reason: '미관측: 파일 없음' };
  try {
    if (!isRegularSeatPath(home, root, path)) return { source: path, updated: '미상', rows: [], reason: '미관측: 일반 경로가 아님' };
    const role = readFileSync(path, 'utf8').slice(0, 4096).split(/\r?\n/)
      .map(line => line.match(/^\s*#?\s*역할\s*=\s*(.+)$/)?.[1])
      .find(Boolean);
    return { source: path, updated: statSync(path).mtime.toISOString(), rows: role ? [`역할: ${clean(role)}`] : [],
      ...(role ? {} : { reason: '미관측: 역할 선언 없음' }) };
  } catch {
    return { source: path, updated: '미상', rows: [], reason: '미관측: 읽기 실패' };
  }
}

/** «지난 세션» 절 — TUI 가 대화 끝마다 자리 작업 디렉터리 루트에 갈아 쓰는 `LAST_SESSION_FILE`(`prompt-library/universal-preamble.ts`)이 곧 지난 세션의 정본이다.
 *  카드도 같은 정본을 읽는다 — 머리 보일러플레이트(`## …`)는 빼고 요약 줄만 실는다. */
function lastSessionSection(home: string, seat: string): { source: string; updated: string; rows: readonly string[]; reason?: string } {
  const path = join(home, 'elanous-hq', 'seats', seat, LAST_SESSION_FILE);
  if (!existsSync(path)) return { source: path, updated: '미상', rows: [], reason: '미관측: 파일 없음' };
  try {
    if (!isRegularSeatPath(home, join(home, 'elanous-hq'), path)) return { source: path, updated: '미상', rows: [], reason: '미관측: 일반 경로가 아님' };
    const rows = readFileSync(path, 'utf8').slice(0, 256_000).split(/\r?\n/)
      .filter(line => line.trim() && !/^#{1,6}\s/.test(line))
      .slice(0, MAX_ROWS)
      .map(line => clean(line.replace(/^[-*]\s*/, '')));
    return { source: path, updated: statSync(path).mtime.toISOString(), rows, ...(rows.length ? {} : { reason: '미관측: 요약 줄 없음' }) };
  } catch {
    return { source: path, updated: '미상', rows: [], reason: '미관측: 읽기 실패' };
  }
}

/** SCOPE-STOP-EXPIRY — seats/<id>/SCOPE.md 의 STOP 은 만료 시각이 있어야 한다. 없거나 지났으면 경고, 미래면 조용. */
export function scopeStopBootRows(home: string, seat: string, now: Date): { source: string; updated: string; rows: string[]; reason?: string } {
  const path = join(home, 'elanous-hq', 'seats', seat, 'SCOPE.md');
  if (!existsSync(path)) return { source: path, updated: '미상', rows: [], reason: '미관측: SCOPE.md 없음' };
  try {
    if (!isRegularSeatPath(home, join(home, 'elanous-hq'), path)) return { source: path, updated: '미상', rows: [], reason: '미관측: 일반 경로가 아님' };
    const text = readFileSync(path, 'utf8').slice(0, 256_000);
    const warnings = scopeStopWarnings([{ seat, path, text }], now);
    const rows = warnings.map(warning => warning.reason === 'expired'
      ? `STOP 만료 ${warning.expiresAt ?? '미상'} — 경고, 침묵 보류 아님`
      : warning.reason === 'unrecognized-expiry'
        ? 'STOP 만료 형식 미인식 — 경고, 침묵 보류 아님'
        : 'STOP 만료 시각 없음 — 경고, 침묵 보류 아님');
    return { source: path, updated: statSync(path).mtime.toISOString(), rows, ...(rows.length ? {} : { reason: 'STOP 없음 또는 미만료' }) };
  } catch {
    return { source: path, updated: '미상', rows: [], reason: '미관측: SCOPE.md 읽기 실패' };
  }
}

/** HAND-TAB-ONE-CONTRACT — the «자리 계약» section: the seat's registry row (seat-roles.yaml ⊕ seat-registry.json ⊕ ladder),
 *  the same row `eln work next` resolves its scope from. One card for every hand instead of a hand-kept AGENTS.local.md copy. */
export function seatContractSection(seat: string, contract: () => SeatContract): SeatBootSection {
  try {
    const c = contract();
    return { title: '자리 계약', source: 'graphs/policies/seat-roles.yaml ⊕ seat-state/seat-registry.json', updated: new Date().toISOString(), rows: contractCardRows(c) };
  } catch (error) {
    return { title: '자리 계약', source: 'graphs/policies/seat-roles.yaml ⊕ seat-state/seat-registry.json', updated: '미상', rows: [], reason: `미관측: 계약 읽기 실패 (${clean(error instanceof Error ? error.message : String(error))})` };
  }
}

/** `<home>/elanous-hq/seat-state` — the boot card's seat-state root (one place for the HQ path in this file's card code). */
export function seatStateRootOf(home: string): string { return join(home, 'elanous-hq', 'seat-state'); }

/** 자리 카드의 파일·우편 절(동기) — `eln seat boot` 와 TUI 세션 부트(`dashboard/seat-boot-preamble.ts`)가 같이 쓴다. */
export function collectSeatBootSections(seat: string, options: { home: string; msgPath: string; now?: Date; contract?: () => SeatContract }): { sections: SeatBootSection[]; unread: number | null } {
  const root = seatStateRootOf(options.home);
  const seatDir = join(root, seat);
  let unread: number | null = null;
  try { unread = readUnreadCount(seat, options.msgPath); }
  catch { /* unavailable is not a measured zero */ }
  const sections: SeatBootSection[] = [
    seatContractSection(seat, options.contract ?? (() => liveSeatContract(seat, liveContractInputs({ seatStateRoot: root })))),
    { title: '자리 역할', ...seatRoleSection(options.home, seat) },
    { title: 'msg 원장', source: options.msgPath, updated: unread === null ? '미상' : new Date().toISOString(), rows: [`안 읽은 msg ${unread ?? '미관측'} (${seat})`] },
    { title: 'HANDOFF', ...metadata(options.home, root, join(seatDir, 'HANDOFF.md'), 'markdown') },
    { title: 'inbox', ...metadata(options.home, root, join(seatDir, 'inbox.md'), 'markdown') },
    { title: '수확 주장', ...metadata(options.home, root, join(seatDir, 'harvest-claims.tsv'), 'tsv') },
    { title: '예약', ...metadata(options.home, root, join(seatDir, 'scheduled.tsv'), 'tsv') },
    { title: '지난 세션', ...lastSessionSection(options.home, seat) },
    { title: 'SCOPE STOP', ...scopeStopBootRows(options.home, seat, options.now ?? new Date()) },
    { title: '공통 메모리 색인', ...metadata(options.home, root, join(root, 'memory', 'MEMORY.md'), 'memory') },
  ];
  return { sections, unread };
}

/** 표 줄을 칸으로 — 백틱 안의 `|`(예: `<pass|fail>`)는 칸 경계가 아니다. */
const cells = (line: string): string[] => (line.replace(/^\s*\|/, '').replace(/\|\s*$/, '').match(/(?:`[^`]*`|[^|`])+|(?<=\|)(?=\|)/g) ?? []).map(cell => cell.trim());
const backticked = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map(match => match[1]!);

/** L1 — 빠른 길 매뉴얼의 «무엇을 하려면 → 명령» 표를 고른 에이전트용 한 줄씩으로 접는다. ⚠️ 주석은 다른 에이전트만 이름 대면 뺀다. */
export function assembleSeatQuickPath(manual: string, agent: SeatAgent): string[] {
  const lines = manual.split(/\r?\n/);
  const start = lines.findIndex(line => /^##\s.*무엇.*명령/.test(line));
  if (start < 0) return [];
  const rows: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    if (!line.trim().startsWith('|') || /^\s*\|\s*-/.test(line)) continue;
    const [what = '', command = '', dont = ''] = cells(line);
    if (!what || what === '하려는 것') continue;
    const segments = command.split(' · ').filter(segment => {
      if (!segment.trim().startsWith('⚠️')) return true;
      const named = SEAT_AGENTS.filter(name => new RegExp(`\\b${name}\\b`, 'i').test(segment));
      return named.length === 0 || named.includes(agent);
    });
    const commands = segments.flatMap(segment => segment.trim().startsWith('⚠️') ? [segment.replace(/[`*]/g, '').trim()] : backticked(segment));
    rows.push(`${what.replace(/\*\*/g, '')} → ${commands.join(' · ') || '미관측: 명령 없음'}${dont ? ` ⛔ ${dont.replace(/\*\*/g, '')}` : ''}`);
  }
  return rows;
}

export type SeatMemoryEntry = { title: string; hook: string; updated: string };
type TacitCandidate = { label: string; details?: string[]; updated: string; hits: number; index: number };

const tokens = (text: string): Set<string> => new Set(text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(Boolean));
const hitsOf = (text: string, query: Set<string>): number => [...tokens(text)].filter(token => query.has(token)).length;
/** 최근(날짜) 먼저, 같은 날이면 적중(질의 낱말 겹침) 많은 것, 그다음 원래 순서. */
const recentThenHits = (a: TacitCandidate, b: TacitCandidate): number => b.updated.slice(0, 10).localeCompare(a.updated.slice(0, 10)) || b.hits - a.hits || a.index - b.index;

/** 제목 이외의 운영 지침을 보존한다. 상태·검증은 분류에 이미 반영되어 중복 표시하지 않는다. */
function knowhowDetails(text: string, prefix: string): string[] {
  return text.split(/\r?\n/).slice(1)
    .filter(line => line.trim() && !/^\s*-\s*(?:상태|검증)\s*:/.test(line))
    .flatMap(line => (line.trim().match(/.{1,140}/gu) ?? []).map(part => `${prefix} ↳ ${part}`));
}

/** L3 — 최근 문서 상위 5개는 본문까지, 기억은 상위 N을 보인다. 절별 출력 하드 캡은 없다. */
export function assembleSeatTacitKnowledge(input: { seat: string; agent: SeatAgent; knowhow: string; memories: readonly SeatMemoryEntry[]; now: Date; limit?: number }): string[] {
  const limit = Math.max(0, input.limit ?? SEAT_TACIT_TOP_N);
  const query = tokens(`${input.seat} ${input.agent}`);
  const { facts, refs } = splitKnowhow(parseKnowhowItems(input.knowhow, input.seat), input.now);
  const knowhow = [...facts, ...refs].map((item, index): TacitCandidate => {
    const prefix = `[문서${facts.includes(item) ? '' : '·검증 안 됨'}]`;
    const title = (item.text.split('\n', 1)[0] ?? '').replace(/^##\s*/, '');
    return {
      label: `${prefix} ${title}`,
      details: knowhowDetails(item.text, prefix),
      updated: item.verifiedAt?.toISOString() ?? '',
      hits: hitsOf(item.text, query),
      index,
    };
  }).sort(recentThenHits);
  const memories = input.memories.map((entry, index): TacitCandidate => ({
    label: `[기억] ${entry.title}${entry.hook ? ` — ${entry.hook}` : ''} (갱신 ${entry.updated.slice(0, 10) || '미상'})`,
    updated: entry.updated,
    hits: hitsOf(`${entry.title} ${entry.hook}`, query),
    index,
  })).sort(recentThenHits).slice(0, limit);
  const visibleKnowhow = knowhow.slice(0, SEAT_TACIT_TOP_N);
  const omittedKnowhow = knowhow.length - visibleKnowhow.length;
  return [SEAT_TRUST_LADDER,
    ...visibleKnowhow.flatMap(row => [row.label, ...(row.details ?? [])]),
    ...(omittedKnowhow ? [`[문서] 나머지 ${omittedKnowhow}항목은 원문 KNOWHOW 참고`] : []),
    ...memories.map(row => row.label)];
}

/** 저장소 안 일반 파일만 읽는다 — 링크가 저장소 밖을 가리키면 없는 것으로 친다. */
function readRepoDoc(repoRoot: string, path: string): { updated: string; text: string } | null {
  try {
    const suffix = relative(realpathSync(repoRoot), realpathSync(path));
    if (!suffix || suffix === '..' || suffix.startsWith(`..${sep}`) || suffix.startsWith(sep)) return null;
    const stat = statSync(path);
    if (!stat.isFile()) return null;
    return { updated: stat.mtime.toISOString(), text: readFileSync(path, 'utf8').slice(0, 256_000) };
  } catch { return null; }
}

function memoryEntries(home: string, root: string): { entries: SeatMemoryEntry[]; reason?: string } {
  const dir = join(root, 'memory');
  const index = join(dir, 'MEMORY.md');
  try {
    if (!existsSync(index)) return { entries: [], reason: '미관측: 기억 색인 파일 없음' };
    if (!isRegularSeatPath(home, root, index)) return { entries: [], reason: '미관측: 기억 색인이 일반 경로가 아님' };
    const entries = readFileSync(index, 'utf8').slice(0, 256_000).split(/\r?\n/).flatMap(line => {
      const match = line.match(/^-\s*\[([^\]]+)\]\(([^)]+)\)\s*(?:[—-]\s*(.*))?$/);
      if (!match) return [];
      const file = join(dir, match[2]!);
      try {
        if (!existsSync(file) || !isRegularSeatPath(home, root, file)) return [];
        return [{ title: match[1]!, hook: match[3] ?? '', updated: statSync(file).mtime.toISOString() }];
      } catch { return []; }
    });
    return entries.length ? { entries } : { entries, reason: '미관측: 기억 색인에 읽을 항목 없음' };
  } catch { return { entries: [], reason: '미관측: 기억 색인 읽기 실패' }; }
}

/** L1·L3 절 — `--agent` 를 줬을 때만 L0 카드 뒤에 붙는다. */
export function collectSeatLadderSections(seat: string, agent: SeatAgent, options: { home: string; repoRoot: string; now: Date }): SeatBootSection[] {
  const manualPath = join(options.repoRoot, SEAT_QUICKSTART_MANUAL);
  const manual = readRepoDoc(options.repoRoot, manualPath);
  const quick = manual ? assembleSeatQuickPath(manual.text, agent) : [];
  const knowhowPath = join(options.repoRoot, 'docs', 'roles', seat, 'KNOWHOW.md');
  const knowhow = readRepoDoc(options.repoRoot, knowhowPath);
  const root = join(options.home, 'elanous-hq', 'seat-state');
  const memories = memoryEntries(options.home, root);
  const tacit = assembleSeatTacitKnowledge({ seat, agent, knowhow: knowhow?.text ?? '', memories: memories.entries, now: options.now });
  const docs = tacit.filter(row => row.startsWith('[문서'));
  const remembered = tacit.filter(row => row.startsWith('[기억]'));
  const tacitRows = [
    SEAT_TRUST_LADDER,
    ...(docs.length ? docs : [knowhow ? '미관측: KNOWHOW 에 읽을 항목 없음' : '미관측: KNOWHOW 파일 없음']),
    ...(remembered.length ? remembered : [memories.reason ?? '미관측: 기억 없음']),
  ];
  return [
    { title: `L1 빠른 길 (${agent})`, source: manualPath, updated: manual?.updated ?? '미상', rows: quick, ...(quick.length ? {} : { reason: manual ? '미관측: «무엇→명령» 표 없음' : '미관측: 파일 없음' }) },
    { title: `L3 암묵지 (${agent})`, source: `${knowhowPath} ⊕ ${join(root, 'memory', 'MEMORY.md')}`, updated: knowhow?.updated ?? '미상', rows: tacitRows },
  ];
}

const AGENT_LIVE_KINDS: ReadonlySet<string> = new Set(['eln', 'codex', 'claude', 'claude-code']);

/** Infer agent runtime kind immediately after `els new`, before the async foreground probe ticks. */
export function inferLivePaneKind(pane: { readonly kind?: string; readonly command?: readonly string[] }): string | undefined {
  if (pane.kind && AGENT_LIVE_KINDS.has(pane.kind)) return pane.kind;
  if (Array.isArray(pane.command) && pane.command.length > 0) {
    const direct = kindOfCommand(pane.command);
    if (AGENT_LIVE_KINDS.has(direct)) return direct;
    if (shellExecsAgent(pane.command)) {
      const m = /(?:^|[;&|\n]\s*)exec\s+(?:\S*\/)?(eln|elanous|codex|claude|grok)(?:\s[^;&|\n]*)?\s*$/u.exec((pane.command[2] ?? '').trim());
      if (m?.[1]) return m[1] === 'elanous' ? 'eln' : m[1];
    }
  }
  return pane.kind;
}

/** Parse `els ls` JSON payload into live seat pane descriptors; returns null on unreadable/non-object payloads. */
export function parseLiveElsList(message: string): { panes: Array<{ seat: string; address: string; kind?: string }>; workspaces: Array<{ name: string; id?: string; coordinatorSeat?: string | null }> } | null {
  try {
    const list = JSON.parse(message) as { panes?: Array<{ seat?: string | null; address?: string; state?: string; ptyId?: string; kind?: string; command?: readonly string[] }>; workspaces?: Array<{ id?: string; name?: string; coordinatorSeat?: string | null }> };
    if (!list || typeof list !== 'object' || !Array.isArray(list.panes)) return null;
    return {
      panes: list.panes
        .filter((p) => p.seat && p.address && p.state !== 'exited' && p.ptyId)
        .map((p) => {
          const kind = inferLivePaneKind(p);
          return { seat: p.seat!, address: p.address!, ...(kind ? { kind } : {}) };
        }),
      workspaces: (list.workspaces ?? [])
        .filter((w) => typeof w.name === 'string' && w.name)
        .map((w) => ({ name: w.name!, ...(w.id ? { id: w.id } : {}), ...(w.coordinatorSeat ? { coordinatorSeat: w.coordinatorSeat } : {}) })),
    };
  } catch { return null; }
}

/** The live els list (local socket): seat panes (not exited · with a PTY) ⊕ workspaces (name · coordinator) · null = els unavailable. */
export async function liveElsList(): Promise<{ panes: Array<{ seat: string; address: string; kind?: string }>; workspaces: Array<{ name: string; id?: string; coordinatorSeat?: string | null }> } | null> {
  try {
    const { requestEls } = await import('../els/client.js');
    const { elsSocketPath } = await import('../els/server.js');
    const listed = await requestEls(elsSocketPath(), { op: 'ls' });
    if (listed.exitCode !== 0) return null;
    return parseLiveElsList(listed.message);
  } catch { return null; }
}

/** The live els panes with a seat · null = els unavailable (no live-pane anomalies). */
export async function liveElsPanes(): Promise<Array<{ seat: string; address: string; kind?: string }> | null> {
  return (await liveElsList())?.panes ?? null;
}

export function registerSeatBootCommands(command: Command, options: { home?: () => string; contextNow?: () => unknown; msgPath?: () => string; repoRoot?: () => string; now?: () => Date; livePanes?: () => Promise<Array<{ seat: string; address: string; kind?: string }> | null>; herdrLive?: () => ReadonlySet<string> | null } = {}): void {
  command.command('boot <seat>').description('현재 자리 카드 — 허용된 메타데이터만 읽기 전용 표시')
    .option('--agent <agent>', '에이전트(codex|elanous|claude) — 주면 L1 빠른 길 ⊕ L3 암묵지를 붙인다')
    .action(async (rawSeat: string, flags: { agent?: string }) => {
      const seat = rawSeat.toUpperCase();
      // HAND-TAB-ONE-CONTRACT — every registered seat has a card (a seat-roles.yaml row or a seat-registry.json binding).
      const home = options.home?.() ?? homedir();
      let contract: SeatContract | null = null;
      try { contract = liveSeatContract(seat, liveContractInputs({ seatStateRoot: seatStateRootOf(home) })); } catch { contract = null; }
      if (!(SEAT_ROLES as readonly string[]).includes(seat) && !(contract && (contract.registered || contract.binding))) {
        console.error(`seat boot: unknown seat ${rawSeat} — unregistered (no seat-roles.yaml row, no seat-registry.json binding · \`eln seat contract\` lists the registered seats)`);
        process.exitCode = 2; return;
      }
      const agent = flags.agent?.toLowerCase();
      if (agent !== undefined && !(SEAT_AGENTS as readonly string[]).includes(agent)) { console.error(`seat boot: unknown agent ${flags.agent} (codex|elanous|claude)`); process.exitCode = 2; return; }
      let facts: string[] = [];
      let contextUpdated = '미상';
      try {
        const snapshot = options.contextNow ? options.contextNow() : await (async () => {
          const mod = await import('../context-bus/context-now.js');
          return (mod.contextNow as unknown as (options: { audience: string }) => unknown)({ audience: 'operator' });
        })();
        const context = snapshot !== null && typeof snapshot === 'object' ? snapshot as Record<string, unknown> : {};
        contextUpdated = typeof context.at === 'string' ? clean(context.at) : '시각 미관측';
        facts = contextFacts(snapshot);
      } catch { facts = []; contextUpdated = '미관측: contextNow 조회 실패'; }
      const sections = collectSeatBootSections(seat, { home, msgPath: options.msgPath?.() ?? defaultMsgStorePath(), ...(contract ? { contract: () => contract! } : {}) }).sections;
      try {
        const { isHandSeat, resolveHandSupplyModel } = await import('../seat/hand-model-enforce.js');
        if (isHandSeat(seat)) {
          const supply = resolveHandSupplyModel(seat, { root: dirname(seatStateRootOf(home)) });
          if (supply) {
            sections.push({
              title: '공급 계획 모델',
              source: 'graphs/policies/llm/hands.yaml',
              updated: (options.now?.() ?? new Date()).toISOString(),
              rows: [`시작 모델 ${supply.provider}/${supply.model} (HAND-MODEL-ENFORCE)`],
            });
          }
        }
      } catch { /* fail-open when supply policy is unavailable */ }
      if (agent !== undefined) sections.push(...collectSeatLadderSections(seat, agent as SeatAgent, { home, repoRoot: options.repoRoot?.() ?? fileURLToPath(new URL('../../', import.meta.url)), now: options.now?.() ?? new Date() }));
      console.log(renderSeatBootCard(seat as SeatRole, sections, facts, contextUpdated));
    });
  // HAND-TAB-ONE-CONTRACT — every bound seat's contract row (seat-registry.json order) ⊕ anomalies (unregistered · no-runtime).
  command.command('contract [seat]').description('Seat contracts: the registry row each hand tab runs on (scope · runtime · wake · ✋ · lease) ⊕ anomalies · exit 3 = anomalies found or seat-registry.json unreadable')
    .option('--json', 'print as JSON')
    .action(async (rawSeat: string | undefined, flags: { json?: boolean }) => {
      const base = liveContractInputs({ seatStateRoot: seatStateRootOf(options.home?.() ?? homedir()) });
      const live = await (options.livePanes ?? liveElsPanes)();
      const inputs = live ? { ...base, live } : base;
      const bindings = rawSeat ? inputs.bindings.filter((b) => b.address === rawSeat.trim().toUpperCase()) : inputs.bindings;
      const { contracts, anomalies } = rawSeat && !bindings.length
        ? (() => { const c = liveSeatContract(rawSeat, inputs); return { contracts: [c], anomalies: c.anomalies }; })()
        : auditSeatContracts(bindings, inputs);
      if (flags.json) console.log(JSON.stringify({ contracts, anomalies, ...(inputs.bindingError ? { bindingError: inputs.bindingError } : {}) }));
      else {
        for (const c of contracts) console.log(contractLine(c));
        if (inputs.bindingError) console.log(`binding: ${inputs.bindingError}`);
        const n = (k: string): number => anomalies.filter((a) => a.kind === k).length;
        console.log(`contracts ${contracts.length} · unregistered ${n('unregistered')} · no-runtime ${n('no-runtime')} · stale-target ${n('stale-target')} · runtime-mismatch ${n('runtime-mismatch')} · legacy-name ${n('legacy-name')} · live els ${live ? `${live.length} panes` : 'unavailable'}`);
      }
      // An unreadable registry is not a clean audit: 0 contracts with a binding error exits 3 too.
      if (anomalies.length || inputs.bindingError) process.exitCode = 3;
    });
  // HAND-TAB-ONE-CONTRACT 3/3 — drop dead unregistered rows (kit/seat-area/contract.ts pruneCandidates). Prints the plan;
  // --yes removes them (the same lock as every registry writer). Exit 3 = rows to prune and not removed.
  command.command('contract-prune').description('Seat registry: drop unregistered rows with no live els/herdr pane, no open board cell and no ROLE.md (prints the plan · --yes removes)')
    .option('--yes', 'remove the planned rows')
    .option('--json', 'print as JSON')
    .action(async (flags: { yes?: boolean; json?: boolean }) => {
      const stateRoot = seatStateRootOf(options.home?.() ?? homedir());
      const inputs = liveContractInputs({ seatStateRoot: stateRoot });
      const live = await (options.livePanes ?? liveElsPanes)();
      if (!live) { console.error('seat contract-prune: els unavailable — no live pane list, nothing pruned'); process.exitCode = 2; return; }
      const wake = await import('../loops/msg-wake.js');
      const holders = new Set<string>();
      try {
        const { listChecklist } = await import('../release-loop/checklist.js');
        const { liveWorkingVersion } = await import('../release-loop/working-version.js');
        const { liveScheduledVersions } = await import('../kit/work-pull/board-walk-live.js');
        for (const v of new Set([liveWorkingVersion().version, ...liveScheduledVersions()])) {
          for (const c of listChecklist(v).items as Array<{ status: string; owner?: string; writer?: { seat?: string } }>) {
            if (c.status !== 'yellow' && c.status !== 'red') continue;
            for (const s of [c.owner, c.writer?.seat]) if (s) holders.add(s.split('/')[0]!.trim().toUpperCase());
          }
        }
      } catch (error) { console.error(`seat contract-prune: boards unreadable (${error instanceof Error ? error.message : String(error)}) — nothing pruned`); process.exitCode = 2; return; }
      const plan = pruneCandidates(inputs.bindings, { policy: inputs.policy, live, herdrLive: (options.herdrLive ?? (() => wake.liveHerdrPaneIds()))(), holders,
        hasRole: (seat) => existsSync(join(stateRoot, seat, 'ROLE.md')), isLocalHost: (host) => wake.isLocalWakeHost(host) });
      const removed = flags.yes && plan.prune.length ? wake.removeSeatRegistryRows(new Set(plan.prune), { seatStateRoot: stateRoot }).removed : [];
      if (flags.json) console.log(JSON.stringify({ ...plan, removed }));
      else {
        for (const s of plan.prune) console.log(`${flags.yes ? 'removed' : 'prune'} ${s}`);
        console.log(`prune ${plan.prune.length} · kept ${plan.kept.length} (${[...new Set(plan.kept.map((k) => k.why))].map((w) => `${w} ${plan.kept.filter((k) => k.why === w).length}`).join(' · ')})${flags.yes ? ` · removed ${removed.length}` : ' · run with --yes to remove'}`);
      }
      if (plan.prune.length && !flags.yes) process.exitCode = 3;
    });
  // HAND-NAME-GENERAL — rename a seat to a general name (seat-roles.yaml naming): the registry row keeps its binding and the
  // old name as an alias (mail · cell owners · a tab still under the old name follow it); seats/<new> is made with the old
  // AGENTS.local.md so `els seat <new>` opens the same seat. The old tab keeps running until it closes.
  command.command('rename <from> <to>').description('Rename a seat to a general name (HAND-<nn> · JUD-<n>) or a seat seat-roles.yaml declares by name (BRD): registry row ⊕ alias ⊕ seats/<to> folder')
    .action(async (fromRaw: string, toRaw: string) => {
      const from = fromRaw.trim().toUpperCase(); const to = toRaw.trim().toUpperCase();
      const stateRoot = seatStateRootOf(options.home?.() ?? homedir());
      const inputs = liveContractInputs({ seatStateRoot: stateRoot });
      const name = renameTargetName(to, inputs.policy);
      if (!name.ok) { console.error(`seat rename: ${to}: ${name.reason}`); process.exitCode = 2; return; }
      let row;
      try { row = (await import('../loops/msg-wake.js')).renameSeatRegistryRow(from, to, { seatStateRoot: stateRoot }).row; }
      catch (error) { console.error(`seat rename: ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 2; return; }
      const seats = join(dirname(stateRoot), 'seats');
      const { copyFileSync, mkdirSync } = await import('node:fs');
      mkdirSync(join(seats, to), { recursive: true });
      for (const f of ['AGENTS.local.md', 'CLAUDE.local.md']) {
        const src = join(seats, from, f); const dst = join(seats, to, f);
        if (existsSync(src) && !existsSync(dst)) copyFileSync(src, dst);
      }
      console.log(`renamed ${from} → ${to} · aliases ${(row.aliases ?? []).join(', ')} · folder seats/${to} · the ${from} tab retires when it closes (then \`els seat ${to}\`)`);
    });
  // AUTOPILOT-GOAL-CLEARING — another seat marks a seat's goal done: one structured mail (`goal-done:<ref>` ref + body
  // token). The receiving seat's autopilot clears the matching goal (`by:"mail"`). <goalRef> = goal id · `current` ·
  // a ≥4-char piece of the goal text.
  command.command('goal-done <seat> <goalRef>').description("Mark another seat's autopilot goal / pin done (posts a goal-done mail)")
    .requiredOption('--reason <text>', 'one line: what finished it (file · PR · mail)')
    .option('--from <seat>', 'sending seat (default: this directory\'s seat)')
    .action(async (rawSeat: string, goalRef: string, flags: { reason: string; from?: string }) => {
      const { resolveSeatId } = await import('../tui/seat-mail-boot.js');
      const from = (flags.from ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
      if (!from) { console.error('seat goal-done: no sending seat — pass --from <seat>'); process.exitCode = 2; return; }
      const { goalDoneMail } = await import('../session-autopilot/goal-clearing.js');
      const { MsgStore } = await import('../msg/msg-store.js');
      const store = new MsgStore(options.msgPath?.() ?? defaultMsgStorePath());
      try {
        const posted = store.post(goalDoneMail({ from, to: rawSeat.trim().toUpperCase(), goalRef: goalRef.trim(), reason: flags.reason }));
        console.log(`goal-done mail #${posted.id} → ${posted.to}: ${posted.body}`);
      } finally { store.close(); }
    });
  // OP-HANDLES-L2b (TRACE-OP-RESOURCE-OPTIMIZATION-1125): one-step assignment — owner ⊕ structured mail ⊕ idle wake,
  // with the writer check built in (refuses only when another seat's live PR holds the cell's paths).
  // FEDERATION HAND POOL (대표 11-25 [B]) — the derived pool view: hands, home scope, idle | working(scope, cell), close candidates.
  command.command('pool').description('The federation hand pool: each hand\'s home scope and state (idle | working(scope, cell)) · idle > N h = close candidate · judge hands excluded')
    .option('--json', 'print the pool as JSON')
    .option('--usage-json', 'print the usage ledger (per coordinator · per hand · waiting · KPI · anomalies · scale plan) as JSON')
    .option('--window <min>', 'usage window in minutes (default hand_pool.low_util_window_min)')
    .action(async (flags: { json?: boolean; usageJson?: boolean; window?: string }) => {
      const { liveHandPool } = await import('../seat/hand-pool-live.js');
      const { handPoolBoardLine, handPoolLines } = await import('../seat/hand-pool.js');
      const pool = await liveHandPool();
      const now = Date.now();
      if (flags.json) { console.log(JSON.stringify(pool)); return; }
      // HAND-POOL-LEDGER-SCALE — the usage table from the fed-state work events (read only · the scale itself runs in the
      // guardian's hand-pool graph). An unreadable ledger / policy says so on one line; the pool table above still prints.
      let usage: string[] = [];
      try {
        const { measureHandPool } = await import('../kit/hand-pool-scale/live.js');
        const { poolUsageLines } = await import('../kit/hand-pool-scale/index.js');
        const windowMin = flags.window !== undefined ? Number(flags.window) : undefined;
        const tick = await measureHandPool({ now, pool, ...(windowMin !== undefined && windowMin > 0 ? { windowMin } : {}) });
        if (flags.usageJson) { console.log(JSON.stringify({ usage: tick.usage, plan: tick.plan })); return; }
        usage = poolUsageLines(tick.usage, tick.plan);
      } catch (e) { usage = [`사용 원장 읽기 실패: ${e instanceof Error ? e.message : String(e)}`]; }
      for (const line of [...handPoolLines(pool, now), handPoolBoardLine(pool, now), ...usage]) console.log(line);
    });
  // HAND-POOL-LEDGER-SCALE — one hand-pool graph tick by hand (plan only unless --apply: the same doors as the live graph).
  command.command('pool-tick').description('Hand pool scale tick (the guardian\'s hand-pool graph node): usage ⊕ KPI ⊕ plan · --apply = open/close through the burst seat door ⊕ incident mail')
    .option('--apply', 'execute the plan (live) — without it the plan is only printed and the KPI snapshot written')
    .action(async (flags: { apply?: boolean }) => {
      const { handPoolTick } = await import('../kit/hand-pool-scale/node.js');
      console.log(JSON.stringify(await handPoolTick(flags.apply ? 'live' : 'manual')));
    });
  // HAND-MODEL-ENFORCE (P0 accelerator · 대표 12-01) — 수호자 틱의 손 탭 모델 준수 스윕.
  // els 등록부(panes ls) 모델을 공급 계획(llm/hands.yaml)과 대조해 어긋난 eln 탭의 지시문을 다시 쓴다
  // (전환 = 손 TUI 의 다음 턴 경계 적용 · 영수 원장 seat-model/enforce-receipts.jsonl) — claude/비-eln/30분+ 장기 턴/pick 없음은 OP 카드.
  command.command('model-enforce').description('Model-compliance sweep for running hand tabs (HAND-MODEL-ENFORCE): panes model vs the supply plan (llm/hands.yaml) — a mismatched eln tab switches at its next turn boundary (seat-model directive rewrite + receipt ledger) · claude/other runtime/long-turn/no-pick → OP card · readback «정책 밖 모델 탭 n» (guardian KPI out_of_policy_model_tabs)')
    .option('--dry', 'verdicts + receipts only — the directive and the ledger stay untouched')
    .option('--snapshot', 'also write the guardian KPI snapshot ({stateRoot}/loop-agents/guardian/hand-model-enforce.json)')
    .option('--json', 'print as JSON (verdicts ⊕ receipts ⊕ KPI)')
    .action(async (flags: { dry?: boolean; snapshot?: boolean; json?: boolean }) => {
      const { enforceHandModelPolicy, handModelTabRowFromPane, readUsedShareLive } = await import('../seat/hand-model-enforce.js');
      const { runHandModelEnforceTick } = await import('../seat/hand-model-enforce-tick.js');
      const { federationListing } = await import('../els/federation-client.js');
      const { llmPackView } = await import('../kit/resource-facts/llm-pack.js');
      const { effectiveInstanceRoot } = await import('../instance/resolve.js');
      if (flags.snapshot) {
        const res = await runHandModelEnforceTick({ stage: flags.dry ? 'manual' : 'live' });
        if (flags.json) {
          console.log(JSON.stringify({ outOfPolicy: res.outOfPolicy, verdicts: res.snapshot.verdicts, receipts: res.snapshot.receipts, snapshotPath: res.snapshotPath }, null, 2));
        } else {
          for (const line of res.snapshot.lines) console.log(line);
        }
        return;
      }
      const root = effectiveInstanceRoot();
      const now = new Date();
      const listed = await federationListing();
      const rows = (listed?.panes ?? [])
        .map(pane => handModelTabRowFromPane(pane, root, { nowMs: now.getTime() }))
        .filter((row): row is NonNullable<ReturnType<typeof handModelTabRowFromPane>> => row !== null);
      const claudeHands = llmPackView('claude-hands') as { claude_code?: { launch?: { model?: string } } };
      const out = enforceHandModelPolicy(rows, {
        root,
        usedShare: readUsedShareLive(),
        claudeLaunchModel: claudeHands?.claude_code?.launch?.model ?? 'opus',
        opSeat: 'OP',
        now,
        dry: flags.dry === true,
      });
      if (flags.json) {
        console.log(JSON.stringify({ outOfPolicy: out.outOfPolicy, verdicts: out.verdicts, receipts: out.receipts }, null, 2));
      } else {
        for (const line of out.lines) console.log(line);
      }
    });
  // SPACE-LEAD-HUMAN (대표 11-25 [A②]) — which spaces a person leads (config federation.humanLead · default off).
  command.command('lead').description('Space leads: which spaces a person leads (✋ go to their Telegram/PWA card · 60 min escalation) · switch: eln config set federation.humanLead.enabled true')
    .option('--json', 'print as JSON')
    .action(async (flags: { json?: boolean }) => {
      const { liveHumanLeads } = await import('../seat/space-lead-live.js');
      const leads = [...liveHumanLeads().values()];
      if (flags.json) { console.log(JSON.stringify(leads)); return; }
      if (!leads.length) { console.log('human lead mode: off (every space lead is a tab) — turn on: eln config set federation.humanLead.enabled true'); return; }
      for (const lead of leads) console.log(`${lead.coordinator}: human lead ${lead.who} · escalates after ${Math.round(lead.escalateAfterMs / 60_000)}m · channel = decision cards (Telegram / PWA)`);
    });
  command.command('assign <seat> <cellId>').description('Assign a checklist cell to a hand seat (or POOL = borrow the longest-idle hand): owner + assignment mail (+30m due) + idle wake · built-in writer check')
    .option('--why <line>', 'one line: why this seat, why now')
    .option('--from <seat>', 'assigning coordinator seat (default: ELANOUS_TRACK, then this directory\'s seat)')
    .option('--version <v>', 'release checklist version (default: the dev version)')
    .option('--json', 'print the result as JSON')
    .option('--p0', 'P0/demo push past a live scope 행정관 (otherwise hands pull with `eln work next`)')
    .option('--steward', 'internal: the scope 행정관 itself (it already holds the shared wake claim)')
    .option('--force', 'a human override: past the target-release and assign-rate guards (loops never pass it)')
    .option('--caller <name>', 'who is calling (logged): resource-steward · next-action · … (default: cli:<parent pid>)')
    .action(async (rawSeat: string, cellId: string, flags: { why?: string; from?: string; version?: string; json?: boolean; p0?: boolean; steward?: boolean; force?: boolean; caller?: string }) => {
      const { resolveSeatId } = await import('../tui/seat-mail-boot.js');
      let actor = (flags.from ?? process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
      // CLAUDE-OP-PROXY-IDENTITY — a claimed CLAUDE-OP assigns as OP only from the verified proxy session (audited · noticed).
      if (actor === 'CLAUDE-OP') {
        const { resolveProxyActor } = await import('../proxy/proxy-identity.js');
        const r = resolveProxyActor({ claimed: actor, op: 'seat-assign', target: `${rawSeat.toUpperCase()} ${cellId}` });
        if (r.kind !== 'proxy') { console.error(r.kind === 'refused' ? `seat assign: ${r.line}` : 'seat assign: proxy refused'); process.exitCode = 2; return; }
        actor = r.actor;
      }
      const { seatAssign } = await import('../seat/seat-assign.js');
      const { liveSeatAssignDeps } = await import('../seat/seat-assign-live.js');
      const result = await seatAssign({ seat: rawSeat, cellId, actor, ...(flags.why ? { why: flags.why } : {}), ...(flags.version ? { version: flags.version } : {}),
        ...(flags.p0 ? { p0: true } : {}), ...(flags.steward ? { steward: true } : {}), ...(flags.force ? { force: true } : {}),
        caller: flags.caller?.trim() || `cli:${process.ppid}` }, liveSeatAssignDeps());
      // FED-FACT-OP-ACTIONS — the assignment is the actor's action (a repeat within 30 min is not a new one). Fail-open.
      if (result.ok && !result.already) (await import('../fed-state/actions.js')).recordAction({ kind: 'assign', by: actor, cell: result.cellId, to: result.seat, ref: result.version, ...(flags.why ? { why: flags.why } : {}), source: 'seat-assign' });
      if (flags.json) console.log(JSON.stringify(result));
      else if (result.ok) for (const line of result.lines) console.log(line);
      else console.error(result.reason);
      if (!result.ok) process.exitCode = result.code === 'live-writer' || result.code === 'pool-empty' ? 1 : 2;
    });
  // OP-DIRECT-ASSIGN (CEO 11-26) — the scope steward's veto over a direct assignment: reason-bound, audited, mailed to OP.
  command.command('veto <cellId>').description('Steward veto: unassign (or --to reassign) a cell in your scope · reason required · audited (checklist history) · mailed to OP')
    .requiredOption('--reason <line>', 'one line: why the assignment is wrong')
    .option('--to <seat>', 'reassign to this seat (default: unassign — back to the board)')
    .option('--from <seat>', 'the vetoing steward seat (default: ELANOUS_TRACK, then this directory\'s seat)')
    .option('--version <v>', 'release checklist version (default: the current release)')
    .option('--json', 'print the result as JSON')
    .action(async (cellId: string, flags: { reason: string; to?: string; from?: string; version?: string; json?: boolean }) => {
      const { resolveSeatId } = await import('../tui/seat-mail-boot.js');
      const actor = (flags.from ?? process.env.ELANOUS_TRACK ?? resolveSeatId(process.cwd()) ?? '').trim().toUpperCase();
      const { seatVeto } = await import('../seat/seat-veto.js');
      const { liveSeatVetoDeps } = await import('../seat/seat-assign-live.js');
      const result = seatVeto({ cellId, actor, reason: flags.reason, ...(flags.to ? { to: flags.to } : {}), ...(flags.version ? { version: flags.version } : {}) }, liveSeatVetoDeps());
      // FED-FACT-RELEASE-KIND — board returns record cell:release (separate from steward cell:veto); --to records cell:reassign. Fail-open.
      if (result.ok) {
        const actions = await import('../fed-state/actions.js');
        const kind = actions.classifySeatVetoAction({ actor, from: result.from, to: result.to, audit: result.audit });
        actions.recordAction({ kind, by: actor, cell: result.cellId, ...(result.to ? { to: result.to } : {}), ref: result.version, why: flags.reason, source: 'seat-veto' });
      }
      if (flags.json) console.log(JSON.stringify(result));
      else if (result.ok) for (const line of result.lines) console.log(line);
      else console.error(result.reason);
      if (!result.ok) process.exitCode = result.code === 'lost' ? 1 : 2;
    });
  command.command('wake-claim <seat>').description('Shared wake ledger: claim the 20-min wake window for a seat (any waker — steward · assign · idle-nudge · coach) · exit 5 = already woken · exit 6 = 2 wakes unanswered (raise ✋ instead)')
    .requiredOption('--by <who>', 'the waker (seat or script name)')
    .option('--cell <id>', 'the cell the wake is about')
    .action(async (seat: string, flags: { by: string; cell?: string }) => {
      const { claimSeatWake, defaultWakeLedgerPath } = await import('../seat/wake-ledger.js');
      const { lastTurnAt } = await import('../msg/diverted-mail.js');
      let last: number | null = null;
      try { last = lastTurnAt(seat); } catch { last = null; }
      const claim = claimSeatWake(defaultWakeLedgerPath(), { seat, by: flags.by, ...(flags.cell ? { cell: flags.cell } : {}), atMs: Date.now(), ...(last === null ? {} : { lastActivityMs: last }) });
      console.log(claim.ok ? `wake claimed: ${seat.toUpperCase()} by ${flags.by}` : claim.line);
      // RAIL30 ⑤ — exit 6 = the seat ignored 2 wakes for this cause: raise one ✋ (first refusal only), do not wake.
      process.exitCode = claim.ok ? 0 : claim.unanswered ? 6 : 5;
    });
  command.command('attention <seat>').description('SIGNAL-ATTENTION-CHANNEL: send a wake-only panel signal (idle-nudge · coach-card · steward-wake · assign-wake) with 0 mail writes')
    .requiredOption('--source <source>', 'idle-nudge | coach-card | steward-wake | assign-wake')
    .requiredOption('--line <text>', 'single-line wake prompt')
    .option('--cell <id>', 'the cell the wake is about')
    .option('--json', 'JSON output')
    .action(async (seat: string, flags: { source: string; line: string; cell?: string; json?: boolean }) => {
      const { defaultAttentionAuditPath, normalizeAttentionSource, sendAttentionSignal } = await import('../seat/attention-channel.js');
      const { defaultWakeLedgerPath } = await import('../seat/wake-ledger.js');
      const { lastTurnAt } = await import('../msg/diverted-mail.js');
      const { spawnElanousSync } = await import('../instance/spawn-elanous.js');
      let last: number | null = null;
      try { last = lastTurnAt(seat); } catch { last = null; }
      const source = normalizeAttentionSource(flags.source);
      const result = sendAttentionSignal(
        { seat, source, line: flags.line, ...(flags.cell ? { cell: flags.cell } : {}), ...(last === null ? {} : { lastActivityMs: last }) },
        {
          wakeLedgerPath: defaultWakeLedgerPath(),
          auditPath: defaultAttentionAuditPath(),
          deliverPane: ({ seat: targetSeat, line }) => {
            const run = spawnElanousSync(['els', 'send', targetSeat, line], { encoding: 'utf8' });
            return {
              ok: run.status === 0,
              transport: 'els-pane',
              detail: String(run.stdout || run.stderr || '').trim() || `exit=${run.status ?? 1}`,
            };
          },
        },
      );
      if (flags.json) console.log(JSON.stringify(result));
      else console.log(`attention ${result.seat} [${result.source}] status=${result.status} mailWrites=${result.mailWrites}`);
      process.exitCode = result.status === 'sent' ? 0 : result.status === 'suppressed' ? 5 : result.status === 'escalated' ? 6 : 1;
    });
  command.command('close <seat>').description('닫기 전 몫 목록을 보이고, 받는 자리가 없으면 거부한다')
    .option('--handoff-to <seat>', '몫을 받을 등록된 자리')
    .option('--force', '받는 자리 없이 닫기. 사유 필수')
    .option('--reason <text>', '--force 사유')
    .action((rawSeat: string, flags: { handoffTo?: string; force?: boolean; reason?: string }) => {
      const home = options.home?.() ?? homedir();
      const repoRoot = options.repoRoot?.() ?? fileURLToPath(new URL('../../', import.meta.url));
      const known = readKnownSeatIds(home, repoRoot);
      const seatDir = join(home, 'elanous-hq', 'seat-state', rawSeat.toUpperCase());
      const shares: SeatCloseShare[] = [];
      const claims = join(seatDir, 'harvest-claims.tsv');
      const wakeups = join(seatDir, 'scheduled.tsv');
      if (existsSync(claims)) shares.push({ kind: 'claim', id: 'harvest-claims.tsv', detail: 'present' });
      if (existsSync(wakeups)) shares.push({ kind: 'wakeup', id: 'scheduled.tsv', detail: 'present' });
      const result = planSeatClose({
        seat: rawSeat,
        ...(flags.handoffTo ? { handoffTo: flags.handoffTo } : {}),
        ...(flags.force ? { force: true } : {}),
        ...(flags.reason ? { forceReason: flags.reason } : {}),
      }, { home, knownSeats: known, shares });
      if (!result.ok) {
        console.error(result.reason);
        process.exitCode = 2;
        return;
      }
      for (const line of result.lines) console.log(line);
      recordSeatClose(result, { home, knownSeats: known, shares });
    });
}

