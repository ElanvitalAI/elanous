// kit/elan-organ/coordinator-observe — the live body of a coordinator super Elan (UX-SUPER-ELAN-LIVE · MK-SUPER-ELAN-LIVE ·
// TC-SUPER-ELAN-LIVE · CEO 12-09 16:4x «손탭 다 은퇴 · 셋 다 바로 실전» · No shadow mode).
// S: ux/mk/tc-super-agent ran `shadow-agreement.observe` — they predicted the seat's decisions and moved nothing; the seat tabs are
//    retired, so the shadow body left the domain with no coordinator at all.
// C: the OP organ already shows the live form — an organ declaration whose captain is the resident coordinator, sensing members,
//    and one shared tick engine (organTick · no per-organ TS).
// A: one shared node kind body: find the organ whose convener is this agent → read its own form.source (seat-cells:<SEAT>) →
//    one organ tick (state · channel · memory) → the front red (the cell waiting longest) → one prescription row (owner · door ·
//    due · verify) for the supply member → KPI file <state>/loop-agents/<agent>/organ-observe.json (agent.yaml kpis[].from).
// 세 얼굴: 관측 = organ-observe.json ⊕ <state>/elan/organs/<id>/prescriptions.jsonl ⊕ `eln elan organs --organ <id>` /
//          판단 근거 = organ.yaml contract.kpis (seat_cells_waiting · oldest_cell_wait_min) — every number is the organ's policy /
//          수복과 인계 = the same unit is prescribed once per head (since) · an unreadable source = outcome unknown with its reason
//          (never an empty «ok») · the hands get the work through the supply member's own door, never this body.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRxOnce, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRxFile, type RxRow } from '../elan-ledger/index.js';
import { liveOrganFacts } from './sources.js';
import { loadOrgans, type OrganSpec } from './spec.js';
import { runOrganTick } from './store.js';
import type { OrganFacts } from './tick.js';

const MIN_MS = 60_000; // not-policy: unit conversion

/** One ELAN-V2 Rx row (kit/elan-ledger) ⊕ the organ's own fields its readers keep (organ · unit · since · owner). */
export type Prescription = RxRow & {
  readonly organ: string; readonly unit: string; readonly since: string;
  /** Who acts (the organ's supply member · else its convener) — the same address as `actor`. */
  readonly owner: string;
};
export interface CoordinatorObservation {
  readonly at: string; readonly agent: string; readonly organ: string | null; readonly seat: string | null;
  readonly outcome: 'ok' | 'breach' | 'unknown' | 'off';
  readonly why: string;
  readonly kpi: { readonly seatCellsWaiting: number | null; readonly oldestCellWaitMin: number | null; readonly breaches: number | null };
  readonly breaches: readonly string[];
  readonly captain: string | null;
  readonly membersDown: readonly string[];
  readonly frontRed: { readonly unit: string; readonly since: string; readonly waitMin: number } | null;
  readonly prescription: Prescription | null;
  /** SUPER-ELAN-MAIL-INTAKE: mails to the organ's address read this tick → intake Rx ids. */
  readonly mail?: { readonly read: number; readonly rows: readonly string[]; readonly stale?: number };
}

/** The organ this coordinator captains: its convener member is this resident agent. */
export function organOfCoordinator(organs: readonly OrganSpec[], agentId: string): OrganSpec | null {
  return organs.find(o => o.members.some(m => m.role === 'convener' && m.kind === 'resident' && m.agent === agentId)) ?? null;
}

/** `seat-cells:<SEAT>` → SEAT (null for any other source). */
export const seatOfSource = (source: string): string | null => (source.startsWith('seat-cells:') ? source.slice('seat-cells:'.length).trim() || null : null);

const target = (spec: OrganSpec, name: string): number | null => spec.contract.kpis.find(k => k.name === name)?.target ?? null;

