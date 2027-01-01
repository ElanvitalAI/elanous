// kit/landing-audit/live — one audit on a state root: read the two ledgers' tail ⊕ the previous audit rows ⊕ receiver liveness,
// run every act and succession row through the `eln` commands in one child process (acts-run.ts), record each rc on the same row,
// append one audit row to <state>/elan/organs/op/landing-audit.jsonl and print `{outcome, result}` (graph cmd node contract).
// Live by default (no shadow mode). `--plan` prints the audit without running acts (a person reading it, never the trigger).
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { noticeExpiries, type ExpiryMail } from '../ops-values/expiry-notice.js';
import { dirname, join } from 'node:path';
import { mainLandRates, oldHoldActs } from './observations.js';
import type { OutputIo } from '../stage-capacity/output.js';
import { liveLandRepo } from '../../land-graph/land-repo.js';
import { cardAssignments, cardKey, healOwnerlessCards } from '../immune/card-ownerless.js';
import { pipelineBoard } from '../stage-capacity/live.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { noteRepairWake } from '../smart-merge/repair-lane.js';
import { readOpenPrSnapshotFile } from '../gh-governor/open-pr-snapshot.js';
import { liveIncidentIo, msgStoreMail } from '../incident/live.js';
import { raise, resolve, type IncidentIo } from '../incident/index.js';
import { readRepairRows } from '../smart-merge/repair-lane.js';
import { doorKey, heldBack, NO_ANSWER, openAsks, readAnswers, scopeSilentDoors, settleActs, STOPPED, type Door } from './doors.js';
import { NOT_REACHED, oneProcessRunner, type ActsRunner } from './acts-run.js';
import { waitDoors } from './waits.js';
import { toldWithoutRepair } from './told.js';
import { actedPrsSince, actResultOf, auditLanding, candidateRows, consecutiveDoorFailures, loadAuditPolicy, refusalRows, WINDOW_MS, type AuditPolicy, type AuditRow, type ObservedReceiver, type RepairResult } from './index.js';

export const auditPath = (stateRoot: string): string => join(stateRoot, 'elan', 'organs', 'op', 'landing-audit.jsonl');

export function readAudits(stateRoot: string): AuditRow[] {
  const p = auditPath(stateRoot);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(l => l.trim()).flatMap(l => { try { return [JSON.parse(l) as AuditRow]; } catch { return []; } });
}

const MIN = 60_000; // not-policy: unit conversion
const atMs = (v: unknown): number => (typeof v === 'number' ? v : Date.parse(String(v ?? '')));

/** COS liveness through steward-mail's tick time (<state>/loop-agents/steward-mail/last-tick.json `at` / mtime) ⊕ its capacity
 *  heartbeat (<state>/cos/inspection.json · graphs/ops/cos-capacity.yaml), never the last line of cos/intake.jsonl;
 *  prescription still comes from routed intake rows in <state>/cos/intake.jsonl inside the window.
 *  OP through its ceo ticks (<state>/elan/organs/op/ceo-ticks.jsonl) — no file yet = «not-landed» (the member is not built), never «unobserved». */
