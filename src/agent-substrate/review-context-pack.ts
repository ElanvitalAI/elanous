/**
 * REVIEW-CONTEXT-PACK — self review 가 «리뷰 맥락 팩» 을 만들어 리뷰 프롬프트에 싣는다.
 *
 * 0.2.38 까지는 OP 스크립트(seat-state/OP/tools/review-context.sh)가 `--context-text` 로 맥락을 주입했다.
 * 이 모듈은 그것을 제품으로 옮긴다. 다섯 갈래:
 *   ① PR 에 묶인 칸의 제목·완료 경계
 *   ② 판·출시 일정과 필수 칸
 *   ③ 대표 결정·운영 규칙 (저장소 문서 한 곳에서 읽음)
 *   ④ 같은 파일을 만지는 열린 PR · 지난 24h main 착지 (본부 사본과 로컬 git — GitHub 목록을 읽지 않는다)
 *   ⑤ must-fix 기준 (완료 경계·회귀·보안·결정 위반만)
 *
 * 규칙: 6KB 상한 · 각 갈래는 서로 독립적으로 실패하며, 실패한 갈래만 «미측정» 으로 남고 나머지 갈래와
 * 리뷰는 그대로 계속된다. «미측정» 은 «결함 없음» 이 아니다.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { liveGhGovernorDeps, liveGhGovernorPolicy, type GovernorDeps } from '../kit/gh-governor/index.js';
import { lastOpenPrSnapshotFile, readLocalGitLatestState, readOpenPrSnapshot, readOpenPrSnapshotFile, sleepSync, snapshotSlug, type SnapshotDeps } from '../kit/gh-governor/open-pr-snapshot.js';

export const REVIEW_CONTEXT_PACK_CAP_BYTES = 6 * 1024;
/** ③ 대표 결정·운영 규칙을 읽는 «저장소 문서 한 곳». */
const REVIEW_CONTEXT_PACK_DECISIONS_DOC = 'AGENTS.md';
/** ② 판·출시 일정을 읽는 문서. */
const REVIEW_CONTEXT_PACK_RELEASE_DOC = join('release', 'next.md');
/** ④ «지난 24h main 착지» 창. */
const REVIEW_CONTEXT_PACK_LANDING_WINDOW_HOURS = 24;

export type ReviewContextPackBranchId = 'cell' | 'release' | 'decisions' | 'overlap' | 'must-fix';

export interface ReviewContextPackBranch {
  id: ReviewContextPackBranchId;
  title: string;
  status: 'measured' | 'unmeasured';
  lines: string[];
  /** status==='unmeasured' 인 이유(갈래별 독립 실패). */
  reason?: string;
  /** ④ 가 읽은 사본의 시각 — 리뷰 결과에 `overlapSource` 로 남는다. */
  source?: { openPrs: string; main: string };
}

export interface ReviewContextPack {
  text: string;
  branches: ReviewContextPackBranch[];
  truncated: boolean;
  bytes: number;
}

export interface ReviewContextPackGhResult {
  ok: boolean;
  stdout: string;
  error?: string;
}

/** gh 호출 seam — 시험은 fake-bin(가짜 `gh` 실행 파일)이나 이 함수 주입으로 같은 경로를 지난다. */
export type ReviewContextPackGh = (args: readonly string[]) => ReviewContextPackGhResult;

