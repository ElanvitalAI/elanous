import { Database } from 'bun:sqlite';
import { proxyLessonReport } from '../msg/op-proxy-lesson.js';
import { defaultMsgStorePath } from '../msg/msg-store.js';
/**
 * Command nodes for trigger-registry graphs (graphs/triggers/*.yaml). Run by the graph runner as `cmd:` recipes;
 * the run input (window · stage · attempt · vars) and the node input come from $ELANOUS_GRAPH_CONTEXT.
 *
 *   wake        — post one wake request to a seat. Stage `shadow` (or a manual run without a trigger window)
 *                 writes a shadow receipt instead and posts nothing, so shadow runs alongside the legacy path
 *                 without a duplicate effect. Optional input `receipt: <jsonl path>` appends one line per window
 *                 (`{"window": …, "posted": true|false}`) after the post (or the shadow receipt) — a ledger-line goal.
 *   retro-draft — (input `every: hour` = once per clock hour, the hourly retro node) the measured half of a seat retro, done by the graph itself (11-25 OP retro loss: three wake paths
 *                 — watchdog self-mail, CLAUDE-OP mail, this graph's old `wake` — all relied on OP choosing to write the
 *                 file, and the wake path folded or capped them away). Runs the declared measure commands, appends one
 *                 draft section (once per window) to the retro file, then — live only — appends ONE `retro-turn` entry
 *                 the seat's TUI opens as an internal turn (origin retro · not a wake, so no cap/fold) asking only for
 *                 «원인 가설 1줄 + 다음 손잡이 1줄» under the draft. Shadow writes the draft and a receipt of the turn.
 *   bulletin-write — the federal bulletin's facts written by the graph (bulletin-write.ts · BULLETIN-NOW-STALE 11-26):
 *                 BULLETIN-NOW.md rewritten (old one → BULLETIN-LOG) · kind-bulletin mail to every coordinator · ONE
 *                 internal OP turn (retro-turn ledger) for the two judgement lines.
 *   watch-sweep — COND-WATCH R5 (src/commitment/condition-sweep.ts): measure every seat's armed condition once — met →
 *                 close ⊕ one wake · expired → one wake · stale (horizon 30m+ past, its watcher died) → retired silently ·
 *                 ≤ 20 wakes a tick. Stage `shadow` (or a manual run) judges only (dry-run · no write · no wake).
 *   idle-wake   — IDLE-WITH-WORK-WAKE-ELS: re-measure the trigger's own `idle-with-open-cell` targets (node input `match`, the
 *                 YAML anchor of the trigger predicate) and wake each idle seat with work through OP's door (opSeatWake ·
 *                 one OP request mail naming its cells, else «eln work next») — at most one per seat per `window_min` (the
 *                 shared wake ledger, any waker) and never a human seat (registry runtime human) or an excluded one.
 *                 Stage shadow = would-post receipt only (no claim · no mail). Receipt line per window = the goal.
 *   idle-probe  — decide idle/busy for a seat from the newest mtime of its activity files and append one
 *                 triage ledger line for the window (the idle-triage goal predicate reads that line).
 *
 *   pulse-measure — OP-PULSE measure step (no LLM): phase → rhythm → measure → gaps → forecast → burst entry; writes
 *                 the pulse table/state/ledger and routes `turn` (OP must act) or `green` (heartbeat line only, no turn).
 *   decision-bus-sync — DECISION-TO-BUS-AUTO (src/kit/decision-bus): ledger ⊕ docs change-log rows → HQ bus pointers ⊕ unread card.
 *   hq-standby-ready — HQ-STANDBY-READINESS-GRAPH (src/hq/standby-readiness): the six-part «대기 본부» readiness line → ready.json
 *                 (situation hq_standby row) ⊕ the 30-minute lag alert (one per 60 min · one recovery line) ⊕ incident
 *                 hq-standby-not-ready raised on any red part · resolved when all green. Stage `shadow` judges only.
 *   hq-standby-drill — the weekly planned switch drill (Sun 05:30 cron) → DRILL.tsv row. Stage `shadow` does not run it.
 *   pulse-turn  — deliver the pulse brief as ONE origin-`pulse` internal OP turn via the pulse inbox (live) or a shadow
 *                 receipt (shadow). Not a mail and not a wake — the wake cap never coalesces it.
 *
 * Each prints one JSON line `{ outcome, ... }` the runner routes on.
 */
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { spawnElanousSync } from '../instance/spawn-elanous.js';
import { appendDiverted, divertedSince, type DivertedEntry } from '../msg/diverted-mail.js';
import { acquireLockSync } from '../storage/file-lock.js';
import { expandTemplate, type TriggerRunInput } from './trigger-registry.js';
import { currentAddressOf, withOldAddresses } from '../kit/mail-door/addresses.js';
import { fedStatePath, readFacts } from '../fed-state/ledger.js';
import { classifyTurns, turnOutcomeLines } from './op-turn-outcome.js';
import { enforcePaths, enforceRetroLines } from './op-turn-enforce.js';
import { readPulseState } from './op-pulse.js';
import { retroHourStamp, shouldWriteHourlyRetro } from './op-rhythm-one-pulse.js';
import { startedHere } from '../version/node-script.js';

interface NodeContext { graphId?: string; runId?: string; input?: Partial<TriggerRunInput>; nodeInput?: Record<string, unknown> }

function readContext(): NodeContext {
  const path = process.env.ELANOUS_GRAPH_CONTEXT;
  if (!path || !existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as NodeContext;
}

function emit(value: Record<string, unknown>): void { console.log(JSON.stringify(value)); }

function str(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`node input ${name} must be a non-empty string`);
  return value;
}

function vars(input: Partial<TriggerRunInput>): TriggerRunInput['vars'] {
  const stateRoot = input.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot(); // never process.cwd() (#40570 class)
  return { stateRoot, seatState: input.vars?.seatState ?? join(process.env.HOME ?? '', 'elanous-hq', 'seat-state') };
}