export function observeLedgerReceivers(stateRoot: string, nowMs: number, windowMin: number, tailBytes: number): Record<string, ObservedReceiver> {
  const out: Record<string, ObservedReceiver> = {};
  const from = nowMs - windowMin * MIN;
  const cos = join(stateRoot, 'cos', 'intake.jsonl');
  const tick = join(stateRoot, 'loop-agents', 'steward-mail', 'last-tick.json');
  const beat = join(stateRoot, 'cos', 'inspection.json');
  const tickAt = (() => {
    if (!existsSync(tick)) return -Infinity;
    try {
      const parsed = JSON.parse(readFileSync(tick, 'utf8')) as { at?: unknown };
      const t = atMs(parsed?.at);
      if (Number.isFinite(t)) return t;
    } catch { /* fall back to mtime */ }
    return statSync(tick).mtimeMs;
  })();
  const beatAt = existsSync(beat) ? statSync(beat).mtimeMs : -Infinity;
  const livenessAt = Number.isFinite(tickAt) ? tickAt : beatAt;
  const rows = existsSync(cos) ? (readTailRows(cos, tailBytes) as Record<string, unknown>[]) : [];
  const prescription = rows.some(r => { const t = atMs(r.decidedAt ?? r.at); return t >= from && t <= nowMs && typeof r.owner === 'string' && !!r.owner; });
  if (!Number.isFinite(livenessAt)) {
    out.COS = { state: 'not-landed', ledger: 'cos/intake.jsonl', ageMin: null, prescription };
  } else {
    const ageMin = Math.max(0, (nowMs - livenessAt) / MIN);
    out.COS = { state: ageMin <= windowMin ? 'up' : 'down', ledger: 'cos/intake.jsonl', ageMin: Math.round(ageMin), prescription };
  }
  const op = join(dirname(auditPath(stateRoot)), 'ceo-ticks.jsonl');
  if (!existsSync(op)) out.OP = { state: 'not-landed', ledger: 'elan/organs/op/ceo-ticks.jsonl', ageMin: null };
  else {
    const ageMin = (nowMs - statSync(op).mtimeMs) / MIN;
    out.OP = { state: ageMin <= windowMin ? 'up' : 'down', ledger: 'elan/organs/op/ceo-ticks.jsonl', ageMin: Math.round(ageMin) };
  }
  return out;
}

/** {branch} of an act = the branch of ITS PR, at the audited head — one `git ls-remote` per audit (never the GitHub API) for every branch and
 *  the acts' pull refs. The PR is found by its own pull ref, never by «some branch with this tip»: two branches can share a tip. `nameOf` =
 *  the PR's branch name (the landing tick's open-PR list) · without a name one branch at the tip is the PR's, several are not guessed.
 *  12-22: the audit asked its own code folder, a package folder without a remote in an installed copy, so every PR was «no branch». */
export function prBranchAt(repoDir: string, prs: readonly number[], timeoutMs: number, nameOf: (pr: number) => string | null): (pr: number, head: string) => { branch: string } | { why: string } {
  const tips = new Map<string, string>(); const heads = new Map<string, string[]>(); let unread: string | null = null;
  if (prs.length) try {
    const out = execFileSync('git', ['ls-remote', 'origin', 'refs/heads/*', ...new Set(prs.map(pr => `refs/pull/${pr}/head`))], { cwd: repoDir, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] }); // not-policy: ~30k heads ≈ 3 MB
    for (const l of out.split('\n')) {
      const [sha, ref] = l.split('\t');
      if (!sha || !ref) continue;
      tips.set(ref, sha);
      if (ref.startsWith('refs/heads/')) heads.set(sha, [...heads.get(sha) ?? [], ref.slice('refs/heads/'.length)]);
    }
  } catch (e) { unread = `branch-unread: ${repoDir} · ${String((e as { stderr?: string }).stderr || (e as Error).message).trim().split('\n')[0]}`.slice(0, 240); }
  return (pr, head) => {
    if (unread) return { why: unread };       // unreadable says nothing about the branch
    const short = head.slice(0, 12); const name = nameOf(pr); const named = name ? tips.get(`refs/heads/${name}`) : undefined;
    const now = named ?? tips.get(`refs/pull/${pr}/head`);   // GitHub moves the pull ref a moment after the branch
    if (!now) return { why: `branch-unknown: #${pr} has no pull ref` };
    if (now !== head) return { why: `head-moved: #${pr} is now at ${now.slice(0, 12)}, not ${short}` };
    if (name) return named ? { branch: name } : { why: `branch-unknown: ${name} of #${pr} is gone` };
    const at = heads.get(head) ?? [];
    return at.length === 1 ? { branch: at[0]! } : { why: at.length ? `branch-ambiguous: ${at.length} branches at ${short} and no name for #${pr}` : `branch-unknown: no remote branch at ${short}` };
  };
}