export interface ReviewContextPackInput {
  /** 리뷰 대상 PR 번호(정규화된 숫자 문자열). */
  pr: string;
  /** Reuse the already fetched PR metadata so packing adds no duplicate view request. */
  prTitle?: string;
  prBody?: string;
  /** 이 PR 이 만지는 파일 목록 — ④ 겹침 판정에 쓴다. */
  files?: readonly string[];
  /** 저장소 루트(②③ 문서를 여기서 읽는다). */
  rootDir?: string;
  decisionsDoc?: string;
  releaseDoc?: string;
  /** DEAD-EXPORT-PREGATE 경고 JSON. 있으면 팩 본문 끝에 파일:줄로 붙인다. 없으면 생략. */
  deadExportReportPath?: string;
  /** 리뷰 대상 PR 의 head 커밋 OID(#38412 r5 — 전체 또는 단축). 주어지면 경고 리포트의 head 키와
   *  대조해 다른 PR/head 의 낡은 리포트 재사용 오염을 막는다(레포 루트 고정 파일 문제). */
  reviewHead?: string;
  gh?: ReviewContextPackGh;
  /** ④ 를 답하는 본부 사본과 로컬 main. 없으면 «미측정» 이고, GitHub 목록으로 묻지 않는다. */
  shared?: () => SharedPrFacts;
  readFile?: (path: string) => string | undefined;
  now?: () => number;
  capBytes?: number;
  landingWindowHours?: number;
}

const BRANCH_TITLES: Record<ReviewContextPackBranchId, string> = {
  cell: '칸 — 제목·완료 경계',
  release: '판·출시 일정과 필수 칸',
  decisions: '👑 결정·운영 규칙',
  overlap: '같은 파일을 만지는 열린 PR · 지난 24h main 착지',
  'must-fix': 'must-fix 기준',
};

function unmeasured(id: ReviewContextPackBranchId, reason: string): ReviewContextPackBranch {
  return { id, title: BRANCH_TITLES[id], status: 'unmeasured', lines: [], reason: clipText(reason, 200) };
}

function measured(id: ReviewContextPackBranchId, lines: string[]): ReviewContextPackBranch {
  return { id, title: BRANCH_TITLES[id], status: 'measured', lines };
}

function unmeasuredBranch(branch: ReviewContextPackBranch, reason: string): ReviewContextPackBranch {
  return { ...branch, status: 'unmeasured', lines: [], reason: clipText(reason, 200) };
}