/** Pure: facts → KPI · breaches · front red · prescription (no writes). */
export function judgeCoordinator(spec: OrganSpec, agentId: string, facts: OrganFacts, now: Date): Omit<CoordinatorObservation, 'captain'> {
  const at = now.toISOString();
  const seat = seatOfSource(spec.form.source);
  const membersDown = Object.entries(facts.members).filter(([, s]) => s === 'down').map(([r]) => r).sort();
  const base = { at, agent: agentId, organ: spec.id, seat, membersDown };
  if (spec.level === 'off') return { ...base, outcome: 'off', why: 'organ level off', kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: null }, breaches: [], frontRed: null, prescription: null };
  if (facts.pending === null) return { ...base, outcome: 'unknown', why: `source ${spec.form.source} unreadable: ${facts.unreadable ?? 'no reason'}`, kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: null }, breaches: [], frontRed: null, prescription: null };
  const waits = facts.pending.map(u => ({ unit: u.id, since: u.since, waitMin: Math.max(0, Math.floor((now.getTime() - Date.parse(u.since)) / MIN_MS)) }))
    .filter(u => Number.isFinite(u.waitMin)).sort((a, b) => b.waitMin - a.waitMin || a.unit.localeCompare(b.unit));
  const kpi: { seatCellsWaiting: number; oldestCellWaitMin: number; breaches: number } = { seatCellsWaiting: waits.length, oldestCellWaitMin: waits[0]?.waitMin ?? 0, breaches: 0 };
  const breaches: string[] = [];
  const maxWaiting = target(spec, 'seat_cells_waiting'); const maxWait = target(spec, 'oldest_cell_wait_min');
  if (maxWaiting !== null && kpi.seatCellsWaiting > maxWaiting) breaches.push(`seat_cells_waiting ${kpi.seatCellsWaiting} > ${maxWaiting}`);
  if (maxWait !== null && kpi.oldestCellWaitMin > maxWait) breaches.push(`oldest_cell_wait_min ${kpi.oldestCellWaitMin} > ${maxWait}`);
  kpi.breaches = breaches.length;
  // the front red = the source's first unit (board → priority → wait · seat-cells order), not the longest wait across boards
  const first = facts.pending[0];
  const frontRed = breaches.length && first ? waits.find(w => w.unit === first.id) ?? null : null;
  const supply = spec.members.find(m => m.role === 'supply' && m.kind === 'resident')?.agent ?? spec.members.find(m => m.role === 'convener')?.agent ?? agentId;
  const cell = frontRed ? frontRed.unit.split('@')[0]! : '';
  const board = frontRed ? frontRed.unit.split('@')[1] ?? '' : '';
  // verify = a predicate on this organ's own KPI read: the breached target holds again (the front red left or was claimed)
  const waitBreached = maxWait !== null && kpi.oldestCellWaitMin > maxWait;
  const prescription: Prescription | null = frontRed ? {
    ...rxRow({ id: `${spec.id}:${frontRed.unit}@${frontRed.since}`, elan: spec.id.toUpperCase(), kpi: waitBreached ? 'oldest_cell_wait_min' : 'seat_cells_waiting',
      symptom: `cell ${cell} on board ${board} waits ${frontRed.waitMin} min (front red) — leaves yellow or is claimed by a hand before due`,
      actor: supply.toUpperCase(), door: `eln work next --seat ${seat ?? spec.id.toUpperCase()}`,
      due: new Date(now.getTime() + (maxWait ?? spec.form.windowMin) * MIN_MS).toISOString(),
      verify: waitBreached ? `oldest_cell_wait_min <= ${maxWait}` : `seat_cells_waiting <= ${maxWaiting}`,
      // on a miss: the organ's own coordinator address (= the organ id · liaison-map actor · e.g. MK) → OP → DIRECTOR
      succession: [spec.id.toUpperCase()] }, now, loadElanLedgerPolicy()),
    organ: spec.id, unit: frontRed.unit, since: frontRed.since, owner: supply.toUpperCase(),
  } : null;
  return { ...base, outcome: breaches.length ? 'breach' : 'ok', why: breaches.join(' · ') || `${kpi.seatCellsWaiting} waiting · oldest ${kpi.oldestCellWaitMin} min`, kpi, breaches, frontRed, prescription };
}

/** graphs/policies/coordinator-authority.yaml — the organ's `assign` decision cap (null = no cap declared). TC-AUTHORITY. */
export function assignCap(organ: string, path = join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml')): number | null {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const doc = parse(readFileSync(path, 'utf8')) as { organs?: Record<string, { decisions?: Record<string, { per_hour_max?: unknown; mode?: unknown }> }> };
    const v = doc.organs?.[organ]?.decisions?.assign?.per_hour_max;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
  } catch { return null; }
}

