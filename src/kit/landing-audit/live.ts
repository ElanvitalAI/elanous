// kit/landing-audit/live — one audit on a state root: read the two ledgers' tail ⊕ the previous audit rows ⊕ receiver liveness,
// run every act and succession row through the installed `eln` (src/instance/spawn-elanous.ts), record each rc on the same row,
// append one audit row to <state>/elan/organs/op/landing-audit.jsonl and print `{outcome, result}` (graph cmd node contract).
// Live by default (no shadow mode). `--plan` prints the audit without running acts (a person reading it, never the trigger).
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cardAssignments, cardKey, healOwnerlessCards } from '../immune/card-ownerless.js';
import { pipelineBoard } from '../stage-capacity/live.js';
import { loadLiaisonMap } from '../liaison/index.js';
import { readTailRows } from '../pipeline-check/probes.js';
import { waitDoors } from './waits.js';
import { actedPrsSince, auditLanding, candidateRows, loadAuditPolicy, refusalRows, WINDOW_MS, type AuditPolicy, type AuditRow, type ObservedReceiver } from './index.js';

export const auditPath = (stateRoot: string): string => join(stateRoot, 'elan', 'organs', 'op', 'landing-audit.jsonl');

export function readAudits(stateRoot: string): AuditRow[] {
  const p = auditPath(stateRoot);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8').split('\n').filter(l => l.trim()).flatMap(l => { try { return [JSON.parse(l) as AuditRow]; } catch { return []; } });
}

const MIN = 60_000; // not-policy: unit conversion
const atMs = (v: unknown): number => (typeof v === 'number' ? v : Date.parse(String(v ?? '')));

/** COS through its intake ledger (<state>/cos/intake.jsonl · src/kit/cos-capacity) ⊕ its capacity heartbeat (<state>/cos/inspection.json ·
 *  graphs/ops/cos-capacity.yaml, every minute): the intake only grows when an incident routes to OP, so a quiet hour is not a dead COS —
 *  up = an intake row or a heartbeat inside the window · prescription = a row it routed to a named owner inside the window.
 *  OP through its ceo ticks (<state>/elan/organs/op/ceo-ticks.jsonl) — no file yet = «not-landed» (the member is not built), never «unobserved». */
export function observeLedgerReceivers(stateRoot: string, nowMs: number, windowMin: number, tailBytes: number): Record<string, ObservedReceiver> {
  const out: Record<string, ObservedReceiver> = {};
  const from = nowMs - windowMin * MIN;
  const cos = join(stateRoot, 'cos', 'intake.jsonl');
  if (!existsSync(cos)) out.COS = { state: 'not-landed', ledger: 'cos/intake.jsonl', ageMin: null, prescription: false };
  else {
    const rows = readTailRows(cos, tailBytes) as Record<string, unknown>[];
    const lastAt = Math.max(-Infinity, ...rows.map(r => atMs(r.decidedAt ?? r.at)).filter(Number.isFinite));
    const beat = join(stateRoot, 'cos', 'inspection.json');
    const beatAt = existsSync(beat) ? statSync(beat).mtimeMs : -Infinity;
    const newest = Math.max(lastAt, beatAt);
    const ageMin = Number.isFinite(newest) ? Math.max(0, (nowMs - newest) / MIN) : null;
    const prescription = rows.some(r => { const t = atMs(r.decidedAt ?? r.at); return t >= from && t <= nowMs && typeof r.owner === 'string' && !!r.owner; });
    out.COS = { state: ageMin !== null && ageMin <= windowMin ? 'up' : 'down', ledger: 'cos/intake.jsonl', ageMin: ageMin === null ? null : Math.round(ageMin), prescription };
  }
  const op = join(dirname(auditPath(stateRoot)), 'ceo-ticks.jsonl');
  if (!existsSync(op)) out.OP = { state: 'not-landed', ledger: 'elan/organs/op/ceo-ticks.jsonl', ageMin: null };
  else {
    const ageMin = (nowMs - statSync(op).mtimeMs) / MIN;
    out.OP = { state: ageMin <= windowMin ? 'up' : 'down', ledger: 'elan/organs/op/ceo-ticks.jsonl', ageMin: Math.round(ageMin) };
  }
  return out;
}

/** {branch} of an act = the remote branch whose tip is the act's head — one `git ls-remote --heads origin` per audit (a git ref list,
 *  never the GitHub API) · the ledgers carry no branch name. null = unknown (the act is skipped «branch-unknown», never run without it). */