function wakeRepairLane(stateRoot: string, pr: number | null, head: string | null, at: string): { rc: number | null; out: string } {
  if (pr === null || !head) return { rc: null, out: 'head-unknown: no head to wake repair-lane' };
  try {
    const written = noteRepairWake(stateRoot, { pr, head, at, requested: true });
    return { rc: 0, out: written ? 'repair-wake.json: queued' : 'repair-wake.json: already queued' };
  } catch (e) {
    return { rc: 1, out: `repair-wake.json failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}` };
  }
}

const LOOK_BACK = 24 * 60 * MIN; // not-policy: a repair request older than a day is another head's story
/** What the repair lane did with the PRs earlier audits asked for · a request too young for an answer stays open for the next audit. */
function repairResults(stateRoot: string, prev: readonly AuditRow[], nowMs: number, waitMs: number): RepairResult[] {
  const asks = openAsks(prev, nowMs - LOOK_BACK);
  if (!asks.length) return [];
  const rows = readRepairRows(stateRoot).filter(r => !r.synthetic);
  const unanswered = new Set(prev.flatMap(a => (a.results ?? []).filter(r => r.result === NO_ANSWER).map(r => `${r.pr}@${r.head}@${r.asked_at}`)));
  return asks.flatMap(a => {
    const row = rows.filter(r => r.pr === a.pr && r.head === a.head && Date.parse(r.at) >= Date.parse(a.at)).at(-1);
    if (!row && (nowMs - Date.parse(a.at) < waitMs || unanswered.has(`${a.pr}@${a.head}@${a.at}`))) return [];
    return [{ pr: a.pr, head: a.head, asked_at: a.at, result: row?.result ?? NO_ANSWER, why: (row?.why ?? 'the lane wrote no row on this head').split('\n')[0]!.slice(0, 200) }];
  });
}

export type ActRunner = (argv: readonly string[], timeoutMs: number) => { rc: number | null; out: string };

export async function installedRunner(): Promise<ActRunner> {
  const { spawnElanousSync } = await import('../../instance/spawn-elanous.js');
  return (argv, timeoutMs) => {
    const r = spawnElanousSync(argv, { executable: 'eln', encoding: 'utf8', timeout: timeoutMs });
    return { rc: r.status, out: `${String(r.stdout ?? '')}${String(r.stderr ?? '')}`.trim().split('\n').slice(-2).join(' · ').slice(0, 240) };
  };
}

export interface RunAuditOptions {
  readonly stateRoot: string; readonly nowMs: number; readonly run: ActRunner | null; readonly policy?: AuditPolicy;
  readonly output?: Pick<OutputIo, 'git'>;
  /** every act of the audit in one call (acts-run.ts) · absent = `run`, one at a time */
  readonly runAll?: (budgetMs: number) => ActsRunner;
  /** head → its remote branch (default: prBranchAt on `repoDir`) */
  readonly branchOf?: (head: string) => string | null;
  /** the repository `git ls-remote` runs in (default: the land doors' repository, never this code's own folder) */
  readonly repoDir?: string;
  /** where a stopped door is raised (default: the live incident ledger) */
  readonly incidents?: IncidentIo | null;
  /** the request to the owner of an operating value that is about to go back to less (default: the live mail store) */
  readonly expiryMail?: ExpiryMail;
}

/** One line an hour of the operating values that end or ended. It never stops the audit. */
function opsExpiry(o: RunAuditOptions): Pick<AuditRow, 'ops_expiry'> {
  try {
    const { lines } = noticeExpiries(o.stateRoot, new Date(o.nowMs), o.expiryMail ?? ((key, to, body, deadlineAt, informational, urgent) => {
      const post = msgStoreMail('LANDING-AUDIT');
      return informational ? post.accept(key, to, body) != null : post.accept(key, to, body, { actionRequired: true, deadlineAt, ...(urgent ? { priority: 1 } : {}) }) != null;
    }));
    return lines.length ? { ops_expiry: lines } : {};
  } catch (error) { return { ops_expiry: { error: String(error).slice(0, 300) } }; }
}

