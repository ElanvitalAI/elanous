// MISSION-AUTO-HARVEST (0.4.17 P0 · 대표 12-15 «클로드 손 없이도 착지 20 이상») — the pure half of the supervisor-mission harvest
// (policy graphs/policies/mission-harvest.yaml). A supervisor that launches an agent mission for a board cell registers it once
// (`eln fleet mission-harvest register` → one inbox line); the fleet conductor's harvest node adopts each line under its own lock and,
// when the mission ends, decides here: a live claim keeps the supervisor's harvest · no commits = «no change» · the mission's OWN
// commit already in main (MISSION-HARVEST-LANDED-BY-COMMIT: its head an ancestor of main, or its patch-id there — never the cell's
// merged PR) is not opened · else the branch ships (graph-nodes.ts shipPending · pregate · pass → hq-lane by priority) and a ship that
// cannot be made is raised to the registering seat as a stranded result.
// 세 얼굴: 관측 = the inbox line ⊕ conductor events `mission-harvest-*` / 판단 근거 = harvestVerdict (claim · ahead · the mission
//          commit against main) / 수복과 인계 = a bad inbox line is skipped with its reason (never adopted half) · the claim expires by
//          policy · an unshippable result is mailed to its seat (host · branch · commit).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface MissionHarvestPolicy {
  readonly verifyMinutes: number; readonly inbox: string; readonly base: string; readonly claimMin: number; readonly landedScan: number;
  readonly title: string; readonly laneNote: string; readonly evidenceLine: string; readonly p0Priorities: readonly string[];
  /** pass ticks a GREEN mission PR keeps retrying its hq-lane line ⊕ cell evidence before it is left to a person */
  readonly passRetryMax: number;
  /** C2: relaunch once on the other provider when the mission's last body try shows the provider never worked */
  readonly relaunch: { readonly max: number; readonly swap: Readonly<Record<string, string>>; readonly startClasses: readonly string[] };
}

export function parseMissionHarvestPolicy(doc: unknown): MissionHarvestPolicy {
  const d = (doc ?? {}) as Record<string, unknown>;
  const s = (k: string): string => { const v = d[k]; if (typeof v !== 'string' || !v.trim()) throw new Error(`mission-harvest policy: ${k} must be a non-empty string`); return v; };
  const n = (k: string): number => { const v = d[k]; if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0) throw new Error(`mission-harvest policy: ${k} must be a positive integer`); return v; };
  const p0 = d.p0_priorities;
  if (!Array.isArray(p0) || !p0.length || p0.some(x => typeof x !== 'string' || !x)) throw new Error('mission-harvest policy: p0_priorities must be a non-empty string list');
  if (d.schema !== 1) throw new Error('mission-harvest policy: schema must be 1');
  const r = (d.relaunch ?? {}) as Record<string, unknown>;
  const sc = r.start_classes;
  if (!Array.isArray(sc) || !sc.length || sc.some(x => typeof x !== 'string' || !x)) throw new Error('mission-harvest policy: relaunch.start_classes must be a non-empty word list');
  const swap = r.swap as Record<string, unknown> | undefined;
  if (!swap || typeof swap !== 'object' || !Object.values(swap).length || Object.values(swap).some(x => typeof x !== 'string' || !x)) throw new Error('mission-harvest policy: relaunch.swap must map a provider to the other');
  if (typeof r.max !== 'number' || !Number.isSafeInteger(r.max) || r.max < 0) throw new Error('mission-harvest policy: relaunch.max must be a non-negative integer');
  return { verifyMinutes: Math.min(30, Math.max(1, n('verify_minutes'))), inbox: s('inbox'), base: s('base'), claimMin: n('claim_min'), landedScan: n('landed_scan'), title: s('title'),
    laneNote: s('lane_note'), evidenceLine: s('evidence_line'), p0Priorities: p0 as string[], passRetryMax: n('pass_retry_max'),
    relaunch: { max: r.max, swap: swap as Record<string, string>, startClasses: sc as string[] } };
}

export const missionHarvestPolicyPath = (): string => new URL('../../../graphs/policies/mission-harvest.yaml', import.meta.url).pathname;
export const loadMissionHarvestPolicy = (path = missionHarvestPolicyPath()): MissionHarvestPolicy => parseMissionHarvestPolicy(parseYaml(readFileSync(path, 'utf8')));