export function wake(ctx: NodeContext, deps: { post?: (args: string[]) => { status: number | null; stdout: string; stderr: string } } = {}): Record<string, unknown> {
  const input = ctx.input ?? {};
  const node = ctx.nodeInput ?? {};
  const to = str(node.to, 'to'); const from = str(node.from, 'from'); const kind = typeof node.kind === 'string' ? node.kind : 'request';
  const window = input.window ?? 'manual';
  const why = input.reason ? ` · why: ${input.reason.slice(0, 400)}` : '';
  const body = `${str(node.body, 'body')} [graph ${ctx.graphId ?? '?'} · window ${window} · run ${ctx.runId ?? '?'}${why}]`;
  const ledger = typeof node.receipt === 'string' && node.receipt.trim() ? expandTemplate(node.receipt.trim(), vars(input), window) : null;
  const note = (posted: boolean) => {
    if (!ledger) return;
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify({ window, graphId: ctx.graphId ?? null, runId: ctx.runId ?? null, posted, to, at: new Date().toISOString() })}\n`);
  };
  if (input.stage !== 'live') {
    const dir = input.shadowDir ?? join(vars(input).stateRoot, 'loops', 'shadow', ctx.graphId ?? 'unknown');
    mkdirSync(dir, { recursive: true });
    const receipt = join(dir, `${window.replace(/[^\w.-]/g, '_')}.json`);
    writeFileSync(receipt, `${JSON.stringify({ wouldPost: { from, to, kind, body }, runId: ctx.runId, attempt: input.attempt ?? null, at: new Date().toISOString() })}\n`);
    note(false);
    return { outcome: 'ok', shadow: true, receipt };
  }
  const args = ['msg', 'post', '--from', from, '--to', to, '--kind', kind, '--body', body];
  // spawnElanousSync stamps the child with this run's universe (ELANOUS_STATE_DIR pinned by the runner).
  const result = deps.post ? deps.post(args)
    : (() => { const r = spawnElanousSync(args, { encoding: 'utf8' });
      return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') }; })();
  if (result.status !== 0) return { outcome: 'fail', error: `msg post exit ${result.status}: ${result.stderr.trim().slice(0, 300)}` };
  note(true);
  return { outcome: 'ok', shadow: false, posted: { from, to, kind }, stdout: result.stdout.trim().slice(0, 200) };
}

/**
 * Condition triggers (graphs/triggers/cond-*.yaml) act through the registry, never around it.
 * fire-request queues ONE run of another registered trigger on the registry's next tick
 * (requestFire · the registry owns its goal · retries · card). Node input: target · receipt.
 * Stage ≠ live writes the receipt only. Timed overlays (tune-boost / trigger-self-eval) stay
 * out of this split — review must-fix on PR #41254 head 5b511d87.
 */
export async function fireRequest(ctx: NodeContext, now = new Date()): Promise<Record<string, unknown>> {
  const input = ctx.input ?? {}; const node = ctx.nodeInput ?? {};
  const target = str(node.target, 'target'); const v = vars(input); const window = input.window ?? 'manual';
  const ledger = expandTemplate(str(node.receipt, 'receipt'), v, window);
  const note = (fields: Record<string, unknown>) => {
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify({ window, graphId: ctx.graphId ?? null, runId: ctx.runId ?? null, target, ...fields, at: now.toISOString() })}\n`);
  };
  if (input.stage !== 'live') { note({ manual: true }); return { outcome: 'ok', manual: true, target }; }
  const reg = await import('./trigger-registry.js');
  const db = reg.openTriggerRegistry(v.stateRoot);
  try {
    const row = reg.listTriggers(db).find(r => r.graphId === target);
    if (!row || row.stage === 'retired') return { outcome: 'fail', error: `target trigger ${target} is not registered (or retired)` };
    const queued = reg.requestFire(db, target, now, `${ctx.graphId ?? '?'}: ${(input.reason ?? 'condition').slice(0, 200)}`);
    note({ queued: queued?.window ?? null });
    return { outcome: 'ok', target, queued: queued?.window ?? null };
  } finally { db.close(); }
}

/**
 * OUTCOME-CHECK-ONE — an expected event did not come (`absent` · `time`+`fact` predicates in graphs/triggers/outcome-*.yaml):
 * one incident in kit/incident (owner · severity · clock ladder · merge by key), not a bare mail. Key = `absent:<graph>@<the
 * predicate's episode>` (the trigger's dedupe key, else the window) — one absence = one incident. Node input: owner · by ·
 * severity? · detail · receipt? (the goal ledger line). Stage ≠ live (a manual run) writes the receipt only.
 */
export function outcomeIncidentIo(io: import('../kit/incident/index.js').IncidentIo, recipient: unknown): import('../kit/incident/index.js').IncidentIo {
  if (typeof recipient !== 'string' || !recipient.trim() || !io.notify) return io;
  const to = recipient.trim();
  return { ...io, notify(n) {
    io.notify!(n);
    if (n.kind === 'mail' && n.to !== to) io.notify!({ ...n, to, dedupeKey: `${n.dedupeKey}:cc:${to}`, actionRequired: false, mailKind: 'event' });
  } };
}

export interface RaiseFailureRow { readonly at: string; readonly window: string; readonly graphId: string | null; readonly runId: string | null; readonly incident: string; readonly to: string; readonly by: string; readonly error: string; readonly detail: string }
/** The live fallback of a refused outcome raise: one ledger row (sup-audit-kpi.yaml outcome_raise_failure.ledger) ⊕ one direct owner
 *  mail (deduped per incident key · not through the incident ledger). Returns what happened, fail-soft. */
