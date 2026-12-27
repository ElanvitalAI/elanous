// Automatic fleet runs share claims with runs started by a person; a run that dies without an end is retried once.
import { Database } from 'bun:sqlite';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FlowRow } from './index.js';

export interface WalkPr { readonly number: number; readonly headRefOid: string; readonly baseRefName?: string; readonly headRefName?: string; readonly isDraft?: boolean; readonly updatedAt?: string }
export interface StarterPorts {
  readonly root: string;
  prs(): readonly WalkPr[];
  rows(): readonly (FlowRow & { mode?: string })[];
  /** When this process number was born (null = no such process): a number given to another process later is not the walk. */
  born(pid: number): string | null;
  /** Start one walk and return its process id; undefined = this machine starts nothing now. */
  start(pr: number, mode: 'run'): number | undefined;
  now(): number;
  record?(row: FlowRow): void;
}
interface Claim { readonly pr: number; readonly head: string; readonly pid: number; readonly born: string | null; readonly at: string; readonly tries: number; readonly proofOnlyRechecked?: boolean }
const ENDS = new Set(['implement:red', 'implement:already', 'decide:person', 'repair-wait:red', 'land:shadow', 'land:red', 'confirm:ok', 'confirm:red']);
const TRIES = 2;
const NEXT_STEP: Readonly<Record<string, string>> = {
  'implement:ok': 'merge-state', 'implement:waiting': 'implement',
  'merge-state:ok': 'checks', 'merge-state:moved': 'merge-state',
  'checks:ok': 'types', 'checks:moved': 'merge-state',
  'types:ok': 'review', 'types:moved': 'merge-state',
  'review:ok': 'land', 'review:moved': 'merge-state',
  'decide:repair': 'repair', 'repair:ok': 'merge-state',
  'land:moved': 'merge-state', 'land:landed': 'confirm', 'confirm:ok': 'cleanup',
};
function deadStep(runRows: readonly FlowRow[]): string {
  const last = [...runRows].reverse().find(r => r.outcome !== 'died');
  return !last ? 'implement' : last.outcome === 'red' ? 'decide' : last.outcome === 'landed' ? 'confirm' : (NEXT_STEP[`${last.node}:${last.outcome}`] ?? last.node);
}
const folder = (root: string) => join(root, 'land-graph', 'goal-runs');
const nameOf = (pr: number, head: string) => `${pr}-${head.slice(0, 12)}.json`;
/** Reading the claims, starting a process and writing its claim is one step for every process of this machine. */
function alone<T>(dir: string, act: () => T): T {
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'claims.lock.sqlite'), { create: true });
  try { db.run('PRAGMA busy_timeout = 20000'); return db.transaction(act).immediate(); } finally { db.close(); }
}
function claimsIn(dir: string): { name: string; claim: Claim }[] {
  return readdirSync(dir).flatMap(name => { try { return name.endsWith('.json') ? [{ name, claim: JSON.parse(readFileSync(join(dir, name), 'utf8')) as Claim }] : []; } catch { return []; } });   // unreadable: its head is walked again
}
/** A run takes its PR itself, whoever started it (a person, a goal, the starter). null = it is this process's; else the process that has it. */
export function takeRun(root: string, pr: number, head: string, born: StarterPorts['born'], me = process.pid): number | null {
  const dir = folder(root);
  return alone(dir, () => {
    const claims = claimsIn(dir).filter(x => x.claim.pr === pr), living = claims.find(({ claim: c }) => { const b = born(c.pid); return !!b && b === c.born; });
    if (living) return living.claim.pid === me ? null : living.claim.pid;
    const before = claims.find(x => x.claim.head === head)?.claim;
    writeFileSync(join(dir, nameOf(pr, head)), JSON.stringify({ pr, head, pid: me, born: born(me), at: new Date().toISOString(), tries: (before?.tries ?? 0) + 1, ...(before?.proofOnlyRechecked ? { proofOnlyRechecked: true } : {}) } satisfies Claim));
    return null;
  });
}

/** Is there a process of this number at all? Asked first, so only a number that lives costs a `ps`. */
const there = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** The PRs that a living walk takes to main now. A walk that ended or died has none: its claim stays, its process does not. */
export function walkedPrs(root: string, born: StarterPorts['born'], alive: (pid: number) => boolean = there): Set<number> {
  try { return new Set(claimsIn(folder(root)).filter(({ claim: c }) => { const b = alive(c.pid) ? born(c.pid) : null; return !!b && b === c.born; }).map(x => x.claim.pr)); } catch { return new Set(); }   // no folder = no walk
}

