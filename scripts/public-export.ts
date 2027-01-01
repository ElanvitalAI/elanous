#!/usr/bin/env bun
/**
 * 공개 내보내기 E1 — `release/public-export.yaml` 로 private 원본에서 공개 트리를 만든다 ⊕ 유출 검사.
 * 설계: 내부 문서 `RFC-private-source-public-export-2026-09-24` §ⓓ
 *
 *   bun scripts/public-export.ts --list                 # 내보낼 파일 목록(수)
 *   bun scripts/public-export.ts --leak-check [--json] [--all] [--path <prefix>]
 *                                                       # 내보낼 파일의 사적 흔적 — 있으면 rc=1
 *     ⛔ 목록은 기본 상한(텍스트 20 · JSON 200)에서 잘린다 — 잘리면 «잘렸다»를 말한다(`truncated` · 남은 수).
 *        자기 파일을 찾으려면 `--path <prefix>` 로 좁히거나 `--all` 로 전부 본다. «목록에 없다» ≠ «없다».
 *     표지 = LEAK_MARKERS(줄 단위 흔적 · 문서 링크는 private 에 «실재»하는 이름만) — rc 는 이것만 센다.
 *     참고 = `runtime-path-outside-export`(공개 코드가 공개본에 없는 경로를 쥔다) — rc 에 안 센다 · 판정은 public-export-test-run 의 exportOnly=0.
 *   bun scripts/public-export.ts --out <dir>            # 트리 복사 ⊕ replace 적용 ⊕ 유출 검사(있으면 rc=1 · 복사는 한다)
 *   bun scripts/public-export.ts --leak-check --files a b …  # 그 파일들만 — prepare 와 같은 변환·치환 «뒤»에 잰다(pr land 가 부른다)
 *
 * ⛔ 목록 밖은 «전부» private 에 남는다 — 이 스크립트가 무엇을 «더» 넣는 일은 없다.
 * ⛔ 원천은 `git ls-files`(추적 파일)다 — 작업 트리의 untracked·ignored 는 원리상 안 간다.
 */
import { holdsShortForm, maskNames, maskShortForms, nameList, scanForNames } from '../src/kit/customer-name-guard/index.js';
import { scanSecretCanaries, type SecretCanary } from '../src/ux-sim/secret-canary.js';
import { computeSkillBoundaries, filterFilesBySkillVerdict, type SkillVerdict } from './skill-boundary.js';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { userInfo } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import ts from 'typescript';
import { parse } from 'yaml';
import { spawnSyncText } from '../src/util/spawn-sync-output.js';
import { CLOSED_FOLDER, closedCallers, closedNames } from '../src/closed-folder.js';

export interface ExportTransform {
  readonly id: string;
  readonly pattern: string;
  readonly replacement: string;
  readonly files: readonly string[];
  readonly where: 'comment' | 'markdown' | 'any';
}

export interface ExportConfig {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  /** A folder that stays private except the files named. A file added to it later is left out without anyone listing it. */
  readonly keepOnly?: Readonly<Record<string, readonly string[]>>;
  /** Files that stay private by their name, in any folder, except the ones listed (or named exactly under `include`). */
  readonly keepNamed?: { readonly names: string; readonly public: readonly string[]; readonly users: readonly string[] };
  /** New files under `src/rtcu/` or `apps/desktop/` absent from the previous release marker that a human has reviewed for export. */
  readonly reviewed?: readonly string[];
  readonly replace: Readonly<Record<string, string>>;
  readonly transforms?: readonly ExportTransform[];
  /** `skills/<name>/` 를 스킬 경계 판정(scripts/skill-boundary.ts)으로 거른다 — 손으로 적은 목록 대신 «파생». */
  readonly skills?: SkillVerdict;
}

export interface LeakHit { readonly marker: string; readonly file: string; readonly line: number; readonly text: string }

/**
 * `absolute-home-path` — «내보내는 사람»의 홈 경로만 문다(`/Users/<나>/` · `/home/<나>/`).
 * 🩸 2026-09-24: 종전 패턴(`/(Users|home)/<아무 이름>/`)은 539건 중 244건이 시험 픽스처(`~/` · `~/` …)였다 —
 *    가짜 경로는 유출이 아니다. 계정 이름은 `ELANOUS_LEAK_HOME_USER` 로 바꿀 수 있고, 모르면 종전처럼 넓게 문다(«모른다»를 «깨끗하다»로 안 읽는다).
 */
export function homeUserPattern(user: string | undefined = process.env.ELANOUS_LEAK_HOME_USER ?? currentUserName()): RegExp {
  const name = (user ?? '').trim();
  if (!name) return /\/(?:Users|home)\/[A-Za-z0-9._-]+\//u;
  return new RegExp(`/(?:Users|home)/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`, 'u');
}

function currentUserName(): string | undefined {
  try { return userInfo().username; } catch { return undefined; }
}

