// PR-STEWARD-ELAN tick (CEO 12-19 16:5x · OP 조직 결정 PR-INVENTORY-RNR · A = TC · R = PR-STEWARD «PR 집사» · DSP = repair reassignment).
// The PR lifecycle step that no organ held end to end: TRAIN-MANAGER's triage readies GREEN only, BRD's PR triage stopped (its act node
// timed out at 900 s on every run after 12-18 14:04 KST), fleet-conductor / smart-merge / mission-harvest each own one slice.
// One tick over the open set the PR triage already read (TriagePr[] · no new GitHub read):
//   done draft    draft ⊕ same-head GREEN ⊕ no RED / review must / hold marker            → ready
//   left RED      same-head pregate RED or open review must ⊕ head untouched ≥ red hours   → one bundled repair mail to DSP (per head once)
//   abandoned     head idle ≥ abandoned hours ⊕ no same-head GREEN ⊕ (cell done · or a newer open PR of the same cell) → close
//   ⚠ a PR whose cell is still open and that has no newer same-cell PR is never closed for its age — it goes to repair (12-19 lesson).
// Values = graphs/policies/pr-steward.yaml `steward:` (this file holds none) · the triage policy's green / done-cell statuses / ready base.
// 세 얼굴: 관측 = <stateRoot>/<steward.ledger> one row per act ⊕ the run's JSON (`land triage run` steward block) / 판단 근거 = the
// TriagePr facts (head time · same-head receipts · review admission · board cell) / 수복과 인계 = every close is reopenable and says
// how · the close door re-checks the PR (unchanged head · no stack child · no new GREEN · no hold) · a repair mail per head once
// (state file) · board unreadable (cell undefined) = never closed · `steward.enabled: false` = off.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { prWorkFingerprint } from '../pr-aging/dup-supersede.js';
import { readyHoldOf, type PrTriagePolicy, type TriagePr } from '../pr-aging/index.js';
import { prStewardPolicyPath } from './create-gate.js';

export interface StewardPolicy {
  readonly enabled: boolean;
  readonly redUntouchedHours: number;
  readonly abandonedHours: number;
  readonly repairTo: string;
  readonly agentBranchPrefixes: readonly string[];
  readonly perRun: { readonly close: number; readonly ready: number; readonly repairPrs: number };
  readonly ledger: string;
  readonly state: string;
}

/** Parse `steward:` of graphs/policies/pr-steward.yaml · missing / invalid → throws. */
export function parseStewardPolicy(text: string): StewardPolicy {
  const s = (parse(text) as Record<string, Record<string, unknown>> | null)?.steward;
  if (!s || typeof s !== 'object') throw new Error('pr-steward policy: invalid steward');
  const num = (o: Record<string, unknown>, k: string, at = 'steward.'): number => {
    const n = o[k];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new Error(`pr-steward policy: invalid ${at}${k}`);
    return n;
  };
  const rel = (k: string): string => {
    const v = s[k];
    if (typeof v !== 'string' || !v || v.includes('..') || v.startsWith('/')) throw new Error(`pr-steward policy: invalid steward.${k}`);
    return v;
  };
  if (typeof s.enabled !== 'boolean') throw new Error('pr-steward policy: invalid steward.enabled');
  if (typeof s.repair_to !== 'string' || !/^[A-Z][A-Z0-9-]*$/u.test(s.repair_to)) throw new Error('pr-steward policy: invalid steward.repair_to');
  const pre = s.agent_branch_prefixes;
  if (!Array.isArray(pre) || !pre.every(x => typeof x === 'string' && x)) throw new Error('pr-steward policy: invalid steward.agent_branch_prefixes');
  const pr = s.per_run as Record<string, unknown> | undefined;
  if (!pr || typeof pr !== 'object') throw new Error('pr-steward policy: invalid steward.per_run');
  const p: StewardPolicy = {
    enabled: s.enabled, redUntouchedHours: num(s, 'red_untouched_hours'), abandonedHours: num(s, 'abandoned_hours'), repairTo: s.repair_to,
    agentBranchPrefixes: pre as string[],
    perRun: { close: num(pr, 'close', 'steward.per_run.'), ready: num(pr, 'ready', 'steward.per_run.'), repairPrs: num(pr, 'repair_prs', 'steward.per_run.') },
    ledger: rel('ledger'), state: rel('state'),
  };
  if (p.abandonedHours <= p.redUntouchedHours) throw new Error('pr-steward policy: steward.abandoned_hours ≤ red_untouched_hours');
  return p;
}

