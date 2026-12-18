/**
 * STALE-BASE-REVERT guard (P0 11-25 23:0x · #40164 silently reverted #40158/#40159/#40160, #40150 reverted #40133).
 *
 * Signature of a stale-base revert: the landing result wipes out EVERY line another recent commit (≤ windowHours, not on
 * this branch) still owns in a file — the branch carried a stale copy of that file (#40164 merged main, then committed
 * pre-#40158 copies). A real refactor edits around others' recent lines; a stale copy erases them all. We compute the
 * squash result with `git merge-tree --write-tree main head`, blame each changed file on main, and flag (file, commit)
 * pairs whose surviving lines are all deleted (≥ minLines). Any hit = refusal card «rebase/merge main first».
 *
 * REVERT-GUARD-DECLARED-SUPERSEDE (11-27 · #40471 deletes route-policy.default.json that #40401 added, on purpose): a PR
 * body line `의도된 삭제: <path|#PR> (<reason>)` (also `Intended removal:`) excludes that path / that PR's commits from the
 * wipe check; anything undeclared still refuses. The card suggests the line. A file deleted by the PR's own commit needs
 * no line (an explicit deletion is intent; a stale copy is lines silently missing).
 *
 * For a split, compare each deleted main value or text line against the new files before applying the ordinary
 * deletion exemption or move ratio. A single missing key is reportable with the commit that owned it.
 *
 * CLI: bun src/land-guard/stale-base-revert.ts <mainRef> <headRef> [--repo <dir>] [--window-hours 48] [--min-lines 3] [--pr-body-file <f>] [--json]
 * exit 0 = clean · 1 = refused (card on stdout) · 2 = usage / git error (fail closed: callers treat ≠0 as STOP).
 */
import { spawnSync } from 'node:child_process';
import { extname, join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readRemoteUrl } from '../git-fs/origin-url.js';
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import { mergeTree } from '../kit/smart-merge/merge-tree.js';

export interface RevertHit { file: string; commit: string; subject: string; lines: number; missing?: string[] }
export interface DeclaredRemovals { paths: string[]; prs: number[] }

/** `의도된 삭제: <path|#PR>[, <path|#PR>…] (<reason>)` lines of a PR body (reason required — an undeclared «why» is no declaration). */
export function parseDeclaredRemovals(body: string | undefined | null): DeclaredRemovals {
  const out: DeclaredRemovals = { paths: [], prs: [] };
  for (const line of (body ?? '').split('\n')) {
    const m = /^\s*(?:[-*]\s*)?(?:의도된 삭제|Intended removal)\s*[:：]\s*(.+?)\s*\(([^)]+)\)\s*$/i.exec(line);
    if (!m || !m[2]!.trim()) continue;
    // Markdown decoration belongs to the token, not the declared path. Only strip
    // balanced bold markers, so malformed tokens cannot widen the exemption.
    const tokens = m[1]!.replace(/^[-*+]\s+/, '').split(/[,\s]+/);
    for (const token of tokens) {
      const unbold = /^\*\*(.+)\*\*$/.exec(token)?.[1] ?? token;
      const raw = unbold.replace(/^`|`$/g, '');
      const pr = /^#(\d+)$/.exec(raw);
      if (pr) out.prs.push(Number(pr[1]));
      else if (/^[\w./@+-]+$/.test(raw)) out.paths.push(raw.replace(/^\.\//, ''));
    }
  }
  return out;
}
/** A commit subject carries its PR number as «(#N)» (squash merge). */
const subjectPr = (subject: string): number | null => { const m = /\(#(\d+)\)\s*$/.exec(subject); return m ? Number(m[1]) : null; };
export interface StaleRevertResult { ok: boolean; mergeBase: string; hits: RevertHit[]; card?: string; /** hits dropped because the PR's own change re-adds those lines elsewhere (a move) */ moved?: RevertHit[] }

function git(repo: string, args: string[]): string {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) {
    // --write-tree uses status 1 for conflicts; stderr alone cannot distinguish a
    // conflict from a process failure. Preserve status, refs, conflict paths and bounded output.
    if (args[0] === 'merge-tree' && args[1] === '--write-tree') {
      const conflictPaths = [...new Set(
        (r.stdout || '').split('\n')
          .map((line) => /^CONFLICT \([^)]+\): .* in (.+)$/.exec(line)?.[1]?.trim())
          .filter((p): p is string => !!p),
      )];
      const conflictsTag = conflictPaths.length ? ` conflicts=${conflictPaths.slice(0, 5).join(',')}` : '';
      // Keep the diagnostic even when Git emits a long transport error before it.
      if (/promisor remote|lazy[- ]fetch/i.test(r.stderr || '')) {
        throw new Error(`git ${args.join(' ')} failed: promisor fetch failed`);
      }
      throw new Error(`git ${args.join(' ')} failed: exit=${r.status ?? 'null'} signal=${r.signal ?? 'none'}${conflictsTag} stdout=${JSON.stringify((r.stdout || '').slice(0, 512))} stderr=${JSON.stringify((r.stderr || '').slice(0, 512))}`);
    }
    throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  }
  return r.stdout;
}

export function deletedRanges(unifiedZero: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const m of unifiedZero.matchAll(/^@@ -(\d+)(?:,(\d+))? \+/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count > 0) out.push([start, count]);
  }
  return out;
}

