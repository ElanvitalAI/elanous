// FAULT-GONE-WITHOUT-A-REPAIR · FAULT-GONE-MOVED-CLOSED-OR-TESTS-ONLY.
// S: every test that failed once on main became a repair cell. C: cells stay yellow when the test moved to one other file, the repair PR
// closed without landing, or the landed PR changed only tests/scenes/fixtures. Q: how do these end without hiding a weakened test?
// A: three more answers of the same door, each with its own guard (unique moved file, closed-unmerged PR, tests-only diff + --read gate,
// plus human-only gate for sensitive topics). Observe = one line per cell · decide = the rules below · recover = undo command in evidence.
import { isOpFaceSeat } from '../seat/director-seat.js';
import { listChecklist, writeCellAnswers, type CellAnswer, type ChecklistItem } from './checklist.js';
import { runGhCliWithResult } from '../git-fs/gh-cli.js';
import { gitAt, type GitRun } from '../git-fs/smart-run.js';
import { evidencePrRefs } from './green-triage.js';
import { details } from './feature-store.js';
import { plainTest } from '../kit/failure-inbox/test-name.js';
import { testGoneFromMain, type TestGone } from './test-gone.js';

/** One run of one test file on one server: how each named case ended on this commit of main. */
export interface TestReading {
  readonly file: string;
  readonly main: string;
  readonly host: string;
  readonly cases: Readonly<Record<string, 'pass' | 'fail' | 'skip' | 'todo' | 'unclear' | null>>;
  /** First diagnostic line for an unambiguously identified failing testcase, when the receipt supplies one. */
  readonly failureLines?: Readonly<Record<string, string>>;
  /** The full JUnit identity actually matched, so two shortened names cannot hide different tests. */
  readonly matchedTests?: Readonly<Record<string, string>>;
  /** How the run of the whole file ended, when `cases` holds every case of it. Absent = only the asked cases are here. */
  readonly rc?: number;
}

const notPassed = (host: string, said: string | undefined): string => said === 'unclear' ? 'it could not be told which test of its file the record means' : `the test did not pass on ${host}: ${said}`;
export interface GoneAnswer {
  readonly cell: string; readonly closed: boolean; readonly why: string;
  /** Nothing is wrong with the cell: the board was busy or the time was over, and the next round writes it. */ readonly unwritten?: true;
  /** The test is on main no more; the commit that took it away. */ readonly gone?: TestGone & { readonly test: string };
  /** A product repair landed, so the cell stays open for the judge; the test passed on this main, which holds these landings. */
  readonly passed?: { readonly test: string; readonly main: string; readonly hosts: readonly string[]; readonly landings: readonly { readonly pr: number; readonly commit: string }[] };
}

export interface RepairPr {
  readonly state: 'OPEN' | 'CLOSED' | 'MERGED' | string;
  readonly mergeCommit?: string | null;
  readonly files?: readonly string[];
}

export interface CloseGoneFaultsOptions {
  readonly repo: string;
  /** The pull request the fleet made for this cell. */
  readonly repairOf: (cell: string) => number | undefined;
  readonly dryRun: boolean;
  readonly now: () => Date;
  /** Read PR state, merge commit, and changed files; defaults to `gh pr view`. */
  readonly readPr?: (pr: number) => RepairPr | null | undefined;
  /** Title and text of a pull request; null = not read. Defaults to `gh pr view`. */
  readonly prText?: (pr: number) => string | null;
  /** Cells whose changed expected values were explicitly read (`--read <cell>`). */
  readonly read?: readonly string[] | ReadonlySet<string>;
  /** The seat that read the sensitive word in the cells of `read`, and what it means there. Both stand in their evidence.
   *  Only a seat that acts as OP may say so; from anybody else, or without a note, such a cell stays open. The check is where the cell is written. */
  readonly readNote?: { readonly seat: string; readonly text: string };
  /** Asked before each write to the board; no new write starts when it says no. */
  readonly hasTime?: () => boolean;
}

/** The cell of a red test of main, and the pieces its repair left: they repeat the promise of the cell and name its test (12-30: 67 of 86 did,
 *  and no door ended them, 43 with a test that passes on two servers). */