/** 사적 흔적 표지 — RFC §C 의 다섯. ⛔ 새 표지는 여기에만 더한다. */
export const LEAK_MARKERS: ReadonlyArray<{ readonly marker: string; readonly pattern: RegExp }> = [
  { marker: 'absolute-home-path', pattern: homeUserPattern() },
  { marker: 'pilot-tree', pattern: /source\/pilot\b/u },
  { marker: 'ceo-mark', pattern: /\u{1F451}/u },   // 왕관 기호 — 이스케이프로 적어 이 줄이 스스로 걸리지 않게
  // ⛔ D2(`#20105`) 뒤 옛 계획 문서는 `docs/archive/<YYYY-MM>/PLAN-…` 에 있다 — 중간 경로를 허용해야 «안 보여서 0»이 안 된다.
  { marker: 'plan-doc-link', pattern: /docs\/(?:[^\s'"`)]*\/)?PLAN-/u },
  { marker: 'handoff-doc-link', pattern: /HANDOFF-/u },
  // ⭐ 2026-09-25(대표 확인 «공개해도 될 만큼 클린징 됐나») — 검사기 «밖»에서 실제 유출이 나왔다:
  //   제3자 실명·휴대폰 번호(행사 템플릿) · 소유자 실명(Xcode 파일 머리). 형태로 무는 표식 둘을 더한다.
  //   ⛔ 이름·IP·호스트 같은 «값»은 여기 적지 않는다(적으면 이 파일이 유출이다) — 저장소 밖 개인 치환표가 맡는다(loadPrivateRedactions).
  { marker: 'kr-mobile-phone', pattern: /\b01[016789]-(?!0000-)\d{3,4}-\d{4}\b/u },   // 010-0000-xxxx 는 자리표
  { marker: 'xcode-author-header', pattern: /^\s*\/\/\s+Created by \S/u },
];

/** 개인 치환표 — 저장소 «밖»(기본 `~/.elanous/export-redactions.tsv` · env `ELANOUS_EXPORT_REDACTIONS`).
 *  한 줄 = `실제값<TAB>자리표`(# 주석 · 빈 줄 무시). 내보낼 때 모든 텍스트 파일에서 치환하고, 치환 «뒤»에 실제값이 남으면 유출로 센다.
 *  ⛔ 표가 없으면 «깨끗하다»가 아니라 «못 봤다» — `null` 을 돌려주고 run() 이 rc=1 로 막는다(`--no-private-list` 로만 넘어간다). */
export interface PrivateRedaction { readonly from: string; readonly to: string }
export function privateRedactionsPath(): string {
  return process.env.ELANOUS_EXPORT_REDACTIONS?.trim() || join(homedir(), '.elanous', 'export-redactions.tsv');
}
export function loadPrivateRedactions(path = privateRedactionsPath()): PrivateRedaction[] | null {
  if (!existsSync(path)) return null;
  const out: PrivateRedaction[] = [];
  for (const raw of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [from, to] = raw.split('\t');
    if (from?.trim() && to !== undefined) out.push({ from: from.trim(), to: to.trim() });
  }
  // 긴 것부터 — `mbp.tail….ts.net` 이 `tail….ts.net` 보다 먼저 바뀌어야 한다.
  return out.sort((a, b) => b.from.length - a.from.length);
}
function escapeRegExp(v: string): string { return v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
/** 값 경계 — 영숫자 값은 앞뒤가 영숫자가 아닐 때만(예: `msb1` 이 `msb10` 을 물지 않게). */
function redactionPattern(from: string): RegExp {
  const pre = /^[A-Za-z0-9]/.test(from) ? '(?<![A-Za-z0-9])' : '';
  const post = /[A-Za-z0-9]$/.test(from) ? '(?![A-Za-z0-9])' : '';
  return new RegExp(`${pre}${escapeRegExp(from)}${post}`, 'gu');
}
const CODE_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/iu;
type RedactionProblem = { marker: 'private-redaction-identifier' | 'private-redaction-syntax' | 'private-source-syntax'; file: string; line: number; text: string };
class PrivateRedactionError extends Error {
  constructor(message: string, readonly hits: readonly RedactionProblem[]) { super(message); }
}

function codeIdentifierRanges(file: string, text: string): Array<{ start: number; end: number; name: string }> {
  if (!CODE_FILE.test(file)) return [];
  // A raw scanner cannot track template-expression braces without rescanning. It can
  // report words in later strings/comments as identifiers after a template literal.
  // The parsed token tree has already resolved those boundaries.
  const kind = /\.(?:tsx|jsx)$/iu.test(file) ? ts.ScriptKind.TSX
    : /\.(?:js|mjs|cjs)$/iu.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
  const ranges: Array<{ start: number; end: number; name: string }> = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJSDoc(node)) return;
    if (node.kind === ts.SyntaxKind.Identifier || node.kind === ts.SyntaxKind.PrivateIdentifier
      || node.kind >= ts.SyntaxKind.FirstKeyword && node.kind <= ts.SyntaxKind.LastKeyword) {
      ranges.push({ start: node.getStart(source), end: node.getEnd(), name: node.getText(source) });
      return;
    }
    for (const child of node.getChildren(source)) visit(child);
  };
  visit(source);
  return ranges;
}

/** One code identifier a private redaction would rewrite (release prepare refuses these). `placeholder` = the table's
 *  replacement — diagnostics name the placeholder, never the private value itself. */
export interface RedactionIdentifierHit { readonly file: string; readonly line: number; readonly column: number; readonly name: string; readonly placeholder: string }

/** Non-throwing form of the prepare-time identifier check — the light pregate (LAND10-SHIFT-LEFT) runs it on a PR's own changed files. */
export function redactionIdentifierHits(file: string, text: string, redactions: readonly PrivateRedaction[]): RedactionIdentifierHit[] {
  if (!CODE_FILE.test(file) || !redactions.some((redaction) => text.includes(redaction.from))) return [];
  const identifiers = codeIdentifierRanges(file, text);
  if (!identifiers.length) return [];
  const hits: RedactionIdentifierHit[] = [];
  for (const redaction of redactions) {
    for (const match of text.matchAll(redactionPattern(redaction.from))) {
      const start = match.index;
      const token = identifiers.find((entry) => start < entry.end && start + match[0].length > entry.start);
      if (!token) continue;
      const before = text.slice(0, token.start).split('\n');
      hits.push({ file, line: before.length, column: before.at(-1)!.length + 1, name: token.name, placeholder: redaction.to });
    }
  }
  return [...new Map(hits.map((hit) => [`${hit.file}:${hit.line}:${hit.name}`, hit])).values()];
}

function assertRedactionsAvoidIdentifiers(file: string, text: string, redactions: readonly PrivateRedaction[]): void {
  const unique: RedactionProblem[] = redactionIdentifierHits(file, text, redactions)
    .map((hit) => ({ marker: 'private-redaction-identifier', file: hit.file, line: hit.line, text: hit.name }));
  if (unique.length) throw new PrivateRedactionError(`private redaction would change code identifiers: ${unique.slice(0, 12).map((hit) => `${hit.file}:${hit.line} ${hit.text}`).join(', ')}${unique.length > 12 ? ` (+${unique.length - 12} more)` : ''}`, unique);
}

function firstCodeParseError(file: string, text: string): { line: number; message: string } | null {
  if (!CODE_FILE.test(file)) return null;
  const kind = /\.(?:tsx|jsx)$/iu.test(file) ? ts.ScriptKind.TSX
    : /\.(?:js|mjs|cjs)$/iu.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind) as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] };
  const first = parsed.parseDiagnostics[0];
  return first ? { line: parsed.getLineAndCharacterOfPosition(first.start ?? 0).line + 1,
    message: ts.flattenDiagnosticMessageText(first.messageText, ' ') } : null;
}

function assertRedactedCodeParses(file: string, before: string, after: string): void {
  const failure = firstCodeParseError(file, after);
  if (!failure) return;
  const baseline = firstCodeParseError(file, before);
  const issue = baseline ?? failure;
  const marker = baseline ? 'private-source-syntax' : 'private-redaction-syntax';
  const label = baseline ? 'source code was already invalid before redaction' : 'private redaction produced invalid code';
  throw new PrivateRedactionError(`${label} at ${file}:${issue.line}: ${issue.message}`,
    [{ marker, file, line: issue.line, text: issue.message }]);
}

/** `onlyFiles` — leak-check 범위(--files/--path). 범위 밖 파일은 치환도 검사도 하지 않는다(어차피 안 잰다):
 *  diff 밖 파일의 충돌이 남의 PR 을 막지 않게(PUBLIC-LEAK-GATE-DIFF-SCOPE · 11-05). `--out`(실제 내보내기)은 늘 전수. */
export function applyPrivateRedactions(contents: ReadonlyMap<string, string>, redactions: readonly PrivateRedaction[], onlyFiles?: (file: string) => boolean): { contents: Map<string, string>; files: number; places: number } {
  const result = new Map(contents);
  let files = 0; let places = 0;
  for (const [file, text] of result) {
    if (onlyFiles && !onlyFiles(file)) continue;
    if (text.includes('\u0000')) continue;
    assertRedactionsAvoidIdentifiers(file, text, redactions);
    let out = text; let changed = 0;
    for (const r of redactions) out = out.replace(redactionPattern(r.from), () => { changed++; return r.to; });
    if (changed) { assertRedactedCodeParses(file, text, out); result.set(file, out); files++; places += changed; }
  }
  return { contents: result, files, places };
}
export function privateIdentifierMarkers(redactions: readonly PrivateRedaction[]): Array<{ marker: string; pattern: RegExp }> {
  return redactions.map((r) => ({ marker: 'private-identifier', pattern: new RegExp(redactionPattern(r.from).source, 'u') }));
}

export const DEFAULT_EXPORT_CONFIG = 'release/public-export.yaml';
export const PREVIOUS_RELEASE_MARKER = 'release/public-export-previous.json';
export const REVIEW_REQUIRED_PREFIXES = ['src/rtcu/', 'apps/desktop/'] as const;

export interface PreviousReleaseMarker {
  readonly version?: string;
  readonly files: readonly string[];
}

export interface NewPublicExportCandidate {
  readonly path: string;
  readonly requiresReview: boolean;
  readonly reviewed: boolean;
  readonly exported: boolean;
}