export function liveRaiseFailed(stateRoot: string, row: RaiseFailureRow, mailPort?: (from: string) => (key: string, to: string, body: string) => number | null): { row: boolean; mail: string } {
  let wrote = false;
  try {
    const { readAcctPolicy } = require('../kit/fleet-audit/accountability.js') as typeof import('../kit/fleet-audit/accountability.js');
    const { policy } = readAcctPolicy();
    if (policy) { const file = join(stateRoot, policy.outcomeRaiseFailure.ledger); mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${JSON.stringify(row)}\n`); wrote = true; }
  } catch { wrote = false; }
  let mail = 'failed';
  try {
    const port = mailPort ?? (require('../kit/incident/live.js') as typeof import('../kit/incident/live.js')).msgStoreMail;
    const id = port(row.by)(`outcome-raise-failed:${row.incident}`, row.to, `[${row.by} · 사건 올리기 실패] ${row.incident} — 사건 원장이 거절(${row.error}) · 감지 내용: ${row.detail.slice(0, 400)} · 원장 복구 전까지 이 우편이 사건이다`);
    mail = id === null ? 'dup' : `#${id}`;
  } catch { mail = 'failed'; }
  return { row: wrote, mail };
}

export function outcomeIncident(ctx: NodeContext, deps: { raise?: (key: string, owner: string, by: string, severity: string | undefined, detail: string) => { outcome: string; error?: string }; raiseFailed?: (stateRoot: string, row: RaiseFailureRow) => { row: boolean; mail: string }; now?: () => Date } = {}): Record<string, unknown> {
  const input = ctx.input ?? {}; const node = ctx.nodeInput ?? {};
  const owner = str(node.owner, 'owner'); const by = str(node.by, 'by'); const detail = str(node.detail, 'detail');
  const severity = typeof node.severity === 'string' && node.severity.trim() ? node.severity.trim() : undefined;
  const window = input.window ?? 'manual';
  const key = `absent:${ctx.graphId ?? 'unknown'}@${window}`;
  const why = input.reason ? ` · 근거: ${input.reason.slice(0, 300)}` : '';
  const ledger = typeof node.receipt === 'string' && node.receipt.trim() ? expandTemplate(node.receipt.trim(), vars(input), window) : null;
  const note = (raised: string) => {
    if (!ledger) return;
    mkdirSync(dirname(ledger), { recursive: true });
    appendFileSync(ledger, `${JSON.stringify({ window, graphId: ctx.graphId ?? null, runId: ctx.runId ?? null, incident: key, raised, to: owner, at: new Date().toISOString() })}\n`);
  };
  if (input.stage !== 'live') { note('manual'); return { outcome: 'ok', manual: true, incident: key }; }
  const r = deps.raise ? deps.raise(key, owner, by, severity, `${detail}${why}`) : (() => {
    const { liveIncidentIo, msgStoreMail } = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
    const { raise } = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
    const io = liveIncidentIo(vars(input).stateRoot, msgStoreMail(by));
    if (!io) return { outcome: 'refused', error: 'incident policy unreadable' };
    const x = raise(outcomeIncidentIo(io, node.notify_also), { key, owner, by, ...(severity ? { severity } : {}), detail: `${detail}${why}`, refs: [`graph:${ctx.graphId ?? '?'}`, `run:${ctx.runId ?? '?'}`] }, new Date());
    return { outcome: x.outcome, ...(x.error ? { error: x.error } : {}) };
  })();
  if (r.outcome === 'refused') {
    // SUP-AUDIT-KPI-REPLACE (RCA A3 ①): a refused raise (ledger busy · write failed) was silent 12/12 — now it is a fact twice:
    // one row in the raise-failure ledger (the supervisor audit counts it · graphs/policies/sup-audit-kpi.yaml) ⊕ one mail straight
    // to the owner that does not go through the busy incident ledger. Both fail-soft; the node still fails (the registry retries).
    const error = r.error ?? 'refused';
    const fallback = (deps.raiseFailed ?? liveRaiseFailed)(vars(input).stateRoot, { at: (deps.now?.() ?? new Date()).toISOString(), window, graphId: ctx.graphId ?? null, runId: ctx.runId ?? null, incident: key, to: owner, by, error, detail: `${detail}${why}` });
    return { outcome: 'fail', error: `incident ${key}: ${error}`, raiseFailure: fallback };
  }
  note(r.outcome);
  return { outcome: 'ok', incident: key, raised: r.outcome, owner };
}

export interface IdleWakeDeps {
  probes?: import('./trigger-conditions.js').ConditionProbes;
  now?: () => Date;
  /** Registry runtime of a seat (`human` = a person's pane — never woken). */
  runtimeOf?: (seat: string) => string | undefined;
  /** The seat's latest turn (RAIL30 ⑤ unanswered wakes) · null = none known · undefined = cannot tell. */
  lastActivityMs?: (seat: string) => number | null | undefined;
  door?: (seat: string, lines: readonly string[], opts: Parameters<typeof import('./op-next-action-live.js').opSeatWake>[2]) => ReturnType<typeof import('./op-next-action-live.js').opSeatWake>;
  /** IDLE-WITH-WORK-CLAIM-FOR — the escalation reads and doors (idle-wake-escalate.ts · live by default when the node has `escalate:`). */
  escalate?: import('./idle-wake-escalate.js').IdleEscalateDeps;
}

/** The one-line wake body: the cells it holds, else the pull hint. */
export function idleWakeLine(t: import('./trigger-conditions.js').IdleWorkTarget): string {
  const idle = t.idleMin === null ? 'idle' : `idle ${t.idleMin} min`;
  return t.cells.length
    ? `${t.seat}: ${idle} while you hold ${t.cells.join(', ')} — continue it now, or hand it back`
    : `${t.seat}: ${idle} with READY work waiting — run \`eln work next\` and take the top item now`;
}

export async function idleWake(ctx: NodeContext, deps: IdleWakeDeps = {}): Promise<Record<string, unknown>> {
  const input = ctx.input ?? {}; const node = ctx.nodeInput ?? {};
  const v = vars(input);
  const now = (deps.now ?? (() => new Date()))();
  const window = input.window ?? 'manual';
  const cond = await import('./trigger-conditions.js');
  const pred = cond.parsePredicate(node.match, 'idle-wake.match');
  if (pred.kind !== 'idle-with-open-cell') throw new Error('idle-wake.match must be an idle-with-open-cell predicate');
  const windowMin = typeof node.window_min === 'number' && node.window_min > 0 ? node.window_min : null;
  if (windowMin === null) throw new Error('idle-wake.window_min must be a positive number');
  const maxWakes = typeof node.max_wakes === 'number' && node.max_wakes > 0 ? Math.floor(node.max_wakes) : null;
  if (maxWakes === null) throw new Error('idle-wake.max_wakes must be a positive number');
  const targets = await cond.idleWorkTargets(pred, deps.probes ?? cond.defaultConditionProbes(), now.getTime());
  const runtimeOf = deps.runtimeOf ?? ((seat: string) => { try { return (require('./msg-wake.js') as typeof import('./msg-wake.js')).seatRouteHint(seat).runtime; } catch { return undefined; } });
  const lastActivity = deps.lastActivityMs ?? ((seat: string) => { try { return (require('../msg/diverted-mail.js') as typeof import('../msg/diverted-mail.js')).lastTurnAt(seat); } catch { return undefined; } });
  const live = input.stage === 'live';
  const door = deps.door ?? (async (seat, lines, opts) => (await import('./op-next-action-live.js')).opSeatWake(seat, lines, opts));
  const ledger = expandTemplate(typeof node.receipt === 'string' && node.receipt.trim() ? node.receipt.trim() : '{stateRoot}/loops/idle-wake.jsonl', v, window);
  // One wake per key (seat ⊕ cells ⊕ idle episode): a key this ledger already posted is never posted again — the seat
  // has to work (busy) and idle again (a new episode) before the next wake. The shared wake ledger adds the cross-waker window.
  const done = new Set<string>(); const history: import('./idle-wake-escalate.js').IdleLedgerLine[] = [];
  if (existsSync(ledger)) for (const l of readFileSync(ledger, 'utf8').split('\n')) {
    try { const row = JSON.parse(l) as { postedKeys?: unknown } & import('./idle-wake-escalate.js').IdleLedgerLine; history.push(row);
      for (const k of row.postedKeys as string[] ?? []) if (typeof k === 'string') done.add(k); } catch { /* a torn line is no key */ }
  }
  const posted: Array<{ seat: string; line: string }> = []; const skipped: Array<{ seat: string; why: string }> = []; const would: Array<{ seat: string; body: string }> = [];
  const raise: string[] = []; const postedKeys: string[] = [];
  // IDLE-WITH-WORK-CLAIM-FOR — repeated «no» / a wait on a missing party / a far wake / a silent steward → claim-for (YAML `escalate:`).
  const esc = await import('./idle-wake-escalate.js');
  const policy = esc.readIdleEscalatePolicy(node.escalate);
  const escDeps = policy ? deps.escalate ?? esc.liveIdleEscalateDeps(v.seatState) : null;
  const claimed: Array<{ seat: string; cell: string; cause: string; line: string }> = [];
  const parked: Array<{ seat: string; cell: string; on: string; line: string }> = []; const returned: Array<{ seat: string; cell: string; on: string; line: string }> = [];
  const wouldEscalate: Array<{ seat: string; cause: string; action: string; cells: string[] }> = [];
  for (const t of targets) {
    const key = `${t.seat}|${t.cells.join('+') || 'work-next'}|${t.sinceMs ?? '?'}`;
    if (runtimeOf(t.seat) === 'human') { skipped.push({ seat: t.seat, why: 'human seat' }); continue; }
    const capped = (): boolean => posted.length + would.length + claimed.length + wouldEscalate.length >= maxWakes;
    if (policy && escDeps && !capped()) {
      const nowMs = now.getTime();
      const rows = escDeps.mailRows(t.seat, nowMs - Math.max(policy.askWindowMin, 4 * policy.stewardAnswerMin) * 60_000);
      const e = esc.idleEscalation({ held: [...escDeps.heldWip(t.seat)], parked: escDeps.parkedCount(t.seat), defers: esc.seatDeferrals(history, t.seat),
        missing: escDeps.waitingMissing(t.seat), nextWakeMs: escDeps.nextWakeMs(t.seat, nowMs),
        // DSP-RENAME: asks to a steward's old address count (the mail-door alias table) · the park names the current address
        stewardSilent: ((a) => (a ? { ...a, to: currentAddressOf(a.to) } : null))(esc.unansweredAsk(rows, t.seat, withOldAddresses(policy.stewards), policy.stewardAnswerMin, 4 * policy.stewardAnswerMin, nowMs)),
        ask: esc.unansweredAsk(rows, t.seat, null, 0, policy.askWindowMin, nowMs), nowMs }, policy);
      if (e && 'refused' in e) skipped.push({ seat: t.seat, why: `escalate refused — ${e.refused}` }); // the plain wake below
      else if (e) {
        if (!live) { wouldEscalate.push({ seat: t.seat, cause: e.cause, action: e.action, cells: [...e.cells] }); continue; }
        let all = true;
        for (const cell of e.cells) {
          const why = `idle-with-work ${e.cause}: ${e.why}`.slice(0, 200);
          const r = e.action === 'return' ? escDeps.giveBack(t.seat, cell, why) : escDeps.park(t.seat, cell, e.on, e.mailId, why, nowMs);
          if (r.ok) (e.action === 'return' ? returned : parked).push({ seat: t.seat, cell, on: e.on, line: r.line });
          else { all = false; skipped.push({ seat: t.seat, why: `${e.action} ${cell} refused: ${r.line}` }); }
        }
        if (!all) continue; // the hand still holds active WIP — the door would answer «continue»; the next window tries again
        const c = escDeps.claimFor(t.seat, policy.claimBy, nowMs);
        if (!c.ok) { skipped.push({ seat: t.seat, why: `claim-for ${c.reason} (${e.cause}): ${c.line}` }); continue; }
        try {
          const id = escDeps.postClaimed(t.seat, c.cell, `[${policy.claimBy} · 대신 잡음] ${esc.claimedLine(t.seat, c.cell, e)}`, policy.claimBy);
          const woke = await escDeps.wakeClaimed(t.seat, id, policy.claimBy);
          claimed.push({ seat: t.seat, cell: c.cell, cause: e.cause, line: `mail #${id} · ${woke}` });
        } catch (error) { claimed.push({ seat: t.seat, cell: c.cell, cause: e.cause, line: `claimed · mail/wake failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 120)}` }); }
        continue;
      }
    }
    if (done.has(key)) { skipped.push({ seat: t.seat, why: 'already woken this idle episode' }); continue; }
    if (capped()) { skipped.push({ seat: t.seat, why: `max_wakes ${maxWakes} this window` }); continue; }
    const line = idleWakeLine(t);
    if (!live) { would.push({ seat: t.seat, body: `[OP · idle-with-work] ${line}` }); continue; }
    try {
      const r = await door(t.seat, [line], { kind: 'request', cause: `idle-work:${t.cells.join('+') || 'work-next'}`, tag: 'OP · idle-with-work', ref: 'op-idle-wake',
        windowMs: windowMin * 60_000, lastActivityMs: lastActivity(t.seat), now: now.getTime() });
      if (r.posted) { posted.push({ seat: t.seat, line: r.line }); postedKeys.push(key); }
      else { skipped.push({ seat: t.seat, why: r.line }); if (r.unanswered?.raise) raise.push(r.line); }
    } catch (error) { skipped.push({ seat: t.seat, why: `door failed: ${(error instanceof Error ? error.message : String(error)).slice(0, 160)}` }); }
  }
  mkdirSync(dirname(ledger), { recursive: true });
  appendFileSync(ledger, `${JSON.stringify({ window, graphId: ctx.graphId ?? null, runId: ctx.runId ?? null, stage: input.stage ?? 'manual',
    targets: targets.map(t => t.seat), posted: posted.map(p => p.seat), postedKeys, would: would.map(w => w.seat), skipped, raise,
    ...(policy ? { claimed: claimed.map(c => c.seat), claims: claimed, parked, returned, wouldEscalate } : {}), at: now.toISOString() })}\n`);
  if (!live) {
    const dir = input.shadowDir ?? join(v.stateRoot, 'loops', 'shadow', ctx.graphId ?? 'unknown');
    mkdirSync(dir, { recursive: true });
    const receipt = join(dir, `${window.replace(/[^\w.-]/g, '_')}.json`);
    writeFileSync(receipt, `${JSON.stringify({ wouldPost: would.map(w => ({ from: 'OP', to: w.seat, kind: 'request', body: w.body })), wouldEscalate, skipped, runId: ctx.runId, at: now.toISOString() })}\n`);
    return { outcome: 'ok', shadow: true, receipt, would: would.length, skipped: skipped.length };
  }
  return { outcome: 'ok', shadow: false, posted, skipped, raise, ...(policy ? { claimed, parked, returned } : {}) };
}

export interface RetroMeasure { label: string; cmd: string[] }
type RunMeasure = (cmd: string[], timeoutMs: number) => { status: number | null; stdout: string; stderr: string };

const RETRO_MEASURE_TIMEOUT_MS = 150_000;
const RETRO_MEASURE_MAX_LINES = 12;
const RETRO_HYPOTHESIS = '- 원인 가설:';
const RETRO_KNOB = '- 다음 손잡이:';
const RETRO_REQUIRED = ['- 저해 근거 ID:', '- 구조 가설:', '- 이번 실행 행동:', '- 이전 행동 결과:'] as const;

function measures(value: unknown): RetroMeasure[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((m) => {
    const v = m as Partial<RetroMeasure> | null;
    return v && typeof v.label === 'string' && Array.isArray(v.cmd) && v.cmd.length > 0 && v.cmd.every((c) => typeof c === 'string')
      ? [{ label: v.label, cmd: v.cmd as string[] }] : [];
  });
}

const defaultRun: RunMeasure = (cmd, timeoutMs) => {
  const r = spawnSync(cmd[0]!, cmd.slice(1), { encoding: 'utf8', timeout: timeoutMs });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? r.error?.message ?? '') };
};