export const FAULT_CELL = /^FU-MAIN-[0-9A-F]{8,}(?:-\d+)?(?:-REST-REMAINING)*(?:-REST-OPEN)?$/u;
const FULL = /^[0-9a-f]{40}$/u;
const SERVERS = 2; // not-policy: one server can pass a test that another one fails
const MAIN_REF = 'refs/remotes/origin/main';
const TEST_FILE_GLOBS = ['*.test.ts', '*.test.tsx', '*.test.mts', '*.test.cts', '*.test.js', '*.test.jsx'] as const;
const TEST_FILE_RE = /(?:^|\/)[^/]+\.test\.[cm]?[jt]sx?$/u;
const ALLOWED_TESTS_ONLY_RE = /(?:^|\/)[^/]+\.test\.[cm]?[jt]sx?$|^(?:src\/ux-sim\/(?:sim-world|worlds\/(?:packs|expect))\/|test\/|fixtures?\/)|(?:^|\/)(?:__tests__|fixtures?|__fixtures__|testdata)\/|\.fixture\.[^/]+$/u;
export const SENSITIVE_TOPIC_RE = /\b(money|billing|payment|payments|charge|charges|invoice|invoices|refund|refunds|payout|payouts|price|pricing|subscription|stripe|checkout|wallet|ledger|currency|secret|secrets|token|tokens|apikey|api_key|password|passwords|passwd|credential|credentials|private_key|oauth|jwt|encryption|decrypt|kms|vault|ssh_key|signing_key|permission|permissions|sign[ -]?in|log[ -]?in|login|auth|authn|authz|rbac|acl|role|roles|privilege|privileges|access_control|admin|sudo|grant|revoke|delete|deletion|deleted|purge|destroy|erase|wipe|unlink|customer|customers|user|users|account|accounts|tenant|tenants|client|clients|subscriber|subscribers|pii|gdpr)\b/iu;
const EXPECT_VALUE_LINE_RE = /\b(?:expect|toBe|toEqual|toStrictEqual|toContain|toMatch|toThrow|toMatchObject|toHaveLength|assert|want|expected)\b/u;
export const GONE_MARK = 'fault gone without a repair';
export const TEST_GONE_MARK = 'its test is on main no more';

export function readTestReadings(text: string): TestReading[] {
  return text.split('\n').filter(line => line.trim()).map((line, i) => {
    const row = JSON.parse(line) as Partial<TestReading>;
    if (!row.file || !row.host || !FULL.test(row.main ?? '') || !row.cases || typeof row.cases !== 'object') {
      throw new Error(`line ${i + 1} is no reading of a test file: file, host, a full main and cases are needed`);
    }
    return row as TestReading;
  });
}

/** `file > suite > case` that the cell was made for: the first line of its body, which the maker copies from the record. Null = it names no test. */
export function recordedTest(cell: Pick<ChecklistItem, 'body'> & Partial<Pick<ChecklistItem, 'doneCriterion'>>): string | null {
  const line = plainTest((cell.body ?? '').split('\n')[0]!.trim());
  if (/^\S+\.test\.[cm]?[jt]sx? > \S/u.test(line)) return line;
  // a piece that a repair left has no record in its body; what stays to be done says which failure may not come back, then why it was left
  const left = /^C1: This recorded failure does not come back: (\S+\.test\.[cm]?[jt]sx? > \S.*)$/mu.exec(cell.doneCriterion ?? '')?.[1];
  return left ? left.replace(/\s*\((?:not-measured|not-done|not-met):.*$/u, '').trim() : null;
}

export function defaultReadPr(repo: string): (pr: number) => RepairPr | null {
  return (pr: number) => {
    const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'state,mergeCommit,files'], {
      cwd: repo, timeoutMs: 15_000,
    });
    const out = r.stdout.toString('utf8').trim();
    if (r.exitCode !== 0 || !out) return null;
    try {
      const raw = JSON.parse(out) as {
        state?: unknown;
        mergeCommit?: { oid?: unknown } | string | null;
        files?: Array<{ path?: unknown } | string>;
      };
      if (typeof raw.state !== 'string') return null;
      const mergeCommit = typeof raw.mergeCommit === 'string'
        ? raw.mergeCommit
        : raw.mergeCommit && typeof raw.mergeCommit === 'object' && typeof raw.mergeCommit.oid === 'string'
          ? raw.mergeCommit.oid
          : null;
      const files = Array.isArray(raw.files)
        ? raw.files.map(f => (typeof f === 'string' ? f : f && typeof f === 'object' && typeof f.path === 'string' ? f.path : '')).filter(Boolean)
        : undefined;
      return { state: raw.state, mergeCommit, files };
    } catch {
      return null;
    }
  };
}

