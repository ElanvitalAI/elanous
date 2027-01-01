import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { opsNumber } from '../../kit/ops-values/reader.js';
import { keptBunShellDir, serverBunPolicy } from '../../kit/server-bun/index.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { acquireLockSync } from '../../storage/file-lock.js';

/** MAIN-TYPES-CHECK: landing no longer waits for types, so somebody has to read the whole main's types afterwards.
 *  One round = the newest main against the last main measured; open errors that no live repair goal holds are grouped into
 *  prioritised bundles with explicit goalIds (`MAIN-TYPES-`), so goals enter the ledger or queue at once without waiting for the sweep.
 *  세 얼굴: 관측 = land-rail/main-types.jsonl (one row a round) · 판단 근거 = main-types.json bundles, touches & errors · 수복과 인계 =
 *  a bundle closes when all its errors are gone; an ended goal's remaining errors re-bundle up to 3 times per file; unmeasured changes nothing. */
export interface MainTypesIo {
  /** The commits after `from` up to `to`, newest first; null = the range cannot be read. */
  lands(from: string, to: string): MainTypesLand[] | null;
  /** Every type error of `head` from a clean copy on a server, without line numbers. Undefined = it did not run. */
  check(head: string): Promise<MainTypesRun | undefined>;
  /** The text of `file` at `head`; undefined = it cannot be read, and then no landing is named for it. */
  source?(head: string, file: string): string | undefined;
  clock(): Date;
}
export interface MainTypesLand { readonly sha: string; readonly pr: number | null; readonly files: readonly string[] }
export interface MainTypesRun { readonly errors: readonly string[]; readonly host?: string; readonly by?: string;
  /** The checker's own exit, and how many files of the repository it read (absent = it printed no list). */ readonly rc?: number; readonly files?: number }
interface Open { readonly id: string; readonly pr: number | null; readonly errors: readonly string[] }
interface Bundle {
  readonly id: string; readonly goalId: string; readonly files: readonly string[];
  readonly errors: readonly string[]; readonly touches?: readonly string[]; readonly exhausted?: boolean;
}
interface Row {
  readonly commit: string; readonly at: string; readonly errors: readonly string[]; readonly open: readonly Open[];
  readonly bundles?: readonly Bundle[]; readonly unbundled?: readonly string[]; readonly fileTries?: Readonly<Record<string, number>>;
}
export const mainTypesPath = (root: string) => join(root, 'land-rail', 'main-types.json');
export const mainTypesLog = (root: string) => join(root, 'land-rail', 'main-types.jsonl');