/** One supervisor mission the conductor harvests: where it runs, the cell it builds, and the branch it commits on. */
export interface MissionRegistration {
  readonly missionId: string; readonly host: string; readonly cell: string; readonly version: string; readonly priority: string;
  readonly title: string; readonly branch: string; readonly checkout: string; readonly base: string; readonly seat: string;
  /** the supervisor keeps the harvest until `at` + claim_min (registering again renews it) */
  readonly claim: boolean; readonly at: string;
  /** MISSION-HARVEST-LANDED-BY-COMMIT E1: the goal the mission builds when it is not the cell (a launcher that fell back to another
   *  cell) — named on its PR and on every harvest event beside the cell */
  readonly goal?: string;
  /** The actual authored goal text, when supplied by the launcher. */
  readonly goalText?: string;
  /** Reason explicitly supplied when another host already registered this branch. */
  readonly duplicateOverrideReason?: string;
}

const MISSION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const WORD = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PATH = /^~?[A-Za-z0-9._/-]+$/;

/** Why a registration cannot be adopted · null = well-formed (the shapes the ssh / git / gh steps accept, nothing else). */
export function registrationRefusal(r: Partial<MissionRegistration>): string | null {
  if (!r.missionId || !MISSION_ID.test(r.missionId)) return 'missionId must be a mission uuid';
  if (!r.host || !WORD.test(r.host)) return 'host must be one word';
  if (!r.cell || !WORD.test(r.cell)) return 'cell must be a board cell id';
  if (!r.version || !WORD.test(r.version)) return 'version must name the board';
  for (const [k, v] of [['branch', r.branch], ['base', r.base]] as const) if (!v || !REF.test(v) || v.includes('..')) return `${k} must be a git ref`;
  if (!r.checkout || !PATH.test(r.checkout) || r.checkout.includes('..')) return 'checkout must be a path on the host';
  if (!r.seat || !WORD.test(r.seat)) return 'seat must be one word';
  if (r.goal !== undefined && (typeof r.goal !== 'string' || !WORD.test(r.goal))) return 'goal must be a goal id';
  if (r.goalText !== undefined && typeof r.goalText !== 'string') return 'goal text must be a string';
  if (r.duplicateOverrideReason !== undefined && (typeof r.duplicateOverrideReason !== 'string' || !r.duplicateOverrideReason.trim())) return 'duplicate override requires a nonblank reason';
  if (typeof r.title !== 'string' || typeof r.priority !== 'string') return 'title and priority are the board cell fields';
  return null;
}

/** The register door: one inbox line (append-only — the harvest node adopts it under the conductor lock, so no ledger race). */
export function registerSupervisorMission(dir: string, policy: MissionHarvestPolicy, input: Omit<MissionRegistration, 'at'>, now: Date): { ok: true; line: MissionRegistration } | { ok: false; why: string } {
  const why = registrationRefusal(input);
  if (why) return { ok: false, why };
  const line: MissionRegistration = { ...input, title: input.title.replace(/\s+/g, ' ').trim().slice(0, 160), at: now.toISOString() };
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, policy.inbox), `${JSON.stringify(line)}\n`);
  return { ok: true, line };
}

/** Inbox lines after byte `offset` → the well-formed registrations, the refused ones (with why) and the new offset. */
export function readMissionInbox(dir: string, policy: MissionHarvestPolicy, offset: number): { rows: MissionRegistration[]; refused: Array<{ line: string; why: string }>; offset: number } {
  const file = join(dir, policy.inbox);
  if (!existsSync(file)) return { rows: [], refused: [], offset: 0 };
  return parseMissionInbox(readFileSync(file), offset);
}