function defaultPrText(repo: string): (pr: number) => string | null {
  return pr => {
    const r = runGhCliWithResult(['pr', 'view', String(pr), '--json', 'title,body', '--jq', '.title + "\\n" + .body'], { cwd: repo, timeoutMs: 15_000 });
    return r.exitCode === 0 ? r.stdout.toString('utf8') : null;
  };
}

function caseTitleOf(file: string, key: string): string {
  const prefix = `${file} > `;
  return key.startsWith(prefix) ? key.slice(prefix.length) : key;
}

export function fileHoldsTest(content: string, testTitle: string): boolean {
  if (content.includes(`'${testTitle}'`) || content.includes(`"${testTitle}"`) || content.includes(`\`${testTitle}\``)) {
    return true;
  }
  const parts = testTitle.split(' > ').map(s => s.trim()).filter(Boolean);
  if (parts.length <= 1) return false;
  const leaf = parts[parts.length - 1]!;
  const suites = parts.slice(0, -1);
  const hasLeaf = content.includes(`'${leaf}'`) || content.includes(`"${leaf}"`) || content.includes(`\`${leaf}\``);
  if (!hasLeaf) return false;
  return suites.every(s => content.includes(`'${s}'`) || content.includes(`"${s}"`) || content.includes(`\`${s}\``));
}

function extractTestTitles(content: string): string[] {
  const titles: string[] = [];
  const re = /\b(?:test|it|describe)(?:\.(?:skip|todo|only|each|if|serial|concurrent))*\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gu;
  for (const m of content.matchAll(re)) titles.push(m[2]!);
  return titles;
}

function countMarkers(content: string): Record<'skip' | 'todo' | 'only', number> {
  const counts = { skip: 0, todo: 0, only: 0 };
  for (const m of content.matchAll(/\b(?:test|it|describe)\.(skip|todo|only)\b/gu)) {
    const kind = m[1] as 'skip' | 'todo' | 'only';
    counts[kind] += 1;
  }
  return counts;
}

function extractTimeouts(content: string): number[] {
  const out: number[] = [];
  const patterns = [
    /\bsetDefaultTimeout\s*\(\s*(\d[\d_]*)\s*\)/gu,
    /\btimeout(?:Ms)?\s*:\s*(\d[\d_]*)\b/gu,
    /\}\s*,\s*(\d[\d_]*)\s*\)/gu,
    /\b(?:test|it)(?:\.\w+)*\s*\([^\n]*,\s*(\d[\d_]*)\s*\)/gu,
  ];
  for (const re of patterns) {
    for (const m of content.matchAll(re)) {
      const n = Number(m[1]!.replaceAll('_', ''));
      if (Number.isFinite(n)) out.push(n);
    }
  }
  return out.sort((a, b) => a - b);
}

