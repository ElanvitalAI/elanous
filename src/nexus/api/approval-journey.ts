// SCALE-S-APPROVAL (0.4.2 · P0) — the «empty federation» (scale S)
// approval journey: request → approve → execute → audit, on one ledger
// shared by BOTH approval paths (nexus workflow approval + ACP tool
// approval), so the PWA shows the same result for either origin.
//
// Predecessor SIM-DESKTOP-FIXTURE already gives the empty-seat-state
// world contract: root/home/config dirs, isolated env
// (HOME/XDG_CONFIG_HOME/ELANOUS_CONFIG_DIR), events.json persisted
// under config, and `seat-state` must NOT exist. This module is the
// journey ledger that sits on top of that world.
//
// Design:
//   • One append-only JSONL file per world: config/approvals.jsonl.
//   • Four journey events, in order: approval.requested,
//     approval.approved (or approval.rejected), approval.executed
//     (the effect the approval unlocked), approval.audited (the
//     ledger observer's receipt that the trip was complete).
//   • Both origins (nexus workflow + ACP tool approval) append through
//     the same functions, so the ledger — and therefore the PWA — sees
//     one identical journey shape. "PWA 동일 결과" is proven by
//     replaying both origins and comparing the ledger lines.
//   • The audit step is the last write; readers (PWA settings, live
//     view) can use listApprovals() to render the journey.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { dirname, join } from 'node:path';

export type ApprovalJourneyKind = 'workflow' | 'acp-tool';

export interface ApprovalJourneyEvent {
  type:
    | 'approval.requested'
    | 'approval.approved'
    | 'approval.rejected'
    | 'approval.unanswered'
    | 'approval.executed'
    | 'approval.audited';
  /** Correlation id — the nexus runId or the ACP session approval id. */
  id: string;
  /** Origin path: nexus workflow approval node or ACP tool approval. */
  origin: ApprovalJourneyKind;
  /** What the approval unlocks (workflow message / tool command). */
  subject?: string;
  /** Decision surface that answered (e.g. 'pwa'). */
  surface?: string;
  /** Exact response, including ACP timeouts and choices. */
  outcome?: string;
  /** This decision came from the workflow response endpoint, not race cleanup. */
  workflowAnswer?: true;
  /** Optional free-text workflow response supplied with the decision. */
  response?: string;
  at?: number;
}

export interface ApprovalJourneyLedgerOpts {
  /** Directory that holds approvals.jsonl. In the scale-S world this is
   *  the isolated config dir (XDG_CONFIG_HOME / ELANOUS_CONFIG_DIR). */
  dir: string;
}

const LEDGER_FILE = 'approvals.jsonl';

export class ApprovalJourneyLedger {
  readonly dir: string;
  readonly path: string;
  constructor(opts: ApprovalJourneyLedgerOpts) {
    this.dir = opts.dir;
    this.path = join(opts.dir, LEDGER_FILE);
    if (!existsSync(opts.dir)) mkdirSync(opts.dir, { recursive: true });
    // Touch the ledger file eagerly so an empty scale-S world always has
    // approvals.jsonl present from the start (PWA journey view contract).
    closeSync(openSync(this.path, 'a'));
  }

  /** Append one journey event. Returns the event written (with `at`). */
  append(event: ApprovalJourneyEvent): ApprovalJourneyEvent {
    const withTs = { ...event, at: event.at ?? Date.now() };
    appendFileSync(this.path, JSON.stringify(withTs) + '\n', 'utf8');
    return withTs;
  }