const QUOTED_TYPE = /'[^']*(?:[{|(]|\.\.\.)[^']*'/gu;

function quoteCompatible(a: string, b: string): boolean {
  if (a === b) return true;
  if (!a.includes('...') && !b.includes('...')) return false;
  const prefix = (s: string) => s.slice(1, s.indexOf('...')).trimEnd();
  const pa = a.includes('...') ? prefix(a) : null, pb = b.includes('...') ? prefix(b) : null;
  const bodyA = a.slice(1, -1), bodyB = b.slice(1, -1);
  if (pa !== null && pb !== null) {
    const min = pa.length <= pb.length ? pa : pb;
    return bodyA.startsWith(min) && bodyB.startsWith(min);
  }
  return pa !== null ? bodyB.startsWith(pa) : bodyA.startsWith(pb!);
}

/** Two diagnostics match when their non-type text is identical and every differing quoted type is compatible via `...` truncation. */
function sameDiagnostic(a: string, b: string): boolean {
  if (a === b) return true;
  const qa = a.match(QUOTED_TYPE) ?? [], qb = b.match(QUOTED_TYPE) ?? [];
  if (qa.length !== qb.length || qa.length === 0) return false;
  if (a.replace(QUOTED_TYPE, "''") !== b.replace(QUOTED_TYPE, "''")) return false;
  return qa.every((q, i) => quoteCompatible(q, qb[i]!));
}
/** The checker the script tries first: its version and the sums of its official files. */
export function mainTypesBun(): string {
  try {
    const policy = serverBunPolicy(), v = policy.check;
    return v ? `BUN_CHECK=${v}; BUN_SUMS='${['linux-x64', 'linux-arm64'].map(p => policy.sums(v, p)).filter(Boolean).join(' ')}'\n` : '';
  } catch { return ''; }
}

const BUNDLE_DONE = 'Main has none of these errors. Repair the cause where it is: no `any`, no `as unknown as`, no `@ts-ignore`, no hidden absence, no weaker product type, no changed compiler setting. Change behaviour only where the error shows a real fault, and name it in the commit body. One pull request.';
const running = new Set<string>(), retryAt = new Map<string, number>();

const fileOf = (e: string) => { const i = e.indexOf(':'); return i > 0 ? e.slice(0, i) : ''; };
const msgOf = (e: string) => { const i = e.indexOf(':'); return i > 0 ? e.slice(i + 1).trim() : e.trim(); };
const isSyntaxError = (e: string) => { const m = /error TS(\d+):/.exec(e); return !!m && Number(m[1]) >= 1000 && Number(m[1]) <= 1999; };
const tierOf = (file: string, errs: readonly string[]): 0 | 1 | 2 | 3 =>
  errs.some(isSyntaxError) ? 0 : (file.startsWith('apps/') || file.startsWith('scripts/release-loop/')) ? 1 : file.startsWith('src/ux-sim/') ? 3 : 2;
/** The files `file` imports by a relative path, in every spelling the repository uses. */
export const importedFiles = (file: string, source: string): string[] => [...source.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/gu)].flatMap(([, spec]) => {
  const at = join(dirname(file), spec!).replace(/\.jsx?$/u, '');
  return /\.tsx?$/u.test(at) ? [at] : [`${at}.ts`, `${at}.tsx`, `${at}/index.ts`];
});
const touchLabel = (l: MainTypesLand) => l.pr ? `#${l.pr} ${l.sha.slice(0, 12)}` : l.sha.slice(0, 12);

/** One round at a time, beside the main check and never in its lock: a type error holds no landing and no install. */
export async function checkMainTypes(root: string, head: string, io: MainTypesIo): Promise<'skipped' | 'unmeasured' | 'same' | 'new-errors'> {
  const started = +io.clock(), last = readJson<Row>(mainTypesPath(root));
  if (running.has(root) || started < (retryAt.get(root) ?? 0) || last?.commit === head) return 'skipped';
  if (last && started - Date.parse(last.at) < opsNumber('main-red.yaml#types_min', root) * 60_000) return 'skipped';
  mkdirSync(join(root, 'land-rail'), { recursive: true });
  let releaseLock: (() => void) | undefined;
  try { releaseLock = acquireLockSync(join(root, 'land-rail', 'main-types.lock'), { maxTries: 1, breakDeadHolder: true }); }
  catch { return 'skipped'; }
  running.add(root);
  try {
    let lands: MainTypesLand[] | null = null, run: MainTypesRun | undefined, why = '';
    try {
      lands = last ? io.lands(last.commit, head) : [];
      if (lands) run = await io.check(head); else why = 'the commits since the last main could not be read';
    } catch (e) { why = (e instanceof Error ? e.message : String(e)).slice(0, 300); }
    const now = io.clock(), at = now.toISOString();
    const say = (row: Record<string, unknown>) => appendFileSync(mainTypesLog(root), JSON.stringify({ at, head, prev: last?.commit ?? null, sec: Math.round((+now - started) / 1000), ...row }) + '\n');
    if (!lands || !run) { retryAt.set(root, +now + 10 * 60_000); say({ verdict: 'unmeasured', ...(why ? { why } : {}) }); return 'unmeasured'; }
    retryAt.delete(root);
    const known = new Set(last?.errors ?? run.errors), errors = new Set(run.errors);
    // Two checkers (and one checker on two days) can print a long type with `...` truncation. Such a line is the known error it replaces, one for one.
    const gone = [...known].filter(e => !errors.has(e));
    const fresh = [...errors].filter(e => { if (known.has(e)) return false; const at = gone.findIndex(g => sameDiagnostic(g, e)); if (at >= 0) gone.splice(at, 1); return at < 0; });
    const active = [...errors];
    // CALLER-BREAK-NAMES-ITS-LANDING: a change of a function breaks a file that calls it, and no landing touched that file, so its goal named
    // nobody (12-23: 13 files, nine causes; each time the cause had changed a file the broken one imports). Only for errors new in this round.
    const callers = new Map<string, string>();
    for (const f of new Set(fresh.map(fileOf))) {
      if (!f || lands.some(l => l.files.includes(f))) continue;
      let text: string | undefined;
      try { text = io.source?.(head, f); } catch { /* unread: the goal still opens, without a name */ }
      const near = new Set(text ? importedFiles(f, text) : []), from = lands.filter(l => l.files.some(x => near.has(x)));
      if (from.length) callers.set(f, `No landing touched ${f}; ${from.length > 1 ? 'one of these may be the cause (not certain), each' : 'this one'} changed a file it imports: ${from.map(touchLabel).join(' ')}`);
    }
    /** What a goal says first: who touched these files, and who changed what an untouched one imports. */
    const evidenceOf = (files: readonly string[], errs: readonly string[]) => {
      const touches = lands!.filter(l => l.files.some(f => files.includes(f))).map(touchLabel);
      return [touches.length ? `Commits: ${touches.join(' ')}` : `Head: ${head.slice(0, 12)}`, ...files.flatMap(f => callers.get(f) ?? []), ...errs].join('\n');
    };
    /** Which of these errors main still has, in the words of this round. */
    const stillOpen = (was: readonly string[]) => [...new Set(was.flatMap(e => errors.has(e) ? [e] : active.filter(cur => sameDiagnostic(e, cur))))];
    const { submitFailure, closeFailure, closeMainTypesFixed, failures, markFailureP0, failureEvidenceMaxChars } = await import('../../kit/failure-inbox/index.js');
    const { ledgerReadState, loadFleetConductorPolicy, readLedger } = await import('../../kit/fleet-conductor/graph-nodes.js');
    const { waitingGoals } = await import('../../kit/fleet-conductor/goal-queue.js');
    const { loadPipelineCheckPolicy } = await import('../../kit/pipeline-check/index.js');

    const cDir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
    const ledgerGoals = ledgerReadState({ dir: cDir }) === 'corrupt' ? {} : readLedger({ dir: cDir }).goals;
    const waiting = waitingGoals(cDir), retryMax = loadFleetConductorPolicy().placement.retryMax;
    const fileTries: Record<string, number> = { ...(last?.fileTries ?? {}) };

    // 1. Reconcile existing bundles from state (plus legacy main-types rows that already have a goalId): close resolved ones, release ended ones (up to 3 tries/file).
    const allMainRows = failures(root).filter(r => r.closed === undefined && r.ref?.startsWith('main-types:'));
    const knownBundleIds = new Set((last?.bundles ?? []).map(b => b.id));
    // Legacy rounds could record the same failure more than once, with different errors.
    // Reconcile the union before deciding whether that failure can be closed or migrated.
    const oldMap = new Map<string, Open>();
    for (const row of last?.open ?? []) {
      const previous = oldMap.get(row.id);
      oldMap.set(row.id, previous ? { ...previous, errors: [...new Set([...previous.errors, ...row.errors])] } : row);
    }
    const migratedBundles: Bundle[] = [];
    for (const r of allMainRows) {
      if (!r.goalId || knownBundleIds.has(r.id)) continue;
      const was = oldMap.get(r.id);
      const rawErrs = was?.errors ?? (r.evidence?.split('\n').filter(l => l.includes(': error TS')) ?? []);
      migratedBundles.push({ id: r.id, goalId: r.goalId, files: [...new Set(rawErrs.map(fileOf).filter(Boolean))], errors: rawErrs });
    }
    const nextBundles: Bundle[] = [], freedErrors: string[] = [], endedToSupersede: { id: string; files: Set<string> }[] = [];
    for (const b of [...(last?.bundles ?? []), ...migratedBundles]) {
      const remaining = stillOpen(b.errors);
      if (!remaining.length) {
        try { await closeMainTypesFixed(b.id, `main types have none of these errors at ${head}`, root, +now); } catch { /* retry next round */ }
        continue;
      }
      if (b.exhausted) { nextBundles.push({ ...b, errors: remaining }); continue; }
      const g = ledgerGoals[b.goalId];
      const ended = !waiting.has(b.goalId) && (!g || ['done', 'failed', 'card'].includes(g.status) || (g.status === 'carded' && !g.pr && (g.attempts ?? 0) >= retryMax));
      const endedAt = g?.at ? Date.parse(g.at) : 0;
      if (ended && lands.length > 0 && (!Number.isFinite(endedAt) || endedAt <= started)) {
        const remFiles = [...new Set(remaining.map(fileOf))];
        const retryFiles = remFiles.filter(f => (fileTries[f] ?? 0) < 3);
        const capFiles = remFiles.filter(f => (fileTries[f] ?? 0) >= 3);
        if (capFiles.length) {
          markFailureP0(b.id, 'Max 3 repair bundles spent; no further goal will be opened.', root, +now);
          nextBundles.push({ ...b, files: capFiles, errors: remaining.filter(e => capFiles.includes(fileOf(e))), exhausted: true });
        } else {
          endedToSupersede.push({ id: b.id, files: new Set(retryFiles) });
        }
        freedErrors.push(...remaining.filter(e => retryFiles.includes(fileOf(e))));
      } else {
        nextBundles.push({ ...b, errors: remaining });
      }
    }

    // 2. Collect legacy no-goal main-types rows and close resolved ones.
    const oldOpenRows = allMainRows.filter(r => !r.goalId);
    const oldErrors: { rowId: string; files: Set<string>; errors: string[] }[] = [];
    let keptOpen: Open[] = [];
    for (const r of oldOpenRows) {
      const was = oldMap.get(r.id);
      const rawErrs = was?.errors ?? (r.evidence?.split('\n').filter(l => l.includes(': error TS')) ?? []);
      const rem = stillOpen(rawErrs);
      if (!rem.length) {
        try { await closeMainTypesFixed(r.id, `main types have none of these errors at ${head}`, root, +now); } catch { /* retry next round */ }
      } else {
        oldErrors.push({ rowId: r.id, files: new Set(rem.map(fileOf)), errors: rem });
        if (was) keptOpen.push({ ...was, errors: rem });
      }
    }

    // 3. Gather all open errors not held by a live or exhausted bundle (errors in held files stay in candidateSet -> unbundled).
    const heldFiles = new Set(nextBundles.flatMap(b => b.files));
    const heldErrors = new Set(nextBundles.flatMap(b => b.errors));
    const candidateSet = new Set<string>();
    for (const e of [...fresh, ...stillOpen(last?.unbundled ?? []), ...freedErrors, ...oldErrors.flatMap(o => o.errors)]) {
      if (errors.has(e) && !heldErrors.has(e)) candidateSet.add(e);
    }

    // 4. Group packable files (not held by an existing bundle), sort by tier -> shared error text -> dir -> file, and pack into bundles.
    const byFile = new Map<string, string[]>();
    for (const e of candidateSet) { const f = fileOf(e); if (f && !heldFiles.has(f)) byFile.set(f, [...(byFile.get(f) ?? []), e]); }
    const msgCounts = new Map<string, number>();
    for (const errs of byFile.values()) for (const m of new Set(errs.map(msgOf))) msgCounts.set(m, (msgCounts.get(m) ?? 0) + 1);

    const fileEntries = [...byFile.entries()].map(([file, errs]) => {
      const shared = [...new Set(errs.map(msgOf))].filter(m => (msgCounts.get(m) ?? 0) > 1).sort()[0] ?? '';
      return { file, errs: errs.sort(), tier: tierOf(file, errs), shared, dir: dirname(file) };
    }).sort((a, b) => a.tier - b.tier || (a.shared ? 0 : 1) - (b.shared ? 0 : 1) || a.shared.localeCompare(b.shared) || a.dir.localeCompare(b.dir) || a.file.localeCompare(b.file));

    const maxFiles = Math.max(1, opsNumber('main-red.yaml#types_bundle_files', root));
    const maxBundles = Math.max(1, opsNumber('main-red.yaml#types_bundles_max', root));
    const liveCount = () => nextBundles.filter(b => !b.exhausted).length;
    const bundledFiles = new Set<string>();

    const packs: { files: string[]; errs: string[]; tier: 0 | 1 | 2 | 3 }[] = [];
    for (const tier of [0, 1, 2, 3] as const) {
      const items = fileEntries.filter(x => x.tier === tier);
      let curFiles: string[] = [], curErrs: string[] = [];
      const flush = () => {
        if (!curFiles.length) return;
        packs.push({ files: curFiles, errs: curErrs, tier });
        curFiles = []; curErrs = [];
      };
      for (const item of items) {
        if (packs.length + liveCount() >= maxBundles) break;
        const nextFiles = [...curFiles, item.file], nextErrs = [...curErrs, ...item.errs];
        const ev = evidenceOf(nextFiles, nextErrs);
        if (curFiles.length > 0 && (nextFiles.length > maxFiles || ev.length > failureEvidenceMaxChars)) {
          flush();
          if (packs.length + liveCount() >= maxBundles) break;
        }
        curFiles.push(item.file); curErrs.push(...item.errs);
      }
      flush();
    }

    // 5. Submit each new bundle with an explicit goalId and merge/supersede prior rows.
    for (const pack of packs) {
      if (liveCount() >= maxBundles) break;
      const hash = createHash('sha256').update(JSON.stringify({ files: pack.files, head })).digest('hex').slice(0, 12).toUpperCase();
      const goalId = `MAIN-TYPES-${hash}`;
      const touches = lands.filter(l => l.files.some(f => pack.files.includes(f))).map(touchLabel);
      const evidence = evidenceOf(pack.files, pack.errs);
      const headFiles = pack.files.slice(0, 3).join(', ') + (pack.files.length > 3 ? ` (+${pack.files.length - 3} more)` : '');
      const line = `Main has type errors in ${headFiles}`;
      const priority = pack.tier <= 1 ? 'P0' : 'P1';
      try {
        const row = await submitFailure(line, {
          kind: 'loop', ref: `main-types:${hash}`, by: 'TRAIN-MANAGER', head, goalId, priority, done: BUNDLE_DONE, evidence,
        }, root, +now);
        for (const f of pack.files) { fileTries[f] = (fileTries[f] ?? 0) + 1; bundledFiles.add(f); }
        nextBundles.push({ id: row.id, goalId, files: pack.files, errors: pack.errs, touches });
        for (const old of oldErrors) {
          if (pack.files.some(f => old.files.has(f))) {
            try { await closeFailure(old.rowId, `merged-into ${row.id}`, root, +now); keptOpen = keptOpen.filter(o => o.id !== old.rowId); } catch { /* inbox refused; keep open */ }
          }
        }
        for (const ended of endedToSupersede) {
          if (pack.files.some(f => ended.files.has(f))) {
            try { await closeFailure(ended.id, `superseded-by ${row.id}`, root, +now); } catch { /* keep if refused */ }
          }
        }
      } catch { /* inbox/ledger unavailable; retry next round */ }
    }

    const unbundled = [...candidateSet].filter(e => !bundledFiles.has(fileOf(e)));
    const freshPrs = [...new Set(fresh.flatMap(e => {
      const f = fileOf(e), hit = lands!.find(l => l.files.includes(f));
      return hit ? [hit.pr] : [];
    }))];
    writeJsonAtomic(mainTypesPath(root), { commit: head, at, errors: [...errors].sort(), open: keptOpen, bundles: nextBundles, unbundled, fileTries } satisfies Row);
    say({ verdict: fresh.length ? 'new-errors' : 'same', errors: errors.size, fresh: fresh.length, prs: freshPrs, callers: [...callers.keys()], bundles: nextBundles.length, open: keptOpen.length + nextBundles.length, ...(run.host ? { host: run.host } : {}), ...(run.by ? { by: run.by } : {}), ...(run.rc !== undefined ? { rc: run.rc } : {}), ...(run.files ? { files: run.files } : {}) });
    return fresh.length ? 'new-errors' : 'same';
  } finally { running.delete(root); releaseLock(); }
}

/** The clean copy, like the web build's. NEED = the memory in GB the server must have free; a server without it says so at once.
 *  The last line repeats the count, so a cut connection is never read as fewer errors. */
export const MAIN_TYPES_SCRIPT = [
  'export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"; no() { echo "MAIN_TYPES unmeasured $*"; exit 0; }; [ -r /proc/meminfo ] || no no-meminfo',
  `free=$(awk '/MemAvailable/{print int($2/1048576)}' /proc/meminfo); [ "$free" -ge "$NEED" ] || no "memory $free GB"`,
  'd=$(mktemp -d /tmp/main-types.XXXXXX) || no no-folder; trap \'rm -rf "$d"\' EXIT; cd "$d" || no no-folder',
  'tar xf - && git init -q . && bun install --frozen-lockfile >i.log 2>&1 && bun install --frozen-lockfile --cwd apps/pwa >>i.log 2>&1 || no install',
  // BUN_CHECK: `bun check` of the pinned Bun answers in 10 s and 3 GB. No file, another file or no verdict = the earlier checker.
  `rc=70 by=tsgo; b=${keptBunShellDir('$BUN_CHECK')}/bun; [`
    + ' -n "$BUN_CHECK" ] && [ -x "$b" ] && case " $BUN_SUMS " in *" $(sha256sum "$b" | cut -c1-64) "*) nice -n 19 timeout 300 "$b" check --all --noEmit --pretty false -p tsconfig.json >t.log 2>&1; rc=$?;; esac',
  'if [ "$rc" = 0 ] || { [ "$rc" -le 2 ] && grep -q "error TS" t.log; }; then by=bun-$BUN_CHECK; else nice -n 19 timeout 900 ./node_modules/.bin/tsgo --noEmit --listFiles -p tsconfig.json >t.log 2>&1; rc=$?; fi; echo "MAIN_TYPES_BY $by"',
  // GONE-TYPE-ERRORS-ARE-READ-FROM-THE-MAIN-CHECK: «no error» of a checker that read nothing looks the same as a clean main, so the list is counted.
  'echo "MAIN_TYPES_FILES $(grep -v "error TS" t.log | grep -v /node_modules/ | grep -cE "^/.*\\.tsx?$")"',
  `sed -nE '/error TS/s/\\([0-9]+,[0-9]+\\)//p' t.log | LC_ALL=C sort -u >e.log; sed 's/^/MAIN_TYPES_ERROR /' e.log; echo "MAIN_TYPES rc=$rc errors=$(wc -l <e.log | tr -d ' ')"`,
].join('\n');

/** `next` = this server refused before it started, so another may be asked. */
export function mainTypesVerdict(out: string): MainTypesRun | 'next' | undefined {
  if (/^MAIN_TYPES unmeasured /mu.test(out)) return 'next';
  const end = /^MAIN_TYPES rc=(\d+) errors=(\d+)$/mu.exec(out);
  const errors = [...out.matchAll(/^MAIN_TYPES_ERROR (.+)$/gmu)].map(m => m[1]!);
  // 0 = clean · 1 and 2 = the checker found errors. Any other exit is the checker's own end (killed, out of memory).
  if (!end || Number(end[2]) !== errors.length || Number(end[1]) > 2 || (end[1] !== '0') !== errors.length > 0) return undefined;
  const by = /^MAIN_TYPES_BY (\S+)$/mu.exec(out)?.[1];
  const files = Number(/^MAIN_TYPES_FILES (\d+)$/mu.exec(out)?.[1] ?? 0);
  return { errors, ...(by ? { by } : {}), rc: Number(end[1]), ...(files ? { files } : {}) };
}