const auditRepo = (o: RunAuditOptions) => { const r = o.repoDir ? { root: o.repoDir, slug: null } : liveLandRepo(); return { slug: r.slug, root: r.root ?? join(import.meta.dir, '../../..') }; };
const openPrs = (o: RunAuditOptions) => { const r = auditRepo(o); return readOpenPrSnapshotFile(o.stateRoot, { slug: r.slug, cwd: r.root })?.prs ?? null; };

function liveBranches(o: RunAuditOptions, prs: readonly number[], timeoutMs: number): ReturnType<typeof prBranchAt> {
  const { root } = auditRepo(o);
  let names: Map<number, string> | null = null;
  const nameOf = (pr: number): string | null => {
    names ??= new Map((openPrs(o) ?? []).flatMap(p => (p.headRefName && !p.isCrossRepository ? [[p.number, p.headRefName] as const] : [])));
    return names.get(pr) ?? null;
  };
  return prBranchAt(root, prs, timeoutMs, nameOf);
}

export function runAudit(o: RunAuditOptions): AuditRow | { reason: string } {
  let policy: AuditPolicy;
  try { policy = o.policy ?? loadAuditPolicy(); } catch (e) { return { reason: `policy-unreadable: ${(e as Error).message}` }; }
  const lg = join(o.stateRoot, 'land-graph');
  const trainPath = join(lg, 'train.jsonl'); const ledgerPath = join(lg, 'ledger.jsonl');
  if (!existsSync(trainPath) && !existsSync(ledgerPath)) return { reason: 'ledger-absent' };
  let pipeline = pipelineBoard(o.stateRoot, o.nowMs);
  const tail = (p: string) => (existsSync(p) ? readTailRows(p, policy.tail_bytes) : []);
  const trainRows = tail(trainPath); let ledgerRows = tail(ledgerPath);
  if (o.run) healOwnerlessCards(o.stateRoot, ledgerRows, o.nowMs, o.run, policy.act_timeout_ms);
  const assigned = new Set(cardAssignments(o.stateRoot).map(r => r.key));
  ledgerRows = ledgerRows.filter(r => r.event !== 'card' || !assigned.has(cardKey(r)));
  const { rows, excluded } = candidateRows(refusalRows(trainRows, ledgerRows, o.nowMs - WINDOW_MS(policy), o.nowMs + 1), trainRows, ledgerRows, policy);
  const map = loadLiaisonMap();
  const prev = readAudits(o.stateRoot);
  const lastAt = prev.length ? Date.parse(prev[prev.length - 1]!.at) : NaN;
  const landsPerHour = mainLandRates(o.nowMs, policy, o.output);
  if (pipeline) pipeline = { ...pipeline, stages: pipeline.stages.map(stage => {
    if (stage.id !== 'land') return stage;
    const value = landsPerHour && landsPerHour.unknown === 0 ? landsPerHour.train : null;
    const below = value === null || stage.target === null ? null : value < stage.target;
    return { ...stage, label: 'Land (train)', value, throughputPerHour: value, below,
      red: below === false ? false : below === null || stage.queue === null || stage.queueNeed === null ? null : stage.queue >= stage.queueNeed,
      starved: below === true && stage.queue === 0,
      why: landsPerHour ? `Main lands/h: ${landsPerHour.total}; train ${landsPerHour.train}; hand ${landsPerHour.hand}; unknown ${landsPerHour.unknown}. Train lane target only.` : 'Main history unreadable; train lane unmeasured.' };
  }) };
  const results = repairResults(o.stateRoot, prev, o.nowMs, WINDOW_MS(policy) / 2);
  const open = policy.told ? openPrs(o) : null;
  const told = policy.told ? { told: toldWithoutRepair(o.stateRoot, o.nowMs, policy.told, open && new Set(open.map(p => p.number))) } : {};
  const audit = { pipeline, landsPerHour, ...told, ...auditLanding({
    rows, excluded, results, waits: waitDoors([...trainRows, ...ledgerRows], o.nowMs, WINDOW_MS(policy), policy.waits), prev, nowMs: o.nowMs, policy,
    observed: observeLedgerReceivers(o.stateRoot, o.nowMs, policy.window_min, policy.tail_bytes),
    ...(Number.isFinite(lastAt) ? { actedPrs: actedPrsSince(trainRows, ledgerRows, lastAt) } : {}),
    upOf: a => map?.actors.get(a)?.up ?? null,
    tickAgeMin: a => {
      const r = policy.receivers[a];
      if (!r) return null;
      const p = join(o.stateRoot, 'loop-agents', r.agent, r.tick_file);
      return existsSync(p) ? (o.nowMs - statSync(p).mtimeMs) / 60_000 : null; // not-policy: unit conversion
    },
  }) };
  audit.acts = [...audit.acts, ...oldHoldActs(o.stateRoot, o.nowMs, policy, prev)];
  // {branch}: resolved per act · unknown = skipped and recorded (rc null · why), never run without it
  // a door that failed the last audits for one cause is not knocked on again, but for its probe — doors.ts
  const before = prev.at(-1)?.doors ?? [];
  const scoped = scopeSilentDoors(before, audit.acts, o.nowMs, policy.door_stop);
  const answered = scopeSilentDoors(readAnswers(scoped, results, o.nowMs, policy.door_stop), audit.acts, o.nowMs, policy.door_stop);
  const skipped = new Set<object>();
  for (const [a, d] of heldBack(answered, audit.acts, o.nowMs, policy.door_stop)) { a.rc = null; a.out = `${STOPPED}: ${d.cause} ×${d.times}`; skipped.add(a); }
  const wanted = audit.acts.filter(a => !skipped.has(a) && a.argv.includes('{branch}'));
  const find = o.branchOf ? null : liveBranches(o, wanted.flatMap(a => (a.pr === null ? [] : [a.pr])), policy.act_timeout_ms);
  for (const a of wanted) {
    let given: string | null | undefined = null;
    let err: string | null = null;
    try { given = a.head ? o.branchOf?.(a.head) : null; }
    catch (error) { err = `branch-unreadable: ${String(error)}`; }
    const at = given ? { branch: given } : err ? { why: err } : find && a.pr !== null && a.head ? find(a.pr, a.head) : { why: `branch-unknown: no remote branch at ${(a.head ?? '').slice(0, 12) || 'no head'}` };
    if ('branch' in at) (a as { argv: readonly string[] }).argv = a.argv.map(x => (x === '{branch}' ? at.branch : x));
    else { a.rc = null; a.out = at.why; skipped.add(a); }
  }
  if (o.run) {
    for (const a of audit.acts) {
      if (!skipped.has(a) && a.act === 'repair-one' && a.argv[0] === 'repair-wake') {
        const r = wakeRepairLane(o.stateRoot, a.pr, a.head, audit.at);
        a.rc = r.rc; a.out = r.out;
      }
    }
    const one = o.run; const tried = audit.acts.filter(a => !skipped.has(a) && !(a.act === 'repair-one' && a.argv[0] === 'repair-wake'));
    const all: ActsRunner = o.runAll?.(policy.acts_budget_ms) ?? ((argvs, ms) => argvs.map(argv => one(argv, ms)));
    const got = all([...audit.succession, ...tried].map(a => a.argv), policy.act_timeout_ms); // who takes over comes first: there are at most a few
    for (const [i, x] of audit.succession.entries()) x.rc = got[i]?.rc;
    for (const [i, a] of tried.entries()) { const r = got[audit.succession.length + i]; if (r) Object.assign(a, r); else a.out = NOT_REACHED; }
    for (const a of audit.acts) a.result = actResultOf(a.rc);
    const repeated = consecutiveDoorFailures(prev, audit.acts, policy.door_fail_escalate_after ?? 0);
    if (repeated.length) {
      const lines = repeated.map(d => `문 ${d.act} ${d.count}번 연속 처방 못 함${d.lastOut ? ` (${d.lastOut})` : ''} — 사람 확인 필요`);
      const notices = [...(audit.notices ?? [])];
      for (const why of lines) notices.push({ to: policy.escalate_to, why });
      (audit as { notices?: readonly { readonly to: string; readonly why: string }[] }).notices = notices;
      if (!audit.escalate) (audit as { escalate: { readonly to: string; readonly why: string } | null }).escalate = { to: policy.escalate_to, why: lines.join(' · ') };
    }
    const doors = settleActs(answered, audit.acts, o.nowMs, policy.door_stop);
    const p = auditPath(o.stateRoot);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify({ ...audit, ...(results.length ? { results } : {}), ...(doors.length ? { doors } : {}), ...opsExpiry(o) }) + '\n');
    raiseDoors(o, policy, before, doors);
  }
  return audit;
}