interface Entry { line: number; key: string; value: unknown; label: string }

/** Keep path segments distinct (a literal dotted key is common in locale tables).
 *  STALE-BASE-REVERT-SPLIT-FAILOPEN-FU: null = the keys cannot be told apart (YAML parse error · alias `*x` · anchor `&x` ·
 *  merge key · a non-scalar key) — the split exemption never rests on a guess. Text lines compare as written (indentation
 *  kept · no trim): a line re-indented in a shard is not the main line. */
function entries(body: string, yaml: boolean): Entry[] | null {
  if (yaml) {
    const counter = new LineCounter();
    const doc = parseDocument(body, { lineCounter: counter });
    const out: Entry[] = [];
    function visit(node: unknown, path: string[]): boolean {
      if ((node as { anchor?: string } | null)?.anchor) return false;
      if (isSeq(node)) return node.items.every((item, index) => visit(item, [...path, String(index)]));
      if (isScalar(node) && node.range) {
        out.push({ line: counter.linePos(node.range[0]).line, key: JSON.stringify(path),
          value: node.value, label: path.join('.') });
        return true;
      }
      if (!isMap(node)) return false;
      for (const { key, value } of node.items) {
        if (!isScalar(key) || !key.range || key.anchor || key.value === '<<') return false;
        const parts = [...path, String(key.value)];
        if (!visit(value, parts)) return false;
      }
      return true;
    }
    if (doc.errors.length) return null;
    if (doc.contents === null) return [];
    return visit(doc.contents, []) ? out : null;
  }
  return body.split('\n').flatMap((text, i) => text.trim()
    ? [{ line: i + 1, key: text, value: text, label: text.trim() }] : []);
}

/** `carried` = the ONE result-wide view every split verdict reads (lost · rollback · dropped): key → values held by the new
 *  destinations ⊕ the source file itself when the PR keeps it (#47534 r1d/r1e/r1f — two views let a check miss the kept file). */
type SplitLookup = { source: Entry[]; yaml: boolean; multi: boolean; carried: Map<string, Set<unknown>> } | { undeterminable: string };