function clipText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, Math.max(1, max - 1))}…`;
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** 기본 gh 실행기 — PATH 위의 `gh` 를 그대로 부른다(fake-bin 무대는 PATH 만 바꾼다). */
export function spawnReviewContextPackGh(bin = 'gh'): ReviewContextPackGh {
  return (args) => {
    try {
      const result = spawnSync(bin, [...args], {
        encoding: 'utf8',
        timeout: 20_000,
        env: { ...process.env },
      });
      if (result.error) return { ok: false, stdout: result.stdout ?? '', error: reasonOf(result.error) };
      if (result.status !== 0) {
        const stderr = (result.stderr ?? '').trim();
        return { ok: false, stdout: result.stdout ?? '', error: stderr || `gh exited ${result.status}` };
      }
      return { ok: true, stdout: result.stdout ?? '' };
    } catch (error) {
      return { ok: false, stdout: '', error: reasonOf(error) };
    }
  };
}

/** 경고 JSON의 warnings[] 를 «파일:줄 이름» 으로. 파일이 없거나 깨지면 빈 목록(팩은 계속). */
export function deadExportWarningLines(input: ReviewContextPackInput): string[] {
  if (!input.deadExportReportPath) return [];
  const text = makeReader(input)(input.deadExportReportPath);
  if (!text) return [];
  const parsed = parseJson(text) as { warnings?: unknown; head?: unknown; pr?: unknown } | undefined;
  if (!parsed || !Array.isArray(parsed.warnings)) return [];
  if (!deadExportReportMatches(parsed, input)) return [];
  return parsed.warnings.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const row = item as { file?: unknown; line?: unknown; name?: unknown };
    if (typeof row.file !== 'string' || typeof row.name !== 'string' || typeof row.line !== 'number') return [];
    return [`${row.file}:${row.line} ${row.name}`];
  });
}

/** 출처 키 대조(#38412 r5): 리포트에 박힌 head·pr 가 현재 리뷰와 다르거나 증명이 없으면
 *  낡은 재사용으로 보고 경고를 버린다. head 는 단축/전체 OID 양쪽을 접두사로 비교한다. */
function deadExportReportMatches(report: { head?: unknown; pr?: unknown }, input: ReviewContextPackInput): boolean {
  if (typeof input.reviewHead === 'string' && input.reviewHead.length >= 7) {
    const head = typeof report.head === 'string' ? report.head.toLowerCase() : '';
    const expected = input.reviewHead.toLowerCase();
    if (!head || !(expected.startsWith(head) || head.startsWith(expected))) return false;
  }
  if (typeof report.pr === 'string' && report.pr !== '' && input.pr !== report.pr) return false;
  return true;
}

function makeReader(input: ReviewContextPackInput): (path: string) => string | undefined {
  if (input.readFile) return input.readFile;
  return (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return undefined;
    }
  };
}

function docPath(input: ReviewContextPackInput, doc: string): string {
  const root = input.rootDir ?? process.cwd();
  return isAbsolute(doc) ? doc : join(root, doc);
}

/** ① PR 에 묶인 칸의 제목·완료 경계 — PR 본문에서 읽는다. */
function cellBranch(input: ReviewContextPackInput, gh: ReviewContextPackGh): ReviewContextPackBranch {
  try {
    let prTitle = input.prTitle ?? '';
    let body = input.prBody ?? '';
    if (input.prTitle === undefined || input.prBody === undefined) {
      const result = gh(['pr', 'view', input.pr, '--json', 'number,title,body']);
      if (!result.ok) return unmeasured('cell', result.error ?? 'gh pr view failed');
      const view = parseJson(result.stdout) as { title?: unknown; body?: unknown } | undefined;
      if (!view || typeof view !== 'object') return unmeasured('cell', 'gh pr view returned non-JSON');
      body = typeof view.body === 'string' ? view.body : '';
      prTitle = typeof view.title === 'string' ? view.title : '';
    }
    const cellMatch = /칸\s*[:·]?\s*([^\s·\]]+)/.exec(body);
    const cellTitle = cellMatch?.[1] ?? prTitle;
    const boundaries = body
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => /완료 경계/.test(line) || /^경계\s*:/.test(line))
      .map((line) => clipText(line.replace(/^[-*·]\s*/, '').replace(/^경계\s*:\s*/, ''), 240))
      .slice(0, 8);
    const lines = [
      ...(cellTitle ? [`칸 경계: 칸 제목 = ${clipText(cellTitle, 120)}`] : []),
      ...boundaries.map((boundary) => `칸 경계: ${boundary}`),
    ];
    if (lines.length === 0) return unmeasured('cell', 'pr 본문에 칸·완료 경계가 없다');
    return measured('cell', lines);
  } catch (error) {
    return unmeasured('cell', reasonOf(error));
  }
}

/** ② 판·출시 일정과 필수 칸 — 저장소 문서에서 읽는다. */
function releaseBranch(input: ReviewContextPackInput): ReviewContextPackBranch {
  try {
    const read = makeReader(input);
    const doc = input.releaseDoc ?? REVIEW_CONTEXT_PACK_RELEASE_DOC;
    const text = read(docPath(input, doc));
    if (text === undefined) return unmeasured('release', `문서 없음: ${doc}`);
    const lines = text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .slice(0, 8)
      .map((line) => `판·일정: ${clipText(line.replace(/^[-*·#]+\s*/, ''), 200)}`);
    if (lines.length === 0) return unmeasured('release', `문서가 비어 있다: ${doc}`);
    return measured('release', lines);
  } catch (error) {
    return unmeasured('release', reasonOf(error));
  }
}

/** ③ 대표 결정·운영 규칙 — 저장소 문서 «한 곳» 에서 읽는다. */
function decisionsBranch(input: ReviewContextPackInput): ReviewContextPackBranch {
  try {
    const read = makeReader(input);
    const doc = input.decisionsDoc ?? REVIEW_CONTEXT_PACK_DECISIONS_DOC;
    const text = read(docPath(input, doc));
    if (text === undefined) return unmeasured('decisions', `문서 없음: ${doc}`);
    const all = text.split('\n').map((line) => line.trim());
    const decisions = all.filter((line) => line.includes('👑'));
    const picked = (decisions.length > 0 ? decisions : all.filter((line) => /결정|운영 규칙/.test(line))).slice(0, 5);
    const lines = picked.map((line) => `결정: ${clipText(line.replace(/^[-*·]+\s*/, ''), 240)}`);
    if (lines.length === 0) return unmeasured('decisions', `결정 줄이 없다: ${doc}`);
    return measured('decisions', lines);
  } catch (error) {
    return unmeasured('decisions', reasonOf(error));
  }
}

interface GhPrListItem {
  number?: unknown;
  title?: unknown;
  files?: unknown;
  mergedAt?: unknown;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === 'string' ? item : (item as { path?: unknown })?.path))
    .filter((item): item is string => typeof item === 'string');
}

