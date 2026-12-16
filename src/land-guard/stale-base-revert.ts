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
import { extname } from 'node:path';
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

/** Keep path segments distinct (a literal dotted key is common in locale tables). */
function entries(body: string, yaml: boolean): Entry[] {
  if (yaml) {
    const counter = new LineCounter();
    const doc = parseDocument(body, { lineCounter: counter });
    const out: Entry[] = [];
    function visit(node: unknown, path: string[]): boolean {
      if (isSeq(node)) return node.items.every((item, index) => visit(item, [...path, String(index)]));
      if (isScalar(node) && node.range) {
        out.push({ line: counter.linePos(node.range[0]).line, key: JSON.stringify(path),
          value: node.value, label: path.join('.') });
        return true;
      }
      if (!isMap(node)) return false;
      for (const { key, value } of node.items) {
        if (!isScalar(key) || !key.range) return false;
        const parts = [...path, String(key.value)];
        if (!visit(value, parts)) return false;
      }
      return true;
    }
    if (!doc.errors.length && visit(doc.contents, [])) return out;
    return [];
  }
  return body.split('\n').flatMap((text, i) => text.trim()
    ? [{ line: i + 1, key: text.trim(), value: text.trim(), label: text.trim() }] : []);
}

/** Git may label the largest shard a rename. Leave ordinary renames out of the legacy wipe check. */
function splitLookup(repo: string, main: string, tree: string) {
  const changes = git(repo, ['diff', '--name-status', '-z', '--diff-filter=AMDR', main, tree]).split('\0');
  const added: string[] = [];
  const sources = new Map<string, string>();
  for (let i = 0; i < changes.length && changes[i];) {
    const kind = changes[i++]![0]!;
    const path = changes[i++]!;
    if (kind === 'A') added.push(path);
    else sources.set(path, kind);
    if (kind === 'R') added.push(changes[i++]!);
  }
  const cache = new Map<string, Entry[]>();
  const isYaml = (f: string) => /\.ya?ml$/i.test(f);
  function lookup(file: string, deleted: Set<number>) {
    const yaml = isYaml(file);
    const files = added.filter(f => yaml ? isYaml(f) : extname(f) === extname(file));
    if (files.length < 2) return;
    const source = entries(git(repo, ['show', main + ':' + file]), yaml).filter(e => deleted.has(e.line));
    if (!source.length) return;
    const keys = new Set(source.map(e => e.key));
    const union = new Map<string, Set<unknown>>();
    let destinations = 0;
    const folder = file.slice(0, file.length - extname(file).length) + '/';
    // Prefer an explicit shard directory so an unrelated new file cannot mask a missing key.
    const siblings = files.filter(f => f.startsWith(folder));
    for (const f of siblings.length >= 2 ? siblings : files) {
      const rows = cache.get(f) ?? entries(git(repo, ['show', tree + ':' + f]), yaml);
      cache.set(f, rows);
      if (!f.startsWith(folder) && !rows.some(e => keys.has(e.key) && (yaml || /\w/.test(e.key)))) continue;
      destinations++;
      for (const e of rows) {
        const values = union.get(e.key) ?? new Set();
        values.add(e.value);
        union.set(e.key, values);
      }
    }
    if (destinations < 2) return;
    // Repeated boilerplate in several unrelated files is not a split.
    if (siblings.length < 2 && source.filter(e => union.has(e.key)).length < 2) return;
    return { source, union };
  }
  return { sources, lookup };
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
    const split = lookup(file, deleted);
    if (!split && (kind === 'R' || ownDeleted.has(file))) continue;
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
      if (ownCommits.has(commit) || row.time === undefined || now - row.time > windowSec) continue;
      if (split) {
        const removed = split.source.filter(e => owners.get(e.line) === commit);
        if (!removed.length) continue;
        const missing = removed.filter(e => !split.union.get(e.key)?.has(e.value)).map(e => e.label);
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
    const added = new Map<string, number>();
    for (const line of git(repo, ['diff', '-U0', '--no-color', '--no-renames', mergeBase, head]).split('\n')) {
      if (!line.startsWith('+') || line.startsWith('+++ ')) continue;
      const t = line.slice(1).trim();
      if (t) added.set(t, (added.get(t) ?? 0) + 1);
    }
    hits = candidates.filter((h) => {
      const text = (goneText.get(`${h.file}\0${h.commit}`) ?? []).map((x) => x.trim()).filter(Boolean);
      if (!text.length) return true;
      let found = 0;
      for (const t of text) { const n = added.get(t) ?? 0; if (n > 0) { added.set(t, n - 1); found += 1; } }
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

/** kit/smart-merge/policy.yaml deletion_lines.moved_ratio — share of a hit's deleted lines the PR re-adds that makes it a move. */
function movedRatioFromPolicy(): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { readFileSync } = require('node:fs') as typeof import('node:fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { parse } = require('yaml') as typeof import('yaml');
    const y = parse(readFileSync(new URL('../kit/smart-merge/policy.yaml', import.meta.url), 'utf8')) as { deletion_lines?: { moved_ratio?: unknown } };
    const v = y?.deletion_lines?.moved_ratio;
    // missing / malformed → nothing counts as a move (fail closed: the refusal stays)
    return typeof v === 'number' && v > 0 && v <= 1 ? v : Number.POSITIVE_INFINITY;
  } catch { return Number.POSITIVE_INFINITY; }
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
