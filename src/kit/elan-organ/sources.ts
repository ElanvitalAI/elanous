// kit/elan-organ/sources — live facts for an organ's shadow tick (ELAN-ORGANS). A source is named in organ.yaml `form.source`;
// an unknown name is unreadable (null), never an empty list. Members: a resident Elan is up when its own contract file
// (kit/elan-resident elanContractPath — written every tick of a resident Elan) is younger than `members_fresh_min`, down when
// older, unobserved when absent. Task Elans have no live slots in shadow (nothing is launched) · hands are not read in shadow
// (null — slots do not wait for a hand; the hand board is exercised by the sims until the live slice).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { elanContractPath } from '../elan-resident/contract.js';
import type { OrganSpec } from './spec.js';
import type { MemberStatus, OrganFacts } from './tick.js';

type Pending = NonNullable<OrganFacts['pending']>;

/** One refused PR as the land ledger last decided it (head · class · reason · whose move is next). */
export interface RefusedRow { readonly pr: number; readonly head: string | null; readonly at: string; readonly cls: string | null; readonly why: string | null; readonly nextOwner: string | null }

/** The land graph's VERDICT events (a decision · a land-step refusal · a landing): `noticed` · `card` · `stall` · `receipt.*` …
 *  rows interleave with them and say nothing about whether the PR is refused now (12-06: the latest-of-any-event rule found 0
 *  refused PRs while 5 waited on a hand). */
const VERDICT_EVENTS: ReadonlySet<string> = new Set(['refused', 'decision', 'landing', 'landed']);

/** `land-ledger-refused` rows: PRs whose latest land-graph VERDICT event is a refusal (`refused` · `decision` action `refuse`) —
 *  synthetic rows skipped. Reads the ledger file itself (land-graph.ts landHome · ledger.jsonl) — importing the land graph module
 *  would pull the whole landing stack into a read view. A torn line is skipped (the same rule as land-graph readLedger). */
export function landLedgerRefusedRows(stateRoot: string): RefusedRow[] | string {
  const p = join(stateRoot, 'land-graph', 'ledger.jsonl');
  if (!existsSync(p)) return 'no land ledger on this state root';
  try {
    const last = new Map<number, RefusedRow & { refused: boolean }>();
    for (const l of readFileSync(p, 'utf8').split('\n')) {
      if (!l) continue;
      let r: { pr?: unknown; event?: unknown; action?: unknown; at?: unknown; synthetic?: unknown; head?: unknown; cls?: unknown; why?: unknown; next?: { owner?: unknown } | null };
      try { r = JSON.parse(l) as typeof r; } catch { continue; }
      if (r.synthetic || typeof r.pr !== 'number' || typeof r.event !== 'string' || typeof r.at !== 'string' || !VERDICT_EVENTS.has(r.event)) continue;
      const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
      last.set(r.pr, { pr: r.pr, at: r.at, head: str(r.head), cls: str(r.cls), why: str(r.why), nextOwner: str(r.next?.owner),
        refused: r.event === 'refused' || (r.event === 'decision' && r.action === 'refuse') });
    }
    return [...last.values()].filter(r => r.refused).map(({ refused: _r, ...row }) => row);
  } catch (e) { return `land ledger unreadable: ${String(e).slice(0, 120)}`; }
}

async function landLedgerRefused(stateRoot: string): Promise<Pending | string> {
  const rows = landLedgerRefusedRows(stateRoot);
  return typeof rows === 'string' ? rows : rows.map(r => ({ id: String(r.pr), since: r.at }));
}

/** `elan-escalation`: missions whose single Elan's captain chose form-organ (kit/elan-organ/escalate.ts) — one JSON line each in
 *  `<state>/elan-organ/escalations.jsonl` ({ id, since, files? }); the latest line per id wins, `closed: true` drops it. */
async function elanEscalations(stateRoot: string): Promise<Pending | string> {
  const p = join(stateRoot, 'elan-organ', 'escalations.jsonl');
  if (!existsSync(p)) return 'no escalation ledger on this state root';
  const last = new Map<string, { since: string; files?: string[]; closed?: boolean }>();
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l) continue;
    try {
      const r = JSON.parse(l) as { id?: unknown; since?: unknown; files?: unknown; closed?: unknown };
      if (typeof r.id === 'string' && typeof r.since === 'string') last.set(r.id, { since: r.since, ...(Array.isArray(r.files) ? { files: r.files.map(String) } : {}), closed: r.closed === true });
    } catch { /* a torn line is skipped */ }
  }
  return [...last.entries()].filter(([, r]) => !r.closed).map(([id, r]) => ({ id, since: r.since, ...(r.files ? { files: r.files } : {}) }));
}

const SOURCES: Readonly<Record<string, (stateRoot: string) => Promise<Pending | string>>> = { 'land-ledger-refused': landLedgerRefused, 'elan-escalation': elanEscalations };
export const organSourceNames = (): string[] => Object.keys(SOURCES);

export function residentStatus(stateRoot: string, agent: string, nowMs: number, freshMin: number): MemberStatus | null {
  const p = elanContractPath(stateRoot, agent);
  if (!existsSync(p)) return null;
  return nowMs - statSync(p).mtimeMs <= freshMin * 60_000 ? 'up' : 'down'; // not-policy: unit conversion (min → ms)
}

export async function liveOrganFacts(spec: OrganSpec, stateRoot: string, now: Date): Promise<OrganFacts> {
  const src = SOURCES[spec.form.source];
  const got = src ? await src(stateRoot) : `no source adapter named ${spec.form.source} (known: ${organSourceNames().join(', ')})`;
  const members: Record<string, MemberStatus> = {};
  for (const m of spec.members) if (m.kind === 'resident') {
    const s = residentStatus(stateRoot, m.agent!, now.getTime(), spec.membersFreshMin);
    if (s) members[m.role] = s;
  }
  return typeof got === 'string' ? { pending: null, unreadable: got, members, hands: null } : { pending: got, members, hands: null };
}