/** The retro-turn prompt: two lines only, under the draft this window wrote. */
export function retroTurnPrompt(file: string, marker: string, unfilled: readonly string[] = []): string {
  return [
    '[Hourly retro] Use Bloom level 4 to analyze relationships and recurring patterns in the measurements. Use Bloom level 5 to choose the highest-leverage action using that evidence.',
    `[retro · graph] 실측 초안을 ${file} 에 덧붙였다(${marker}).`,
    `그 초안 맨 아래 «${RETRO_HYPOTHESIS}» 와 «${RETRO_KNOB}» 및 ${RETRO_REQUIRED.join(' · ')} 빈칸을 채워라. 실제 행동과 근거 ID를 적고, 행동이 없으면 미완으로 둔다.`,
    ...(unfilled.length ? [`같은 파일의 지난 초안 ${unfilled.length}개(${unfilled.join(' · ')})도 판단 두 줄이 비어 있다 — 이 턴에 같이 채운다(그 시간의 실측을 근거로).`] : []),
    '대행 교훈 미작성 msg마다 왜 놓쳤는지·다음 우편 신호·이번 행동을 판단하고 bun run src/msg/op-proxy-lesson.ts fill <msg-id> <왜> <신호> <행동> 으로 기록한다. 다음 회고는 이후 실제 우편에서 신호를 확인한다.',
    '실제 행동을 수행하고 결과를 기록한다. 행동이 없으면 회고는 미완이다.',
  ].join('\n');
}