export function liveStewardPolicy(path = prStewardPolicyPath()): StewardPolicy | null {
  try { return parseStewardPolicy(readFileSync(path, 'utf8')); } catch { return null; }
}

export type StewardAct = 'ready' | 'repair' | 'close' | 'keep';
export interface StewardRow { readonly pr: number; readonly head: string; readonly act: StewardAct; readonly why: string; readonly cell?: string }

const HOUR_MS = 3_600_000; // not-policy: unit conversion

/** The cell id of a PR: its board cell, else its own declaration (title · body «칸:» · prWorkFingerprint). */
function cellOf(p: TriagePr): string | null {
  if (p.cell?.id) return p.cell.id;
  const fp = prWorkFingerprint(p);
  return fp?.kind === 'cell' ? fp.id : null;
}

/**
 * One class per open PR. `acted` = PRs the triage already acted on this run (never acted on twice). Pure: no I/O.
 */
export function planStewardTick(prs: readonly TriagePr[], pol: StewardPolicy,
  triage: Pick<PrTriagePolicy, 'greenStatuses' | 'closeCellStatuses' | 'readyBase' | 'keepLabels' | 'readyHold'>,
  nowMs: number, acted: ReadonlySet<number> = new Set(), closedThisRun: ReadonlySet<number> = new Set()): StewardRow[] {
  // review r1: a PR the triage closed this run is no longer «a newer open PR of the cell»
  const newestByCell = new Map<string, number>();
  for (const p of prs) { const c = cellOf(p); if (c && !closedThisRun.has(p.pr) && (newestByCell.get(c) ?? 0) < p.pr) newestByCell.set(c, p.pr); }
  const out: StewardRow[] = [];
  for (const p of prs) {
    const cell = cellOf(p) ?? undefined;
    const row = (act: StewardAct, why: string) => out.push({ pr: p.pr, head: p.head, act, why, ...(cell ? { cell } : {}) });
    const alreadyActed = acted.has(p.pr);
    if (alreadyActed && p.sameHeadRed !== true && p.reviewFail !== true && !p.reviewMust) { row('keep', 'triage acted on it this run'); continue; }
    if (p.held) { row('keep', 'land hold'); continue; }
    const agentBranch = !!p.headRef && pol.agentBranchPrefixes.some(x => p.headRef!.startsWith(x));
    const personKeep = p.labels.some(l => triage.keepLabels.includes(l)) && !agentBranch;
    if (personKeep) { row('keep', 'keep label on a person\'s branch'); continue; }
    const green = p.green !== null && triage.greenStatuses.includes(p.green);
    // review r1: only a RED taken on this very head (redSteps may carry an older head's RED reused by patch-id) · or an open must
    const sameRed = p.sameHeadRed === true;
    const failing = sameRed || p.reviewFail === true || !!p.reviewMust;
    const hold = readyHoldOf(p, triage);
    // review r1: a done draft readies whatever its age basis (a known same-head GREEN needs no head time)
    if (!alreadyActed && p.draft && green && !failing && p.base === triage.readyBase && hold === null) { row('ready', `done draft — same-head GREEN ${p.green}`); continue; }
    const age = p.headAt ? Math.max(0, (nowMs - p.headAt.at) / HOUR_MS) : null;
    if (age === null) { row('keep', 'head time unknown'); continue; }
    const cellDone = !!p.cell && triage.closeCellStatuses.includes(p.cell.status);
    const newer = cell && (newestByCell.get(cell) ?? 0) > p.pr ? newestByCell.get(cell)! : null;
    // review r1/r2: a hold marker (title/body · readyHoldOf) or an open review must is never closed (it goes to repair or stays)
    const neverClose = readyHoldOf(p, triage) !== null || p.reviewFail === true; // hold marker or failed review
    if (!alreadyActed && age >= pol.abandonedHours && !green && !neverClose && p.cell !== undefined && (cellDone || newer !== null)) {
      row('close', `abandoned — head idle ${Math.floor(age)}h ≥ ${pol.abandonedHours}h · ${cellDone ? `cell ${p.cell!.id} ${p.cell!.status}` : `newer open PR #${newer} of cell ${cell}`}`);
      continue;
    }
    if (failing && age >= pol.redUntouchedHours) {
      row('repair', `${sameRed ? `pregate RED (${p.redSteps.join(', ') || 'no failed step named'})` : p.reviewFail === true ? 'review FAIL' : `review must (${p.reviewMust})`} on this head · untouched ${Math.floor(age)}h ≥ ${pol.redUntouchedHours}h${cell && !cellDone ? ` · cell ${cell} still open — repair, never closed for age` : ''}`);
      continue;
    }
    row('keep', failing ? `failing but touched ${Math.floor(age)}h ago < ${pol.redUntouchedHours}h` : 'nothing to do');
  }
  return out;
}

export interface StewardEffects {
  ready(pr: number): { ok: boolean; why?: string };
  close(pr: number, comment: string): { ok: boolean; why?: string };
  post(to: string, body: string, opts: { kind: 'request'; correlationId: string }): void;
}

export interface StewardResult {
  readonly rows: readonly StewardRow[];
  readonly acts: ReadonlyArray<{ pr: number; act: StewardAct; ok: boolean; why: string }>;
  readonly repairMail: { readonly to: string; readonly prs: readonly number[] } | null;
}

/** review r1: a door that throws (a GitHub read inside the close re-check) is that act's failure — the rest of the tick goes on. */
function guarded(fn: () => { ok: boolean; why?: string }): { ok: boolean; why?: string } {
  try { return fn(); } catch (e) { return { ok: false, why: `door threw: ${String(e).slice(0, 160)}` }; }
}

/** The heads already mailed · absent file = {} · an existing file that cannot be read or parsed = null (never «nothing sent»). */
function readSent(file: string): Record<string, string> | null {
  if (!existsSync(file)) return {};
  try { const v = JSON.parse(readFileSync(file, 'utf8')) as unknown; return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, string> : null; } catch { return null; }
}

/** Plan and act once: ready / close through the given doors (per-run caps) · one bundled repair mail of the heads not mailed yet. */
export function runStewardTick(o: {
  stateRoot: string; prs: readonly TriagePr[]; policy: StewardPolicy;
  triage: Pick<PrTriagePolicy, 'greenStatuses' | 'closeCellStatuses' | 'readyBase' | 'keepLabels' | 'readyHold'>;
  now: Date; acted?: ReadonlySet<number>; closedThisRun?: ReadonlySet<number>; effects: StewardEffects;
}): StewardResult {
  const { policy: pol, now } = o;
  if (!pol.enabled) return { rows: [], acts: [], repairMail: null };
  const rows = planStewardTick(o.prs, pol, o.triage, now.getTime(), o.acted, o.closedThisRun);
  const acts: Array<{ pr: number; act: StewardAct; ok: boolean; why: string }> = [];
  let closes = 0; let readies = 0;
  for (const r of rows) {
    if (r.act === 'close' && closes < pol.perRun.close) {
      closes += 1;
      const res = guarded(() => o.effects.close(r.pr, `[PR-STEWARD] Closing #${r.pr}: ${r.why}. The branch stays — reopen with \`gh pr reopen ${r.pr}\`.`));
      acts.push({ pr: r.pr, act: 'close', ok: res.ok, why: res.ok ? r.why : res.why ?? 'close refused' });
    } else if (r.act === 'ready' && readies < pol.perRun.ready) {
      readies += 1;
      const res = guarded(() => o.effects.ready(r.pr));
      acts.push({ pr: r.pr, act: 'ready', ok: res.ok, why: res.ok ? r.why : res.why ?? 'ready refused' });
    }
  }
  const sentFile = join(o.stateRoot, pol.state);
  const sentRead = readSent(sentFile);
  // review r3: a sent-state that exists but cannot be read → no repair mail this tick (a failed row each · never a re-mail of every head)
  if (sentRead === null) for (const r of rows.filter(x => x.act === 'repair')) acts.push({ pr: r.pr, act: 'repair', ok: false, why: `sent-state ${pol.state} unreadable — not mailed until it is repaired` });
  const sent = sentRead ?? {};
  const fresh = sentRead === null ? [] : rows.filter(r => r.act === 'repair' && sent[String(r.pr)] !== r.head).slice(0, pol.perRun.repairPrs);
  let repairMail: StewardResult['repairMail'] = null;
  if (fresh.length) {
    const body = [`[PR-STEWARD · 수리 재배정 요청 · ${fresh.length}건] RED/FAIL 뒤 ${pol.redUntouchedHours}h 이상 손대지 않은 PR — 같은 칸 손 재배정 또는 입양:`,
      ...fresh.map(r => `- #${r.pr}${r.cell ? ` (${r.cell})` : ''} · ${r.why}`)].join('\n');
    // review r2: the sent-state is written BEFORE the mail (a head is never mailed twice — a bundle's correlation id changes with its
    // members, so the mailbox cannot dedupe) · unwritable state = no mail this tick (retried) · a failed mail restores the old state
    const write = (v: Record<string, string>): void => {
      mkdirSync(dirname(sentFile), { recursive: true });
      const tmp = `${sentFile}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(v)); renameSync(tmp, sentFile);
    };
    const next = { ...sent }; for (const r of fresh) next[String(r.pr)] = r.head;
    let stateOk = true;
    try { write(next); } catch (e) {
      stateOk = false;
      for (const r of fresh) acts.push({ pr: r.pr, act: 'repair', ok: false, why: `sent-state unwritable — not mailed this tick (${String(e).slice(0, 80)})` });
    }
    if (stateOk) {
      try {
        o.effects.post(pol.repairTo, body, { kind: 'request', correlationId: `pr-steward-repair:${fresh.map(r => `${r.pr}@${r.head.slice(0, 12)}`).join(',')}` });
        for (const r of fresh) acts.push({ pr: r.pr, act: 'repair', ok: true, why: r.why });
        repairMail = { to: pol.repairTo, prs: fresh.map(r => r.pr) };
      } catch (e) {
        try { write(sent); } catch { /* the heads stay marked: no duplicate, the row says the mail failed */ }
        for (const r of fresh) acts.push({ pr: r.pr, act: 'repair', ok: false, why: `mail failed: ${String(e).slice(0, 120)}` });
      }
    }
  }
  {
    // one `run` row per tick (an empty run included) — the observer's «last run» is this tick, never an older one with acts
    const ledger = join(o.stateRoot, pol.ledger);
    const run = { pr: 0, act: 'run', ok: true, why: `${rows.length} open PRs planned · ${acts.length} acts` };
    try {
      mkdirSync(dirname(ledger), { recursive: true });
      appendFileSync(ledger, [...acts, run].map(a => JSON.stringify({ at: now.toISOString(), ...a })).join('\n') + '\n');
    } catch { /* bookkeeping */ }
  }
  return { rows, acts, repairMail };
}