/** Git may label the largest shard a rename. Leave ordinary renames out of the legacy wipe check. */
function splitLookup(repo: string, main: string, tree: string) {
  const changes = git(repo, ['diff', '--name-status', '-z', '--diff-filter=AMDR', main, tree]).split('\0');
  const added: string[] = [];
  const sources = new Map<string, string>();
  /** git's own rename pairs: a renamed file is compared 1:1 with its target, never read as a split (#47534 r1bf). */
  const renamedTo = new Map<string, string>();
  for (let i = 0; i < changes.length && changes[i];) {
    const kind = changes[i++]![0]!;
    const path = changes[i++]!;
    if (kind === 'A') added.push(path);
    else sources.set(path, kind);
    if (kind === 'R') { const to = changes[i++]!; added.push(to); renamedTo.set(path, to); }
  }
  const cache = new Map<string, Entry[] | null>();
  const isYaml = (f: string) => /\.ya?ml$/i.test(f);
  /** `exempting` = the file would otherwise be skipped (the PR deleted or renamed it): then a split must prove itself —
   *  one carrying destination is enough to be a split, every deleted key must be carried, and keys that cannot be read refuse. */
  function lookup(file: string, deleted: Set<number>, exempting: boolean): SplitLookup | undefined {
    const yaml = isYaml(file);
    const target = renamedTo.get(file);
    const files = added.filter(f => yaml ? isYaml(f) : extname(f) === extname(file));
    // An exempting file redistributed into even ONE new file (a partial split · a rename that lost keys) must prove coverage.
    if (files.length < (exempting ? 1 : 2)) return;
    const parsed = entries(git(repo, ['show', main + ':' + file]), yaml);
    if (parsed === null) return exempting ? { undeterminable: `${file} on main: keys cannot be read (YAML alias/anchor or parse error)` } : undefined;
    const source = parsed.filter(e => deleted.has(e.line));
    if (!source.length) return;
    const keys = new Set(source.map(e => e.key));
    const tails = new Set(source.map(e => e.label.split('.').at(-1)!).filter(t => /\w/.test(t)));
    const union = new Map<string, Set<unknown>>();
    let destinations = 0;
    /** keys carried by each destination — a rename is a real split only when OTHER files carry keys its target lacks */
    const carried = new Map<string, Set<string>>();
    const folder = file.slice(0, file.length - extname(file).length) + '/';
    // Prefer an explicit shard directory so an unrelated new file cannot mask a missing key.
    const siblings = files.filter(f => f.startsWith(folder));
    for (const f of siblings.length >= 2 ? siblings : files) {
      const text = git(repo, ['show', tree + ':' + f]);
      const rows = cache.has(f) ? cache.get(f)! : entries(text, yaml);
      cache.set(f, rows);
      if (rows === null) {
        // An unreadable shard of this split (its directory, or naming a deleted key) leaves the coverage unknown.
        if (exempting && (f.startsWith(folder) || [...tails].some(t => text.includes(t)))) return { undeterminable: `${f}: keys cannot be read (YAML alias/anchor or parse error)` };
        continue;
      }
      if (!f.startsWith(folder) && !rows.some(e => keys.has(e.key) && (yaml || /\w/.test(e.key)))) continue;
      destinations++;
      carried.set(f, new Set(rows.map(e => e.key).filter(k => keys.has(k))));
      for (const e of rows) {
        const values = union.get(e.key) ?? new Set();
        values.add(e.value);
        union.set(e.key, values);
      }
    }
    if (destinations < (exempting ? 1 : 2)) return;
    // Repeated boilerplate in unrelated files is not a split — except for an exempting file: one carried key already makes it one.
    if (!exempting && siblings.length < 2 && source.filter(e => union.has(e.key)).length < 2) return;
    // #47534 r1bf: git labels a rename (and, in a split, its largest shard). A rename is a multi-destination split only when
    // another new file carries a deleted key its target does not — an unrelated test that repeats a line is no shard.
    const targetKeys = target !== undefined ? carried.get(target) ?? new Set<string>() : null;
    const multi = targetKeys === null
      ? destinations >= 2
      : [...carried].some(([f, ks]) => f !== target && [...ks].some(k => !targetKeys.has(k)));
    // #47534 r1d: the source file the PR keeps (same path still in the result) carries its own keys — a key still there with a
    // new value is an edit, never a drop. Unreadable / absent = no kept keys (fail closed: the drop check stays).
    const keptText = spawnSync('git', ['-C', repo, 'show', `${tree}:${file}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    // `carried` = the new destinations ⊕ the kept source — what the result holds; the drop AND the rollback checks read it (r1e).
    const carriedAll = new Map([...union].map(([k, v]) => [k, new Set(v)] as const));
    for (const e of keptText.status === 0 ? entries(keptText.stdout, yaml) ?? [] : []) {
      const values = carriedAll.get(e.key) ?? new Set();
      values.add(e.value);
      carriedAll.set(e.key, values);
    }
    return { source, yaml, multi, carried: carriedAll };
  }
  return { sources, lookup };
}

/** Is `commit` already in `base` (the branch saw it)? Unknown (git failure) = false — the refusal path stays (fail closed). */
function isAncestor(repo: string, commit: string, base: string): boolean {
  return spawnSync('git', ['-C', repo, 'merge-base', '--is-ancestor', commit, base], { encoding: 'utf8' }).status === 0;
}

/** The entries `commit` replaced in `file` (first-parent preimage minus its own version) that the split's union carries again —
 *  their labels, or null when either version cannot be read (the caller keeps every missing line · fail closed). */
function rolledBack(repo: string, commit: string, file: string, union: Map<string, Set<unknown>>): string[] | null {
  const yaml = /\.ya?ml$/i.test(file);
  const read = (rev: string): string | null => {
    const r = spawnSync('git', ['-C', repo, 'show', `${rev}:${file}`], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : '';
  };
  const before = entries(read(`${commit}^1`) ?? '', yaml);
  const after = entries(read(commit) ?? '', yaml);
  if (before === null || after === null) return null;
  const kept = new Set(after.map(e => `${e.key}\0${String(e.value)}`));
  return before.filter(e => !kept.has(`${e.key}\0${String(e.value)}`) && union.get(e.key)?.has(e.value)).map(e => e.label);
}

/** Borrow existing objects read-only, but fetch missing blobs into a private repository
 * from the configured upstream, bypassing the checkout's local mirror rewrites. */
export function retryStaleBaseRevert(repo: string, head: string, declared: DeclaredRemovals): StaleRevertResult {
  const objects = git(repo, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']).trim();
  const origin = readRemoteUrl(repo);
  if (!origin) throw new Error('git merge-tree --write-tree retry: promisor remote unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'land-guard-'));
  try {
    git(dir, ['init', '--bare', '-q']);
    writeFileSync(join(dir, 'objects/info/alternates'), objects + '\n');
    // Keep the remote URL out of error messages.
    if (spawnSync('git', ['-C', dir, 'config', 'remote.origin.url', origin]).status !== 0) {
      throw new Error('git merge-tree --write-tree retry: promisor remote setup failed');
    }
    git(dir, ['config', 'remote.origin.promisor', 'true']);
    git(dir, ['config', 'remote.origin.partialclonefilter', 'blob:none']);
    // Refresh main from the raw upstream. The consumer's tracking ref may be stale.
    if (spawnSync('git', ['-C', dir, 'fetch', '-q', '--no-tags', '--filter=blob:none', 'origin', 'refs/heads/main:refs/remotes/origin/main'],
      { timeout: 120_000 }).status !== 0) {
      throw new Error('git fetch origin main failed: promisor remote unavailable');
    }
    return detectStaleBaseRevert(dir, 'origin/main', head, { declared });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function detectStaleBaseRevert(repo: string, mainRef: string, headRef: string, opts: { windowHours?: number; minLines?: number; minCommitLines?: number; nowSec?: number; declared?: DeclaredRemovals; movedRatio?: number } = {}): StaleRevertResult {
  const windowSec = (opts.windowHours ?? 48) * 3600;
  const minLines = opts.minLines ?? 3;
  const minCommitLines = opts.minCommitLines ?? 10;
  const now = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const main = git(repo, ['rev-parse', mainRef]).trim();
  const head = git(repo, ['rev-parse', headRef]).trim();
  const mergeBase = git(repo, ['merge-base', main, head]).trim();
  const tree = mergeTree((args) => git(repo, args), main, head, [], []).split('\n')[0]!.trim();
  const ownCommits = new Set(git(repo, ['log', '--format=%H', `${main}..${head}`]).split('\n').filter(Boolean));
  // Explicit deletion retains its exemption unless the PR redistributed the file.
  const ownDeleted = new Set(git(repo, ['log', '--no-merges', '--diff-filter=D', '--name-only', '--format=', `${main}..${head}`]).split('\n').map((x) => x.trim()).filter(Boolean));
  const { sources, lookup } = splitLookup(repo, main, tree);
  const splitHits: RevertHit[] = [];
  const moved: RevertHit[] = [];
  const counts = new Map<string, RevertHit>();
  /** (file\0commit) → the deleted line texts (main's copy) — the move check reads them. */
  const goneText = new Map<string, string[]>();
  for (const [file, kind] of sources) {
    const ranges = deletedRanges(git(repo, ['diff', '-U0', main, tree, '--', file]));
    if (ranges.length === 0) continue;
    const deleted = new Set<number>();
    for (const [s0, n] of ranges) for (let i = 0; i < n; i += 1) deleted.add(s0 + i);
    const exempting = kind === 'R' || ownDeleted.has(file);
    const found = lookup(file, deleted, exempting);
    if (found && 'undeterminable' in found) {
      splitHits.push({ file, commit: '', subject: `split not judged — ${found.undeterminable}`, lines: deleted.size, missing: [found.undeterminable] });
      continue;
    }
    const split = found;
    if (!split && exempting) continue;
    // Blame the whole file on main: a commit is «wiped» when every line it still owns in main is gone from the result.
    const porcelain = git(repo, ['blame', '--line-porcelain', main, '--', file]);
    const owned = new Map<string, { total: number; gone: number; time?: number; subject?: string; text: string[] }>();
    const owners = new Map<number, string>();
    let cur = '';
    let curGone = false;
    for (const line of porcelain.split('\n')) {
      const h = /^([0-9a-f]{40}) \d+ (\d+)/.exec(line);
      if (h) {
        cur = h[1]!;
        const row = owned.get(cur) ?? { total: 0, gone: 0, text: [] };
        row.total += 1;
        curGone = deleted.has(Number(h[2]));
        if (curGone) {
          row.gone += 1;
          if (split) owners.set(Number(h[2]), cur);
        }
        owned.set(cur, row);
        continue;
      }
      // line-porcelain: the content line starts with a TAB, after the commit's header lines
      if (line.startsWith('\t')) { if (curGone) owned.get(cur)?.text.push(line.slice(1)); curGone = false; continue; }
      const row = owned.get(cur);
      if (!row) continue;
      if (line.startsWith('committer-time ')) row.time = Number(line.slice(15));
      else if (line.startsWith('summary ')) row.subject = line.slice(8);
    }
    for (const [commit, row] of owned) {
      if (ownCommits.has(commit)) continue;
      // An exempting split must carry EVERY deleted key, however old its owner — the window only bounds the stale-copy check.
      // Only a real multi-destination split of a deleted file proves coverage beyond the window (#47534 r1bf: a rename · one target).
      const strict = !!split && exempting && split.multi;
      if (!strict && (row.time === undefined || now - row.time > windowSec)) continue;
      if (split) {
        const removed = split.source.filter(e => owners.get(e.line) === commit);
        if (!removed.length) continue;
        const lost = removed.filter(e => !split.carried.get(e.key)?.has(e.value));
        let missing = lost.map(e => e.label);
        // STALE-BASE-REVERT-SPLIT-FALSE-POSITIVE (OP 12-17 · #47518 · #47428): a file the PR keeps, renames, or moves to ONE target (no multi-destination split) whose owner the
        // branch already saw (owner ⊂ merge-base · main never changed those lines after the branch point) — a line the result
        // lacks is the PR's own edit, not a stale copy. Only a value put BACK to what this commit replaced is a revert there.
        if (!strict && missing.length && isAncestor(repo, commit, mergeBase)) {
          const back = rolledBack(repo, commit, file, split.carried);
          // OP 12-18 (#47534 r1cf · one rule): a YAML key PATH that was in the merge-base (owner ⊂ merge-base) and that no
          // destination carries at all is DROPPED — refused whatever share of the file it is, rename or not (git mv dropping
          // 3/15 keys). Only an EDIT (the key still carried — by a destination or by the kept source file itself — its value
          // changed by the PR) is the PR's own work. Text lines
          // carry no key, so there an edited line and a dropped one look alike: only a line put back (rollback) refuses.
          const dropped = split.yaml ? lost.filter(e => !split.carried.has(e.key)).map(e => e.label) : [];
          missing = back === null ? missing : [...new Set([...back, ...dropped])];
        }
        const hit = { file, commit, subject: row.subject ?? '', lines: removed.length };
        if (missing.length) splitHits.push({ ...hit, lines: missing.length, missing });
        else moved.push(hit);
        continue;
      }
      if (row.gone < minLines || row.gone < row.total) continue;
      counts.set(`${file}\0${commit}`, { file, commit, subject: row.subject ?? '', lines: row.gone });
      goneText.set(`${file}\0${commit}`, row.text);
    }
  }
  // A small edit of one recent line pair is a refactor; a stale copy wipes a whole PR. Require ≥ minCommitLines per commit.
  const perCommit = new Map<string, number>();
  for (const h of counts.values()) perCommit.set(h.commit, (perCommit.get(h.commit) ?? 0) + h.lines);
  const declared = opts.declared ?? { paths: [], prs: [] };
  const isDeclared = (h: RevertHit) => declared.paths.includes(h.file) || declared.prs.includes(subjectPr(h.subject) ?? -1);
  const candidates = [...counts.values()].filter((h) => (perCommit.get(h.commit) ?? 0) >= minCommitLines && !isDeclared(h)).sort((a, b) => b.lines - a.lines);
  // SMART-MERGE-GRAPH (12-04 · #42412 refused for 12 lines it MOVED to another file): a deletion the PR's own change re-adds
  // (in any file) is a move, not a revert. «Own change» = merge-base..head — a stale copy does not ADD the lines back, it only
  // keeps the old ones, so a stale restore of a moved block never reads as a move.
  let hits = candidates;
  if (candidates.length) {
    const ratio = opts.movedRatio ?? movedRatioFromPolicy();
    // MOVE-FOLD-OTHER-FILE (대표 OP 12-17 · #47461 FU): a line matched only after folding this['x'] → this.x counts as moved
    // only when the PR added it to ANOTHER file than the hit's — a split carries the body into a new module, while a stale
    // revert puts the old spelling back in the same file (in a string, template, regex or comment as much as in code).
    // In the hit's own file only an exact (trimmed) match counts. No tokenizer: same-file folding gets no credit at all.
    type Added = { file: string; used: boolean };
    const exact = new Map<string, Added[]>();
    const folded = new Map<string, Added[]>();
    let file = '';
    // core.quotepath=off: paths come back as written (non-ASCII too); only control characters, quotes and backslashes are
    // C-quoted, and diffTargetPath undoes that. A path it cannot read is '' — and '' never earns folding credit.
    for (const line of git(repo, ['-c', 'core.quotepath=off', 'diff', '-U0', '--no-color', '--no-renames', mergeBase, head]).split('\n')) {
      if (line.startsWith('+++ ')) { file = diffTargetPath(line.slice(4)); continue; }
      if (!line.startsWith('+')) continue;
      const raw = line.slice(1).trim();
      if (!raw) continue;
      const row: Added = { file, used: false };
      for (const [index, key] of [[exact, raw], [folded, moveKey(raw)]] as const) {
        const list = index.get(key);
        if (list) list.push(row); else index.set(key, [row]);
      }
    }
    const take = (list: Added[] | undefined, allowed: (row: Added) => boolean): boolean => {
      const row = list?.find((r) => !r.used && allowed(r));
      if (row) row.used = true;
      return row !== undefined;
    };
    hits = candidates.filter((h) => {
      const text = (goneText.get(`${h.file}\0${h.commit}`) ?? []).map((line) => line.trim()).filter(Boolean);
      if (!text.length) return true;
      let found = 0;
      for (const t of text) {
        if (take(exact.get(t), () => true) || take(folded.get(moveKey(t)), (row) => foldTargetOk(row.file, h.file))) found += 1;
      }
      if (found / text.length >= ratio) { moved.push(h); return false; }
      return true;
    });
  }
  hits = hits.concat(splitHits.filter(h => !isDeclared(h)));
  if (hits.length === 0) return { ok: true, mergeBase, hits, ...(moved.length ? { moved } : {}) };
  const rows = hits.map((h) => `  - ${h.file}: ${h.lines} lines from ${h.commit.slice(0, 9)} ${h.subject}${h.missing ? ` · missing: ${h.missing.join(', ')}` : ''}`);
  const ownModified = new Set(git(repo, ['log', '--no-merges', '--diff-filter=M', '--name-only', '--format=', `${main}..${head}`]).split('\n').map((x) => x.trim()).filter(Boolean));
  const suggestions = [...new Set(hits.map((h) => h.file))].filter((file) => ownModified.has(file))
    .map((file) => `의도된 삭제: ${file} (PR 수정으로 기존 줄 대체; 의도 확인 후 사용)`);
  const card = [
    `REFUSE stale-base-revert: landing ${head.slice(0, 12)} would remove recent main content in these files — a stale copy in the branch (merge-base ${mergeBase.slice(0, 12)}).`,
    ...rows,
    ...(suggestions.length ? [`PR 수정 파일의 선언 후보 · HEAD ${head} (승인 아님; 사용자 확인 필요; HEAD 변경 시 후보 무효):`, ...suggestions] : []),
    'Fix: rebase/merge main first (git fetch origin main && git merge origin/main), keep their lines, push, then land again.',
    `Meant to remove it on purpose (a supersede / revert)? Add to the PR body: 의도된 삭제: ${hits[0]!.file} (<reason>)${subjectPr(hits[0]!.subject) ? `  — or the whole PR: 의도된 삭제: #${subjectPr(hits[0]!.subject)} (<reason>)` : ''}`,
  ].join('\n');
  return { ok: false, mergeBase, hits, card, ...(moved.length ? { moved } : {}) };
}

/**
 * STALE-BASE-REVERT-MOVE-FALSE-POSITIVE (12-17 #47428 refused for a pure move): a method body moved out of a class into
 * `function f(this: C, …)` must read private members as `this['x']` and loses one indent level. The move check compares
 * trimmed text with that one spelling folded (`this['x']` / `this["x"]` → `this.x`). A folded match only counts for lines the PR
 * added to another file than the hit's (see MOVE-FOLD-OTHER-FILE above); the same file needs an exact match. Only ADDED lines are matched, so a stale copy (which adds nothing back) still refuses — fail closed is unchanged.
 */
export function moveKey(line: string): string {
  // `obj.this['x']` is a property named this, not the receiver: skip a `this` after a word character, `$` or a single `.`;
  // a spread `...this['x']` is the receiver and folds (#47482 r1b); `1..this['x']` is a numeric literal's property (#47482 r1c).
  // Known limit: regex-level judging — any wrong call must only refuse (fail closed), never credit a move.
  return line.trim().replace(/(?<![\w$])(?<!(?:^|[^.])\.)(?<!\d\.\.)this\[(['"])([A-Za-z_$][\w$]*)\1\]/g, 'this.$2');
}

/** Tests, fixtures, samples and scene packs are not where a split carries a module body (#47482 r1 ③ · OP 12-17). */
const NOT_A_MOVE_TARGET = [/\.test\.[^/]+$/, /(^|\/)fixture[^/]*\//i, /(^|\/)sample\//i, /(^|\/)src\/ux-sim\/worlds\/packs\//];

/** A folded match earns move credit only in another, readable, real-module file than the hit's. */
export function foldTargetOk(target: string, hitFile: string): boolean {
  return target !== '' && target !== hitFile && !NOT_A_MOVE_TARGET.some((re) => re.test(target));
}

/** `+++ ` header target → repo path. `b/x` as written; `"b/…"` C-unquoted (\\ \" \t \n \r and \ooo octal bytes as UTF-8);
 *  /dev/null, another prefix or anything malformed → '' (no folding credit — fail closed). */
export function diffTargetPath(target: string): string {
  if (target.startsWith('b/')) return target.slice(2);
  if (!target.startsWith('"b/') || !target.endsWith('"') || target.length < 4) return '';
  const body = target.slice(3, -1);
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i]!;
    if (c === '"') return '';
    if (c !== '\\') { for (const b of Buffer.from(c, 'utf8')) bytes.push(b); continue; }
    const next = body[i + 1];
    const simple: Record<string, number> = { '\\': 0x5c, '"': 0x22, t: 0x09, n: 0x0a, r: 0x0d, a: 0x07, b: 0x08, f: 0x0c, v: 0x0b };
    if (next !== undefined && next in simple) { bytes.push(simple[next]!); i += 1; continue; }
    const oct = body.slice(i + 1, i + 4);
    if (!/^[0-3][0-7]{2}$/.test(oct)) return '';
    bytes.push(parseInt(oct, 8)); i += 3;
  }
  const decoded = Buffer.from(bytes).toString('utf8');
  return decoded.includes('\uFFFD') ? '' : decoded;
}

/** kit/smart-merge/policy.yaml deletion_lines.moved_ratio — share of a hit's deleted lines the PR re-adds that makes it a move. */
function movedRatioFromPolicy(): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { parse } = require('yaml') as typeof import('yaml');
    const y = parse(readFileSync(new URL('../kit/smart-merge/policy.yaml', import.meta.url), 'utf8')) as { deletion_lines?: { moved_ratio?: unknown } };
    return movedRatioOf(y?.deletion_lines?.moved_ratio);
  } catch { return movedRatioOf(undefined); }
}

/** The policy value as a ratio: missing / malformed → nothing counts as a move (fail closed: the refusal stays). */
export function movedRatioOf(v: unknown): number {
  return typeof v === 'number' && v > 0 && v <= 1 ? v : Number.POSITIVE_INFINITY;
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const flag = (name: string): string | undefined => { const i = argv.indexOf(name); if (i < 0) return undefined; const v = argv[i + 1]; argv.splice(i, 2); return v; };
  const repo = flag('--repo') ?? process.cwd();
  const windowHours = Number(flag('--window-hours') ?? 48);
  const minLines = Number(flag('--min-lines') ?? 3);
  const bodyFile = flag('--pr-body-file');
  const json = argv.includes('--json');
  const [mainRef, headRef] = argv.filter((a) => a !== '--json');
  if (!mainRef || !headRef) { console.error('usage: stale-base-revert.ts <mainRef> <headRef> [--repo dir] [--window-hours 48] [--min-lines 3] [--json]'); process.exit(2); }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const declared = bodyFile ? parseDeclaredRemovals((require('node:fs') as typeof import('node:fs')).readFileSync(bodyFile, 'utf8')) : undefined;
    const r = detectStaleBaseRevert(repo, mainRef, headRef, { windowHours, minLines, ...(declared ? { declared } : {}) });
    if (json) console.log(JSON.stringify(r));
    else console.log(r.ok ? `OK stale-base-revert: none (merge-base ${r.mergeBase.slice(0, 12)})` : r.card);
    if (!r.ok && process.env.STALE_REVERT_OK === '1') { console.log('WARN STALE_REVERT_OK=1 — intended revert, not refusing'); process.exit(0); }
    process.exit(r.ok ? 0 : 1);
  } catch (error) {
    console.error(`STOP stale-base-revert check failed: ${(error as Error).message}`);
    process.exit(2);
  }
}
