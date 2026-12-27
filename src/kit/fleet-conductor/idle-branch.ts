// IDLE-SEAT-BRANCH-REPAIRED (DIRECTOR 12-24 12:20). S: 336 repairs waited on pull requests of seats, and nobody had moved 319 of those branches for six
// hours or more. Q: who repairs them, and how does nobody lose work? A: a small body on any server commits, and HQ pushes that commit on top of the
// head it read, only while nothing below says that somebody is at work or that a person keeps the pull request.
// Observation: `idle-branch-repaired` events and one comment on the pull request. Decision: `idleHours` and `idleKept`, asked before the start and again
// right before the push. Recovery: the comment names the head before; `foreign_pr.idle_push_h` 0 ends it at once, also for work under way.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { keptForPerson } from '../../land-graph/train/director-read.js';
import { heldMark, loadReviewHoldPolicy } from '../../land-graph/review-hold.js';
import { parseFleetTriagePolicy } from '../pr-aging/fleet-triage.js';
import { personOnly } from '../pr-aging/person-only.js';
import { loadJudgingSignPolicy } from '../requirement-judge/sign-decision.js';
import type { ConductorDeps } from './graph-nodes.js';
import type { GatewayRepair } from './spot-repair.js';

export interface IdlePr { readonly pr: number; readonly branch: string; readonly head: string; readonly title: string; readonly labels: readonly string[] }
const policyText = (name: string): string => readFileSync(new URL(`../../../graphs/policies/${name}`, import.meta.url), 'utf8');

let rules: { words: readonly string[]; money: readonly RegExp[]; keeps: readonly RegExp[] } | undefined;
/** The lists that the triage and the landing already use for what stays with a person. A list that cannot be read throws. */
function personRules(): NonNullable<typeof rules> {
  if (rules) return rules;
  const keeps = (parse(policyText('land-train.yaml')) as { system_lands?: { read?: { keeps?: unknown } } }).system_lands?.read?.keeps;
  if (!Array.isArray(keeps) || !keeps.length) throw Error('land-train.yaml has no list of what stays with a person');
  return rules = { words: parseFleetTriagePolicy(policyText('pr-aging.yaml')).personWords, money: loadJudgingSignPolicy().samePrFix.money.map(x => new RegExp(x, 'u')), keeps: keeps.map(x => new RegExp(String(x), 'iu')) };
}

/** Whether the PR's title or labels reserve its work for a person. Fail closed. */
export function personKept(view: { title: string; labels: readonly string[] }): boolean {
  try { return personOnly(view, personRules()); } catch { return true; }
}

/** The first reason in the files of a seat's pull request why only a person's hand goes on there · null = none. */
export function idleKept(files: readonly string[]): string | null {
  try {
    const { money, keeps } = personRules(), kept = keptForPerson(files, keeps) ?? files.find(f => money.some(x => x.test(f))) ?? null;
    return kept && `stays with a person: ${kept}`;
  } catch (e) { return `what stays with a person could not be read: ${String(e).slice(0, 120)}`; }
}

/** What `idleHours` and `idleKept` need and cannot read here: then every branch counts as busy and this rule does nothing, so it is said, once a day.
 *  Asked before the turn, which also reads the missions and branches of HQ there (12-24: 373 files, 0.1 to 0.4 s). */
export function idleUnread(d: ConductorDeps, day = join(d.dir, 'idle-rules-unread.day')): string | null {
  if (!(d.policy.foreignPr.idlePushH > 0)) return null;
  let why: string | null = null;
  for (const [name, read] of [['the lists of what a person keeps', personRules], ['the landing line', () => { if (d.ports.hqLaneText?.() == null) throw Error('no answer'); }], ['the work on the branches', () => { if (!d.ports.branchWork) throw Error('no reader'); d.ports.branchWork('-', '-'); }]] as const)
    try { read(); } catch (e) { why ??= `${name}: ${String(e).slice(0, 200)}`; }
  const today = d.now.toISOString().slice(0, 10);
  if (!why || (existsSync(day) && readFileSync(day, 'utf8') === today)) return null;
  writeFileSync(day, today);
  return why;
}

/** How long nobody has moved this branch · null = somebody holds it or is at work on it, or HQ cannot tell. `fresh` = right before a push: who is at
 *  work is read again. */