/** The organ family of the Rx path policy (graphs/policies/elan-ledger.yaml paths.rx.organ = elan/organs/{organ}/prescriptions.jsonl). */
export const prescriptionsPath = (stateRoot: string, organ: string): string => rxPath(stateRoot, 'organ', { organ }, loadElanLedgerPolicy());
export const observationPath = (stateRoot: string, agentId: string): string => join(stateRoot, 'loop-agents', agentId, 'organ-observe.json');

/** The organ's own mail (its address · TC · UX · MK): unacked mails · a receipt reply · ack. Tests inject; live = the msg store. */
export interface OrganMailPort {
  unread(address: string, max: number): { id: number; from: string; body: string; at?: string }[];
  reply(to: string, from: string, body: string, replyTo: number): void;
  ack(address: string, id: number): void;
}
export function liveOrganMail(): OrganMailPort {
  const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  const withStore = <T>(f: (s: import('../../msg/msg-store.js').MsgStore) => T): T => { const s = m.openMsgStore(m.defaultMsgStorePath()); try { return f(s); } finally { s.close(); } };
  return {
    unread: (address, max) => withStore(s => s.listByRecipient(address, 0, Math.max(1, Math.min(1000, max))).map(x => ({ id: x.id, from: x.from, body: x.body, at: x.createdAt }))),
    reply: (to, from, body, replyTo) => { withStore(s => s.post({ from, to, kind: 'reply', body, replyTo } as Parameters<typeof s.post>[0])); },
    ack: (address, id) => { withStore(s => s.ackMessage(address, id, 'acked')); },
  };
}
function mailPolicy(): { perTick: number; dueMin: number; maxAgeMin: number; staleAckPerTick: number } {
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = (parse(readFileSync(join(import.meta.dir, '../../../graphs/policies/coordinator-organs.yaml'), 'utf8')) ?? {}) as { mail_per_tick?: unknown; mail_due_min?: unknown; mail_max_age_min?: unknown; mail_stale_ack_per_tick?: unknown };
  const n = (v: unknown, k: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`coordinator-organs.yaml ${k}`); return v; };
  return { perTick: n(doc.mail_per_tick, 'mail_per_tick'), dueMin: n(doc.mail_due_min, 'mail_due_min'),
    maxAgeMin: n(doc.mail_max_age_min, 'mail_max_age_min'), staleAckPerTick: n(doc.mail_stale_ack_per_tick, 'mail_stale_ack_per_tick') };
}
/** Read the organ's own mail into intake Rx rows (once per mail id) · receipt reply · ack. Errors leave the mail unread (next tick). */
export function intakeOrganMail(spec: OrganSpec, agentId: string, stateRoot: string, now: Date, port: OrganMailPort): { read: number; rows: string[]; stale?: number } {
  const address = spec.id.toUpperCase();
  const pol = mailPolicy();
  // ORGAN-MAIL-STALE (12-10 09:0x live: TC 467 unread, oldest from retired hand tabs — 5 receipts a tick went to dead seats and the
  // intake rows filled the hourly cap): a mail older than mail_max_age_min is acked without a row or a reply (counted in `stale`) —
  // its sender is gone or already answered elsewhere · the backlog drains at mail_stale_ack_per_tick without crowding fresh mail.
  const batch = port.unread(address, pol.perTick + pol.staleAckPerTick);
  const isStale = (m: { at?: string }): boolean => !!m.at && Number.isFinite(Date.parse(m.at)) && now.getTime() - Date.parse(m.at) > pol.maxAgeMin * MIN_MS;
  let stale = 0;
  for (const m of batch) if (isStale(m) && stale < pol.staleAckPerTick) { port.ack(address, m.id); stale++; }
  const mails = batch.filter(m => !isStale(m)).slice(0, pol.perTick);
  const p = prescriptionsPath(stateRoot, spec.id);
  const rows: string[] = [];
  for (const mail of mails) {
    const row = rxRow({ id: `${spec.id}:mail#${mail.id}`, elan: address, kpi: 'organ_mail_unanswered',
      symptom: `mail #${mail.id} from ${mail.from}: ${mail.body.replace(/\s+/g, ' ').slice(0, 160)}`,
      actor: address, door: `${agentId} organ judgement (next tick · front red ⊕ prescription)`,
      due: new Date(now.getTime() + pol.dueMin * MIN_MS).toISOString(), verify: 'answered in the organ ledger or by a prescription row',
      succession: ['OP'] }, now, loadElanLedgerPolicy());
    appendRxOnce(p, [row], () => ({ organ: spec.id, unit: `mail#${mail.id}`, since: now.toISOString(), owner: address, mail: mail.id, from: mail.from }));
    port.reply(mail.from, address, `[${address} 기관 접수] #${mail.id} → 처방 원장 행 ${row.id} · 기한 ${row.due} · 다음 틱에 판단(가장 앞 빨강과 함께) — 원장 ${p.replace(stateRoot, '<state>')}`, mail.id);
    port.ack(address, mail.id);
    rows.push(row.id);
  }
  return { read: mails.length, rows, ...(stale ? { stale } : {}) };
}