/**
 * RETRO-JUDGMENT-CARRY (대표 11-29 05:5x «오컴의 면도날» — the one empty signal the overnight OP watch was after): the graph
 * drafts every hour and opens one turn, but nothing looked at whether the turn wrote the two judgement lines (11-29: 3 of
 * 6 drafts — 02:02 · 03:06 · 05:02 — still blank). The clock («HH:MM») of every earlier draft in the file whose
 * «원인 가설» or «다음 손잡이» line is still empty — the next draft shows the count and its turn carries them.
 */
export function unfilledRetroSections(text: string): string[] {
  const out: string[] = [];
  let clock: string | null = null;
  let section: string[] = [];
  const close = () => {
    if (!clock) return;
    const required: readonly string[] = section.some(line => RETRO_REQUIRED.some(label => line.startsWith(label)))
      ? [RETRO_HYPOTHESIS, RETRO_KNOB, ...RETRO_REQUIRED] : [RETRO_HYPOTHESIS, RETRO_KNOB];
    const missing = required.some(label => {
      const line = section.find(value => value.startsWith(label));
      const value = line?.slice(label.length).trim() ?? '';
      return !value || (label === '- 이번 실행 행동:' && /^(없음|미실행|안 함|none|no action)([. ]|$)/iu.test(value));
    });
    // An unavailable lesson readback is not a completed retrospective even when
    // the human judgment fields have all been filled in.
    const readbackFailed = section.some(line => line.startsWith('- 대행 교훈 측정 실패:'));
    if (missing || readbackFailed) out.push(clock);
  };
  for (const line of text.split('\n')) {
    const head = /^## (\d{2}:\d{2}) 매시 회고 초안/u.exec(line);
    if (head) { close(); clock = head[1]!; section = []; continue; }
    if (clock) section.push(line.trim());
  }
  close();
  return out;
}

/**
 * OP-NEXT-BEST-ACTION 3/3 — turn-end outcome lines for the retro draft (node input `turn_outcome: true`): the last hour of
 * the seat's turns from the fed-state ledger under the run's state root; request-only turns are flagged. Fail-open.
 */
export function retroTurnOutcome(seat: string, stateRoot: string, now: Date): string[] {
  try {
    const since = new Date(now.getTime() - 3_600_000);
    const { facts } = readFacts({ since, until: now, path: fedStatePath(stateRoot) });
    return [...turnOutcomeLines(classifyTurns(facts, { seat, since, until: now })), ...enforceRetroLines(enforcePaths(stateRoot).ledger, since, now)];
  } catch (error) {
    return [`- 턴 결과: (측정 실패 · ${(error instanceof Error ? error.message : String(error)).slice(0, 120)})`];
  }
}