  /** Read the whole ledger in order. Corrupted lines are skipped. */
  list(): ApprovalJourneyEvent[] {
    if (!existsSync(this.path)) return [];
    const out: ApprovalJourneyEvent[] = [];
    for (const raw of readFileSync(this.path, 'utf8').split('\n')) {
      const line = raw.trim();
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as ApprovalJourneyEvent;
        if (typeof parsed?.type === 'string' && typeof parsed?.id === 'string') out.push(parsed);
      } catch { /* skip partial writes */ }
    }
    return out;
  }

  /** Complete-journeys view: events grouped by id, in ledger order. */
  journeys(): Map<string, ApprovalJourneyEvent[]> {
    const by = new Map<string, ApprovalJourneyEvent[]>();
    for (const e of this.list()) {
      const arr = by.get(e.id) ?? [];
      arr.push(e);
      by.set(e.id, arr);
    }
    return by;
  }

  /** Run the full 4-step trip for one approval: request → decide →
   *  execute → audit. Mirrors SimDesktopFixture's approve() guard. */
  async run(opts: {
    id: string;
    origin: ApprovalJourneyKind;
    subject: string;
    decide: () => Promise<{ approved: boolean; surface: string }>;
    execute: () => Promise<string>;
  }): Promise<{ events: ApprovalJourneyEvent[]; result: string }> {
    const events: ApprovalJourneyEvent[] = [];
    events.push(this.append({ type: 'approval.requested', id: opts.id, origin: opts.origin, subject: opts.subject }));
    const decision = await opts.decide();
    events.push(
      this.append(
        decision.approved
          ? { type: 'approval.approved', id: opts.id, origin: opts.origin, surface: decision.surface }
          : { type: 'approval.rejected', id: opts.id, origin: opts.origin, surface: decision.surface },
      ),
    );
    if (!decision.approved) {
      events.push(this.append({ type: 'approval.audited', id: opts.id, origin: opts.origin }));
      return { events, result: 'rejected' };
    }
    const result = await opts.execute();
    events.push(this.append({ type: 'approval.executed', id: opts.id, origin: opts.origin, subject: result }));
    events.push(this.append({ type: 'approval.audited', id: opts.id, origin: opts.origin }));
    return { events, result };
  }
}

/** Resolve the scale-S config dir from an env snapshot (the isolated
 *  world's ELANOUS_CONFIG_DIR / XDG_CONFIG_HOME / HOME). Used by the
 *  E4 test to build a ledger for an empty-seat-state world. */
export function scaleSConfigDir(env: Record<string, string | undefined>): string {
  const dir = env['ELANOUS_CONFIG_DIR'] ?? env['XDG_CONFIG_HOME'] ?? join(env['HOME'] ?? process.env.HOME ?? '/tmp', '.config');
  return dir;
}

// ─── Nexus + ACP shared wiring ───────────────────────────────────────
//
// The two approval origins append to the same ledger so the PWA sees
// one journey shape. Writers are injected by the host (daemon / test):
// one global ledger instance for scale-S worlds.

let activeLedger: ApprovalJourneyLedger | null = null;

/** Install the process-wide scale-S journey ledger. */
export function installApprovalJourneyLedger(ledger: ApprovalJourneyLedger | null): void {
  activeLedger = ledger;
}

export function getApprovalJourneyLedger(): ApprovalJourneyLedger | null {
  return activeLedger;
}

/** Record the nexus workflow approval request + decision on the
 *  journey ledger (fire-and-forget, best-effort — never blocks the
 *  approval race). Returns the recorded events. */
export function recordWorkflowApproval(
  runId: string,
  message: string,
  decision: 'approved' | 'rejected',
  surface: string,
): ApprovalJourneyEvent[] {
  const ledger = activeLedger;
  if (!ledger) return [];
  const events: ApprovalJourneyEvent[] = [];
  try {
    events.push(ledger.append({ type: 'approval.requested', id: runId, origin: 'workflow', subject: message }));
    events.push(
      ledger.append({
        type: decision === 'approved' ? 'approval.approved' : 'approval.rejected',
        id: runId,
        origin: 'workflow',
        surface,
      }),
    );
  } catch { /* best-effort */ }
  return events;
}

/** Record an ACP tool approval decision on the shared journey ledger.
 *  A write failure is reported to the caller so it cannot grant an unrecorded approval. */
export function isAcpApprovalChoice(value: string): boolean {
  return value.startsWith('choice:') && value.slice('choice:'.length).trim().length > 0;
}

export function recordAcpToolApproval(
  sessionId: string,
  toolName: string,
  decision: 'allow-once' | 'allow-always' | 'deny-once' | 'deny-always' | 'timeout' | 'cancelled' | string,
): ApprovalJourneyEvent[] {
  const ledger = activeLedger ?? new ApprovalJourneyLedger({ dir: join(effectiveInstanceRoot(), 'approval-audit') });
  const events: ApprovalJourneyEvent[] = [];
  const id = `acp:${sessionId}:${toolName}`;
  try {
    events.push(ledger.append({ type: 'approval.requested', id, origin: 'acp-tool', subject: toolName }));
    const approved = decision === 'allow-once' || decision === 'allow-always' || isAcpApprovalChoice(decision);
    const rejected = decision === 'deny-once' || decision === 'deny-always';
    events.push(
      ledger.append({
        type: approved ? 'approval.approved' : rejected ? 'approval.rejected' : 'approval.unanswered',
        outcome: decision,
        id,
        origin: 'acp-tool',
      }),
    );
  } catch (error) { throw error; }
  return events;
}
