// LANDED-SISTERS: after a landing the open PRs of the same cell are compared with main.
// S: one cell is often worked on twice. C: when one attempt lands, the other stays open, GREEN and in clash with main (12-29: 33 of 60). Nobody knows whether
// anything of it is left. Q: is something lost when it is closed? A: a finding for each such PR: its landed sister, and every line main lacks, or «nothing».
// Observe = train.sister in the train ledger ⊕ land-graph/landed-sisters.json (`eln land train sisters`) · judge = the lines themselves, never a title ·
// recover = a new head or a new main of the same file is read again; a head that is not here is fetched on purpose and is «not read» until then.
// It closes nothing: a person does, from the list.
import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'yaml';
import { bringAsync } from '../../kit/git-bring/index.js';
import type { OpenPrRecord } from '../../kit/gh-governor/open-pr-snapshot.js';
import { readJson, writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import { policiesDir } from '../../kit/ops-values/reader.js';
import { prWorkFingerprint } from '../../kit/pr-aging/dup-supersede.js';
import { tryAdvisoryFileLock } from '../../storage/advisory-file-lock.js';

export interface Landed { readonly pr: number; readonly merged: string; readonly at: number; readonly title: string; /** scene files this landing added */ readonly scenes: readonly string[] }
export interface LeftFile { readonly file: string; readonly missing: number; readonly of: number; readonly test: boolean; readonly lines: readonly string[] }
export interface Sister {
  readonly pr: number; readonly head: string; readonly landed: number; readonly merged: string; readonly why: string; /** the main it was compared with */ readonly main: string; readonly at: string;
  /** nothing = main has all of it · tests-only = no product line is missing · left = product lines are missing */ readonly verdict: 'nothing' | 'tests-only' | 'left';
  readonly files: number; readonly left: readonly LeftFile[];
}
export interface SisterPolicy { readonly everySec: number; readonly windowH: number; readonly compareMax: number; readonly linesShown: number }
type Git = (...args: string[]) => Promise<string>;

const SCENE = /^src\/ux-sim\/sim-world\/.+\.ts$/;
const TEST = /\.test\.[cm]?[jt]sx?$|^src\/ux-sim\/|^tests?\/|^docs\/|\.md$/;

/** The landing an open PR is a sister of, the newest first: it adds a scene file of the same name, or both name the same cell. */
export function sisterOf(p: Pick<OpenPrRecord, 'number' | 'title' | 'body' | 'headRefName' | 'files'>, landings: readonly Landed[]): { landed: Landed; why: string } | null {
  const key = prWorkFingerprint({ pr: p.number, title: p.title, body: p.body, headRef: p.headRefName })?.key, mine = new Set(p.files.map(f => f.path));
  for (const l of landings) {
    if (l.pr === p.number) continue;
    const scene = l.scenes.find(f => mine.has(f));
    if (scene) return { landed: l, why: `same scene ${scene}` };
    if (key?.startsWith('cell:') && prWorkFingerprint({ pr: l.pr, title: l.title })?.key === key) return { landed: l, why: `same ${key.replace(':', ' ')}` };
  }
  return null;
}

const count = (text: string): Map<string, number> => { const m = new Map<string, number>(); for (const l of text.split('\n')) { const s = l.trim(); if (s) m.set(s, (m.get(s) ?? 0) + 1); } return m; };
/** What this change asked for and `main` does not have: a line it added that main has fewer times, or one it took out that main has more often.
 *  Written otherwise on main counts as missing, so «nothing» is never said too early. */
export function linesLeft(base: string, head: string, main: string): { missing: string[]; of: number } {
  if (head === main) return { missing: [], of: 0 };
  const b = count(base), h = count(head), m = count(main), missing: string[] = []; let of = 0;
  for (const line of new Set([...b.keys(), ...h.keys()])) {
    const was = b.get(line) ?? 0, now = h.get(line) ?? 0, there = m.get(line) ?? 0;
    if (now === was) continue;
    of++;
    if (now > was ? there < now : there > now) missing.push(`${now > was ? '+' : '-'} ${line}`);
  }
  return { missing, of };
}

export async function compareSister(git: Git, main: string, head: string, linesShown: number): Promise<{ files: number; left: LeftFile[] }> {
  const base = await git('merge-base', main, head), left: LeftFile[] = [];
  const rows = (await git('diff', '--raw', '--no-renames', '--no-abbrev', '-z', base, head)).split('\0'), none = /^0+$/;
  let files = 0;
  for (let i = 0; i + 1 < rows.length; i += 2) {
    const [mode0, mode1, blob0, blob1] = rows[i]!.replace(/^:/, '').split(' '), file = rows[i + 1]!; files++;
    const [mode, , there] = (await git('ls-tree', main, '--', file)).split(/\s/), test = TEST.test(file);
    if ((there ?? '') === (none.test(blob1!) ? '' : blob1) && (!there || mode === mode1)) continue;   // main has this very file, or it is gone there too
    const text = async (blob: string | undefined): Promise<string> => blob && !none.test(blob) ? await git('cat-file', 'blob', blob) : '';
    const [b, h, m] = [await text(blob0), await text(blob1), await text(there)];
    const { missing, of } = [b, h, m].some(t => t.includes('\0')) ? { missing: ['a binary file that differs'], of: 1 } : linesLeft(b, h, m);
    if (none.test(blob1!) && there) missing.push('- the file itself');
    if (mode0 !== mode1 && !none.test(blob1!) && mode !== mode1) missing.push(`+ mode ${mode1}`);
    if (missing.length) left.push({ file, missing: missing.length, of: Math.max(of, missing.length), test, lines: missing.slice(0, linesShown).map(l => l.slice(0, 160)) });
  }
  return { files, left };
}

export function sisterPolicy(text = readFileSync(join(policiesDir(), 'landed-sisters.yaml'), 'utf8')): SisterPolicy {
  const p = parse(text) as Record<string, unknown>, n = (k: string): number => { const v = p[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`landed-sisters.yaml: ${k} must be a positive number`); return v; };
  return { everySec: n('every_sec'), windowH: n('window_h'), compareMax: n('compare_max'), linesShown: n('lines_shown') };
}

interface Book { readonly at: number; readonly rows: Record<string, Sister>; /** heads that could not be read, for the list */ readonly notRead?: readonly number[] }
export const sistersFile = (stateRoot: string): string => join(stateRoot, 'land-graph', 'landed-sisters.json');
export const readSisters = (stateRoot: string): Book => readJson<Book>(sistersFile(stateRoot)) ?? { at: 0, rows: {} };

/** One pass, at most once in `every_sec`, one process at a time. `open` = the shared list of open PRs. */
export async function landedSistersPass(paths: { readonly stateRoot: string; readonly repo: string; readonly ledgerFile: string }, open: readonly OpenPrRecord[] | null, now = Date.now(), policy = sisterPolicy()): Promise<Sister[]> {
  if (!open || now - readSisters(paths.stateRoot).at < policy.everySec * 1000) return [];
  const release = tryAdvisoryFileLock(`${sistersFile(paths.stateRoot)}.lock`);
  if (!release) return [];
  try {
    const run = promisify(execFile), env = { ...process.env, GIT_NO_LAZY_FETCH: '1' };
    const git: Git = async (...a) => (await run('git', ['-C', paths.repo, ...a], { encoding: 'utf8', env, timeout: 60_000, maxBuffer: 64 * 1024 * 1024 })).stdout.replace(/\n$/, '');
    const main = await git('rev-parse', 'refs/remotes/origin/main'), before = readSisters(paths.stateRoot), known = before.rows;
    // Every landing first, then the scene files some of them added: one that only changes files is a sister by its cell too.
    const landings: Landed[] = [], log = async (...what: string[]): Promise<string> => git('log', '--first-parent', `--since=${new Date(now - policy.windowH * 3_600_000).toISOString()}`, '--no-renames', ...what, main);
    const added = new Map((await log('--diff-filter=A', '--name-only', '--format=%x00%H')).split('\0').slice(1).map(part => { const [merged, ...files] = part.split('\n'); return [merged!, files.filter(f => SCENE.test(f))] as const; }));
    for (const row of (await log('--format=%H%x01%ct%x01%s')).split('\n')) {
      const [merged, sec, title] = row.split('\x01'), pr = Number(/\(#(\d+)\)$/.exec(title ?? '')?.[1]);
      if (pr) landings.push({ pr, merged: merged!, at: Number(sec) * 1000, title: title!, scenes: added.get(merged!) ?? [] });
    }
    const pairs = open.filter(p => p.baseRefName === 'main' && p.files.length > 0).flatMap(p => { const s = sisterOf(p, landings); return s ? [{ p, ...s }] : []; }).sort((a, b) => b.landed.at - a.landed.at);
    const rows: Record<string, Sister> = {}, found: Sister[] = [], due: typeof pairs = [];
    const moved = new Map<string, Set<string> | null>(), movedSince = async (from: string): Promise<Set<string> | null> => {   // null = that main cannot be read: compare again
      if (!moved.has(from)) moved.set(from, from === main ? new Set() : await git('diff', '--name-only', '--no-renames', '-z', from, main).then(t => new Set(t.split('\0')), () => null));
      return moved.get(from)!;
    };
    for (const x of pairs) {
      const old = known[x.p.number];
      if (!old || old.head !== x.p.headRefOid || old.merged !== x.landed.merged) { due.push(x); continue; }
      rows[x.p.number] = old;
      const files = await movedSince(old.main);   // «nothing» too: main may take the lines back
      if (!files || x.p.files.some(f => files.has(f.path)) || old.left.some(f => files.has(f.file))) due.push(x);
    }
    due.sort((a, b) => Number(before.notRead?.includes(a.p.number) ?? false) - Number(before.notRead?.includes(b.p.number) ?? false));   // one that cannot be read holds up no other
    const turn = due.slice(0, policy.compareMax), here = async (sha: string): Promise<boolean> => git('cat-file', '-e', `${sha}^{commit}`).then(() => true, () => false);
    const away: string[] = []; for (const x of turn) if (!await here(x.p.headRefOid)) away.push(`refs/pull/${x.p.number}/head`);
    if (away.length) await bringAsync(paths.repo, 'origin', away, 60_000).catch(() => null);
    const notRead: number[] = [];
    for (const { p, landed, why } of turn) try {
      const { files, left } = await compareSister(git, main, p.headRefOid, policy.linesShown);
      const s: Sister = { pr: p.number, head: p.headRefOid, landed: landed.pr, merged: landed.merged, why, main, at: new Date(now).toISOString(), verdict: !left.length ? 'nothing' : left.every(f => f.test) ? 'tests-only' : 'left', files, left };
      const old = rows[p.number]; rows[p.number] = s;
      if (!old || JSON.stringify(old.left) !== JSON.stringify(s.left)) found.push(s);   // the same answer again is no news
    } catch { notRead.push(p.number); }   // its head could not be read: it stays due and is asked again at the next pass
    writeJsonAtomic(sistersFile(paths.stateRoot), { at: now, rows, ...(notRead.length ? { notRead } : {}) } satisfies Book);
    if (found.length) appendFileSync(paths.ledgerFile, found.map(s => `${JSON.stringify({ at: s.at, event: 'train.sister', pr: s.pr, head: s.head, landed: s.landed, verdict: s.verdict, why: s.why, main: s.main, left: s.left.map(f => `${f.file} ${f.missing}/${f.of}`) })}\n`).join(''));
    return found;
  } finally { release(); }
}

/** The list a person closes from: nothing left first, then only tests, then what is left with its files. */
export function sisterTable(rows: readonly Sister[]): string[] {
  const order = { nothing: 0, 'tests-only': 1, left: 2 } as const, product = (s: Sister): number => s.left.filter(f => !f.test).reduce((n, f) => n + f.missing, 0);
  return [...rows].sort((a, b) => order[a.verdict] - order[b.verdict] || product(a) - product(b) || b.pr - a.pr).map(s =>
    `#${s.pr} ${s.head} · landed #${s.landed} (${s.why}) · ${s.verdict === 'nothing' ? 'nothing left: main has all of it' : s.verdict === 'tests-only' ? `no product line left, only ${s.left.map(f => `${f.file} ${f.missing}/${f.of}`).join(', ')}`
      : `left: ${s.left.filter(f => !f.test).map(f => `${f.file} ${f.missing}/${f.of} «${f.lines[0]}»`).join(', ')}`}`);
}
