import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { PROJECT_ANCHOR_LAST_SESSION_FILE as LAST_SESSION_FILE } from '../prompt-library/project-anchor-paths.js';
import { redactSecretText } from '../debug/log.js';
import { readUnreadCount } from '../msg/msg-unread-count.js';
import { scopeStopWarnings } from '../seat-scope/stop-expiry.js';
import { contractCardRows, liveContractInputs, liveSeatContract, type SeatContract } from '../kit/seat-area/contract.js';

const cardLimits = { fieldChars: 160, rows: 12 };
export const cleanSeatBootField = (value: unknown): string => redactSecretText(String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim()).slice(0, cardLimits.fieldChars);
const safeObject = (value: unknown, keys: readonly string[]): Record<string, string> => {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  return Object.fromEntries(keys.filter(key => source[key] !== undefined && source[key] !== null).map(key => [key, cleanSeatBootField(source[key])]));
};

export function isRegularSeatPath(home: string, root: string, path: string): boolean {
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
      rows = text.split(/\r?\n/).slice(1).filter(Boolean).slice(0, cardLimits.rows).map(line => {
        const cells = line.split('\t');
        return allowed.map((key, i) => indexes[i] < 0 ? '' : `${key}=${cleanSeatBootField(cells[indexes[i]])}`).filter(Boolean).join(' · ');
      }).filter(Boolean);
    } else if (kind === 'memory') {
      rows = text.split(/\r?\n/).filter(line => /^#{1,6}\s/.test(line)).slice(0, cardLimits.rows).map(line => cleanSeatBootField(line.replace(/^#+\s*/, '')));
    } else {
      rows = text.split(/\r?\n/).filter(line => (/^#{1,6}\s/.test(line) || /^(?:[-*]\s*)?(?:from|발신|시각|at)\s*[:：]/i.test(line)) && !/[`$;|<>]/.test(line)).slice(0, cardLimits.rows).map(line => {
        const from = line.match(/^(?:[-*]\s*)?(?:from|발신)\s*[:：]\s*(OP|TC|MK|UX)\b/i);
        if (/^(?:[-*]\s*)?(?:from|발신)\s*[:：]/i.test(line)) return from ? `From: ${from[1]!.toUpperCase()}` : '';
        return cleanSeatBootField(line.replace(/^#{1,6}\s*/, ''));
      }).filter(Boolean);
    }
    return { source: path, updated, rows, ...(rows.length ? {} : { reason: '미관측: 허용된 메타데이터 없음' }) };
  } catch {
    return { source: path, updated: '미상', rows: [], reason: '미관측: 읽기 실패' };
  }
}

export function contextFacts(snapshot: unknown): string[] {
  const root = snapshot !== null && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot as Record<string, unknown> : {};
  const facts: string[] = [];
  const sourceFacts = Array.isArray(root.facts) ? root.facts as unknown[] : [];
  for (const item of sourceFacts.slice(0, cardLimits.rows)) {
    const value = item !== null && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {};
    const keys = value.kind === 'cell' ? ['id', 'status', 'owner', 'version', 'source']
      : value.kind === 'seat' ? ['seat', 'at', 'status', 'id', 'source']
      : value.kind === 'run' ? ['phase', 'elapsed', 'source'] : [];
    const values = safeObject(value, keys);
    if (Object.keys(values).length) facts.push(`${cleanSeatBootField(value.kind)}: ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  }
  const sourceEvents = Array.isArray(root.events) ? root.events as unknown[] : [];
  for (const item of sourceEvents.slice(0, cardLimits.rows)) {
    const values = safeObject(item, ['at', 'kind', 'source', 'summary']);
    if (Object.keys(values).length) facts.push(`event: ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  }
  return facts.slice(0, cardLimits.rows);
}

export type SeatBootSection = { title: string; source: string; updated: string; rows: readonly string[]; reason?: string };

/** `facts === null` 이면 contextNow 절을 «생략»한다(TUI 부트 카드 — 턴 경로에서 버스를 안 읽는다). */
export function renderSeatBootCard(seat: string, sections: ReadonlyArray<SeatBootSection>, facts: readonly string[] | null, contextUpdated = '미상'): string {
  const out = facts === null
    ? [`# ${seat} 자리 부팅 카드`]
    : [`# ${seat} 자리 부팅 카드`, '', '## 현재 구조화 관측', '출처: elanous://context-now', `갱신: ${cleanSeatBootField(contextUpdated)}`, ...(facts.length ? facts.map(row => `- ${cleanSeatBootField(row)}`) : ['- 미관측: contextNow 구조화 facts/events 없음'])];
  for (const section of sections) out.push('', `## ${section.title}`, `출처: ${cleanSeatBootField(section.source)}`, `갱신: ${cleanSeatBootField(section.updated)}`, ...(section.rows.length ? section.rows.map(row => `- ${cleanSeatBootField(row)}`) : [`- ${cleanSeatBootField(section.reason ?? '미관측')}`]));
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
    return { source: path, updated: statSync(path).mtime.toISOString(), rows: role ? [`역할: ${cleanSeatBootField(role)}`] : [],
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
      .slice(0, cardLimits.rows)
      .map(line => cleanSeatBootField(line.replace(/^[-*]\s*/, '')));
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
    return { title: '자리 계약', source: 'graphs/policies/seat-roles.yaml ⊕ seat-state/seat-registry.json', updated: '미상', rows: [], reason: `미관측: 계약 읽기 실패 (${cleanSeatBootField(error instanceof Error ? error.message : String(error))})` };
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