/** A door that failed its last audits again → one incident to its owner (the same key merges) · a door that is over → its incident closes. */
function raiseDoors(o: RunAuditOptions, p: AuditPolicy, before: readonly Door[], doors: readonly Door[]): void {
  const { after, probe_hours, owner, severity } = p.door_stop; const by = 'LANDING-AUDIT'; const now = new Date(o.nowMs);
  const shut = doors.filter(d => d.times >= after && Date.parse(d.tried_at) === o.nowMs);
  const over = before.filter(d => d.times >= after && !doors.some(x => doorKey(x) === doorKey(d)));
  if (!shut.length && !over.length) return;
  const io = o.incidents === undefined ? liveIncidentIo(o.stateRoot, msgStoreMail(by)) : o.incidents;
  if (!io) return;
  for (const d of shut) raise(io, { key: doorKey(d), owner, severity, by, actionRequired: true,
    detail: `the landing audit's «${d.act}» failed ${d.times} audits in a row for one cause: ${d.cause}. ${d.all ? 'It is stopped' : 'It is stopped for these PRs'} but for one try per ${probe_hours} h. Waiting: ${d.prs.join(' ')}` }, now);
  for (const d of over) resolve(io, doorKey(d), { by, why: `${d.act} no longer fails with ${d.cause}` }, now);
}

