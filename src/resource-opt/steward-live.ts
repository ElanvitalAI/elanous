// RESOURCE-OPT-STEWARD — live wiring: SeatAssign through the CLI (`eln seat assign … --json` · #40072), routine requests
// as one ledger mail each. Kept out of steward.ts so the steward stays pure (fixtures decide it).
import { OWNER_IDLE_WAKE_MS } from '../seat/hand-pool.js';
import { paneSeatOf } from '../seat/hand-pool-live.js';
import { vetoOwner } from '../org/land-authority.js';
import type { OrgDeps } from '../org/org-map.js';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { MatchingRow } from './matching-table.js';
import { STEWARD_UNAVAILABLE, type StewardAssignResult, type StewardDeps } from './steward.js';

type AssignRow = Extract<MatchingRow, { kind: 'assign' }>;

/** Parse `eln seat assign --json` output. Anything that is not its JSON (unknown command, crash) = unavailable. */
export function parseSeatAssignOutput(stdout: string, exitCode: number | null): StewardAssignResult {
  const line = stdout.trim().split('\n').reverse().find((l) => l.trim().startsWith('{'));
  if (line) {
    try {
      const parsed = JSON.parse(line) as { ok?: unknown; code?: unknown; reason?: unknown };
      if (parsed.ok === true) return { ok: true };
      if (parsed.ok === false) return { ok: false, ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}), reason: typeof parsed.reason === 'string' ? parsed.reason : 'refused' };
    } catch { /* not the result line */ }
  }
  return { ok: false, code: STEWARD_UNAVAILABLE, reason: `seat assign gave no result (exit ${exitCode ?? 'signal'})` };
}

/** SEAT-ASSIGN-ALERTS-TO-ASSIGNER: resource steward assigns as DSP (the federation assigner), never OP. */
export const RESOURCE_STEWARD_ACTOR = 'DSP';

export function liveStewardAssign(actor = RESOURCE_STEWARD_ACTOR, devices?: { panes: () => Promise<readonly { seat?: unknown; cwd?: unknown; status?: unknown }[] | null>; now: () => number; send: (row: AssignRow, version?: string) => Promise<StewardAssignResult> }): (row: AssignRow, version?: string) => Promise<StewardAssignResult> {
  return async (row, version) => {
    if (row.priority === 'P0' && row.why === 'owner-idle') {
      let panes: readonly { seat?: unknown; cwd?: unknown; status?: unknown }[] | null = null;
      try { panes = await (devices ? devices.panes() : (await import('../els/federation-client.js')).federationPanesForPool()); } catch { /* unknown */ }
      const matches = panes?.filter(p => paneSeatOf(p) === row.seat.toUpperCase()) ?? [];
      const now = devices ? devices.now() : Date.now();
      if (!matches.length || matches.some(p => {
        const status = p.status as { state?: unknown; since?: unknown } | null;
        return !status || typeof status.state !== 'string' || typeof status.since !== 'number' || !Number.isFinite(status.since) || status.since > now;
      })) return { ok: false, code: 'owner-idle-unmeasured', reason: 'Cannot measure owner idle duration from live panes' };
      if (matches.some(p => {
        const status = p.status as { state: string; since: number };
        return status.state !== 'IDLE' || now - status.since < OWNER_IDLE_WAKE_MS;
      })) return { ok: false, code: 'owner-idle-too-short', reason: 'Owner is not idle for the minimum duration' };
    }
    if (devices) return devices.send(row, version);
    const { elanousInvocation } = await import('../instance/spawn-elanous.js');
    const inv = elanousInvocation(['seat', 'assign', row.seat, row.cell, '--from', actor, '--json', '--caller', 'resource-steward', ...(version ? ['--version', version] : []),
      '--why', `[steward ${row.id}] ${row.priority} ${row.why} · idle ${row.idleMin ?? '?'}m`]);
    return new Promise((resolve) => {
      execFile(inv.command, [...inv.args], { timeout: 60_000, maxBuffer: 4 * 1024 * 1024, env: inv.env }, (error, stdout) => {
        const code = error && typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : error ? null : 0;
        resolve(parseSeatAssignOutput(String(stdout ?? ''), code));
      });
    });
  };
}