/** Parse one snapshot; callers that require a complete ledger can reject a partial final line. */
export function parseMissionInbox(buf: Buffer, offset: number): { rows: MissionRegistration[]; refused: Array<{ line: string; why: string }>; offset: number } {
  const from = offset > buf.length ? 0 : offset;   // a rotated inbox starts again
  const text = buf.subarray(from).toString('utf8');
  const end = text.lastIndexOf('\n');
  if (end < 0) return { rows: [], refused: [], offset: from };
  const rows: MissionRegistration[] = []; const refused: Array<{ line: string; why: string }> = [];
  for (const raw of text.slice(0, end).split('\n').filter(l => l.trim())) {
    let r: Partial<MissionRegistration>;
    try { r = JSON.parse(raw) as Partial<MissionRegistration>; } catch { refused.push({ line: raw.slice(0, 160), why: 'not JSON' }); continue; }
    const why = registrationRefusal(r) ?? (typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) ? null : 'at must be a time');
    if (why) refused.push({ line: raw.slice(0, 160), why }); else rows.push(r as MissionRegistration);
  }
  return { rows, refused, offset: from + Buffer.byteLength(text.slice(0, end + 1)) };
}

/** The PR number of the newest main subject that names `cell` as a whole id (`[OP] CELL — … (#N)`) · null = never landed.
 *  MISSION-HARVEST-LANDED-BY-COMMIT: an observation on the harvest events only (`cellPr`) — never the proof that a mission landed. */