/** The local clock hour a retro belongs to, «2026-11-26T19» (the retro file is per local date). */
export function retroHourKey(now: Date, timeZone?: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}) })
    .formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}`;
}

export function retroDraft(ctx: NodeContext, deps: { run?: RunMeasure; now?: () => Date; proxyReport?: (now: Date) => string[]; enqueueTurn?: (entry: DivertedEntry) => void } = {}): Record<string, unknown> {
  const input = ctx.input ?? {};
  const node = ctx.nodeInput ?? {};
  const now = (deps.now ?? (() => new Date()))();
  const window = input.window ?? now.toISOString();
  const stamp = retroHourStamp(retroSlot(node, window, now));
  const file = expandTemplate(str(node.file, 'file').replaceAll('{yyyymmdd}', stamp.yyyymmdd).replaceAll('{hh}', stamp.hh), vars(input), window);
  mkdirSync(dirname(file), { recursive: true });
  const release = acquireLockSync(`${file}.lock`, { staleMs: 600_000, breakDeadHolder: true, maxTries: 2400 });
  try {
    const result = retroDraftLocked(ctx, { ...deps, now: () => now });
    if (result.outcome === 'ok' && typeof node.receipt === 'string') {
      const receipt = expandTemplate(node.receipt, vars(input), window);
      mkdirSync(dirname(receipt), { recursive: true });
      appendFileSync(receipt, `${JSON.stringify({ window, outcome: 'ok' })}\n`);
    }
    return result;
  } finally { release(); }
}

function retroSlot(node: Record<string, unknown>, window: string, now: Date): Date {
  const scheduled = node.hour_from_window === true ? Date.parse(window) : NaN;
  return Number.isFinite(scheduled) ? new Date(scheduled) : now;
}

function retroDraftLocked(ctx: NodeContext, deps: { run?: RunMeasure; now?: () => Date; proxyReport?: (now: Date) => string[]; enqueueTurn?: (entry: DivertedEntry) => void } = {}): Record<string, unknown> {
  const input = ctx.input ?? {};
  const node = ctx.nodeInput ?? {};
  const seat = str(node.seat, 'seat');
  const v = vars(input);
  const now = (deps.now ?? (() => new Date()))();
  const window = input.window ?? now.toISOString();
  const stamp = retroHourStamp(retroSlot(node, window, now));
  const rawFile = str(node.file, 'file')
    .replaceAll('{yyyymmdd}', stamp.yyyymmdd)
    .replaceAll('{hh}', stamp.hh);
  const file = expandTemplate(rawFile, v, window);
  if (node.skip_night === true) {
    const phase = typeof node.phase === 'string'
      ? node.phase
      : readPulseState(join(v.stateRoot, 'loops', 'op-pulse-state.json')).lastPhase;
    if (phase && !shouldWriteHourlyRetro(phase as import('./op-pulse.js').PulsePhase)) {
      return { outcome: 'ok', drafted: false, file, why: `skipped during ${phase} phase (OP-RHYTHM-ONE-PULSE)` };
    }
  }
  const run = deps.run ?? defaultRun;
  // Use the scheduled hour for deduplication across delayed runs and retries.
  const hourly = node.every === 'hour';
  const marker = hourly ? `op-retro hour=${retroHourKey(retroSlot(node, window, now))}` : `op-retro window=${window}`;
  const before = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const enqueue = (entry: DivertedEntry) => {
    if (deps.enqueueTurn) return deps.enqueueTurn(entry);
    // The append may have succeeded before a crash prevented the file receipt. Search consumed entries too.
    if (!divertedSince('retro-turn', seat, 0).entries.some(e => e.refs?.includes(marker) || e.body.includes(marker)))
      appendDiverted('retro-turn', { ...entry, refs: [...(entry.refs ?? []), marker] });
  };
  const queuedMarker = `<!-- retro-turn queued ${encodeURIComponent(marker)} -->`;
  const pendingMarker = `<!-- retro-turn pending ${encodeURIComponent(marker)} -->`;
  if (before.includes(`<!-- ${marker} -->`)) {
    if (input.stage === 'live' && before.includes(pendingMarker) && !before.includes(queuedMarker)) {
      const entry: DivertedEntry = { seat, from: `graph:${ctx.graphId ?? 'retro'}`, kind: 'retro', body: retroTurnPrompt(file, marker, unfilledRetroSections(before)), at: now.toISOString(), refs: [window] };
      try {
        enqueue(entry);
        appendFileSync(file, `\n${queuedMarker}\n`);
      } catch (error) { return { outcome: 'fail', drafted: false, file, error: `retro-turn enqueue failed: ${error instanceof Error ? error.message : String(error)}` }; }
      return { outcome: 'ok', drafted: false, file, turn: 'retro-turn requeued' };
    }
    return { outcome: 'ok', drafted: false, file, why: hourly ? 'draft for this hour already in the file' : 'draft for this window already in the file' };
  }
  const unfilled = unfilledRetroSections(before);
  const lines: string[] = [];
  for (const m of measures(node.measures)) {
    let out: ReturnType<RunMeasure>;
    try { out = run(m.cmd.map((arg) => expandTemplate(arg, v, window)), RETRO_MEASURE_TIMEOUT_MS); }
    catch (error) { out = { status: null, stdout: '', stderr: error instanceof Error ? error.message : String(error) }; }
    // op-eval is the one-line lead to the retro, not a multi-line measurement block.
    const text = out.stdout.trim().split('\n').filter((l) => l.trim()).slice(0, m.label === '6능력·바탕(op-eval)' ? 1 : RETRO_MEASURE_MAX_LINES);
    if (out.status === 0 && text.length) lines.push(`- ${m.label}: ${text[0]}`, ...text.slice(1).map((l) => `  ${l}`));
    else lines.push(`- ${m.label}: (측정 실패 · exit ${out.status ?? 'none'} · ${out.stderr.trim().split('\n')[0]?.slice(0, 160) ?? ''})`);
  }
  try {
    if (deps.proxyReport) lines.push(...deps.proxyReport(now));
    else {
      const dbPath = input.stage === 'live' ? defaultMsgStorePath() : join(v.stateRoot, 'msg', 'seat-msg.db');
      if (!existsSync(dbPath)) lines.push('- 대행 KPI: 최근 1시간 0건 · 누적 0건');
      else { const db = new Database(dbPath); try { lines.push(...proxyLessonReport(db, now)); } finally { db.close(); } }
    }
  } catch (error) { lines.push(`- 대행 교훈 측정 실패: ${error instanceof Error ? error.message : String(error)}`); }
  if (node.turn_outcome === true) lines.push(...retroTurnOutcome(seat, v.stateRoot, now));
  if (unfilled.length) lines.push(`- 지난 판단 빈칸: ${unfilled.length} (${unfilled.join(' · ')}) — 이번 회고 턴이 같이 채운다`);
  const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
  const signalHeader = node.retro_signal_brief === true
    ? ['### 0. 연방 로그·시그널 분석 (박동 본문 흡수)', '- warn/error 상위 5 · 새 꼴/×2 증가/조용한 실패 · fed 이상 · 버스 기한 초과 · 감사 위반 2h+']
    : [];
  const section = [
    '', `## ${clock} 매시 회고 초안 (graph ${ctx.graphId ?? '?'} · ${input.stage ?? 'manual'})`, `<!-- ${marker} -->`,
    ...signalHeader,
    '### 실측 (그래프가 잰 것)', ...(lines.length ? lines : ['- (측정 명령이 선언되지 않음)']),
    '### OP 판단 (OP 가 한 줄씩)', `${RETRO_HYPOTHESIS} `, `${RETRO_KNOB} `, ...RETRO_REQUIRED.map(label => `${label} `), '',
  ].join('\n');
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, input.stage === 'live' ? `${section}\n${pendingMarker}\n` : section);
  const entry: DivertedEntry = { seat, from: `graph:${ctx.graphId ?? 'retro'}`, kind: 'retro', body: retroTurnPrompt(file, marker, unfilled), at: now.toISOString(), refs: [window] };
  if (input.stage !== 'live') {
    const dir = input.shadowDir ?? join(v.stateRoot, 'loops', 'shadow', ctx.graphId ?? 'unknown');
    mkdirSync(dir, { recursive: true });
    const receipt = join(dir, `${window.replace(/[^\w.-]/g, '_')}.json`);
    writeFileSync(receipt, `${JSON.stringify({ drafted: file, wouldOpenTurn: entry, runId: ctx.runId, attempt: input.attempt ?? null, at: now.toISOString() })}\n`);
    return { outcome: 'ok', drafted: true, file, shadow: true, receipt, unfilled };
  }
  try {
    enqueue(entry);
    appendFileSync(file, `\n${queuedMarker}\n`);
  } catch (error) { return { outcome: 'fail', drafted: true, file, error: `retro-turn enqueue failed: ${error instanceof Error ? error.message : String(error)}` }; }
  return { outcome: 'ok', drafted: true, file, shadow: false, turn: 'retro-turn queued', unfilled };
}