/** Live: one observation of this coordinator's organ with its writes (organ tick · prescription row · KPI file). */
export async function observeCoordinatorOrgan(o: { stateRoot: string; agentId: string; now?: Date; organs?: readonly OrganSpec[]; mail?: OrganMailPort }): Promise<CoordinatorObservation> {
  const now = o.now ?? new Date();
  const organs = o.organs ?? loadOrgans().flatMap(x => (x.spec ? [x.spec] : []));
  const spec = organOfCoordinator(organs, o.agentId);
  let obs: CoordinatorObservation;
  if (!spec) {
    obs = { at: now.toISOString(), agent: o.agentId, organ: null, seat: null, outcome: 'unknown', why: `no organ names ${o.agentId} as its convener (graphs/loop-agents/_organs/*/organ.yaml)`,
      kpi: { seatCellsWaiting: null, oldestCellWaitMin: null, breaches: null }, breaches: [], captain: null, membersDown: [], frontRed: null, prescription: null };
  } else {
    const facts = await liveOrganFacts(spec, o.stateRoot, now);
    // the coordinator itself is the one ticking — it is up by construction this tick
    const self = { ...facts, members: { ...facts.members, convener: 'up' as const } };
    const tick = await runOrganTick(spec, o.stateRoot, self, now);
    const j = judgeCoordinator(spec, o.agentId, self, now);
    obs = { ...j, captain: tick.state.captain?.role ?? null };
    const p = prescriptionsPath(o.stateRoot, spec.id);
    // one sweep on this tick's KPI read: verify holds → verified · due passed → the next succession address (kit/elan-ledger)
    const read = (k: string): number | null => (k === 'oldest_cell_wait_min' ? j.kpi.oldestCellWaitMin : k === 'seat_cells_waiting' ? j.kpi.seatCellsWaiting : null);
    if (j.outcome !== 'off') sweepRxFile(p, now, read, loadElanLedgerPolicy());
    // the same unit on the same since (head) is prescribed once
    // the organ's own rows inside the last hour are capped (coordinator-authority.yaml assign.per_hour_max) — over the cap = no new row
    const cap = assignCap(spec.id);
    const lastHour = readRx(p).filter(r => now.getTime() - Date.parse(r.at) < 60 * MIN_MS && r.id.startsWith(`${spec.id}:`) && !r.id.startsWith(`${spec.id}:mail#`)).length; // not-policy: «per hour» = 60 min
    if (j.prescription && cap !== null && lastHour >= cap) obs = { ...obs, prescription: null, why: `${obs.why} · prescription cap ${cap}/h reached` };
    else if (j.prescription) { const { organ, unit, since, owner } = j.prescription; appendRxOnce(p, [j.prescription], () => ({ organ, unit, since, owner })); }
    // SUPER-ELAN-MAIL-INTAKE: the organ reads its own mail (its address) — the kind runner passes the live msg store · absent = none
    if (o.mail && j.outcome !== 'off') {
      try { obs = { ...obs, mail: intakeOrganMail(spec, o.agentId, o.stateRoot, now, o.mail) }; }
      catch (e) { obs = { ...obs, why: `${obs.why} · mail intake failed: ${e instanceof Error ? e.message : String(e)}` }; }
    }
  }
  const out = observationPath(o.stateRoot, o.agentId);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(obs)); renameSync(tmp, out);
  return obs;
}