/** judge node: this run wrote an audit row no older than the act budget of one run. */
export function verifyAudit(stateRoot: string, nowMs: number, maxAgeMin: number): Record<string, unknown> {
  const last = readAudits(stateRoot).at(-1);
  const age = last ? (nowMs - Date.parse(last.at)) / 60_000 : null; // not-policy: unit conversion
  return age !== null && age <= maxAgeMin ? { outcome: 'ok', at: last!.at, first: last!.first, acts: last!.acts.length } : { outcome: 'fail', why: last ? `last audit ${Math.round(age!)}m old` : 'no audit row' };
}

if (import.meta.main && process.argv[2] === 'verify') {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const p = loadAuditPolicy();
  console.log(JSON.stringify(verifyAudit(effectiveInstanceRoot(), Date.now(), p.window_min)));
} else if (import.meta.main && process.argv[2] === 'autopsy') {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const p = join(dirname(auditPath(effectiveInstanceRoot())), 'autopsy.jsonl');
  mkdirSync(dirname(p), { recursive: true });
  appendFileSync(p, JSON.stringify({ at: new Date().toISOString(), member: 'landing-audit', why: 'run failed or wrote no audit row' }) + '\n');
  console.log(JSON.stringify({ outcome: 'ok' }));
} else if (import.meta.main) {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  const plan = process.argv.includes('--plan');
  try {
    const result = runAudit({ stateRoot: effectiveInstanceRoot(), nowMs: Date.now(), run: plan ? null : await installedRunner(), runAll: oneProcessRunner });
    console.log(JSON.stringify({ outcome: 'reason' in result ? 'error' : 'ok', result }));
    if ('reason' in result) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
}
