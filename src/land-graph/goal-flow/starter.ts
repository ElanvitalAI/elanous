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
}
interface Claim { readonly pr: number; readonly head: string; readonly pid: number; readonly born: string | null; readonly at: string; readonly tries: number }
const ENDS = new Set(['implement:red', 'implement:already', 'decide:person', 'land:shadow', 'land:red', 'confirm:ok', 'confirm:red']);
const TRIES = 2;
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
    const before = claims.find(x => x.claim.head === head)?.claim.tries ?? 0;
    writeFileSync(join(dir, nameOf(pr, head)), JSON.stringify({ pr, head, pid: me, born: born(me), at: new Date().toISOString(), tries: before + 1 } satisfies Claim));
    return null;
  });
}

/** `branches` = only PRs of these branch prefixes, and no draft: the train does not take one, so a run would only wait. */
export function startWalks(p: StarterPorts, atOnce: number, branches: readonly string[]): { started: number[]; walking: number; died: number[] } {
  return atOnce > 0 ? alone(folder(p.root), () => startIn(p, atOnce, branches)) : { started: [], walking: 0, died: [] };
}
function startIn(p: StarterPorts, atOnce: number, branches: readonly string[]): { started: number[]; walking: number; died: number[] } {
  const started: number[] = [], died: number[] = [], dir = folder(p.root), key = (pr: number | undefined, head: string | undefined) => `${pr}:${head}`;   // two PRs can have one head
  const ends = p.rows().filter(r => r.mode === 'run' && ENDS.has(`${r.node}:${r.outcome}`)), claims = new Map<string, Claim>(), walking = new Set<number>();
  const prs = p.prs(), heads = new Set(prs.map(x => key(x.number, x.headRefOid)));
  for (const { name, claim: c } of claimsIn(dir)) {
    claims.set(key(c.pr, c.head), c);
    const born = p.born(c.pid);
    if (born && born === c.born) walking.add(c.pr);
    else if (heads.size && !heads.has(key(c.pr, c.head))) rmSync(join(dir, name), { force: true });   // merged, closed or pushed over: no walk to repeat
    else if (!ends.some(r => r.pr === c.pr && r.at >= c.at)) died.push(c.pr);
  }
  const ended = new Set(ends.map(r => key(r.pr, r.head)));
  const open = prs.filter(x => /^[0-9a-f]{40}$/.test(x.headRefOid) && (x.baseRefName ?? 'main') === 'main' && (!x.isDraft && branches.some(b => x.headRefName?.startsWith(b))) && !walking.has(x.number) && !ended.has(key(x.number, x.headRefOid)))
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
  for (const pr of open) {
    if (walking.size >= atOnce) break;
    const before = claims.get(key(pr.number, pr.headRefOid));
    if (before && (before.tries >= TRIES || !died.includes(pr.number))) continue;
    const at = new Date(p.now()).toISOString(), pid = p.start(pr.number, 'run');
    if (!pid) break;
    writeFileSync(join(dir, nameOf(pr.number, pr.headRefOid)), JSON.stringify({ pr: pr.number, head: pr.headRefOid, pid, born: p.born(pid), at, tries: (before?.tries ?? 0) + 1 } satisfies Claim));
    walking.add(pr.number); started.push(pr.number);
  }
  return { started, walking: walking.size, died };
}