export function requiresHumanReview(path: string): boolean {
  return REVIEW_REQUIRED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/** Read the previous release file list; returns null only when absent (ENOENT), throwing on any read/parse/schema error. */
export function readPreviousReleaseMarker(root: string, markerFile = PREVIOUS_RELEASE_MARKER): PreviousReleaseMarker | null {
  let raw: string;
  try {
    raw = readFileSync(join(root, markerFile), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to read previous release marker ${markerFile}: ${message}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`invalid previous release marker ${markerFile}: ${message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`invalid previous release marker: ${markerFile} must be a JSON object`);
  }
  const files = (parsed as { files?: unknown }).files;
  if (!Array.isArray(files) || files.some((item) => typeof item !== 'string' || item.length === 0)) {
    throw new Error(`invalid previous release marker: ${markerFile} must contain a string array "files"`);
  }
  const version = (parsed as { version?: unknown }).version;
  if (version !== undefined && typeof version !== 'string') {
    throw new Error(`invalid previous release marker: ${markerFile} "version" must be a string`);
  }
  return { ...(version !== undefined ? { version } : {}), files };
}

/** 매니페스트 하나 = 내보내기 대상 하나(공개 코어 · 앱 · …). `transformsFrom` 은 다른 매니페스트의
 *  변환 규칙을 «그대로» 쓴다 — 규칙을 두 벌 적으면 한쪽만 늙는다. */
export function loadExportConfig(root: string, file = DEFAULT_EXPORT_CONFIG): ExportConfig {
  const raw = parse(readFileSync(join(root, file), 'utf8')) as (Partial<ExportConfig> & { transformsFrom?: string }) | null;
  const inherited = raw?.transformsFrom ? loadExportConfig(root, raw.transformsFrom).transforms ?? [] : [];
  return {
    include: raw?.include ?? [],
    exclude: raw?.exclude ?? [],
    replace: raw?.replace ?? {},
    ...(raw?.keepOnly ? { keepOnly: raw.keepOnly } : {}),
    ...(raw?.keepNamed ? { keepNamed: { names: raw.keepNamed.names, public: raw.keepNamed.public ?? [], users: raw.keepNamed.users ?? [] } } : {}),
    ...(raw?.reviewed ? { reviewed: raw.reviewed } : {}),
    transforms: [...inherited, ...(raw?.transforms ?? [])],
    ...(raw?.skills === 'core' || raw?.skills === 'addon' ? { skills: raw.skills } : {}),
  };
}

// 글롭은 한 번만 컴파일한다 — 종전엔 호출마다 `new Bun.Glob` 이었다(규칙 × 파일 × 패턴 · PUBLIC-EXPORT-GATE-TIMEOUT).
const GLOBS = new Map<string, Bun.Glob>();
function glob(pattern: string): Bun.Glob {
  let compiled = GLOBS.get(pattern);
  if (!compiled) { compiled = new Bun.Glob(pattern); GLOBS.set(pattern, compiled); }
  return compiled;
}
const MATCHERS = new WeakMap<readonly string[], { literals: Set<string>; globs: Bun.Glob[] }>();
function compileMatcher(patterns: readonly string[]): { literals: Set<string>; globs: Bun.Glob[] } {
  let m = MATCHERS.get(patterns);
  if (!m) {
    const literals = new Set<string>();
    const globs: Bun.Glob[] = [];
    for (const pattern of patterns) {
      if (!/[!?*[\]{}\\]/.test(pattern)) literals.add(pattern);
      else globs.push(glob(pattern));
    }
    m = { literals, globs };
    MATCHERS.set(patterns, m);
  }
  return m;
}
function matches(path: string, patterns: readonly string[]): boolean {
  const { literals, globs } = compileMatcher(patterns);
  return literals.has(path) || globs.some((g) => g.match(path));
}

const NAMED = new WeakMap<object, { names: RegExp; listed: Set<string> }>();
/** The `keepNamed` rule, read once for each list. */
export function namedRule(config: ExportConfig): { names: RegExp; listed: Set<string> } | null {
  if (!config.keepNamed) return null;
  let rule = NAMED.get(config);
  if (!rule) { rule = { names: new RegExp(config.keepNamed.names, 'i'), listed: new Set([...config.keepNamed.public, ...config.include]) }; NAMED.set(config, rule); }
  return rule;
}

/** True for a file of a `keepOnly` folder that is not one of the named ones, and for a `keepNamed` file without a line. */
export function heldBack(path: string, config: ExportConfig): boolean {
  const named = namedRule(config);
  if (named && named.names.test(path) && !named.listed.has(path)) return true;
  return Object.entries(config.keepOnly ?? {}).some(([folder, kept]) =>
    path.startsWith(`${folder}/`) && !kept.includes(path.slice(folder.length + 1)));
}

/** The repository files a file's relative imports name (static, type-only and literal dynamic). */
function importTargets(file: string, text: string, known: (path: string) => boolean): string[] {
  const targets: string[] = [];
  for (const imported of ts.preProcessFile(text, true, true).importedFiles) {
    const specifier = imported.fileName;
    if (!specifier.startsWith('.')) continue;
    const path = posix.normalize(posix.join(posix.dirname(file), specifier));
    if (path.startsWith('../')) continue;
    const ext = posix.extname(path);
    const base = /\.[cm]?jsx?$/.test(ext) ? path.slice(0, -ext.length) : path;
    const candidates = ext ? (base === path ? [path] : [`${base}.ts`, `${base}.tsx`, path])
      : [path, `${path}.ts`, `${path}.tsx`, `${path}.js`, `${path}.mjs`, `${path}/index.ts`, `${path}/index.tsx`, `${path}/index.js`];
    const target = candidates.find(known);
    if (target) targets.push(target);
  }
  return targets;
}

/** Published code that imports a held-back file with no stand-in: the public copy would not open. */
export function heldBackImports(contents: ReadonlyMap<string, string>, tracked: readonly string[], config: ExportConfig): string[] {
  if (!config.keepOnly && !config.keepNamed) return [];
  const all = new Set(tracked);
  const found: string[] = [];
  for (const [file, text] of contents) {
    if (!CODE_FILE.test(file)) continue;
    for (const target of importTargets(file, text, (path) => all.has(path) || path in config.replace)) {
      if (heldBack(target, config) && !(target in config.replace)) found.push(`${file} imports ${target}`);
    }
  }
  return found;
}

/** 추적 파일 중 include 에 걸리고 exclude 에 안 걸리는 것. replace 의 «대상» 경로는 원본판을 빼고 공개판으로 바꾼다. */
type PrivateImportExclusion = { readonly file: string; readonly imports: readonly string[] };

function selectExportFilesWithReport(tracked: readonly string[], config: ExportConfig, root?: string): { files: string[]; excludedByPrivateImport: PrivateImportExclusion[]; newCandidates: NewPublicExportCandidate[]; previousVersion: string | null } {
  const replaced = new Set(Object.keys(config.replace));
  const selected = new Set(tracked.filter((path) => matches(path, config.include) && !matches(path, config.exclude) && !heldBack(path, config) && !replaced.has(path)));
  if (!root) return { files: [...selected], excludedByPrivateImport: [], newCandidates: [], previousVersion: null };
  const previous = readPreviousReleaseMarker(root);
  const draftCandidates: Array<{ path: string; requiresReview: boolean; reviewed: boolean }> = [];
  if (previous) {
    const previousSet = new Set(previous.files);
    const reviewedPatterns = config.reviewed ?? [];
    for (const path of selected) {
      if (previousSet.has(path)) continue;
      const needsReview = requiresHumanReview(path);
      const isReviewed = needsReview ? matches(path, reviewedPatterns) : true;
      draftCandidates.push({ path, requiresReview: needsReview, reviewed: isReviewed });
      if (needsReview && !isReviewed) selected.delete(path);
    }
  }
  const all = new Set(tracked);
  const explicit = new Set(config.include.filter((path) => !/[?*\[\]{}]/.test(path)));
  const checking = (path: string): boolean => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path)
    || /^src\/ux-sim\/sim-world\/.*\.[cm]?[jt]sx?$/.test(path)
    || /^apps\/pwa\/src\/test-devices\/.*\.[cm]?[jt]sx?$/.test(path)
    || /(?:^|\/)(?:fixtures|__fixtures__|__tests__)\/.*\.[cm]?[jt]sx?$/.test(path)
    || /\.fixture\.[cm]?[jt]sx?$/.test(path);
  const dependencies = new Map<string, string[]>();
  for (const file of selected) {
    if (!checking(file) || explicit.has(file)) continue;
    const text = readFileSync(join(root, file), 'utf8');
    const targets = importTargets(file, text, (candidate) => all.has(candidate) || replaced.has(candidate));
    dependencies.set(file, targets);
  }
  const excludedByPrivateImport: PrivateImportExclusion[] = [];
  let changed = true;
  while (changed) {
    changed = false;
    for (const [file, targets] of dependencies) {
      // A stand-in of a held-back file only refuses, so a check that imports that file has nothing to check in the public copy.
      if (!selected.has(file)) continue;
      const privateTargets = targets.filter((target) => !selected.has(target) && (!replaced.has(target) || heldBack(target, config)));
      if (privateTargets.length === 0) continue;
      selected.delete(file);
      excludedByPrivateImport.push({ file, imports: privateTargets });
      const scene = /\.test\.[cm]?[jt]sx?$/.test(file) ? null : /^src\/ux-sim\/sim-world\/([^/]+)\/(.+?)\.[cm]?[jt]sx?$/.exec(file);
      if (scene) {
        for (const companion of [`src/ux-sim/worlds/packs/${scene[1]}/${scene[2]}.yaml`, `src/ux-sim/worlds/expect/${scene[1]}/${scene[2]}.json`, `src/ux-sim/sim-world/${scene[1]}/${scene[2]}.test.ts`, `src/ux-sim/sim-world/${scene[1]}/${scene[2]}.sim.test.ts`]) {
          if (!explicit.has(companion) && selected.delete(companion)) excludedByPrivateImport.push({ file: companion, imports: privateTargets });
        }
      }
      changed = true;
    }
  }
  return {
    files: tracked.filter((path) => selected.has(path)),
    excludedByPrivateImport,
    newCandidates: draftCandidates.map((entry) => ({ ...entry, exported: selected.has(entry.path) })),
    previousVersion: previous?.version ?? null,
  };
}

export function inspectPublicExportCandidates(root: string, configFile = DEFAULT_EXPORT_CONFIG): { files: string[]; newCandidates: NewPublicExportCandidate[]; previousVersion: string | null } {
  const config = loadExportConfig(root, configFile);
  const tracked = trackedFiles(root);
  const { files, newCandidates, previousVersion } = selectExportFilesWithReport(tracked, config, root);
  return { files, newCandidates, previousVersion };
}

export function selectExportFiles(tracked: readonly string[], config: ExportConfig, root?: string): string[] {
  return selectExportFilesWithReport(tracked, config, root).files;
}

function commentRanges(file: string, text: string): Array<[number, number]> {
  if (/\.md$/i.test(file)) return [[0, text.length]];
  if (/\.(?:ts|tsx|js|mjs|cjs|kt|kts|swift|java)$/i.test(file)) {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, file.endsWith('.tsx') ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard, text);
    const ranges: Array<[number, number]> = [];
    const templates: number[] = [];
    let braces = 0;
    let previous: ts.SyntaxKind | undefined;
    const regexStartsAfter = new Set<ts.SyntaxKind>([
      ts.SyntaxKind.EqualsToken, ts.SyntaxKind.OpenParenToken, ts.SyntaxKind.OpenBracketToken,
      ts.SyntaxKind.OpenBraceToken, ts.SyntaxKind.CommaToken, ts.SyntaxKind.ColonToken,
      ts.SyntaxKind.ReturnKeyword, ts.SyntaxKind.ThrowKeyword, ts.SyntaxKind.CaseKeyword,
      ts.SyntaxKind.EqualsGreaterThanToken, ts.SyntaxKind.QuestionToken, ts.SyntaxKind.ExclamationToken,
      ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken,
    ]);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if ((token === ts.SyntaxKind.SlashToken || token === ts.SyntaxKind.SlashEqualsToken) &&
          (previous === undefined || regexStartsAfter.has(previous))) token = scanner.reScanSlashToken();
      if (token === ts.SyntaxKind.CloseBraceToken && templates.at(-1) === braces) {
        token = scanner.reScanTemplateToken(false);
        templates.pop();
      }
      if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
        ranges.push([scanner.getTokenPos(), scanner.getTextPos()]);
      } else if (token === ts.SyntaxKind.TemplateHead || token === ts.SyntaxKind.TemplateMiddle) {
        templates.push(braces);
      } else if (token === ts.SyntaxKind.OpenBraceToken) {
        braces++;
      } else if (token === ts.SyntaxKind.CloseBraceToken) {
        braces--;
      }
      if (token !== ts.SyntaxKind.WhitespaceTrivia && token !== ts.SyntaxKind.NewLineTrivia &&
          token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) previous = token;
    }
    return ranges;
  }
  if (/\.(?:sh|py|yaml|yml)$/i.test(file)) {
    const ranges: Array<[number, number]> = [];
    let start = 0;
    for (const line of text.split('\n')) {
      let quote: '"' | "'" | undefined;
      for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (char === '\\' && quote === '"') { i++; continue; }
        if (char === quote) quote = undefined;
        else if (!quote && (char === '"' || char === "'")) quote = char;
        else if (!quote && char === '#') { ranges.push([start + i, start + line.length]); break; }
      }
      start += line.length + 1;
    }
    return ranges;
  }
  return [];
}

export interface TransformCount { readonly id: string; readonly files: number; readonly places: number }

/** Apply configured rules only to exported text; file selection and replacement destinations are unchanged. */
export function transformExportFiles(contents: ReadonlyMap<string, string>, config: ExportConfig, exportedFiles: readonly string[]): { contents: Map<string, string>; counts: TransformCount[] } {
  const result = new Map(contents);
  const exported = new Set([...exportedFiles, ...Object.keys(config.replace)]);
  const counts: TransformCount[] = [];
  // 주석 범위는 «그 파일의 지금 글»에만 달렸다 — 규칙마다 TS 스캐너를 다시 돌리지 않고(종전 규칙 5 × 파일 2만 = gcp1 138초)
  // 글이 그대로인 동안 재사용한다. 앞 규칙이 글을 바꾸면 그 파일만 다시 잰다(키 = 글 자체).
  const commentCache = new Map<string, { text: string; ranges: Array<[number, number]> }>();
  const commentsOf = (file: string, text: string): Array<[number, number]> => {
    const cached = commentCache.get(file);
    if (cached && cached.text === text) return cached.ranges;
    const ranges = commentRanges(file, text);
    commentCache.set(file, { text, ranges });
    return ranges;
  };
  for (const rule of config.transforms ?? []) {
    const pattern = new RegExp(rule.pattern, 'gu');
    let files = 0;
    let places = 0;
    for (const [file, text] of result) {
      if (!matches(file, rule.files) || text.includes('\u0000')) continue;
      // ⛔ 복사본을 뒤집는다 — 캐시된 배열을 제자리에서 뒤집으면 다음 규칙이 거꾸로 된 범위를 받는다.
      const ranges = rule.where === 'any' ? [[0, text.length]] : rule.where === 'markdown' ? (/\.md$/i.test(file) ? [[0, text.length]] : []) : [...commentsOf(file, text)];
      let changed = 0;
      let output = text;
      for (const [from, to] of ranges.reverse()) {
        const segment = text.slice(from, to);
        const replaced = segment.replace(pattern, (match, ...args: unknown[]) => {
          const last = args.at(-1);
          const groups = typeof last === 'object' && last !== null ? last as Record<string, string> : undefined;
          if (groups?.path && exported.has(groups.path)) return match;
          const replacement = groups
            ? rule.replacement.replace(/\$<([^>]+)>/gu, (token, key: string) => groups[key] ?? token)
            : rule.replacement;
          if (match === replacement) return match;
          changed++;
          return replacement;
        });
        // 바뀐 조각만 이어 붙인다 — 종전엔 주석마다 파일 전체를 복사해(주석 수 × 파일 크기) 큰 파일에서 제곱으로 느렸다.
        if (replaced !== segment) output = output.slice(0, from) + replaced + output.slice(to);
      }
      if (changed) { result.set(file, output); files++; places += changed; }
    }
    counts.push({ id: rule.id, files, places });
  }
  return { contents: result, counts };
}

/**
 * 문서 링크 두 표지가 «실재» 이름만 세게 하는 이름 집합 — private 원본에 추적되는데 공개본엔 «없는» `HANDOFF-*`·`PLAN-*` 문서.
 * 🩸 2026-09-25(대표 결정 · 권고대로): 남은 문서 링크 ~70 은 거의 전부 문서 큐레이션·링크 린트 시험의 «지어낸» 이름
 *    (`내부 문서` · `PLAN-live.md`)이었다 — 아무것도 드러내지 않는데 자가 세서 rc=0 에 영영 못 닿았다.
 *    ⇒ 이 집합을 주면 줄 속 `HANDOFF-…`·`PLAN-…` 토큰이 여기 있는 이름(확장자 유무 둘 다)일 때만 센다. 공개되는 문서로의 링크는 유출이 아니다.
 */
export function privateDocNames(tracked: readonly string[], exported: readonly string[]): Set<string> {
  const out = new Set(exported);
  const names = new Set<string>();
  for (const file of tracked) {
    const base = posix.basename(file);
    if (out.has(file) || !/^(?:HANDOFF|PLAN)-/u.test(base)) continue;
    names.add(base);
    names.add(base.replace(/\.md$/u, ''));
  }
  return names;
}

const DOC_NAME_TOKEN = /(?:HANDOFF|PLAN)-[A-Za-z0-9._-]+/gu;

function namesRealDoc(line: string, realDocNames: ReadonlySet<string>): boolean {
  for (const m of line.matchAll(DOC_NAME_TOKEN)) {
    const token = m[0].replace(/[.]+$/u, '');
    if (realDocNames.has(token) || realDocNames.has(`${token}.md`)) return true;
  }
  return false;
}

/** The list of customer names, kept outside git: the same file the landing line reads. */
export function customerNamesPath(): string {
  return join(process.env.ELANOUS_STATE_DIR?.trim() || join(homedir(), '.elanous'), 'land-graph', 'customer-names.txt');
}
/** The files that carry a listed customer name, in their path or their text. The name itself is never repeated. A list that was here and is gone
 *  is «not looked», so the whole copy stops (`gone`); a check of a few files goes on and says so. The short forms count for the whole copy only. */
export function customerNameLeaks(files: readonly string[], contents: ReadonlyMap<string, string>, listPath = customerNamesPath(), whole = true): { hits: LeakHit[]; gone: boolean; hide: (text: string) => string } {
  const list = nameList(listPath, () => {});
  if (list.state !== 'read') return { hits: [], gone: list.state === 'lost', hide: text => text };
  const hide = (text: string): string => maskShortForms(maskNames(text, list.names), whole ? list.short : []);
  const short = whole ? list.short.flatMap((forms, k) => forms.map(form => ({ form, label: `customer #${k + 1} (short form)` }))) : [];
  return { gone: false, hide, hits: files.flatMap(file => {
    const text = { title: file, added: [`+ ${contents.get(file) ?? ''}`] }, named = scanForNames(text, list.names).map(hit => hit.label);
    const shortly = [...new Set(short.filter(({ form }) => holdsShortForm(file, form) || holdsShortForm(contents.get(file) ?? '', form)).map(({ label }) => label))];
    return [...named, ...shortly].map(label => ({ marker: 'customer-name', file: hide(file), line: 0, text: label }));
  }) };
}

export function scanLeaks(root: string, files: readonly string[], markers = LEAK_MARKERS, contents?: ReadonlyMap<string, string>, realDocNames?: ReadonlySet<string>): LeakHit[] {
  const hits: LeakHit[] = [];
  for (const file of files) {
    let text: string;
    try { text = contents?.get(file) ?? readFileSync(join(root, file), 'utf8'); } catch { continue; }
    if (text.includes('\u0000')) continue; // 바이너리
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      for (const { marker, pattern } of markers) {
        const checked = contents && (marker === 'plan-doc-link' || marker === 'handoff-doc-link')
          ? line.replace(/내부 문서 `[^`]+`/gu, '') : line;
        if (!pattern.test(checked)) continue;
        if (realDocNames && (marker === 'plan-doc-link' || marker === 'handoff-doc-link') && !namesRealDoc(checked, realDocNames)) continue;
        hits.push({ marker, file, line: index + 1, text: line.trim().slice(0, 160) });
      }
    });
  }
  return hits;
}

/** Code literals are reported separately for the crown marker: they are not document/comment leakage. */
function codeLiteralRanges(file: string, text: string): Array<[number, number]> {
  if (!/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/iu.test(file)) return [];
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, /\.(?:tsx|jsx)$/iu.test(file) ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard, text);
  const ranges: Array<[number, number]> = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token === ts.SyntaxKind.StringLiteral || token === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
        token === ts.SyntaxKind.TemplateHead || token === ts.SyntaxKind.TemplateMiddle || token === ts.SyntaxKind.TemplateTail) {
      ranges.push([scanner.getTokenPos(), scanner.getTextPos()]);
    }
  }
  return ranges;
}

export function splitCodeLiteralCeoMarks(files: readonly string[], contents: ReadonlyMap<string, string>, hits: readonly LeakHit[]): { leaks: LeakHit[]; codeLiterals: LeakHit[] } {
  const leaks: LeakHit[] = [];
  const codeLiterals: LeakHit[] = [];
  const fileSet = new Set(files);
  const classification = new Map<string, Set<number>>();
  for (const file of new Set(hits.filter((hit) => hit.marker === 'ceo-mark' && !/\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/iu.test(hit.file)).map((hit) => hit.file))) {
    const text = contents.get(file);
    if (text === undefined || !fileSet.has(file)) continue;
    const ranges = codeLiteralRanges(file, text);
    const lines = new Set<number>();
    let offset = 0;
    text.split('\n').forEach((line, index) => {
      const marks = [...line.matchAll(/\u{1F451}/gu)];
      if (marks.length && marks.every((mark) => ranges.some(([from, to]) => offset + mark.index! >= from && offset + mark.index! + mark[0].length <= to))) lines.add(index + 1);
      offset += line.length + 1;
    });
    classification.set(file, lines);
  }
  for (const hit of hits) {
    if (hit.marker !== 'ceo-mark' || /\.(?:test|spec)\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/iu.test(hit.file)) { leaks.push(hit); continue; }
    (classification.get(hit.file)?.has(hit.line) ? codeLiterals : leaks).push(hit);
  }
  return { leaks, codeLiterals };
}

/**
 * 🆕 `runtime-path-outside-export` — 공개되는 «코드»가 공개본에 «없는» 저장소 경로를 문자열로 쥐고 있다.
 * 계기: `docs/graph-templates/**` 가 허용 목록에서 빠져 공개본 영상 라인이 실행 중에 죽을 뻔했다(🅣 · `#20098`).
 * 후보 = 따옴표 안의 `a/b[/c…]` ⊕ `join(…)` 의 리터럴 조각(`'..'`·`'.'` 은 버림). 주석 줄은 안 본다.
 * 판정 = 후보가 추적 파일인데 내보내지 않거나, 추적 디렉토리인데 그 아래 내보내는 파일이 «하나도» 없다.
 * ⛔ 정적 판정이라 «읽는가»가 아니라 «쥐고 있는가»를 잰다 — 안내 문구 속 경로도 걸린다.
 * ⭐ 2026-09-25(대표 결정 · 권고대로): 이 표지는 «참고»다 — `leaks`·rc 에 안 센다(`advisory` 로 따로 낸다).
 *    «실제로 깨지나»의 판정은 `bun scripts/public-export-test-run.ts --json` 의 `exportOnly=0` 이 맡는다
 *    (공개본에서만 깨지던 63건이 0 이 된 뒤에도 이 자는 109 를 셌다 — 쥐고만 있고 안 깨지는 경로다).
 */
export const RUNTIME_PATH_JUDGE = 'bun scripts/public-export-test-run.ts --json → exportOnly=0';
const RUNTIME_CODE = /\.(ts|tsx|js|mjs|cjs|sh|py)$/;
const PATH_LITERAL = /['"`]((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\/?)['"`]/g;
const JOIN_CALL = /join\(([^)]*)\)/g;
/** 저장소 뿌리를 가리키는 첫 인자 — 이것에 붙인 경로만 «저장소 경로»다. */
const REPO_ROOTED_ARG = /import\.meta|__dirname|__filename|process\.cwd\(\)|\b(?:REPO_ROOT|REPOSITORY_ROOT|PROJECT_ROOT|ROOT|HERE|repoRoot|repositoryRoot)\b/;
const TEST_FILE = /\.test\.(ts|tsx|js|mjs)$/;

/** `scanFiles` — 실제로 읽어 잴 파일(기본 = `files` 전부). `files` 는 «공개본에 있다» 판정 집합으로만 쓴다 —
 *  범위(--files/--path) 검사는 판정 집합은 전수로 두고 읽기만 범위로 좁힌다(PUBLIC-EXPORT-GATE-TIMEOUT · 12-02). */
export function scanRuntimePaths(root: string, files: readonly string[], tracked: readonly string[], contents?: ReadonlyMap<string, string>, scanFiles: readonly string[] = files): LeakHit[] {
  const exported = new Set(files);
  const trackedSet = new Set(tracked);
  const dirHasExport = new Map<string, boolean>();
  for (const path of tracked) {
    for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) {
      dirHasExport.set(dir, (dirHasExport.get(dir) ?? false) || exported.has(path));
    }
  }
  const hits: LeakHit[] = [];
  for (const file of scanFiles) {
    if (!RUNTIME_CODE.test(file)) continue;
    let text: string;
    try { text = contents?.get(file) ?? readFileSync(join(root, file), 'utf8'); } catch { continue; }
    text.split('\n').forEach((line, index) => {
      const head = line.trim();
      if (head.startsWith('//') || head.startsWith('*') || head.startsWith('/*') || head.startsWith('#')) return;
      const candidates: string[] = [];
      // 🩸 2026-09-24(🅣 보고): 281곳 중 240곳이 시험 — `join(root, 'docs', 'goals')` 처럼 «임시 폴더»에 붙인 경로를
      //    저장소 경로로 셌다(공개본 의존이 아니다). ⇒ 시험 파일에서는 첫 인자가 저장소 뿌리가 아닌 join 과 그 안의 리터럴을 뺀다.
      //    운영 코드는 종전 그대로(엄격) — 알려진 양성 `join(HERE, '..', 'docs', 'graph-templates')` 는 계속 문다.
      const skipped: Array<[number, number]> = [];
      for (const m of line.matchAll(JOIN_CALL)) {
        const args = m[1]!;
        const first = args.split(',')[0]!.trim();
        if (TEST_FILE.test(file) && !/^['"`]/.test(first) && !REPO_ROOTED_ARG.test(first)) {
          skipped.push([m.index!, m.index! + m[0].length]);
          continue;
        }
        const segments = [...args.matchAll(/['"]([^'"]+)['"]/g)].map((x) => x[1]!).filter((seg) => seg !== '..' && seg !== '.');
        if (segments.length >= 2) candidates.push(segments.join('/'));
      }
      for (const m of line.matchAll(PATH_LITERAL)) {
        if (skipped.some(([from, to]) => m.index! >= from && m.index! < to)) continue;
        candidates.push(m[1]!);
      }
      for (const raw of new Set(candidates)) {
        const path = raw.replace(/^\.\//, '').replace(/\/$/, '');
        const outside = trackedSet.has(path) ? !exported.has(path) : dirHasExport.get(path) === false;
        if (outside) hits.push({ marker: 'runtime-path-outside-export', file, line: index + 1, text: `${path} ← ${head.slice(0, 120)}` });
      }
    });
  }
  return hits;
}

/**
 * 내보낸 파일 중 공개본의 `.gitignore` 에 걸리는 것 — 공개 repo 에 «커밋하는 순간 조용히 빠진다».
 * 📏 2026-09-25: `log/`(앵커 없음)가 `widgets/log/widget.ts` 를 먹어, 공개본에서 `src/ux-sim` 이 불러오기부터 죽었다.
 *   원본에선 그 파일이 예전에 강제 추적돼 있어 안 보였다. ⇒ `--no-index` 로 «추적 여부와 무관하게» 규칙만 대 본다.
 */
export function gitIgnoredExportFiles(root: string, files: readonly string[]): string[] {
  if (files.length === 0) return [];
  const r = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: root, input: files.join('\n'), encoding: 'utf8', maxBuffer: 64 << 20 });
  // rc 0 = 하나 이상 걸림 · 1 = 없음 · 그 밖 = 판정 실패(«없음»으로 읽지 않는다)
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore 실패 rc=${r.status}: ${(r.stderr ?? '').slice(0, 200)}`);
  return (r.stdout ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
}

export function summarizeLeaks(hits: readonly LeakHit[]): Record<string, { hits: number; files: number }> {
  const out: Record<string, { hits: number; files: Set<string> }> = {};
  for (const hit of hits) {
    const bucket = out[hit.marker] ??= { hits: 0, files: new Set() };
    bucket.hits += 1;
    bucket.files.add(hit.file);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, { hits: v.hits, files: v.files.size }]));
}

function trackedFiles(root: string): string[] {
  return spawnSyncText('git', ['-C', root, 'ls-files', '-z']).split('\0').filter(Boolean);
}

export function configuredSecretCanaries(raw = process.env.ELANOUS_SECRET_CANARIES): readonly SecretCanary[] {
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error('ELANOUS_SECRET_CANARIES must be a JSON array of provider/value objects'); }
  if (!Array.isArray(parsed) || !parsed.every((entry) => (
    entry !== null && typeof entry === 'object'
    && typeof entry.provider === 'string' && entry.provider.length > 0
    && typeof entry.value === 'string' && entry.value.length > 0
  ))) throw new Error('ELANOUS_SECRET_CANARIES must be a JSON array of provider/value objects');
  return parsed as SecretCanary[];
}

function redactCanariesFromDiagnostic(value: string, canaries: readonly SecretCanary[]): string {
  let redacted = value;
  for (const canary of canaries) {
    const forms = [canary.value, Buffer.from(canary.value).toString('base64'), encodeURIComponent(canary.value)]
      .sort((left, right) => right.length - left.length);
    for (const form of forms) if (form) redacted = redacted.split(form).join('[redacted]');
  }
  return redacted;
}

export function run(argv: readonly string[], root = resolve(import.meta.dir, '..'), canaries?: readonly SecretCanary[]): number {
  const json = argv.includes('--json');
  const all = argv.includes('--all');
  const pathIndex = argv.indexOf('--path');
  const pathPrefix = pathIndex >= 0 ? argv[pathIndex + 1] : undefined;
  if (pathIndex >= 0 && !pathPrefix) { console.error('⛔ --path needs a prefix'); return 2; }
  const filesIndex = argv.indexOf('--files');
  const onlyFiles = filesIndex >= 0 ? new Set(argv.slice(filesIndex + 1).filter((a) => !a.startsWith('--'))) : undefined;
  const inScope = (f: string) => (!pathPrefix || f.startsWith(pathPrefix)) && (!onlyFiles || onlyFiles.has(f));
  const outIndex = argv.indexOf('--out');
  const out = outIndex >= 0 ? argv[outIndex + 1] : undefined;
  if (outIndex >= 0 && !out) { console.error('⛔ --out needs a directory'); return 2; }
  const configIndex = argv.indexOf('--config');
  const configFile = configIndex >= 0 ? argv[configIndex + 1] : DEFAULT_EXPORT_CONFIG;
  if (configIndex >= 0 && !configFile) { console.error('⛔ --config needs a manifest path'); return 2; }
  if (!existsSync(join(root, configFile!))) { console.error(`⛔ export manifest missing: ${configFile}`); return 2; }
  const config = loadExportConfig(root, configFile);
  const tracked = trackedFiles(root);
  const selection = selectExportFilesWithReport(tracked, config, root);
  let files = selection.files;
  const excludedByPrivateImport = selection.excludedByPrivateImport;
  if (config.skills) {
    // ⛔ 판정하지 못한 스킬이 있으면 «코어로 흘리지 않고» 멈춘다.
    const boundary = computeSkillBoundaries(root);
    if (boundary.errors.length) {
      for (const e of boundary.errors) console.error(`⛔ skill boundary: ${e}`);
      return 2;
    }
    files = filterFilesBySkillVerdict(files, boundary, config.skills);
  }
  if (argv.includes('--list')) {
    if (json) console.log(JSON.stringify({ count: files.length, files, ...(selection.previousVersion !== null || selection.newCandidates.length ? { newFiles: selection.newCandidates } : {}) }));
    else {
      for (const f of files) console.log(f);
      for (const entry of selection.newCandidates) console.error(`new-public-file: ${entry.path} (${entry.exported ? 'exported' : 'unreviewed-excluded'})`);
      console.error(`${files.length} files`);
    }
    return 0;
  }
  if (out && existsSync(join(resolve(out), '.git'))) { console.error(`⛔ refusing to write into a git checkout: ${resolve(out)}`); return 2; }
  if (out || argv.includes('--leak-check')) {
    // ⭐ 범위 — --files/--path 를 주면 그 파일만(diff 범위) · 아무것도 안 주거나 --out 이면 전수.
    const scope = out || (!onlyFiles && !pathPrefix) ? { mode: 'all' as const } : { mode: onlyFiles ? 'files' as const : 'path' as const };
    const scopedTo = scope.mode === 'all' ? undefined : inScope;
    // ⭐ PUBLIC-EXPORT-GATE-TIMEOUT(12-02): 범위 검사는 범위 안 파일만 «읽고·변환하고·카나리를 잰다».
    //   종전엔 --files 한 장에도 공개 대상 전부를 읽고 변환해(gcp1 실측 2분 28초) 착지 게이트 시험이 120초에 끊겼다.
    //   변환·경로 판정은 파일마다 독립이고, 파일 간에 쓰는 것은 «내보낼 파일 이름 목록»(files · tracked)뿐이라 그건 전수로 둔다.
    //   전수(범위 없음)와 --out(실제 내보내기)은 종전 그대로 전부 읽는다.
    const contents = new Map<string, string>();
    for (const file of files) if (!scopedTo || scopedTo(file)) contents.set(file, readFileSync(join(root, file), 'utf8'));
    for (const [dest, src] of Object.entries(config.replace)) {
      if (!existsSync(join(root, src))) { console.error(`⛔ replace source missing: ${src}`); return 2; }
      if (!scopedTo || scopedTo(dest)) contents.set(dest, readFileSync(join(root, src), 'utf8'));
    }
    // Paid studios and our own services never leave (12-25): neither a file of that folder, nor a published file that names one.
    const closed = [...closedNames([...files, ...Object.entries(config.replace).flat()]), ...closedCallers([...contents.keys()], (file) => contents.get(file)!)];
    if (closed.length) {
      for (const file of closed) console.error(`⛔ ${CLOSED_FOLDER}/ never leaves this repository: ${file}`);
      return 2;
    }
    const broken = heldBackImports(contents, tracked, config);
    if (broken.length) {
      for (const line of broken) console.error(`⛔ left out of the public copy and has no stand-in: ${line}`);
      return 2;
    }
    for (const folder of Object.keys(config.keepOnly ?? {})) {
      const left = tracked.filter((file) => file.startsWith(`${folder}/`) && heldBack(file, config)).length;
      console.error(`kept private: ${left} files of ${folder}/`);
    }
    const named = namedRule(config);
    if (named) console.error(`kept private by name: ${tracked.filter((file) => named.names.test(file) && matches(file, config.include) && !matches(file, config.exclude) && heldBack(file, config) && !(file in config.replace)).length} studio files`);
    const scanned = files.filter(inScope);
    const runtimeScanFiles = scopedTo ? scanned : files;
    const realDocs = privateDocNames(tracked, files);
    const before = [...scanLeaks(root, scanned, LEAK_MARKERS, undefined, realDocs), ...scanRuntimePaths(root, files, tracked, undefined, runtimeScanFiles).filter((h) => inScope(h.file))];
    const transformedByRules = transformExportFiles(contents, config, files);
    // ⭐ 개인 치환표(저장소 밖) — 규칙 변환 «뒤»에 건다. 없으면 «못 봤다»로 막는다.
    const redactions = loadPrivateRedactions();
    const noPrivateList = argv.includes('--no-private-list');
    let redacted: ReturnType<typeof applyPrivateRedactions>;
    try { redacted = redactions ? applyPrivateRedactions(transformedByRules.contents, redactions, scopedTo) : { contents: transformedByRules.contents, files: 0, places: 0 }; }
    catch (error) {
      console.error(`⛔ ${error instanceof Error ? error.message : String(error)}`);
      if (json && error instanceof PrivateRedactionError) console.log(JSON.stringify({ files: scanned.length,
        scope: { ...scope, files: scanned.length }, leaks: error.hits.length, hits: error.hits }));
      return 1;
    }
    const transformed = { contents: redacted.contents, counts: transformedByRules.counts };
    let activeCanaries: readonly SecretCanary[];
    try { activeCanaries = canaries ?? configuredSecretCanaries(); }
    catch (error) {
      console.error(`⛔ ${error instanceof Error ? error.message : 'invalid secret canary configuration'}`);
      return 2;
    }
    const canaryScan = scanSecretCanaries(activeCanaries, [...transformed.contents].map(([path, content]) => ({
      path,
      content,
      kind: 'static-export' as const,
    })));
    if (out && canaryScan.verdict === 'leaked') {
      for (const match of canaryScan.matches) console.error(`⛔ secret canary detected in ${redactCanariesFromDiagnostic(match.path, activeCanaries)} (${match.encoding}); export blocked`);
      return 1;
    }
    const privateRedactions = { table: privateRedactionsPath(), loaded: redactions !== null, entries: redactions?.length ?? 0, files: redacted.files, places: redacted.places };
    if (redactions) console.error(`private redactions: ${redacted.files} files · ${redacted.places} places (${redactions.length} entries · ${privateRedactionsPath()})`);
    if (!redactions) console.error(`${noPrivateList ? '⚠' : '⛔'} 개인 치환표 없음(${privateRedactionsPath()}) — 이름·IP·호스트 같은 개인 식별자를 «못 봤다»${noPrivateList ? ' (--no-private-list)' : ' · rc=1 · 넘기려면 --no-private-list'}`);
    const customers = customerNameLeaks([...new Set([...scanned, ...Object.keys(config.replace).filter(file => transformed.contents.has(file))])], transformed.contents, customerNamesPath(), scope.mode === 'all');
    if (customers.gone) console.error(`${scope.mode === 'all' ? '⛔ Nothing goes public' : '⚠ Not looked for customer names'}: the list of customer names was here and is gone, with its last good copy. Put it back at ${customerNamesPath()}`);
    for (const count of transformed.counts) {
      console.error(`transform ${count.id}: ${count.files} files · ${count.places} places`);
      if (count.places === 0) console.error(`⚠ transform ${count.id} changed nothing`);
    }
    // A copy with a customer's name in it, or one that nobody looked through, is not written at all: a folder that is there gets used.
    const held = customers.gone || customers.hits.length > 0;
    if (out && held) console.error(`⛔ nothing written to ${resolve(out)}`);
    if (out && !held) {
      const target = resolve(out);
      for (const file of files) {
        mkdirSync(dirname(join(target, file)), { recursive: true });
        if (transformed.contents.get(file) === contents.get(file)) copyFileSync(join(root, file), join(target, file));
        else writeFileSync(join(target, file), transformed.contents.get(file)!);
        // ⛔ 변환해 «새로 쓴» 파일은 권한 비트를 잃는다 — 원본 모드를 옮긴다(2026-09-25: 실행 스크립트 8개가 +x 를 잃었다).
        chmodSync(join(target, file), statSync(join(root, file)).mode & 0o777);
      }
      for (const [dest, src] of Object.entries(config.replace)) {
        mkdirSync(dirname(join(target, dest)), { recursive: true });
        if (transformed.contents.get(dest) === contents.get(dest)) copyFileSync(join(root, src), join(target, dest));
        else writeFileSync(join(target, dest), transformed.contents.get(dest)!);
        chmodSync(join(target, dest), statSync(join(root, src)).mode & 0o777);
      }
      console.error(`exported ${files.length} files (+${Object.keys(config.replace).length} replaced) → ${target}`);
      console.error([
        `excluded by private import: ${excludedByPrivateImport.length} files`,
        ...excludedByPrivateImport.map((entry) => `  ${redactCanariesFromDiagnostic(entry.file, activeCanaries)} ← ${entry.imports.map((imp) => redactCanariesFromDiagnostic(imp, activeCanaries)).join(', ')}`),
      ].join('\n'));
    }
    const rawHits = [
      ...gitIgnoredExportFiles(root, runtimeScanFiles).filter(inScope).map((file) => ({ marker: 'export-gitignored', file, line: 0, text: '공개본 .gitignore 에 걸린다 — 커밋하면 사라진다' })),
      ...scanLeaks(root, scanned, LEAK_MARKERS, transformed.contents, realDocs),
      ...canaryScan.matches.map((match) => ({ marker: 'secret-canary', file: redactCanariesFromDiagnostic(match.path, activeCanaries), line: 0, text: `secret canary detected (${match.encoding})` })),
      ...(redactions ? scanLeaks(root, scanned, privateIdentifierMarkers(redactions), transformed.contents, realDocs) : []),
      ...(!redactions && !noPrivateList ? [{ marker: 'private-identifiers-unchecked', file: privateRedactionsPath(), line: 0, text: 'private redaction list missing' }] : []),
      ...customers.hits,
      ...(customers.gone && scope.mode === 'all' ? [{ marker: 'customer-names-unchecked', file: 'customer-names.txt', line: 0, text: 'the list of customer names is gone' }] : []),
    ].map((hit) => ({
      ...hit,
      file: customers.hide(redactCanariesFromDiagnostic(hit.file, activeCanaries)),
      text: customers.hide(redactCanariesFromDiagnostic(hit.text, activeCanaries)),
    }));
    const { leaks: hits, codeLiterals } = splitCodeLiteralCeoMarks(scanned, transformed.contents, rawHits);
    const advisory = scanRuntimePaths(root, files, tracked, transformed.contents, runtimeScanFiles)
      .filter((h) => inScope(h.file))
      .map((hit) => ({
        ...hit,
        file: redactCanariesFromDiagnostic(hit.file, activeCanaries),
        text: redactCanariesFromDiagnostic(hit.text, activeCanaries),
      }));
    const summary = summarizeLeaks(hits);
    const advisorySummary = summarizeLeaks(advisory);
    const beforeSummary = summarizeLeaks(before);
    const limit = all ? hits.length : (json ? 200 : 20);
    const shown = hits.slice(0, limit);
    const truncated = shown.length < hits.length;
    if (json) {
      console.log(JSON.stringify({
        files: scanned.length, scope: { ...scope, files: scanned.length }, leaks: hits.length, summary, before: { leaks: before.length, summary: beforeSummary }, transforms: transformed.counts, privateRedactions,
        codeLiterals: { hits: codeLiterals.length, summary: summarizeLeaks(codeLiterals), items: all ? codeLiterals : codeLiterals.slice(0, limit) },
        shownHits: shown.length, truncated, omittedHits: hits.length - shown.length,
        ...(pathPrefix ? { pathPrefix } : {}), hits: shown,
        advisory: { hits: advisory.length, summary: advisorySummary, judge: RUNTIME_PATH_JUDGE, items: all ? advisory : advisory.slice(0, limit) },
      }));
    } else {
      console.log(`before transform — ${before.length} hits · ${JSON.stringify(beforeSummary)}`);
      console.log(`leak check — ${scanned.length} files${pathPrefix ? ` under ${pathPrefix}` : ''} · ${hits.length} hits`);
      for (const [marker, s] of Object.entries(summary)) console.log(`  ${marker.padEnd(20)} ${String(s.files).padStart(5)} files  ${String(s.hits).padStart(6)} lines`);
      for (const hit of shown) console.log(`  ${hit.marker}  ${hit.file}:${hit.line}  ${hit.text}`);
      if (codeLiterals.length) console.log(`code literals (not document/comment leakage) — ceo-mark ${codeLiterals.length} lines`);
      if (truncated) console.log(`  … ${hits.length - shown.length} more hits not shown — use --all, or narrow with --path <prefix> (⛔ «not in this list» ≠ «no leak»)`);
      if (advisory.length) console.log(`advisory (not counted) — runtime-path-outside-export ${advisory.length} lines · ${advisorySummary['runtime-path-outside-export']?.files ?? 0} files · judge = ${RUNTIME_PATH_JUDGE}`);
    }
    return hits.length > 0 ? 1 : 0;
  }
  console.error('usage: bun scripts/public-export.ts [--config release/<target>-export.yaml] --list | --leak-check | --out <dir>  [--json]');
  return 2;
}

if (import.meta.main) process.exit(run(process.argv.slice(2)));