function countChecks(content: string): number {
  let count = 0;
  for (const _m of content.matchAll(/\b(?:expect|want)\s*\(|\bassert(?:\.\w+)?\s*\(/gu)) count += 1;
  return count;
}

interface DiffEntry { readonly status: string; readonly oldPath: string; readonly newPath: string }

function parseNameStatusZ(raw: string): DiffEntry[] {
  const tokens = raw.split('\0').filter(t => t.length > 0);
  const entries: DiffEntry[] = [];
  for (let i = 0; i < tokens.length;) {
    const status = tokens[i++]!;
    if (status.startsWith('R') || status.startsWith('C')) {
      const oldPath = tokens[i++] ?? '';
      const newPath = tokens[i++] ?? '';
      entries.push({ status: status[0]!, oldPath, newPath });
    } else {
      const path = tokens[i++] ?? '';
      entries.push({ status, oldPath: path, newPath: path });
    }
  }
  return entries;
}

function extractAssertionCalls(line: string): string[] {
  const calls: string[] = [];
  const re = /\b(?:expect|want|assert(?:\.\w+)?)\s*\([^;\n]*/gu;
  for (const m of line.matchAll(re)) calls.push(m[0]!.trim());
  return calls;
}

function extractChangedExpectedLines(diffText: string, isExpectOrFixtureFile: boolean): string[] {
  const hunks = diffText.split(/^@@ .* @@.*$/mu).slice(1);
  const changed: string[] = [];
  for (const hunk of hunks) {
    const lines = hunk.split('\n');
    const minus = lines.filter(l => l.startsWith('-') && !l.startsWith('---'));
    const plus = lines.filter(l => l.startsWith('+') && !l.startsWith('+++'));
    if (!minus.length || !plus.length) continue;
    if (isExpectOrFixtureFile) {
      for (const l of minus) changed.push(l);
      for (const l of plus) changed.push(l);
      continue;
    }
    const minusCalls = minus.flatMap(l => extractAssertionCalls(l.slice(1)));
    const plusCalls = plus.flatMap(l => extractAssertionCalls(l.slice(1)));
    const hasExpectKeyword = minus.some(l => EXPECT_VALUE_LINE_RE.test(l)) || plus.some(l => EXPECT_VALUE_LINE_RE.test(l));
    if (!hasExpectKeyword) continue;
    // If every assertion call on removed lines is still present identically on added lines, only surrounding setup changed.
    const plusSet = new Set(plusCalls);
    const anyAssertionChanged = minusCalls.length > 0
      ? minusCalls.some(c => !plusSet.has(c))
      : minus.some(l => EXPECT_VALUE_LINE_RE.test(l));
    if (anyAssertionChanged) {
      for (const l of minus) changed.push(l);
      for (const l of plus) changed.push(l);
    }
  }
  return changed;
}

function inspectTestsOnlyPr(
  git: GitRun,
  pr: number,
  mergeCommit: string,
  cellId: string,
  readSet: ReadonlySet<string>,
  /** The product may have changed too: only the tests and their expected results are looked at. */
  withProduct = false,
): { ok: true; changedFiles: string[]; readAck: boolean } | { ok: false; reason: string; changedFiles: string[] } {
  if (!FULL.test(mergeCommit)) {
    return { ok: false, reason: `#${pr} merged, but its landing commit (${mergeCommit || 'missing'}) is invalid`, changedFiles: [] };
  }
  const hasCommit = git(['cat-file', '-e', `${mergeCommit}^{commit}`]);
  const hasParent = git(['rev-parse', '--verify', `${mergeCommit}^1`]);
  if (hasCommit.status !== 0 || hasParent.status !== 0) {
    return { ok: false, reason: `#${pr} merged, but landing commit ${mergeCommit.slice(0, 12)} or its parent cannot be read`, changedFiles: [] };
  }
  const diffRes = git(['diff', '--name-status', '-z', `${mergeCommit}^1`, mergeCommit]);
  if (diffRes.status !== 0) {
    return { ok: false, reason: `#${pr} merged, but diff from parent failed: ${diffRes.stderr.trim() || 'git diff failed'}`, changedFiles: [] };
  }
  const entries = parseNameStatusZ(diffRes.stdout);
  if (!entries.length) {
    return { ok: false, reason: `#${pr} merged with no readable changed files`, changedFiles: [] };
  }
  const changedFiles = Array.from(new Set(entries.flatMap(e => e.oldPath === e.newPath ? [e.newPath] : [e.oldPath, e.newPath])));
  const disallowed = changedFiles.filter(f => !ALLOWED_TESTS_ONLY_RE.test(f));
  if (disallowed.length && !withProduct) {
    return { ok: false, reason: `#${pr} merged and changed non-test file(s): ${disallowed.join(', ')}`, changedFiles };
  }

  for (const e of entries) {
    if (e.status === 'D' && TEST_FILE_RE.test(e.oldPath)) {
      return { ok: false, reason: `#${pr} deleted test file: ${e.oldPath}`, changedFiles };
    }
  }

  const beforeTitles = new Set<string>();
  const afterTitles = new Set<string>();
  const expectedValueDiffs: string[] = [];
  let checkReduction: string | null = null;

  for (const e of entries) {
    if (withProduct && !TEST_FILE_RE.test(e.newPath) && !TEST_FILE_RE.test(e.oldPath) && !e.newPath.startsWith('src/ux-sim/worlds/expect/')) continue;
    const isTest = TEST_FILE_RE.test(e.newPath) || TEST_FILE_RE.test(e.oldPath);
    const isExpectOrFixture = !isTest;
    if (e.status === 'A') {
      const afterRes = git(['show', `${mergeCommit}:${e.newPath}`]);
      if (afterRes.status !== 0) return { ok: false, reason: `#${pr} could not read added file ${e.newPath}`, changedFiles };
      if (isTest) for (const t of extractTestTitles(afterRes.stdout)) afterTitles.add(t);
      continue;
    }
    if (e.status === 'D') continue;

    const beforeRes = git(['show', `${mergeCommit}^1:${e.oldPath}`]);
    const afterRes = git(['show', `${mergeCommit}:${e.newPath}`]);
    if (beforeRes.status !== 0 || afterRes.status !== 0) {
      return { ok: false, reason: `#${pr} could not read ${e.newPath} before/after landing`, changedFiles };
    }
    const before = beforeRes.stdout, after = afterRes.stdout;

    if (isTest) {
      for (const t of extractTestTitles(before)) beforeTitles.add(t);
      for (const t of extractTestTitles(after)) afterTitles.add(t);

      const mBefore = countMarkers(before), mAfter = countMarkers(after);
      const addedMarkers = (['skip', 'todo', 'only'] as const).filter(k => mAfter[k] > mBefore[k]);
      if (addedMarkers.length) {
        return { ok: false, reason: `#${pr} added ${addedMarkers.join('/')} marker(s) in ${e.newPath}`, changedFiles };
      }

      const tBefore = extractTimeouts(before), tAfter = extractTimeouts(after);
      const maxBefore = tBefore.length ? tBefore[tBefore.length - 1]! : 0;
      const maxAfter = tAfter.length ? tAfter[tAfter.length - 1]! : 0;
      if (maxAfter > maxBefore || tAfter.some((v, idx) => v > (tBefore[idx] ?? 0))) {
        return { ok: false, reason: `#${pr} increased timeout in ${e.newPath} (${maxBefore} -> ${maxAfter})`, changedFiles };
      }

      const cBefore = countChecks(before), cAfter = countChecks(after);
      if (cAfter < cBefore && !checkReduction) {
        checkReduction = `#${pr} reduced checks in ${e.newPath} (${cBefore} -> ${cAfter})`;
      }
    }

    const patchRes = git(['diff', '--unified=0', `${mergeCommit}^1`, mergeCommit, '--', e.newPath]);
    if (patchRes.status !== 0) {
      return { ok: false, reason: `#${pr} could not diff ${e.newPath}`, changedFiles };
    }
    const diffs = extractChangedExpectedLines(patchRes.stdout, isExpectOrFixture);
    if (diffs.length) expectedValueDiffs.push(`[${e.newPath}]`, ...diffs);
  }

  const missingTitles = Array.from(beforeTitles).filter(t => !afterTitles.has(t));
  if (missingTitles.length) {
    return { ok: false, reason: `#${pr} removed test title(s): ${missingTitles.join(', ')}`, changedFiles };
  }
  if (checkReduction) {
    return { ok: false, reason: checkReduction, changedFiles };
  }

  if (expectedValueDiffs.length) {
    if (!readSet.has(cellId)) {
      return {
        ok: false,
        reason: `read first: #${pr} changed expected values; pass --read ${cellId} after reading:\n${expectedValueDiffs.join('\n')}`,
        changedFiles,
      };
    }
    return { ok: true, changedFiles, readAck: true };
  }

  return { ok: true, changedFiles, readAck: false };
}

export function closeGoneFaults(version: string, readings: readonly TestReading[], o: CloseGoneFaultsOptions): GoneAnswer[] {
  const git = gitAt(o.repo), stands = new Map<string, boolean>(), blobCache = new Map<string, string | null>();
  const onMain = (commit: string): boolean => {
    if (!stands.has(commit)) stands.set(commit, git(['merge-base', '--is-ancestor', commit, MAIN_REF]).status === 0);
    return stands.get(commit)!;
  };
  /** A green of a main from before the failure was written down says nothing about that failure (12-30: a cell of 03:12, a main of 22:22). */
  const tooOld = (cell: string, main: string): string | null => {
    const said = git(['show', '-s', '--format=%ct', main]), of = said.status === 0 && said.stdout.trim() ? Number(said.stdout.trim()) : NaN;
    const recorded = Math.floor(Date.parse(details(cell)?.createdAt ?? '') / 1000); // not-policy: a commit has whole seconds
    return of >= recorded ? null : `main ${main.slice(0, 12)} is older than this cell: a reading of a later main is needed`;
  };
  const readMainBlob = (path: string): string | null => {
    if (!blobCache.has(path)) {
      const r = git(['show', `${MAIN_REF}:${path}`]);
      blobCache.set(path, r.status === 0 ? r.stdout : null);
    }
    return blobCache.get(path)!;
  };
  const findTestFilesOnMain = (testTitle: string, excludeFile: string): { files: string[]; error?: string } => {
    const parts = testTitle.split(' > ').map(s => s.trim()).filter(Boolean);
    const leaf = parts[parts.length - 1] ?? testTitle;
    const grepRes = git(['grep', '-l', '--fixed-strings', '-e', leaf, MAIN_REF, '--', ...TEST_FILE_GLOBS]);
    if (grepRes.status !== 0 && grepRes.status !== 1) {
      return { files: [], error: `could not search main for moved test: ${grepRes.stderr.trim() || 'git grep failed'}` };
    }
    if (grepRes.status === 1 || !grepRes.stdout.trim()) return { files: [] };
    const prefix = `${MAIN_REF}:`;
    const candidates = grepRes.stdout.split('\n').map(l => l.trim()).filter(Boolean)
      .map(l => l.startsWith(prefix) ? l.slice(prefix.length) : l)
      .filter(f => f !== excludeFile);
    const matches: string[] = [];
    for (const file of candidates) {
      const content = readMainBlob(file);
      if (content !== null && fileHoldsTest(content, testTitle)) matches.push(file);
    }
    return { files: matches };
  };

  const readPr = o.readPr ?? defaultReadPr(o.repo), prText = o.prText ?? defaultPrText(o.repo);
  const readSet = o.read instanceof Set ? o.read : new Set(o.read ?? []);
  const byFile = new Map<string, TestReading[]>();
  const filesByTitle = new Map<string, Set<string>>();
  for (const r of readings) {
    byFile.set(r.file, [...byFile.get(r.file) ?? [], r]);
    for (const k of Object.keys(r.cases)) {
      const title = caseTitleOf(r.file, k);
      if (!filesByTitle.has(title)) filesByTitle.set(title, new Set());
      filesByTitle.get(title)!.add(r.file);
    }
  }

  const checkSensitive = (cell: ChecklistItem, test: string, extraFiles: readonly string[]): string | null => {
    for (const text of [cell.title, test, ...extraFiles]) {
      const m = SENSITIVE_TOPIC_RE.exec(text);
      if (m) return `a person reads it (${m[1]})`;
    }
    return null;
  };

  const said = isOpFaceSeat(o.readNote?.seat) ? o.readNote!.text.replace(/\s+/gu, ' ').trim() : '';
  const noteOf = (cell: ChecklistItem): string => said && readSet.has(cell.id) ? `the word was read by ${o.readNote!.seat.trim().toUpperCase()}: ${said}` : '';

  /** The landings of a cell whose repair changed the product, when none of them weakened a test. */
  const repaired = (cell: ChecklistItem, test: string): GoneAnswer['passed'] | string => {
    const landings: { pr: number; commit: string }[] = [], files: string[] = [];
    for (const ref of evidencePrRefs(cell.evidence ?? '')) {
      const info = readPr(ref);
      if (info?.state?.toUpperCase() !== 'MERGED') return `#${ref} has not landed`;
      const seen = inspectTestsOnlyPr(git, ref, info.mergeCommit ?? '', cell.id, readSet, true);
      if (!seen.ok) return seen.reason;
      files.push(...seen.changedFiles); landings.push({ pr: ref, commit: info.mergeCommit! });
    }
    const sensitive = checkSensitive(cell, test, files);
    if (sensitive) return sensitive;
    const runs = (byFile.get(test.split(' > ')[0]!) ?? []).filter(r => Object.hasOwn(r.cases, test));
    const bad = runs.find(r => r.cases[test] !== 'pass');
    if (bad) return bad.cases[test] === null ? `the test is not in its file on main ${bad.main.slice(0, 12)}` : notPassed(bad.host, bad.cases[test]!);
    const hosts = [...new Set(runs.map(r => r.host))], main = runs[0]?.main;
    if (!main || hosts.length < SERVERS) return `${SERVERS} servers are needed, ${hosts.length} answered`;
    if (runs.some(r => r.main !== main) || !onMain(main)) return `${main.slice(0, 12)} is not one main for every run`;
    const later = landings.find(l => git(['merge-base', '--is-ancestor', l.commit, main]).status !== 0);
    return later ? `main ${main.slice(0, 12)} does not hold #${later.pr}` : { test, main, hosts, landings };
  };

  const why = (cell: ChecklistItem, test: string): { no: string; passed?: GoneAnswer['passed'] } | { yes: string; gone?: GoneAnswer['gone'] } => {
    const origFile = test.split(' > ')[0]!;
    const testTitle = test.slice(origFile.length + 3);
    let movedTo: string | null = null;
    let runs = (byFile.get(origFile) ?? []).filter(r => Object.hasOwn(r.cases, test));
    const origMissing = runs.length === 0 || runs.every(r => r.cases[test] === null);

    if (origMissing) {
      const origContent = readMainBlob(origFile);
      const origStillHas = origContent !== null && fileHoldsTest(origContent, testTitle);
      if (!origStillHas) {
        const found = findTestFilesOnMain(testTitle, origFile);
        if (found.error) return { no: found.error };
        if (found.files.length === 0) {
          // Nothing can run it, so nothing could end this cell. The commit that took the test away says whether the failure is past.
          const sensitive = noteOf(cell) ? null : checkSensitive(cell, test, []);
          if (sensitive) return { no: sensitive };
          if (runs.some(r => r.cases[test] !== null)) return { no: `the test is not in its file (${origFile}) by its name, but a server ran it: the title is built while the tests run` };
          const own = [...evidencePrRefs(cell.evidence ?? ''), o.repairOf(cell.id)].filter((n): n is number => !!n);
          const gone = testGoneFromMain(git, { cell: cell.id, file: origFile, title: testTitle, made: details(cell.id)?.createdAt, own, prText, seenBy: /\bseen by (\S+)/u.exec(cell.body ?? '')?.[1] });
          if ('no' in gone) return gone;
          const open = own.find(n => readPr(n)?.state?.toUpperCase() === 'OPEN');
          if (open) return { no: `#${open} is still open: that repair is judged, not the absence of the test` };
          const end = ` · read ${o.now().toISOString()} · not a green cell · undo: eln release checklist set ${cell.id} --version ${version} --status yellow --reason "the failure is there"`;
          if ('never' in gone) return { yes: `${GONE_MARK} · its test was never on main · ${test} · reported by ${gone.never} from a branch of its own${end}` };
          return { gone: { ...gone, test }, yes: `${GONE_MARK} · ${TEST_GONE_MARK} · ${test} · taken away by ${gone.commit.slice(0, 12)}${gone.pr ? ` (#${gone.pr})` : ''}${gone.lost ? ` · without a word, while ${gone.lost} is still there` : ''}${noteOf(cell) ? ` · ${noteOf(cell)}` : ''}${end}` };
        }
        if (found.files.length > 1) {
          return { no: `the test title is ambiguous: not in ${origFile}, found in ${found.files.length} files (${found.files.join(', ')})` };
        }
        movedTo = found.files[0]!;
        const movedKey = `${movedTo} > ${testTitle}`;
        runs = (byFile.get(movedTo) ?? []).filter(r => Object.hasOwn(r.cases, movedKey) || Object.hasOwn(r.cases, testTitle));
      }
    }

    const pr = evidencePrRefs(cell.evidence ?? '')[0] ?? o.repairOf(cell.id);
    let prNote = '';
    let prChangedFiles: string[] = [];
    if (pr) {
      const info = readPr(pr);
      if (!info || !info.state) {
        return { no: `#${pr} was made for it: PR state could not be read` };
      }
      const state = info.state.toUpperCase();
      if (state === 'OPEN') {
        return { no: `#${pr} is still open: that repair is judged, not the absence of the failure` };
      }
      if (state === 'CLOSED') {
        prNote = ` · #${pr} closed without landing`;
      } else if (state === 'MERGED') {
        const inspected = inspectTestsOnlyPr(git, pr, info.mergeCommit ?? '', cell.id, readSet);
        prChangedFiles = inspected.changedFiles;
        const sensitive = noteOf(cell) ? null : checkSensitive(cell, test, movedTo ? [movedTo, ...prChangedFiles] : prChangedFiles);
        if (sensitive) return { no: sensitive };
        if (!inspected.ok) {
          if (movedTo || !inspected.changedFiles.some(f => !ALLOWED_TESTS_ONLY_RE.test(f))) return { no: inspected.reason };
          const said = repaired(cell, test);
          return typeof said === 'string' || !said ? { no: `${inspected.reason} · no run record: ${said}` }
            : { no: `${inspected.reason} · the test passes on main ${said.main.slice(0, 12)} on ${said.hosts.join(' and ')}: the judge reads that run`, passed: said };
        }
        prNote = ` · #${pr} landed tests-only${inspected.readAck ? ` · read via --read ${cell.id}` : ''}`;
      } else {
        return { no: `#${pr} has unreadable state (${info.state})` };
      }
    }

    const sensitive = noteOf(cell) ? null : checkSensitive(cell, test, movedTo ? [movedTo, ...prChangedFiles] : prChangedFiles);
    if (sensitive) return { no: sensitive };

    const activeKey = (r: TestReading): string => {
      if (movedTo) {
        const mk = `${movedTo} > ${testTitle}`;
        return Object.hasOwn(r.cases, mk) ? mk : testTitle;
      }
      return test;
    };

    if (runs.length === 0) {
      return { no: `${SERVERS} servers are needed, 0 answered${movedTo ? ` for moved file ${movedTo}` : ''}` };
    }
    const bad = runs.find(r => r.cases[activeKey(r)] !== 'pass');
    if (bad) {
      const status = bad.cases[activeKey(bad)];
      return { no: status === null ? `the test is not in its file on main ${bad.main.slice(0, 12)}` : notPassed(bad.host, status) };
    }
    if (new Set(runs.map(r => r.host)).size < SERVERS) {
      return { no: `${SERVERS} servers are needed, ${new Set(runs.map(r => r.host)).size} answered` };
    }
    const old = runs.find(r => !onMain(r.main));
    if (old) return { no: `${old.main.slice(0, 12)} is not on main` };
    const before = [...new Set(runs.map(r => r.main))].map(main => tooOld(cell.id, main)).find(no => no);
    if (before) return { no: before };

    const movedNote = movedTo ? ` · moved from ${origFile} to ${movedTo}` : '';
    return {
      yes: `${GONE_MARK} · ${test}${movedNote}${prNote}${noteOf(cell) ? ` · ${noteOf(cell)}` : ''} · ${runs.map(r => `passes on main ${r.main.slice(0, 12)} on ${r.host}`).join(' · ')} · read ${o.now().toISOString()} · not a green cell · undo: eln release checklist set ${cell.id} --version ${version} --status yellow --reason "the failure is there"`,
    };
  };

  const ends: CellAnswer[] = [];
  const answers = listChecklist(version).items.flatMap((cell): GoneAnswer[] => {
    const test = FAULT_CELL.test(cell.id) && cell.status === 'yellow' ? recordedTest(cell) : null;
    if (!test) return [];
    const origFile = test.split(' > ')[0]!;
    const testTitle = test.slice(origFile.length + 3);
    if (!byFile.has(origFile) && !filesByTitle.has(testTitle)) return [];
    const said = why(cell, test);
    if ('no' in said) return [{ cell: cell.id, closed: false, why: said.no, ...(said.passed ? { passed: said.passed } : {}) }];
    ends.push({ item: cell, evidence: [cell.evidence, said.yes].filter(Boolean).join('\n') });
    return [{ cell: cell.id, closed: true, why: said.yes, ...(said.gone ? { gone: said.gone } : {}) }];
  });
  if (o.dryRun) return answers;
  const refused = writeCellAnswers(version, ends, 'RECOVERY', true, o.hasTime);
  return answers.map(a => refused.has(a.cell) ? { cell: a.cell, closed: false, ...refused.get(a.cell)! } : a);
}