export interface StewardRequestPolicy { readonly pregateWindowMs: number; readonly judgeWindowMs: number; /** pregate-only sweep: desk submits per tick (1 … 300) */ readonly pregateSweepMaxPerTick?: number }

/** graphs/policies/resource-steward-requests.yaml → ms (clamped 1 min … 24 h). Throws when the file or a field is missing. */
export function readStewardRequestPolicy(path = join(import.meta.dir, '..', '..', 'graphs', 'policies', 'resource-steward-requests.yaml')): StewardRequestPolicy {
  const doc = parseYaml(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  const min = (field: string): number => {
    const v = doc && typeof doc === 'object' ? doc[field] : undefined;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`resource-steward-requests policy: ${field} must be a number (${path})`);
    return Math.min(24 * 60, Math.max(1, v)) * 60_000;
  };
  const sweep = doc && typeof doc === 'object' ? doc.pregate_sweep_max_per_tick : undefined;
  if (typeof sweep !== 'number' || !Number.isFinite(sweep)) throw new Error(`resource-steward-requests policy: pregate_sweep_max_per_tick must be a number (${path})`);
  return { pregateWindowMs: min('pregate_same_head_window_min'), judgeWindowMs: min('judge_same_cell_window_min'), pregateSweepMaxPerTick: Math.min(300, Math.max(1, Math.floor(sweep))) };
}

/** The ledger side of the dedupe: bodies of mail this sender posted since `sinceIso` carrying every ref in `refs`. */
export type StewardSentLookup = (sender: string, refs: readonly string[], sinceIso: string) => readonly string[];

export interface StewardRequestDedupe {
  readonly sent: StewardSentLookup;
  readonly policy?: () => StewardRequestPolicy;
  readonly now?: () => number;
  readonly log?: (event: string, data: Record<string, unknown>) => void;
}

/** Ledger lookup over the msg store (refs_json holds the JSON array of refs). */
export function msgStoreSentLookup(all: (sql: string, args: readonly (string | number)[]) => readonly unknown[]): StewardSentLookup {
  return (sender, refs, sinceIso) => {
    // Same LIKE shape as msg-store findRepeatHandAsk: the JSON-quoted ref, LIKE metacharacters escaped.
    const where = refs.map(() => "refs_json LIKE ? ESCAPE '\\'").join(' AND ');
    const rows = all(`SELECT body FROM msg_messages WHERE UPPER(sender) = ? AND created_at >= ?${where ? ` AND ${where}` : ''} ORDER BY id DESC LIMIT 50`,
      [sender.toUpperCase(), sinceIso, ...refs.map((ref) => `%${JSON.stringify(ref).replace(/[\\%_]/gu, (c) => `\\${c}`)}%`)]) as { body?: unknown }[];
    return rows.map((row) => String(row.body ?? ''));
  };
}

/** PREGATE-RESUBMIT-ORPHAN-HEAD — one pregate-light job on the gate desk (idempotent by (pr, head): the same head = the same job). */
export type StewardDeskSubmit = (job: { pr: number; head: string; by: string }) => { key: string; status: string; reused: boolean; requeued: boolean };

/** Requester when the PR's author seat is not a known seat (its done job is collected by this address). */
export const STEWARD_DESK_REQUESTER = 'steward';

/** The live desk door: `eln job submit --kind pregate-light --by <by> --param pr=<n> --param head=<sha>` in this process. */
export function liveStewardDeskSubmit(stateRoot?: string): StewardDeskSubmit {
  return ({ pr, head, by }) => {
    const gd = require('../kit/gate-desk/live.js') as typeof import('../kit/gate-desk/live.js');
    const { submit } = require('../kit/gate-desk/index.js') as typeof import('../kit/gate-desk/index.js');
    const root = stateRoot ?? (require('../instance/resolve.js') as typeof import('../instance/resolve.js')).effectiveInstanceRoot();
    const r = submit(gd.liveDeskStore(root), gd.loadJobKinds(), { kind: 'pregate-light', by, params: { pr: String(pr), head } }, Date.now());
    return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued };
  };
}