/** `branches` = only PRs of these branch prefixes, and no draft: the train does not take one, so a run would only wait. */
export function startWalks(p: StarterPorts, atOnce: number, branches: readonly string[]): { started: number[]; walking: number; died: number[] } {
  return atOnce > 0 ? alone(folder(p.root), () => startIn(p, atOnce, branches)) : { started: [], walking: 0, died: [] };
}
function startIn(p: StarterPorts, atOnce: number, branches: readonly string[]): { started: number[]; walking: number; died: number[] } {
  const started: number[] = [], died: number[] = [], dir = folder(p.root), key = (pr: number | undefined, head: string | undefined) => `${pr}:${head}`;   // two PRs can have one head
  const rows = p.rows(), ends = rows.filter(r => (r.mode === undefined || r.mode === 'run') && ENDS.has(`${r.node}:${r.outcome}`)), claims = new Map<string, Claim>(), walking = new Set<number>();
  // Old terminal proof-only waits get one fresh walk under the current policy, not an endless restart.
  const oldProof = new Set(ends.filter(r => r.node === 'decide' && r.outcome === 'person' && r.code === 'proof-only' && !r.why?.includes('distinct heads refused proof-only')).map(r => key(r.pr, r.head)));
  const prs = p.prs(), heads = new Set(prs.map(x => key(x.number, x.headRefOid)));
  for (const { name, claim: c } of claimsIn(dir)) {
    claims.set(key(c.pr, c.head), c);
    const born = p.born(c.pid);
    if (born && born === c.born) walking.add(c.pr);
    else if (heads.size && !heads.has(key(c.pr, c.head))) rmSync(join(dir, name), { force: true });   // merged, closed or pushed over: no walk to repeat
    else if (!ends.some(r => r.pr === c.pr && r.at >= c.at)) {
      died.push(c.pr);
      const runRows = rows.filter(r => (r.mode === undefined || r.mode === 'run') && r.pr === c.pr && r.at >= c.at);
      const step = deadStep(runRows), nowIso = new Date(p.now()).toISOString();
      if (!runRows.some(r => r.outcome === 'died')) {
        const row: FlowRow = { at: nowIso, pr: c.pr, head: c.head, node: step, outcome: 'died', why: 'the process ended', sec: Math.max(0, Math.round((p.now() - Date.parse(c.at)) / 1000)) };
        p.record?.(row); runRows.push(row);
      }
      if (c.tries >= TRIES && !runRows.some(r => r.node === 'decide' && r.outcome === 'person')) {
        const personRow: FlowRow = { at: nowIso, pr: c.pr, head: c.head, node: 'decide', outcome: 'person', code: 'died', why: `process died ${c.tries} times in ${step}: the process ended`, sec: 0 };
        p.record?.(personRow); ends.push(personRow);
      }
    }
  }
  const ended = new Set(ends.map(r => key(r.pr, r.head)));
  const recheck = (pr: WalkPr) => oldProof.has(key(pr.number, pr.headRefOid)) && !claims.get(key(pr.number, pr.headRefOid))?.proofOnlyRechecked;
  const open = prs.filter(x => /^[0-9a-f]{40}$/.test(x.headRefOid) && (x.baseRefName ?? 'main') === 'main' && (!x.isDraft && branches.some(b => x.headRefName?.startsWith(b))) && !walking.has(x.number) && (!ended.has(key(x.number, x.headRefOid)) || recheck(x)))
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  for (const pr of open) {
    if (walking.size >= atOnce) break;
    const before = claims.get(key(pr.number, pr.headRefOid));
    if (!recheck(pr) && before && (before.tries >= TRIES || !died.includes(pr.number))) continue;
    const at = new Date(p.now()).toISOString(), pid = p.start(pr.number, 'run');
    if (!pid) break;
    writeFileSync(join(dir, nameOf(pr.number, pr.headRefOid)), JSON.stringify({ pr: pr.number, head: pr.headRefOid, pid, born: p.born(pid), at, tries: (before?.tries ?? 0) + 1, ...(recheck(pr) || before?.proofOnlyRechecked ? { proofOnlyRechecked: true } : {}) } satisfies Claim));
    walking.add(pr.number); started.push(pr.number);
  }
  return { started, walking: walking.size, died };
}