export function idleHours(d: ConductorDeps, v: IdlePr, fresh = false): number | null {
  try {
    const made = d.headAt ? d.headAt(v.head) : d.ports.headTimes?.([v.head]).get(v.head);
    if (made === undefined || +d.now - made < d.policy.foreignPr.idlePushH * 3_600_000) return null;
    if (/^release\//i.test(v.branch) || heldMark(v, loadReviewHoldPolicy()) || d.ports.landHold?.(v.pr) || personOnly(v, personRules())) return null;
    const lane = d.ports.hqLaneText?.();
    if (lane == null || lane.split('\n').some(x => x.split('|')[0]!.trim() === String(v.pr))) return null;
    if (d.ports.branchWork?.(v.branch, v.head, fresh) !== null) return null;
    return (+d.now - made) / 3_600_000;
  } catch { return null; }
}

/** When each of these commits was made, from HQ's own copy: one call, nothing fetched. A commit that is not here has no answer. */
export function headTimesReader(cwd: string, timeoutMs: number) {
  return (heads: readonly string[]): ReadonlyMap<string, number> => {
    const r = spawnSync('git', ['log', '--no-walk=unsorted', '--ignore-missing', '--stdin', '--format=%H %ct'], { cwd, encoding: 'utf8', timeout: timeoutMs, input: heads.filter(h => /^[a-f0-9]{40}$/.test(h)).join('\n') + '\n',
      maxBuffer: 1 << 24, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });
    if (r.status !== 0) throw Error(`git log of the heads: ${String(r.stderr || r.error || `exit ${r.status}`).trim().slice(-200)}`);
    return new Map(r.stdout.split('\n').filter(Boolean).map(l => { const [h, t] = l.split(' '); return [h!, Number(t) * 1000]; }));
  };
}

const ENDED: readonly unknown[] = ['completed', 'failed', 'cancelled'];
const alive = (pid: unknown): boolean => { if (typeof pid !== 'number') return true; try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** Who works on a branch, as HQ's own records say: a mission that runs, or a commit of any age that HQ's copy of the branch has and this head has not:
 *  a push on top would part the owner's branch from it. null = nobody. */
export function branchWorkReader(stateRoot: string, cwd: string, timeoutMs: number) {
  const git = (args: string[], at = cwd) => spawnSync('git', args, { cwd: at, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1 << 24 });
  const read = () => {
    const dir = join(stateRoot, 'agent-missions'), missions = new Set<string>(), refs = new Map<string, string>();
    let names: string[] = [];
    try { names = readdirSync(dir).filter(x => /^[^.]+\.json$/.test(x)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    for (const name of names) {
      const m = JSON.parse(readFileSync(join(dir, name), 'utf8')) as { status?: unknown; workerPid?: unknown; workdir?: unknown; pushScope?: { branch?: unknown } };
      if (ENDED.includes(m.status) || !alive(m.workerPid)) continue;
      if (typeof m.pushScope?.branch === 'string') missions.add(m.pushScope.branch);
      if (typeof m.workdir === 'string') { const b = git(['branch', '--show-current'], m.workdir); if (b.status === 0) missions.add(b.stdout.trim()); }
    }
    const list = git(['for-each-ref', '--format=%(objectname) %(refname:lstrip=2)', 'refs/heads']);
    if (list.status !== 0) throw Error('the branches of HQ could not be read');
    for (const l of list.stdout.split('\n').filter(Boolean)) { refs.set(l.slice(41), l.slice(0, 40)); }
    return { at: Date.now(), missions, refs };
  };
  let last: ReturnType<typeof read> | undefined;
  return (branch: string, head: string, fresh = false): 'at work' | null => {
    if (!last || fresh || Date.now() - last.at > 60_000) last = read();
    const own = last.refs.get(branch);
    if (last.missions.has(branch)) return 'at work';
    return own && own !== head && git(['merge-base', '--is-ancestor', own, head]).status !== 0 ? 'at work' : null;
  };
}

/** When the open list first showed each head after another one. A commit made last week and pushed a minute ago is a branch that moved a minute ago; the
 *  commit does not say so. A head that was there when this list began, or that moved between two reads and back, is not known: the commit's time counts. */
export function headMoves(dir: string, now: Date, open: readonly { readonly number: number; readonly headRefOid?: string }[]): ReadonlyMap<string, number> {
  const file = join(dir, 'open-heads.json');
  let old: Record<string, { head: string; at: number }> | null = null;
  try { old = JSON.parse(readFileSync(file, 'utf8')) as typeof old; } catch { /* it begins now */ }
  if (open.length) {
    const next = Object.fromEntries(open.filter(p => p.headRefOid).map(p => { const was = old?.[p.number]; return [p.number, was && was.head === p.headRefOid ? was : { head: p.headRefOid!, at: old ? +now : 0 }]; }));
    const text = JSON.stringify(next);
    if (text !== JSON.stringify(old)) { mkdirSync(dir, { recursive: true }); writeFileSync(file, text); }
    old = next;
  }
  return new Map(Object.values(old ?? {}).map(x => [x!.head, x!.at]));
}

const TELL_HOURS = 24, TELL_PER_ROUND = 3;   // not-policy: each is one question to GitHub, outside the turn
type Note = (row: Record<string, unknown>) => void;
/** What the commits between two heads of one branch did themselves, read along that branch: what only came with a merge is not named, a conflict that a merge settled is. */
export function pushedText(git: (args: string[]) => { status: number | null; stdout: string }, from: string, to: string, start?: string): string {
  const range = [`${from}..${to}`, ...(start ? [`^${start}`] : [])], named = git(['log', '--first-parent', '--remerge-diff', '--name-only', '--format=', ...range]), merges = git(['rev-list', '--merges', '--count', `${from}..${to}`]);
  return changedText(named.status === 0 ? named.stdout : null, merges.status === 0 ? Number(merges.stdout) > 0 : null);
}
const NAMED = 12;   // not-policy: a comment names so many files and counts the rest
/** What the owner reads about the push: the files the repair changed itself. null = git did not say. A name with a mark or a line end in it is only counted. */
export function changedText(names: string | null, merged: boolean | null): string {
  if (names === null) return `${merged ? 'main merged in; ' : ''}the changed files could not be read here, the commits have them`;
  const all = [...new Set(names.split('\n').map(x => x.trim()).filter(Boolean))], plain = all.filter(x => /^[\w@%+=:,./ -]+$/u.test(x)).slice(0, NAMED), rest = all.length - plain.length;
  const files = [...plain.map(x => `\`${x}\``), ...(rest ? [`${rest} more`] : [])].join(', ');
  return [merged ? 'main merged in' : merged === null ? 'whether main was merged in could not be read' : '', files ? `changed ${files}` : ''].filter(Boolean).join('; ') || 'no file changed';
}
/** HQ pushed to a seat's branch: its owner reads what came and which head was there before. The text is on file until GitHub took it. */
export function tellOwner(d: ConductorDeps, t: GatewayRepair, head: string, did: string, note: Note): void {
  const dir = join(d.dir, 'idle-untold'); mkdirSync(dir, { recursive: true });
  const text = `Nobody had moved this branch for ${d.policy.foreignPr.idlePushH} hours, so the fleet repaired it with one push on top: ${did}\n\nThe head before was \`${t.head}\`, now it is \`${head}\`. To undo it, reset the branch to the head before.`;
  writeFileSync(join(dir, `${t.pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr: t.pr, at: d.now.toISOString(), text }));
  note({ kind: 'idle-branch-repaired', pr: t.pr, branch: t.branch, from: t.head, to: head, did });
  tellOwners(d, note, 1, `${t.pr}-${head.slice(0, 12)}.json`);
}
const OPEN_CHARS = 6000;   // not-policy: length of one comment
/** What a repair did not prove, on its pull request, in the body's own words: nobody is called by name and no mark is read as one. */
export function sayOpen(d: ConductorDeps, pr: number, goal: string, rest: string): void {
  const dir = join(d.dir, 'idle-untold'); mkdirSync(dir, { recursive: true });
  const all = rest.replace(/^REST: \S+ [—–-]+ /gmu, '').replace(/[@`<>[\]*~]/gu, ' ').replace(/\s+/gu, ' ').trim();
  const words = all.length > OPEN_CHARS ? `${all.slice(0, OPEN_CHARS)} … (${all.length - OPEN_CHARS} more characters are in the fleet's ledger, on the row of ${goal})` : all;
  writeFileSync(join(dir, `${pr}-${goal}-open.json`), JSON.stringify({ pr, at: d.now.toISOString(), text: `The repair of this pull request (${goal}) did not prove everything. Still open here, for the cell of this pull request: ${words}\n\nNo cell was made for it. A not-measured condition is not a proven one.` }));
}
/** The texts that GitHub did not take yet, the longest waiting first. */
export function tellOwners(d: ConductorDeps, note: Note, most = TELL_PER_ROUND, only?: string): void {
  const dir = join(d.dir, 'idle-untold');
  if (!existsSync(dir)) return;
  const rows = readdirSync(dir).filter(x => x.endsWith('.json') && (!only || x === only)).map(name => ({ name, ...JSON.parse(readFileSync(join(dir, name), 'utf8')) as { pr: number; at: string; text: string; tried?: string } }));
  // One that failed goes behind the others: three that GitHub never takes would else keep a fourth waiting until it is too old.
  for (const x of rows.sort((a, b) => (a.tried ?? a.at).localeCompare(b.tried ?? b.at)).slice(0, most)) {
    const late = +d.now - Date.parse(x.at) > TELL_HOURS * 3_600_000;
    let told = false;
    if (!late) try { told = d.ports.prComment?.(x.pr, x.text) ?? false; } catch { /* asked again in the next round */ }
    if (told || late) rmSync(join(dir, x.name), { force: true });
    else writeFileSync(join(dir, x.name), JSON.stringify({ pr: x.pr, at: x.at, text: x.text, tried: d.now.toISOString() }));
    if (told || late || only) note({ kind: told ? 'idle-owner-told' : late ? 'idle-owner-never-told' : 'idle-owner-not-told-yet', pr: x.pr });
  }
}