/** The file the sending host puts beside a placed review: the open PRs that change a file of the reviewed ones. */
const overlapFile = (outbox: string): string => join(outbox, 'open-prs.json');

/** What the sending host's shared list says about these PRs. null = no list there, or none of them is in it: the review says «not measured». */
export function overlapToSend(stateRoot: string, cwd: string, prs: readonly number[]): { name: string; text: string } | null {
  const file = lastOpenPrSnapshotFile(stateRoot, { slug: snapshotSlug({ slug: null, cwd }), cwd }, (liveGhGovernorPolicy()?.snapshot.staleMaxSec ?? 0) * 1000); // a landing drops the list for a moment
  const paths = (p: { files: ReadonlyArray<{ path: string }> }) => p.files.map(f => f.path);
  const mine = new Set(file?.prs.filter(p => prs.includes(p.number)).flatMap(paths));
  if (!file || !mine.size) return null;
  const rows = file.prs.flatMap(p => { const files = paths(p).filter(f => mine.has(f)); return files.length ? [{ number: p.number, title: p.title ?? '', files }] : []; });
  return { name: 'open-prs.json', text: JSON.stringify({ fetchedAt: file.fetchedAt, rows, missing: file.skipped?.length ?? 0 }) };
}

function handedOverlap(outbox: string | undefined, now: number, maxAgeSec: number): Extract<SharedPrFacts['open'], { rows: unknown }> | null {
  try {
    const got = JSON.parse(readFileSync(overlapFile(outbox!), 'utf8')) as { fetchedAt: number; rows: GhPrListItem[]; missing: number };
    return Array.isArray(got.rows) && now - got.fetchedAt < maxAgeSec * 1000 ? { rows: got.rows, missing: Number(got.missing) || 0, at: new Date(got.fetchedAt).toISOString() } : null;
  } catch { return null; }
}

/** `at` = 그 사본의 시각 · `why` = 읽지 못한 까닭. */
export interface SharedPrFacts {
  /** 열린 PR 과 파일 · `missing` = 사본에 파일이 없는 PR 수. */
  open: { rows: readonly GhPrListItem[]; missing: number; at: string } | { why: string };
  landed: { rows: readonly GhPrListItem[]; at: string } | { why: string };
}

/**
 * REVIEW-OVERLAP-FROM-SHARED-LIST: 리뷰마다 열린 PR 500개와 착지 500개를 파일까지 새로 읽어 GraphQL 10점을 썼다(12-23 11:15~12:01 한도 소진).
 * 열린 PR 은 본부가 나눠 쓰는 사본이 답한다. 사본이 없거나 stale_max_sec 을 넘으면 그 사본의 잠금을 쥔 하나만 묻고, 나머지는 그 답을 쓰거나
 * «못 쟀다» 로 남는다(리뷰는 계속된다). 착지는 동기화된 로컬 main 이 답하고 GitHub 에 묻지 않는다.
 */