export function idleProbe(ctx: NodeContext, now = new Date()): Record<string, unknown> {
  const input = ctx.input ?? {};
  const node = ctx.nodeInput ?? {};
  const seat = str(node.seat, 'seat');
  const v = vars(input);
  const window = input.window ?? now.toISOString();
  const idleMin = typeof node.idle_min === 'number' ? node.idle_min : 30;
  const paths = (Array.isArray(node.activity) ? node.activity : []).map(p => expandTemplate(str(p, 'activity[]'), v, window));
  const mtimes = paths.filter(p => existsSync(p)).map(p => statSync(p).mtimeMs);
  const latest = mtimes.length ? Math.max(...mtimes) : null;
  // A condition fire already measured idleness (its evidence is the reason); the activity check is the cron/manual path.
  const conditionFire = typeof input.reason === 'string' && input.reason.startsWith('condition:');
  const idle = conditionFire || latest === null || now.getTime() - latest >= idleMin * 60_000;
  const ledger = expandTemplate(typeof node.ledger === 'string' ? node.ledger : '{stateRoot}/loops/idle-triage.jsonl', v, window);
  mkdirSync(dirname(ledger), { recursive: true });
  const verdict = idle ? 'idle' : 'busy';
  appendFileSync(ledger, `${JSON.stringify({ window, seat, verdict, latestActivity: latest === null ? null : new Date(latest).toISOString(),
    idleMin, stage: input.stage ?? 'manual', reason: input.reason ?? null, runId: ctx.runId ?? null, at: now.toISOString() })}\n`);
  return { outcome: verdict, seat, latestActivity: latest === null ? null : new Date(latest).toISOString(), ledger };
}

function rhythmPathOf(node: Record<string, unknown>): string {
  const raw = typeof node.rhythm === 'string' ? node.rhythm : 'op-pulse.rhythm.yaml';
  return raw.startsWith('/') ? raw : join(process.env.ELANOUS_GRAPH_DIR ?? join(import.meta.dir, '../../graphs/triggers'), raw);
}