export function remoteBranchOf(repoDir: string, timeoutMs: number): (head: string) => string | null {
  let byTip: Map<string, string> | null = null;
  return head => {
    if (!byTip) {
      byTip = new Map();
      try {
        const out = execFileSync('git', ['ls-remote', '--heads', 'origin'], { cwd: repoDir, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] }); // not-policy: ~30k heads ≈ 3 MB
        for (const l of out.split('\n')) {
          const [sha, ref] = l.split('\t');
          if (sha && ref?.startsWith('refs/heads/') && !byTip.has(sha)) byTip.set(sha, ref.slice('refs/heads/'.length));
        }
      } catch { /* unreachable remote = every branch unknown → skipped and recorded */ }
    }
    return head ? byTip.get(head) ?? null : null;
  };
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
  /** head → its remote branch (default: remoteBranchOf on this checkout) */
  readonly branchOf?: (head: string) => string | null;
}

export function runAudit(o: RunAuditOptions): AuditRow | { reason: string } {
  let policy: AuditPolicy;
  try { policy = o.policy ?? loadAuditPolicy(); } catch (e) { return { reason: `policy-unreadable: ${(e as Error).message}` }; }
  const lg = join(o.stateRoot, 'land-graph');
  const trainPath = join(lg, 'train.jsonl'); const ledgerPath = join(lg, 'ledger.jsonl');
  if (!existsSync(trainPath) && !existsSync(ledgerPath)) return { reason: 'ledger-absent' };
  const pipeline = pipelineBoard(o.stateRoot, o.nowMs);
  const tail = (p: string) => (existsSync(p) ? readTailRows(p, policy.tail_bytes) : []);
  const trainRows = tail(trainPath); let ledgerRows = tail(ledgerPath);
  if (o.run) healOwnerlessCards(o.stateRoot, ledgerRows, o.nowMs, o.run, policy.act_timeout_ms);
  const assigned = new Set(cardAssignments(o.stateRoot).map(r => r.key));
  ledgerRows = ledgerRows.filter(r => r.event !== 'card' || !assigned.has(cardKey(r)));
  const { rows, excluded } = candidateRows(refusalRows(trainRows, ledgerRows, o.nowMs - WINDOW_MS(policy), o.nowMs + 1), trainRows, ledgerRows, policy);
  const map = loadLiaisonMap();
  const prev = readAudits(o.stateRoot);
  const lastAt = prev.length ? Date.parse(prev[prev.length - 1]!.at) : NaN;
  const audit = { pipeline, ...auditLanding({
    rows, excluded, waits: waitDoors([...trainRows, ...ledgerRows], o.nowMs, WINDOW_MS(policy), policy.waits), prev, nowMs: o.nowMs, policy,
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
  // {branch}: resolved per act · unknown = skipped and recorded (rc null · «branch-unknown»), never run without it
  const branchOf = o.branchOf ?? remoteBranchOf(join(import.meta.dir, '../../..'), policy.act_timeout_ms);
  const skipped = new Set<object>();
  for (const a of audit.acts) {
    if (!a.argv.includes('{branch}')) continue;
    const branch = a.head ? branchOf(a.head) : null;
    if (branch) (a as { argv: readonly string[] }).argv = a.argv.map(x => (x === '{branch}' ? branch : x));
    else { a.rc = null; a.out = `branch-unknown: no remote branch at ${(a.head ?? '').slice(0, 12) || 'no head'}`; skipped.add(a); }
  }
  if (o.run) {
    for (const a of audit.acts) { if (skipped.has(a)) continue; const r = o.run(a.argv, policy.act_timeout_ms); a.rc = r.rc; a.out = r.out; }
    for (const x of audit.succession) x.rc = o.run(x.argv, policy.act_timeout_ms).rc;
    const p = auditPath(o.stateRoot);
    mkdirSync(dirname(p), { recursive: true });
    appendFileSync(p, JSON.stringify(audit) + '\n');
  }
  return audit;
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
    const result = runAudit({ stateRoot: effectiveInstanceRoot(), nowMs: Date.now(), run: plan ? null : await installedRunner() });
    console.log(JSON.stringify({ outcome: 'reason' in result ? 'error' : 'ok', result }));
    if ('reason' in result) process.exitCode = 1;
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
}