/** Routine requests as ledger mail (judge requests → the org map's veto owner · JUD-SPLIT-FU-CONSUMERS) from the HQ seat (one per PR head / judge cell — the steward dedupes).
 *  RESOURCE-STEWARD-REQUEST-DEDUPE — with `dedupe`, the same request already in the ledger inside its policy window (any
 *  process of this sender: a duplicate TUI, a restarted one) is not mailed again; it counts as sent. */
/** PREGATE-RESUBMIT-ORPHAN-HEAD (12-18: 93 non-draft PRs with no receipt on their current head) — with `desk`, a pregate row is
 *  submitted to the gate desk directly (by = the author seat · UNKNOWN → «steward»): a mail to an author seat with no body
 *  (OP · a stopped hand) evaporated. Mail is only the fallback when the desk refuses or throws (fail-open). */
export function liveStewardRequests(post: (mail: { from: string; to: string; kind: string; intent: 'request'; body: string; refs: string[] }) => unknown, actor = 'OP', orgDeps: OrgDeps = {}, dedupe?: StewardRequestDedupe, desk?: StewardDeskSubmit):
  Pick<StewardDeps, 'requestPregate' | 'requestJudge'> {
  const alreadySent = (refs: string[], windowOf: (p: StewardRequestPolicy) => number, same: (body: string) => boolean, what: Record<string, unknown>): boolean => {
    if (!dedupe) return false;
    try {
      const policy = (dedupe.policy ?? readStewardRequestPolicy)();
      const since = new Date((dedupe.now ?? Date.now)() - windowOf(policy)).toISOString();
      const hit = dedupe.sent(actor, refs, since).some(same);
      if (hit) dedupe.log?.('steward-request-deduped', what);
      return hit;
    } catch (error) {
      dedupe.log?.('steward-dedupe-failed', { ...what, error: String(error).slice(0, 200) });
      return false; // fail-open: a missed dedupe costs one duplicate mail, a wrong skip costs a stuck PR
    }
  };
  return {
    requestPregate: (row) => {
      const fullHead = row.headSha && row.headSha.length >= 40 ? row.headSha : null;
      if (desk && fullHead) {
        const by = row.seat === 'UNKNOWN' ? STEWARD_DESK_REQUESTER : row.seat;
        try {
          const job = desk({ pr: row.pr, head: fullHead, by });
          dedupe?.log?.('steward-pregate-desk', { pr: row.pr, head: row.head, by, key: job.key, status: job.status, reused: job.reused, requeued: job.requeued });
          return true;
        } catch (error) {
          dedupe?.log?.('steward-pregate-desk-failed', { pr: row.pr, head: row.head, by, error: String(error).slice(0, 200) });
        }
      }
      if (row.seat === 'UNKNOWN') return false;
      // The head rides as a structured ref (`head:<sha>`); mail sent before that ref existed is matched by its body line.
      const refs = [`pr:${row.pr}`, 'steward:pregate', `head:${row.head}`];
      const body = `[steward] pregate #${row.pr} on its current head ${row.head} (light) — no same-head receipt yet`;
      const what = { pr: row.pr, head: row.head };
      if (alreadySent(refs, (p) => p.pregateWindowMs, () => true, what)
        || alreadySent(refs.slice(0, 2), (p) => p.pregateWindowMs, (sent) => sent.includes(` head ${row.head} `), what)) return true;
      post({ from: actor, to: row.seat, kind: 'request', intent: 'request', refs, body });
      return true;
    },
    requestJudge: (row) => {
      const refs = [`cell:${row.cell}`, ...(row.pr ? [`pr:${row.pr}`] : []), 'steward:judge'];
      if (alreadySent([`cell:${row.cell}`, 'steward:judge'], (p) => p.judgeWindowMs, () => true, { cell: row.cell })) return true;
      post({ from: actor, to: vetoOwner(orgDeps), kind: 'request', intent: 'request', refs,
        body: `[steward] judge ${row.cell}${row.pr ? ` #${row.pr}` : ''} — waiting ${row.ageMin}m in the judge queue` });
      return true;
    },
  };
}