export function landedPrOf(subjects: readonly string[], cell: string): number | null {
  const esc = cell.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const names = new RegExp(`(?:^|[^A-Za-z0-9-])${esc}(?:[^A-Za-z0-9-]|$)`);
  for (const s of subjects) {
    const pr = /\(#(\d+)\)\s*$/.exec(s)?.[1];
    if (pr && names.test(s.replace(/\(#\d+\)\s*$/, ''))) return Number(pr);
  }
  return null;
}

/** E1: a supervisor that registered with --claim keeps the harvest until its claim runs out (registering again renews it). */
export const claimHolds = (claimUntil: string | undefined, now: Date): boolean => !!claimUntil && Date.parse(claimUntil) > now.getTime();

/** MISSION-HARVEST-LANDED-BY-COMMIT: where the mission's own work stands against main. `landed` only when its head is an ancestor of
 *  main, or main holds a commit whose VERBATIM patch-id (whitespace kept — #46776 r1: «hello world» vs «helloworld» is a different
 *  change) equals the mission's: its whole diff since the fork, or every one of its commits · `main` = the main commit that carries it
 *  (null when only its commits were matched one by one) · `pr` = that commit's squash number.
 *  A merged PR of its cell is never this proof (12-16 01:55 KST: mission 47735931's commit fd1fe713 was dropped because the cell's
 *  #46681 — merged before the mission ran — was read as its landing). */
export type MissionInMain =
  | { readonly landed: true; readonly via: 'ancestor' | 'patch-id'; readonly main: string | null; readonly pr: number | null }
  | { readonly landed: false; readonly missing: number };

export type HarvestVerdict = { readonly verdict: 'no-change' } | ({ readonly verdict: 'landed' } & Omit<Extract<MissionInMain, { landed: true }>, 'landed'>) | { readonly verdict: 'ship' };

/** An ended, unclaimed mission: E1 no commits = no PR («no change») · the mission's own commit in main = not opened · else C1 ship
 *  (a cell that already has a merged PR ships too — its PR is not this mission's work). */
export function harvestVerdict(i: { readonly ahead: number; readonly inMain: MissionInMain | null }): HarvestVerdict {
  if (i.ahead <= 0) return { verdict: 'no-change' };
  if (i.inMain?.landed) return { verdict: 'landed', via: i.inMain.via, main: i.inMain.main, pr: i.inMain.pr };
  return { verdict: 'ship' };
}

const SHA40 = /^[0-9a-f]{40}$/;

/** Include first-parent merge changes: conflict resolutions may contain unique mission work. */
export function missionCommitLogArgs(base: string, head: string): string[] {
  return ['log', '-p', '--diff-merges=first-parent', '--no-color', '--no-ext-diff', `${base}..${head}`];
}
/** Rule 3: the raw git answers of one landing read → MissionInMain, every answer shape-checked first (a malformed answer is an error —
 *  never «landed», never «not landed»; the harvest reads again next tick). Every patch-id is `git patch-id --verbatim` (whitespace
 *  kept · `--stable` and `git cherry` strip it and would call a whitespace-different change landed).
 *    ancestor       `git merge-base --is-ancestor <head> <main>` exited 0
 *    missionPatch   `git diff <fork> <head> | git patch-id --verbatim` — one «<patch-id> <zero id>» line (none = an empty diff)
 *    missionCommits `git log -p --diff-merges=first-parent <fork>..<head> | git patch-id --verbatim` — «<patch-id> <commit>» per mission commit
 *    mainPatches    `git log --first-parent -p <fork>..<main> | git patch-id --verbatim` — «<patch-id> <commit>» lines
 *    mainSubjects   `git log --first-parent --format='%H %s' <fork>..<main>` — the squash number of the matching main commit */
export function missionInMainOf(i: { readonly head: string; readonly ancestor: boolean; readonly missionPatch: string; readonly missionCommits: string;
  readonly mainPatches: string; readonly mainSubjects: string }): MissionInMain | { error: string } {
  if (!SHA40.test(i.head)) return { error: 'landing read: the head is not a commit' };
  if (i.ancestor) return { landed: true, via: 'ancestor', main: i.head, pr: null };
  const lines = (t: string): string[] => t.split('\n').map(x => x.trim()).filter(Boolean);
  const pair = (l: string): [string, string] | null => { const [a, b, ...rest] = l.split(' '); return a && b && !rest.length && SHA40.test(a) && SHA40.test(b) ? [a, b] : null; };
  const pairs = (t: string): Array<[string, string]> | null => { const ps = lines(t).map(pair); return ps.some(x => x === null) ? null : ps as Array<[string, string]>; };
  const mission = pairs(i.missionPatch);
  if (!mission || mission.length > 1) return { error: 'landing read: the mission patch-id is not one «<patch-id> <id>» line' };
  const commits = pairs(i.missionCommits);
  if (!commits) return { error: 'landing read: a mission commit patch-id line is not «<patch-id> <commit>»' };
  const main = pairs(i.mainPatches);
  if (!main) return { error: 'landing read: a main patch-id line is not «<patch-id> <commit>»' };
  const subjects = lines(i.mainSubjects);
  if (subjects.some(l => !SHA40.test(l.slice(0, 40)) || (l.length > 40 && l[40] !== ' '))) return { error: 'landing read: a main subject line does not start with its commit' };
  const twin = mission[0] ? main.find(x => x[0] === mission[0]![0])?.[1] ?? null : null;
  if (twin) {
    const subject = subjects.find(l => l.startsWith(twin)) ?? '';
    const pr = /\(#(\d+)\)\s*$/.exec(subject)?.[1];
    return { landed: true, via: 'patch-id', main: twin, pr: pr ? Number(pr) : null };
  }
  // one by one: every mission commit with a change has its verbatim twin in main (landed as separate PRs) · a mission with no change
  // in any commit is not «landed» — it ships and its reviewer sees the empty diff
  const inMain = new Set(main.map(x => x[0]));
  const missing = commits.filter(x => !inMain.has(x[0])).length;
  return commits.length && !missing ? { landed: true, via: 'patch-id', main: null, pr: null } : { landed: false, missing };
}

// ── the three rules (#46686 r1 · one table test: mission-harvest-rules.test.ts) ─────────────────────────────────────────────
//   judgment input = structural signals only · write state = bound to the head it was written for · external answer = shape first

/** One body try of a mission as `eln mission status --json` reports it (the worker's own record: mission-out.ts appendTry). */
export interface MissionTry { readonly body: string; readonly class: string; readonly why: string; readonly items?: number | null; readonly output?: boolean; readonly code?: number | null }

/** Rule 3: the `tried` field of a status answer → the tries, each checked for its shape · anything malformed = [] (nothing judged). */
export function missionTriesOf(raw: unknown): MissionTry[] {
  if (!Array.isArray(raw)) return [];
  const ok = (t: unknown): t is MissionTry => {
    if (!t || typeof t !== 'object') return false;
    const x = t as Record<string, unknown>;
    return typeof x.body === 'string' && typeof x.class === 'string' && typeof x.why === 'string'
      && (x.items === undefined || x.items === null || (typeof x.items === 'number' && Number.isSafeInteger(x.items) && x.items >= 0))
      && (x.output === undefined || typeof x.output === 'boolean') && (x.code === undefined || x.code === null || Number.isSafeInteger(x.code));
  };
  return raw.every(ok) ? raw as MissionTry[] : [];
}

/** Rule 1 (C2): an ended mission whose provider never worked, read from its LAST body try only — the mission failed ⊕ that body wrote no
 *  result file ⊕ (it failed to start: a start class · or it produced zero provider items). The provider is that try's body (never the
 *  asked agent, never words in a log). → the fault and — while relaunches are left and the body has another — where to relaunch. */
export function relaunchVerdict(i: { readonly status: string; readonly tried: readonly MissionTry[]; readonly relaunches: number }, policy: MissionHarvestPolicy):
  { readonly why: 'start-failed' | 'zero-turn'; readonly from: string; readonly to: string | null; readonly reason: string } | null {
  const last = i.tried.at(-1);
  if (i.status !== 'failed' || !last || last.output !== false) return null;
  const why = policy.relaunch.startClasses.includes(last.class) ? 'start-failed' : last.items === 0 ? 'zero-turn' : null;
  if (!why) return null;
  const other = policy.relaunch.swap[last.body] ?? null;
  return { why, from: last.body, to: other && i.relaunches < policy.relaunch.max ? other : null, reason: last.why };
}

/** Rule 2: what a GREEN mission PR still has to write at `head` — the written marks count only for the head they were written for
 *  (a new head writes its lane line and its evidence again). */
export function pendingLaneWrites(lane: { readonly head?: string; readonly queued?: true; readonly evidenced?: true }, head: string): { readonly lane: boolean; readonly evidence: boolean; readonly reset: boolean } {
  const reset = lane.head !== head;
  return { lane: reset || !lane.queued, evidence: reset || !lane.evidenced, reset };
}

/** Rule 3: a `gh pr list --json number` answer → the open PR number · null = none · error = the call failed or the answer is not a list
 *  of PRs (never read as «none»). */
export function openPrNumberOf(ok: boolean, stdout: string, stderr = ''): number | null | { error: string } {
  if (!ok) return { error: `gh pr list: ${stderr.trim().slice(-160) || 'failed'}` };
  let rows: unknown;
  try { rows = JSON.parse(stdout); } catch { return { error: 'gh pr list: answer is not JSON' }; }
  if (!Array.isArray(rows)) return { error: 'gh pr list: answer is not a PR list' };
  if (!rows.length) return null;
  const n = (rows[0] as { number?: unknown } | null)?.number;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : { error: 'gh pr list: a PR row without a PR number' };
}

/** `{name}` → vars[name] (an unknown name stays as written). */
export const fillHarvest = (template: string, vars: Readonly<Record<string, string | number>>): string =>
  template.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all));

/** The hq-lane class of a board priority: p0 rides first. */
export const lanePriority = (priority: string, policy: MissionHarvestPolicy): 'p0' | 'p1' =>
  policy.p0Priorities.includes(priority.trim().toUpperCase()) ? 'p0' : 'p1';

/** Structured final line only: prose, another cell's RESULT and ambiguous duplicates are never authority. */
export type MissionResult =
  | { kind: 'pr'; pr: number; head: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'already-done' }
  | { kind: 'invalid'; reason: string };
export function parseMissionResult(summary: string, goal: string): MissionResult | null {
  const lines = summary.split(/\r?\n/).filter(line => line.startsWith('RESULT:'));
  if (!lines.length) return null; // Older missions still use branch-based harvest.
  if (lines.length !== 1) return { kind: 'invalid', reason: 'Multiple RESULT lines' };
  const prefix = `RESULT: ${goal} `;
  if (!lines[0]!.startsWith(prefix)) return { kind: 'invalid', reason: 'RESULT goal does not match registration' };
  const value = lines[0]!.slice(prefix.length).trim();
  const pr = /^pr=([1-9][0-9]*) head=([0-9a-f]{7,40})$/.exec(value);
  if (pr && Number.isSafeInteger(Number(pr[1]))) return { kind: 'pr', pr: Number(pr[1]), head: pr[2]! };
  if (value === 'already-done') return { kind: 'already-done' };
  if (value.startsWith('blocked=') && value.slice(8).trim()) return { kind: 'blocked', reason: value.slice(8).trim() };
  return { kind: 'invalid', reason: 'Malformed RESULT line' };
}