export async function pulseMeasure(ctx: NodeContext, probes?: import('./op-pulse-run.js').PulseProbes): Promise<Record<string, unknown>> {
  const input = ctx.input ?? {}; const v = vars(input);
  const { runPulse } = await import('./op-pulse-run.js');
  // OP-PULSE-MEASURE-WRITER — the step's soft deadline and the verdict row's share come from the graph YAML (node input
  // `budget`); the recipe timeout stays the hard kill above them. Absent = unbounded.
  const { budgetMsOf, stepBudget } = await import('./step-budget.js');
  const budget = stepBudget(budgetMsOf(ctx.nodeInput, 'total_ms'));
  const throughputBudget = budget.slice(budgetMsOf(ctx.nodeInput, 'throughput_ms'));
  const p = probes ?? (await import('./op-pulse-live.js')).livePulseProbesWithPlanner({ stateRoot: v.stateRoot, seatState: v.seatState }, { budget, throughputBudget });
  const result = await runPulse(p, { rhythmPath: rhythmPathOf(ctx.nodeInput ?? {}), seatState: v.seatState, stateRoot: v.stateRoot, window: input.window ?? 'manual', stage: input.stage ?? 'manual', budget });
  if (result.brief) {
    const dir = join(v.stateRoot, 'loops', 'op-pulse-briefs'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${(input.window ?? 'manual').replace(/[^\w.-]/g, '_')}.md`), result.brief);
  }
  // COACH-CONTEXT-AUTO-INJECT — a live pulse regenerates WORLD-NOW.md from facts (fail-open · the coach cursor is not moved).
  let world: string | null = null;
  if ((input.stage ?? 'manual') === 'live' && budget.left() > 0) {
    try {
      const w = await import('../op-world/op-world.js');
      const now = new Date(); const path = w.worldNowPath(v.seatState, 'OP');
      // OP-WORLD-LENS — refresh the world card cache first so WORLD-NOW.md and the next OP turn read this pulse's numbers.
      try { await (await import('../op-world/world-lens.js')).freshLensLines('OP', now); } catch { /* card stays cached */ }
      w.writeWorldNow(path, w.renderWorldBlock(w.collectWorldFacts({ now, seat: 'OP' }), now), now); world = path;
    } catch { world = null; }
  }
  return { outcome: result.outcome, phase: result.phase.phase, gaps: result.gaps.length, entry: result.entry?.trigger ?? null, table: result.tablePath, world };
}

export async function pulseTurn(ctx: NodeContext, now = new Date()): Promise<Record<string, unknown>> {
  const input = ctx.input ?? {}; const v = vars(input);
  const window = input.window ?? 'manual';
  const briefPath = join(v.stateRoot, 'loops', 'op-pulse-briefs', `${window.replace(/[^\w.-]/g, '_')}.md`);
  if (!existsSync(briefPath)) return { outcome: 'fail', error: `no pulse brief for window ${window}` };
  const { deliverPulseTurn } = await import('./op-pulse-run.js');
  const out = deliverPulseTurn({ rhythmPath: '', seatState: v.seatState, stateRoot: v.stateRoot, window, stage: input.stage ?? 'manual', brief: readFileSync(briefPath, 'utf8'),
    runId: ctx.runId ?? '?', now, shadowDir: input.shadowDir ?? join(v.stateRoot, 'loops', 'shadow', ctx.graphId ?? 'op-pulse') });
  return { outcome: 'ok', ...out };
}

/** COND-WATCH R5 — one condition sweep; the report file is the graph goal (rewritten every tick, shadow included). */
export async function watchSweep(ctx: NodeContext, deps: { sweep?: typeof import('../commitment/condition-sweep.js').sweepConditions } = {}): Promise<Record<string, unknown>> {
  const mod = await import('../commitment/condition-sweep.js');
  const dryRun = ctx.input?.stage !== 'live';
  const report = await (deps.sweep ?? mod.sweepConditions)({ dryRun });
  mod.writeSweepReport(join(vars(ctx.input ?? {}).stateRoot, 'commitments', 'watch-sweep.json'), report);
  return { outcome: 'ok', dryRun, armed: report.armed, wakes: report.wakes, counts: report.counts, line: report.line };
}

/**
 * DECISION-TO-BUS-AUTO — one decision-bus sweep (src/kit/decision-bus): decided ledger cards ⊕ new «변경 이력» rows on main →
 * HQ bus pointers (keys dedupe) → unread past unread_h → one OP card. Every number = this node's YAML input. Stage `shadow`
 * judges only (dry-run); live and manual runs post. The report file is the graph goal (rewritten every tick).
 */
export async function decisionBusSync(ctx: NodeContext, deps: { now?: Date; git?: import('../git-fs/smart-run.js').GitRun | null } = {}): Promise<Record<string, unknown>> {
  const kit = await import('../kit/decision-bus/index.js');
  const node = ctx.nodeInput ?? {};
  const policy = kit.decisionBusPolicyOf(node);
  const v = vars(ctx.input ?? {});
  const { DecisionLedger } = await import('../decisions/decision-ledger.js');
  let git = deps.git;
  if (git === undefined) {
    const { gitAt } = await import('../git-fs/smart-run.js');
    // `repo:` (YAML · e.g. '{seatState}/../repo.git' — the HQ mirror an installed eln runs beside) else the code checkout.
    const repo = typeof node.repo === 'string' && node.repo.trim() ? expandTemplate(node.repo.trim(), v, ctx.input?.window ?? 'manual') : (await import('../domains/schedule-registry.js')).repoRoot();
    git = gitAt(repo, { timeoutMs: 30_000 });
  }
  const report = kit.syncDecisionBus({ stateRoot: v.stateRoot, policy, now: deps.now ?? new Date(), git, dryRun: ctx.input?.stage === 'shadow',
    decisions: () => new DecisionLedger({ stateDir: v.stateRoot }).list({ status: 'decided' }) });
  kit.writeDecisionBusReport(join(v.stateRoot, 'decision-bus', 'last-sync.json'), report);
  return { outcome: 'ok', ...report };
}

/** HQ-STANDBY-READINESS-GRAPH — node input `ledger_dir` (the hq-backup evidence folder · template) → the live paths. */
function hqPaths(ctx: NodeContext): { stateRoot: string; ledgerDir: string; window: string } {
  const input = ctx.input ?? {};
  const v = vars(input);
  const window = input.window ?? 'manual';
  return { stateRoot: v.stateRoot, ledgerDir: expandTemplate(str(ctx.nodeInput?.ledger_dir, 'ledger_dir'), v, window), window };
}

export async function hqStandbyReady(ctx: NodeContext, deps: { now?: Date; io?: import('../hq/standby-readiness.js').HqReadinessIo } = {}): Promise<Record<string, unknown>> {
  const { loadHqReadinessPolicy } = await import('../hq/standby-policy.js');
  const { runReadinessTick } = await import('../hq/standby-readiness.js');
  const policy = loadHqReadinessPolicy();
  const now = deps.now ?? new Date();
  const p = hqPaths(ctx);
  const io = deps.io ?? (await import('../hq/standby-readiness-live.js')).liveReadinessIo(p, policy, now, { dryRun: ctx.input?.stage === 'shadow' });
  const r = runReadinessTick(io, policy, now);
  return { outcome: 'ok', verdict: r.readiness.verdict, red: r.readiness.red, lag: r.lag, incident: r.incident, line: r.readiness.line };
}

export async function hqStandbyDrill(ctx: NodeContext, deps: { now?: Date; io?: import('../hq/standby-readiness.js').HqDrillIo } = {}): Promise<Record<string, unknown>> {
  const now = deps.now ?? new Date();
  const p = hqPaths(ctx);
  if (ctx.input?.stage === 'shadow' && !deps.io) return { outcome: 'ok', shadow: true };
  const { loadHqReadinessPolicy } = await import('../hq/standby-policy.js');
  const { runDrill } = await import('../hq/standby-readiness.js');
  const io = deps.io ?? (await import('../hq/standby-readiness-live.js')).liveDrillIo({ ...p, simScript: expandTemplate(str(ctx.nodeInput?.sim_script, 'sim_script'), vars(ctx.input ?? {}), p.window) }, loadHqReadinessPolicy(), { now });
  const r = runDrill(io, now);
  const { hqStandbyHome } = await import('../hq/standby-readiness-live.js');
  try { mkdirSync(hqStandbyHome(p.stateRoot), { recursive: true }); writeFileSync(join(hqStandbyHome(p.stateRoot), 'drill.json'), JSON.stringify({ at: now.toISOString(), result: r.result, row: r.row })); } catch { /* the DRILL.tsv row is the fact */ }
  // DRILL-FAIL-IS-FAIL: a failed drill is a failed run. It was recorded as ok to avoid a retry (12-20: result FAIL, run done), but the
  // graph allows one attempt, so nothing reruns and a green run now means that the switch worked.
  return { outcome: r.result === 'OK' ? 'ok' : 'fail', result: r.result, promote_s: r.promoteS, return_s: r.returnS,
    ...(r.result === 'OK' ? {} : { error: `standby switch drill FAIL · ${r.row}` }) };
}

if (startedHere(import.meta)) {
  const command = process.argv[2];
  try {
    const ctx = readContext();
    if (command === 'wake') emit(wake(ctx));
    else if (command === 'rail-on-landing') emit((await import('./rail-landing-node.js')).runLanding(ctx.input as TriggerRunInput));
    else if (command === 'idle-probe') emit(idleProbe(ctx));
    else if (command === 'idle-wake') emit(await idleWake(ctx));
    else if (command === 'pulse-measure') emit(await pulseMeasure(ctx));
    else if (command === 'pulse-turn') emit(await pulseTurn(ctx));
    else if (command === 'retro-draft') emit(retroDraft(ctx));
    else if (command === 'bulletin-write') emit(await (await import('./bulletin-write.js')).bulletinWrite(ctx));
    else if (command === 'watch-sweep') emit(await watchSweep(ctx));
    else if (command === 'decision-bus-sync') emit(await decisionBusSync(ctx));
    else if (command === 'outcome-incident') emit(outcomeIncident(ctx));
    else if (command === 'fire-request') emit(await fireRequest(ctx));
    else if (command === 'hq-standby-ready') emit(await hqStandbyReady(ctx));
    else if (command === 'hq-standby-drill') emit(await hqStandbyDrill(ctx));
    else { emit({ outcome: 'error', error: `unknown trigger node: ${command}` }); process.exitCode = 2; }
  } catch (error) {
    emit({ outcome: 'error', error: error instanceof Error ? error.message : String(error) });
    process.exitCode = 1;
  }
}