export function sharedPrFacts(cwd: string | undefined, run: SnapshotDeps['run'], d: (Pick<GovernorDeps, 'stateRoot' | 'now' | 'policy'> & { sleep?: SnapshotDeps['sleep'] }) | null = liveGhGovernorDeps()): SharedPrFacts {
  const target = { slug: snapshotSlug({ slug: null, ...(cwd ? { cwd } : {}) }), ...(cwd ? { cwd } : {}) }, iso = (ms: number) => new Date(ms).toISOString();
  let open: SharedPrFacts['open'];
  // REVIEW-OVERLAP-FROM-SENDER (12-23 16:22): 본부가 보낸 리뷰가 서버마다 열린 PR 900개의 파일을 한 쪽씩 물어 REST 5,000번을 한 시간 안에 비웠다.
  // 보낸 쪽이 겹치는 PR 을 함께 보내고, 받은 쪽은 묻지 않는다.
  if (process.env.ELANOUS_REVIEW_PLACED === '1') open = handedOverlap(process.env.ELANOUS_REVIEW_OUTBOX, d?.now() ?? Date.now(), d?.policy.snapshot.staleMaxSec ?? Infinity) ?? { why: '보낸 쪽이 열린 PR 목록을 주지 않았다' };
  // 사본 장치가 없는 서버(12-23 minim5): 서버마다 목록을 새로 읽던 것이 5분에 90점이었다 → 묻지 않고 «미측정»
  else if (!d) open = { why: '이 호스트에 본부 사본이 없다' };
  else try {
    // 파일을 못 읽은 PR 이 섞인 사본도 쓴다: 그 수를 말하면 되고, 리뷰마다 새로 물을 일이 아니다
    const file = readOpenPrSnapshotFile(d.stateRoot, target), age = file ? d.now() - file.fetchedAt : Infinity;
    const copy = file && age >= 0 && age < d.policy.snapshot.staleMaxSec * 1000 ? file : readOpenPrSnapshot(target, { stateRoot: d.stateRoot, now: d.now, policy: d.policy, timeoutMs: 60_000, // not-policy: as the land graph's reader
      sleep: d.sleep ?? sleepSync, run });
    open = { rows: copy.prs, missing: copy.skipped?.length ?? 0, at: iso(copy.fetchedAt) };
  } catch (error) { open = { why: reasonOf(error) }; }
  const synced = d && readLocalGitLatestState(d.stateRoot, target);
  // 동기화 기록이 없는 서버는 이 저장소가 마지막으로 받은 main 을 쓰고, 그 끝 커밋의 시각을 근거 시각으로 적는다
  const tip = d ? null : spawnSync('git', [...(cwd ? ['-C', cwd] : []), 'log', '-1', '--format=%H %ct', 'refs/remotes/origin/main'], { encoding: 'utf8', timeout: 15_000 }); // not-policy: one local read
  const [sha, at] = tip?.status === 0 ? tip.stdout.trim().split(' ') : [];
  const local = synced?.mainSha && synced.lastOkAt !== null ? { repo: synced.repo, mainSha: synced.mainSha, lastOkAt: synced.lastOkAt }
    : sha ? { repo: cwd ?? '.', mainSha: sha, lastOkAt: Number(at) * 1000 } : null;
  if (!local) return { open, landed: { why: '동기화된 로컬 main 이 없다' } };
  const since = iso((d?.now() ?? Date.now()) - REVIEW_CONTEXT_PACK_LANDING_WINDOW_HOURS * 3_600_000);
  const log = spawnSync('git', ['-C', local.repo, 'log', '--first-parent', `--since=${since}`, '--format=%cI%x09%s', local.mainSha],
    { encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }); // not-policy: one local read
  if (log.status !== 0) return { open, landed: { why: `git log: ${log.error?.message ?? log.stderr}` } };
  return { open, landed: { at: iso(local.lastOkAt), rows: log.stdout.split('\n').flatMap((line) => {
    const m = /^(\S+)\t(.*) \(#(\d+)\)$/u.exec(line);
    return m ? [{ number: Number(m[3]), title: m[2], mergedAt: m[1] }] : [];
  }) } };
}

/** ④ 열린 PR 은 현재 diff 와 같은 파일만, main 착지는 파일과 무관하게 지난 24h 를 본다. */
function overlapBranch(input: ReviewContextPackInput): ReviewContextPackBranch {
  try {
    const shared = input.shared?.() ?? { open: { why: '본부 사본을 받지 못했다' }, landed: { why: '로컬 main 을 받지 못했다' } };
    const open = 'rows' in shared.open ? shared.open : null, landed = 'rows' in shared.landed ? shared.landed : null;
    const whyOf = (half: { why: string } | { at: string }) => 'why' in half ? `미측정: ${clipText(half.why, 160)}` : half.at;
    const source = { openPrs: whyOf(shared.open), main: whyOf(shared.landed) };
    const basis = `겹침의 근거 시각: 열린 PR 사본 ${source.openPrs} · 로컬 main ${source.main}`;
    if (!open && !landed) return { ...unmeasured('overlap', ''), reason: basis, source };
    const openItems = open?.rows ?? [], mergedItems = landed?.rows ?? [];

    const mine = new Set((input.files ?? []).map((file) => file.trim()).filter(Boolean));
    const openLines: string[] = [];
    for (const raw of openItems) {
      const number = typeof raw.number === 'number' ? raw.number : Number(raw.number);
      if (!Number.isFinite(number) || String(number) === input.pr) continue;
      const same = asStringArray(raw.files).filter((file) => mine.has(file));
      if (same.length === 0) continue;
      const title = typeof raw.title === 'string' ? raw.title : '';
      openLines.push(`겹침: #${number} ${clipText(title, 140)} — 같은 파일: ${same.slice(0, 4).map((f) => clipText(f, 80)).join(', ')}`);
      if (openLines.length >= 5) break;
    }

    const windowHours = input.landingWindowHours ?? REVIEW_CONTEXT_PACK_LANDING_WINDOW_HOURS;
    const now = (input.now ?? Date.now)();
    const landingLines: string[] = [];
    for (const raw of mergedItems) {
      const mergedAt = typeof raw.mergedAt === 'string' ? Date.parse(raw.mergedAt) : Number.NaN;
      if (!Number.isFinite(mergedAt)) continue;
      const ageHours = (now - mergedAt) / 3_600_000;
      if (ageHours < 0 || ageHours > windowHours) continue;
      const number = typeof raw.number === 'number' ? raw.number : Number(raw.number);
      const title = typeof raw.title === 'string' ? raw.title : '';
      landingLines.push(`겹침: main 착지 #${Number.isFinite(number) ? number : '?'} ${clipText(title, 140)} (${ageHours.toFixed(1)}h 전 main)`);
      if (landingLines.length >= 5) break;
    }

    const lines = [...openLines, ...landingLines];
    if (open?.missing) lines.push(`겹침: 열린 PR ${open.missing}건은 파일 목록을 읽지 못해 견주지 못함`);
    const none = `겹침: 같은 파일을 만지는 열린 PR ${open ? '없음' : '미측정'} · 지난 ${windowHours}h main 착지 ${landed ? '없음' : '미측정'}`;
    if (lines.length === 0) lines.push(none);
    return { ...measured('overlap', [...lines, basis]), source };
  } catch (error) {
    return unmeasured('overlap', reasonOf(error));
  }
}

/** ⑤ must-fix 기준 — 이 넷만 must-fix, 나머지는 비차단 메모. */
function mustFixBranch(): ReviewContextPackBranch {
  return measured('must-fix', [
    'must-fix: 완료 경계 위반 — 칸의 완료 경계(코드·실물·증거 명령)를 충족하지 못함',
    'must-fix: 회귀 — 기존 시험·동작·원장 형식을 깨뜨림',
    'must-fix: 보안 — 비밀 유출·권한·주입 경로',
    'must-fix: 👑 결정 위반 — 위 ③ 갈래의 결정·운영 규칙과 충돌',
  ]);
}

/** 갈래들을 6KB 상한 안에서 렌더한다. 상한을 넘는 갈래는 잘림 표시를 남기고 멈춘다. */
export function renderReviewContextPack(
  branches: readonly ReviewContextPackBranch[],
  capBytes: number = REVIEW_CONTEXT_PACK_CAP_BYTES,
): { text: string; truncated: boolean; unmeasuredBranchIds: ReviewContextPackBranchId[] } {
  const header = [
    '## 리뷰 맥락 팩 (REVIEW-CONTEXT-PACK)',
    '- 이 팩은 근시안 리뷰를 막기 위한 것이다 — 칸 경계·겹침·결정을 먼저 읽고 diff 를 판정하라.',
    '- 갈래는 서로 독립이다 — «미측정» 은 «결함 없음» 이 아니라 «이번에 못 쟀다» 이다.',
    '',
  ].join('\n');
  let text = header;
  let truncated = false;
  let unmeasuredBranchIds: ReviewContextPackBranchId[] = [];
  let index = 0;
  for (const branch of branches) {
    index += 1;
    const body = branch.status === 'measured'
      ? branch.lines.map((line) => `- ${line}`).join('\n')
      : `- 미측정: ${branch.reason ?? 'unknown'}`;
    const section = `### ${index}. ${branch.title}\n${body}\n\n`;
    if (Buffer.byteLength(text + section, 'utf8') > capBytes) {
      truncated = true;
      unmeasuredBranchIds = branches.slice(index - 1).map((item) => item.id);
      const note = `### ${index}. ${branch.title}\n- 미측정: 6KB 상한 초과로 잘림\n\n`;
      if (Buffer.byteLength(text + note, 'utf8') <= capBytes) text += note;
      break;
    }
    text += section;
  }
  if (truncated) {
    const tail = '… 6KB 상한으로 일부 갈래를 잘랐다(잘린 갈래 = 미측정).\n';
    if (Buffer.byteLength(text + tail, 'utf8') <= capBytes) text += tail;
  }
  return { text, truncated, unmeasuredBranchIds };
}

/**
 * 다섯 갈래 리뷰 맥락 팩을 만든다. 어느 갈래가 실패해도 그 갈래만 «미측정» 으로 남고 나머지는 계속된다.
 */
export function buildReviewContextPack(input: ReviewContextPackInput): ReviewContextPack {
  const gh = input.gh ?? spawnReviewContextPackGh();
  const builders: Array<() => ReviewContextPackBranch> = [
    () => cellBranch(input, gh),
    () => releaseBranch(input),
    () => decisionsBranch(input),
    () => overlapBranch(input),
    () => mustFixBranch(),
  ];
  const branches = builders.map((build, index) => {
    try {
      return build();
    } catch (error) {
      const id = (['cell', 'release', 'decisions', 'overlap', 'must-fix'] as const)[index];
      return unmeasured(id, reasonOf(error));
    }
  });
  const deadExportLines = deadExportWarningLines(input);
  const rendered = renderReviewContextPack(branches, input.capBytes ?? REVIEW_CONTEXT_PACK_CAP_BYTES);
  if (deadExportLines.length > 0) {
    const block = `\n### 죽은 export 경고\n${deadExportLines.join('\n')}\n`;
    if (Buffer.byteLength(rendered.text + block, 'utf8') <= (input.capBytes ?? REVIEW_CONTEXT_PACK_CAP_BYTES)) {
      rendered.text += block;
    }
  }
  const unmeasuredIds = new Set(rendered.unmeasuredBranchIds);
  const finalBranches = branches.map((branch) => unmeasuredIds.has(branch.id)
    ? unmeasuredBranch(branch, '6KB 상한 초과로 본문에 싣지 못함')
    : branch);
  return {
    text: rendered.text,
    branches: finalBranches,
    truncated: rendered.truncated,
    bytes: Buffer.byteLength(rendered.text, 'utf8'),
  };
}
