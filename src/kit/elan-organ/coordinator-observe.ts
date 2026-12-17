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
import { appendFileSync, existsSync as existsSyncFs, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appendRx, appendRxOnce, loadElanLedgerPolicy, readRx, rxPath, rxRow, sweepRxFile, type ElanLedgerPolicy, type RxRow } from '../elan-ledger/index.js';
import { liveOrganFacts } from './sources.js';
import { defaultMsgStorePath as defaultMsgStorePathOf } from '../../msg/msg-path.js';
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
  /** ELAN-BRAIN-RESULT-WIRING: a prescription row was written this tick (a new head, or the brain's re-issue) — the node's «acted» */
  readonly prescribedNew?: boolean;
  /** the brain pick this tick consumed (`action:target`) · its re-issue row id, or why none */
  readonly brainPick?: { readonly pick: string; readonly row: string | null; readonly why: string };
  /** SUPER-ELAN-MAIL-INTAKE: mails to the organ's address read this tick → intake Rx ids. */
  readonly mail?: { readonly read: number; readonly rows: readonly string[]; readonly stale?: number; readonly seen?: number; readonly routed?: Readonly<Record<string, number>>; readonly lanes?: Readonly<Record<string, number>> };
  /** OWNER-LIVENESS-GATE: rows whose whole owner chain is silent this tick (red · one COS card) */
  readonly ownerless?: readonly string[];
  /** TC-ACT-DOORS: the organ's own L2 acts this tick (door · acted · capped · undo file) */
  readonly acts?: { readonly door: string; readonly acted: number; readonly failed: number; readonly capped: number; readonly yellowSeen: number; readonly undoFile: string | null; readonly remembered?: number; readonly breaker?: boolean };
  /** TC-ELAN-ACTS-ON-MAIL: task slots the organ split with no body bound → one COS card each (once per unit). */
  readonly unbound?: readonly string[];
  /** TC-STAGE-JAM-PRESCRIBE: the first short pipeline stage this tick ⊕ its cause ⊕ what was written (stage-jam.ts) */
  readonly stageJam?: import('./stage-jam-live.js').StageJamObservation;
  /** TC-SUBCOORD-WATCH: the sub-coordinator findings this tick ⊕ rows / cells written */
  readonly subcoords?: import('./subcoord-watch.js').SubWatchObservation;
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
      succession: [spec.id.toUpperCase()] }, now, organLedgerPolicy()),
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
export interface OrganMail { id: number; from: string; body: string; at?: string; kind?: string;
  /** MACHINE-MAIL-NOT-CELL r1: the message fields that say a person stands behind it — such a mail never takes a machine lane */
  crownDirective?: string; needsAck?: boolean; intent?: string; originKind?: string; delegatedByCrown?: boolean; refs?: readonly string[] }
export interface OrganMailPort {
  unread(address: string, max: number): OrganMail[];
  reply(to: string, from: string, body: string, replyTo: number): void;
  /** «seen» receipt then ack (the wake-seen result contract reads that receipt · kit/outcome-check) · seenRequired = a failed
   *  receipt throws before the ack (the mail stays unread for the next tick). */
  ack(address: string, id: number, o?: { readonly seenRequired?: boolean }): void;
  /** TC-STAGE-JAM-PRESCRIBE: one wake line to a prescription's owner (intent request · once per key) · true = posted. */
  notify?(to: string, from: string, body: string, key: string): boolean;
  /** TC-ELAN-ACTS-ON-MAIL fleet-goal door: one yellow code cell through the cell door · the cell id, or null = the door refused. */
  /** `mail` = the source mail id · or a ledger ref string (TC-SUBCOORD-WATCH: a defect the organ measured, not a mail) */
  fileGoal?(cell: string, title: string, owner: string, mail: number | string, body: string, claim: string): string | null;
  /** TC-ELAN-ACTS-ON-MAIL cos-card door: one forward to COS (a person's judgement) · true = posted. */
  cosCard?(from: string, body: string, ref: string): boolean;
  /** TC-ACT-DOORS: one stored mail by id (the mail-drain door reads the original before closing its cell) · null = gone */
  get?(id: number): OrganMail | null;
}
function liveFileGoal(cell: string, title: string, owner: string, mail: number | string, body: string, claim: string): string | null {
  const src = typeof mail === 'number' ? `msg:${mail}` : mail;
  const g = mailPolicy().route.goalCell;
  const env = { ...process.env, ELANOUS_TRACK: owner };
  const run = (argv: string[]): void => {
    const r = Bun.spawnSync(argv, { env, timeout: g.timeoutSec * 1000, stdout: 'pipe', stderr: 'pipe' }); // not-policy: unit conversion
    if (r.exitCode !== 0) throw new Error(`${argv.slice(0, 4).join(' ')} rc=${r.exitCode}: ${(`${r.stderr?.toString() ?? ''}\n${r.stdout?.toString() ?? ''}`).trim().split('\n').filter(l => /❌|error/iu.test(l)).pop()?.slice(0, 200) ?? ''}`);
  };
  const proof = `${g.proofCli} ${g.proofCommand.replaceAll('{world}', g.world).replaceAll('{cell}', cell)}`;
  // ① the goal contract through the cell door (a planned scene the goal's PR writes · principles-lint core-edge-proof)
  const dir = mkdtempSync(join(tmpdir(), 'organ-goal-')); const contract = join(dir, `${cell}.contract.yaml`);
  try {
    run([...g.contractArgv, cell, '--claim', claim, '--proof', `new-scene:${g.world}/${cell}`, '--edge', `${src} 원문이 요구한 경계`,
      '--kind', g.kind, '--event', `합성 ${src} 주입 → 요청이 처리된다`, '--no-scaffold', '--out', contract]);
    // ② the cell on the board (the mail's whole ask travels with it · `eln msg thread <id>` is the original)
    run([...g.argv, cell, title, '--contract', contract, '--owner', owner, '--priority', g.priority, '--kind', g.kind,
      '--done', `${claim} · 완료 경계 증거 명령: ${proof}`, '--proof-universe', g.proofUniverse, '--proof-command', proof,
      '--body', `${body}\n\n— filed by the ${owner} organ mail intake from ${src} (graphs/policies/coordinator-organs.yaml mail_route · TC-ELAN-ACTS-ON-MAIL) · the fleet conductor authors the goal`]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  return cell;
}
/** A person stands behind this mail (crown · human origin · crown-delegated · relayed · decision/question from a non-machine sender · relay body mark) — such a
 *  mail never takes a machine lane and its cell is never drained (TC-ACT-DOORS uses the same test). */
/** The machine-sender row this mail travels under — a derived (infoOnly) sender's mail is a machine event only when it is explicitly
 *  informational (intent info|alert · or, without an intent, kind info|notice|alert) — OP 12-17 (가): a loop actor's real ask still files. */
export function machineSenderOf(m: OrganMail, pol: MailPolicy): { readonly lane: string } | null {
  const row = pol.route.machineSenders[m.from.toUpperCase()];
  if (!row) return null;
  if (!row.infoOnly) return row;
  // a derived sender counts only for explicitly informational mail — requests · questions · decisions · replies keep their existing path
  const intent = (m.intent ?? '').toLowerCase(); const kind = (m.kind ?? '').toLowerCase();
  const informational = intent ? ['info', 'alert'].includes(intent) : ['info', 'notice', 'alert'].includes(kind);
  return informational ? row : null;
}
export function mailPersonBehind(m: OrganMail, pol: MailPolicy = mailPolicy()): boolean {
  // TC-MAIL-CELL-GEN-STOP (12-17): machine organs post their own events as intent «decision» (guardian voice · HQ CPU budget ·
  // judge butler evidence asks) — after #47079 every GUARDIAN/JUDGE-BUTLER mail still read «person behind» and filed a TC-MAIL cell.
  // For a machine sender only the person marks count (crown · human origin · crown-delegated · forwarded · relay body).
  const machine = !!machineSenderOf(m, pol);
  return !!m.crownDirective?.trim() || m.originKind === 'human'
    || m.delegatedByCrown === true || (m.refs ?? []).some(r => r.startsWith('forwarded-from:'))
    || (!machine && (['decision', 'question'].includes((m.intent ?? '').toLowerCase()) || ['decision', 'question'].includes((m.kind ?? '').toLowerCase())))
    || pol.route.humanRelayBody.test(m.body);
}
/** One stored message → the organ's mail view (the person marks travel · MACHINE-MAIL-NOT-CELL). */
export const organMailOf = (x: import('../../msg/msg-store.js').Message): OrganMail => ({ id: x.id, from: x.from, body: x.body, at: x.createdAt, ...(x.kind ? { kind: x.kind } : {}),
      ...(x.crownDirective ? { crownDirective: x.crownDirective } : {}), ...(x.needsAck !== undefined ? { needsAck: x.needsAck } : {}),
      ...(x.intent ? { intent: x.intent } : {}), ...(x.origin?.kind ? { originKind: x.origin.kind } : {}),
      ...(x.origin?.delegatedByCrown ? { delegatedByCrown: true } : {}), ...(x.refs?.length ? { refs: x.refs } : {}) });
/** The live port over the msg store · `storePath` = a scene's temp store (absent = the installed store). */
export function liveOrganMail(storePath?: string): OrganMailPort {
  const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  const withStore = <T>(f: (s: import('../../msg/msg-store.js').MsgStore) => T): T => { const s = m.openMsgStore(storePath ?? m.defaultMsgStorePath()); try { return f(s); } finally { s.close(); } };
  return {
    unread: (address, max) => withStore(s => s.listByRecipient(address, 0, Math.max(1, Math.min(1000, max))).map(organMailOf)),
    get: id => withStore(s => { const x = s.getMessage(id); return x ? organMailOf(x) : null; }),
    reply: (to, from, body, replyTo) => { withStore(s => s.post({ from, to, kind: 'reply', body, replyTo } as Parameters<typeof s.post>[0])); },
    ack: (address, id, o) => {
      withStore(s => {
        // the organ read it: the same «seen» a seat's CLI ack leaves (wake-seen contract) — written BEFORE the ack, so a failed
        // receipt leaves the mail unread and the next tick retries (a stale mail is acked even when the receipt fails)
        try { s.recordReceipt({ messageId: id, recipient: address, state: 'seen', source: 'loop-agent' }); }
        catch (e) { if (o?.seenRequired) throw e; }
        s.ackMessage(address, id, 'acked');
      });
    },
    fileGoal: liveFileGoal,
    cosCard: (from, body, ref) => { withStore(s => s.post({ from, to: 'COS', kind: 'question', body, refs: [ref] } as Parameters<typeof s.post>[0])); return true; },
    notify: (to, from, body, key) => {
      const { appendOnce } = require('../../msg/append-once.js') as typeof import('../../msg/append-once.js');
      return withStore(s => appendOnce(s, key, () => ({ from, to, body, intent: 'request', refs: [key] } as import('../../msg/msg-store.js').MessageEnvelope)).fresh);
    },
  };
}
export interface MailRoute { readonly kinds: readonly string[]; readonly door: 'fleet-goal' | 'cos-card'; readonly actor: string }
export interface MailPolicy {
  perTick: number; dueMin: number; maxAgeMin: number; staleAckPerTick: number;
  route: { ackOnlyKinds: readonly string[]; ackOnlyBody: RegExp; noReader: readonly string[]; receiptPerPeer: { max: number; windowMin: number }; routes: readonly MailRoute[]; doorRetryMax: number;
    fullClaimSenders: readonly string[];
    /** MACHINE-MAIL-NOT-CELL (B5): machine sender → the incident lane that already owns the event (no cell · no row · ack ⊕ seen) */
    /** infoOnly = derived from the liaison map (OP 12-17 (가)): only its non-request mail is a machine event — a request still files */
    machineSenders: Readonly<Record<string, { readonly lane: string; readonly infoOnly?: true }>>;
    /** a body this matches is a person's ask relayed by a machine (crown id · forwarded-from) — never a machine lane */
    humanRelayBody: RegExp;
    goalGuidance: readonly { sender: string; bodyPattern: RegExp; text: string }[];
    goalCell: { id: string; titleMaxChars: number; claimPrefix: string; argv: readonly string[]; contractArgv: readonly string[]; world: string; priority: string; kind: string; proofUniverse: string; proofCli: string; proofCommand: string; timeoutSec: number }; successionTail: readonly string[] };
  slotUnboundCardTo: string;
}
export function mailPolicy(path = join(import.meta.dir, '../../../graphs/policies/coordinator-organs.yaml')): MailPolicy {
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = (parse(readFileSync(path, 'utf8')) ?? {}) as Record<string, unknown>;
  const n = (v: unknown, k: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`coordinator-organs.yaml ${k}`); return v; };
  const strs = (v: unknown, k: string): string[] => { if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x)) throw new Error(`coordinator-organs.yaml ${k}`); return v as string[]; };
  const str = (v: unknown, k: string): string => { if (typeof v !== 'string' || !v) throw new Error(`coordinator-organs.yaml ${k}`); return v; };
  const r = (doc.mail_route ?? {}) as Record<string, unknown>;
  const rp = (r.receipt_per_peer ?? {}) as Record<string, unknown>;
  const gc = (r.goal_cell ?? {}) as Record<string, unknown>;
  const guidance = r.goal_guidance ?? [];
  if (!Array.isArray(guidance)) throw new Error('coordinator-organs.yaml mail_route.goal_guidance: expected a list');
  const goalGuidance = guidance.map((x, i) => {
    const row = (x ?? {}) as Record<string, unknown>;
    const key = `mail_route.goal_guidance[${i}]`;
    return { sender: str(row.sender, `${key}.sender`).toUpperCase(),
      bodyPattern: new RegExp(str(row.body_pattern, `${key}.body_pattern`), 'u'), text: str(row.text, `${key}.text`) };
  });
  const routes = (Array.isArray(r.routes) ? r.routes : []).map((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>;
    const door = str(o.door, `mail_route.routes[${i}].door`);
    if (door !== 'fleet-goal' && door !== 'cos-card') throw new Error(`coordinator-organs.yaml mail_route.routes[${i}].door: fleet-goal | cos-card`);
    return { kinds: strs(o.kinds, `mail_route.routes[${i}].kinds`), door, actor: str(o.actor, `mail_route.routes[${i}].actor`) } as MailRoute;
  });
  if (!routes.length) throw new Error('coordinator-organs.yaml mail_route.routes: at least one');
  const ms = r.machine_senders ?? [];
  if (!Array.isArray(ms)) throw new Error('coordinator-organs.yaml mail_route.machine_senders: expected a list');
  const machineSenders: Record<string, { lane: string; infoOnly?: true }> = {};
  ms.forEach((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>; const key = `mail_route.machine_senders[${i}]`;
    const sender = str(o.sender, `${key}.sender`).toUpperCase();
    if (machineSenders[sender]) throw new Error(`coordinator-organs.yaml ${key}: duplicate sender ${sender}`);
    machineSenders[sender] = { lane: str(o.lane, `${key}.lane`) };
  });
  const noReader = strs(r.no_reader_actors, 'mail_route.no_reader_actors').map(a => a.toUpperCase());
  // TC-MAIL-MACHINE-SENDERS-FROM-REGISTRY (OP 12-17 · 대표 12-17 «리터럴 하드코딩 제거»): the declared rows above are lane overrides
  // (automation producers that are not liaison actors · a lane other than the sender). Every other loop actor of the liaison map
  // (DSP · BRD · COS · …) is a machine sender too, its own lane — derived, never listed. The coordinator organs themselves (their
  // super-elan seats) and no-reader addresses are not. 12-17 09:29 TC-MAIL-416150 «[DSP mail#…]» was a cell only because DSP was not a literal.
  const derive = (r.machine_senders_from_liaison ?? null) as Record<string, unknown> | null;
  if (derive) {
    const kinds = strs(derive.kinds, 'mail_route.machine_senders_from_liaison.kinds');
    const { loadLiaisonMap } = require('../liaison/index.js') as typeof import('../liaison/index.js');
    const map = loadLiaisonMap();
    if (!map) throw new Error('coordinator-organs.yaml mail_route.machine_senders_from_liaison: liaison map unreadable');
    const organs = new Set(loadOrgans().flatMap(x => (x.spec ? [x.spec.id.toUpperCase()] : [])));
    for (const [address, actor] of map.actors) {
      const a = address.toUpperCase();
      if (!kinds.includes(actor.kind) || organs.has(a) || noReader.includes(a) || machineSenders[a]) continue;
      machineSenders[a] = { lane: a, infoOnly: true };
    }
  }
  const tail = strs(r.succession_tail, 'mail_route.succession_tail');
  // refused when written: a route or the tail naming an address no body reads is a policy error, never a silent dead letter
  for (const a of [...routes.map(x => x.actor), ...tail, str(doc.slot_unbound_card_to, 'slot_unbound_card_to')]) if (noReader.includes(a.toUpperCase())) throw new Error(`coordinator-organs.yaml: ${a} is in mail_route.no_reader_actors`);
  return {
    perTick: n(doc.mail_per_tick, 'mail_per_tick'), dueMin: n(doc.mail_due_min, 'mail_due_min'),
    maxAgeMin: n(doc.mail_max_age_min, 'mail_max_age_min'), staleAckPerTick: n(doc.mail_stale_ack_per_tick, 'mail_stale_ack_per_tick'),
    route: {
      ackOnlyKinds: strs(r.ack_only_kinds, 'mail_route.ack_only_kinds'),
      ackOnlyBody: new RegExp(str(r.ack_only_body, 'mail_route.ack_only_body'), 'u'), noReader,
      receiptPerPeer: { max: n(rp.max, 'mail_route.receipt_per_peer.max'), windowMin: n(rp.window_min, 'mail_route.receipt_per_peer.window_min') },
      routes, doorRetryMax: Math.max(1, n(r.door_retry_max, 'mail_route.door_retry_max')),
      fullClaimSenders: strs(r.full_claim_senders ?? [], 'mail_route.full_claim_senders').map(sender => sender.toUpperCase()),
      machineSenders,
      humanRelayBody: new RegExp(str(r.human_relay_body, 'mail_route.human_relay_body'), 'iu'),
      goalGuidance,
      goalCell: { id: str(gc.id, 'mail_route.goal_cell.id'), titleMaxChars: n(gc.title_max_chars, 'mail_route.goal_cell.title_max_chars'),
        claimPrefix: str(gc.claim_prefix, 'mail_route.goal_cell.claim_prefix'),
        argv: strs(gc.argv, 'mail_route.goal_cell.argv'),
        contractArgv: strs(gc.contract_argv, 'mail_route.goal_cell.contract_argv'), world: str(gc.world, 'mail_route.goal_cell.world'), priority: str(gc.priority, 'mail_route.goal_cell.priority'),
        kind: str(gc.kind, 'mail_route.goal_cell.kind'), proofUniverse: str(gc.proof_universe, 'mail_route.goal_cell.proof_universe'),
        proofCli: str(gc.proof_cli, 'mail_route.goal_cell.proof_cli'), proofCommand: str(gc.proof_command, 'mail_route.goal_cell.proof_command'), timeoutSec: n(gc.timeout_sec, 'mail_route.goal_cell.timeout_sec') },
      successionTail: tail,
    },
    slotUnboundCardTo: str(doc.slot_unbound_card_to, 'slot_unbound_card_to'),
  };
}
/** The elan-ledger policy with the organ family's own succession tail (mail_route.succession_tail · no DIRECTOR). */
export const organLedgerPolicy = (pol: MailPolicy = mailPolicy()): ElanLedgerPolicy => {
  const p = loadElanLedgerPolicy();
  return { ...p, rx: { ...p.rx, successionTail: pol.route.successionTail, noReader: pol.route.noReader } };
};
/** The route of one mail kind (absent kind = request · first match · '*' = the rest). */
export const routeOf = (pol: MailPolicy, kind: string | undefined): MailRoute =>
  pol.route.routes.find(r => r.kinds.includes((kind ?? 'request').toLowerCase())) ?? pol.route.routes.find(r => r.kinds.includes('*')) ?? pol.route.routes[pol.route.routes.length - 1]!;
const firstLine = (body: string): string => (body.split('\n').find(l => l.trim()) ?? '').replace(/\s+/g, ' ').trim();

/** Read the organ's own mail · ack-only kinds (answers · notices · its own mail) = ack ⊕ seen, nothing else · every other mail = one
 *  Rx row routed to the owner of a door (mail_route) and that door run now (fleet goal cell · COS card) · a receipt to the sender
 *  (capped per peer · never to itself · never for an answer). Errors leave the mail unread (next tick). */
export function intakeOrganMail(spec: OrganSpec, agentId: string, stateRoot: string, now: Date, port: OrganMailPort, pol: MailPolicy = mailPolicy(),
  /** OWNER-LIVENESS-GATE (B4): accountable owner → the live owner on its chain (absent = as routed) */
  ownerOf: (address: string) => { owner: string; why: string | null } = a => ({ owner: a, why: null })): { read: number; rows: string[]; stale?: number; seen?: number; routed?: Record<string, number>; lanes?: Record<string, number> } {
  const address = spec.id.toUpperCase();
  const ledger = organLedgerPolicy(pol);
  // ORGAN-MAIL-STALE (12-10 09:0x live: TC 467 unread, oldest from retired hand tabs — 5 receipts a tick went to dead seats and the
  // intake rows filled the hourly cap): a mail older than mail_max_age_min is acked without a row or a reply (counted in `stale`) —
  // its sender is gone or already answered elsewhere · the backlog drains at mail_stale_ack_per_tick without crowding fresh mail.
  // TC-ELAN-ACTS-ON-MAIL: ack-only mail costs no row either — it is acked in the same pass, so 24 GATE-DESK answers at the head of
  // the box no longer starve the wake behind them (the batch reads past them up to the stale budget).
  const batch = port.unread(address, pol.perTick + pol.staleAckPerTick);
  const isStale = (m: { at?: string }): boolean => !!m.at && Number.isFinite(Date.parse(m.at)) && now.getTime() - Date.parse(m.at) > pol.maxAgeMin * MIN_MS;
  // an organ receipt («[X 기관 접수] …») is an answer whatever kind it was posted with — re-intaking one is the receipt ping-pong
  const ackOnly = (m: OrganMail): boolean => m.from.toUpperCase() === address || pol.route.ackOnlyKinds.includes((m.kind ?? '').toLowerCase()) || pol.route.ackOnlyBody.test(m.body);
  // MACHINE-MAIL-NOT-CELL (B5 · TC-SUPER-ELAN §3 · 12-17 실측: TC 앞 7,161통 중 기계 사건 경보가 대부분 → TC-MAIL 칸 4,265):
  // a machine sender's mail is an event its incident ledger already holds — the lane owner (mail_route.machine_senders) acts on it
  // there · the organ copy = ack ⊕ seen (counted per lane) · no Rx row · no cell · no receipt (a machine sender reads no reply)
  // r1 m1: a person behind the mail (crown directive · decision/question · human origin · a relayed crown/forward body)
  // keeps the ordinary route whatever the sender id says — a spoofed or relaying machine id never buries a person's ask
  // r1b: a relayed mail (msg-store forward marks refs `forwarded-from:<addr>`; the body may carry no mark) and a crown-delegated
  // origin count too — the sender id of a relay is not the one who asked
  // r1c: needsAck is NOT a person mark — msg-store defaults it to true for every request (machine alerts included), so it would
  // empty every machine lane in the live store
  const personBehind = (m: OrganMail): boolean => mailPersonBehind(m, pol);
  // TC-SUB-COORD-CONSUME (crown 12-17 03:0x «TC 로 서브 조율자까지 생기는 완성체»): a direct child organ's escalation (liaison-map
  // `up` = this organ · the shared incident post carries refs `loop:<child>`) is a coordinator request, never a machine lane event —
  // the parent's body must consume it (Rx row ⊕ its door). A child's plain event mail (no loop ref) stays its own lane.
  const map = (() => { try { return (require('../liaison/index.js') as typeof import('../liaison/index.js')).loadLiaisonMap(); } catch { return null; } })();
  // r1 m1: the ref must name the SENDER's own loop body (`loop:<its agent id>`) — any other loop ref on a child's mail is not its escalation
  const childLoopId = (from: string): string | null => { try { return (require('../../loops/msg-wake.js') as typeof import('../../loops/msg-wake.js')).loopAgentIdOf(from); } catch { return null; } };
  const childEscalation = (m: OrganMail): boolean => {
    if (map?.actors.get(m.from.toUpperCase())?.up !== address) return false;
    const id = childLoopId(m.from);
    return !!id && (m.refs ?? []).includes(`loop:${id}`);
  };
  const laneOf = (m: OrganMail): string | null => (personBehind(m) || childEscalation(m) ? null : machineSenderOf(m, pol)?.lane ?? null);
  let stale = 0; let seen = 0; const lanes: Record<string, number> = {};
  // r1 m2: every lane event is one durable line (<organ ledger dir>/machine-lane.jsonl) — the copy stays visible past this tick
  const laneLog = join(dirname(prescriptionsPath(stateRoot, spec.id)), 'machine-lane.jsonl');
  for (const m of batch) {
    if (isStale(m) && stale < pol.staleAckPerTick) { port.ack(address, m.id); stale++; continue; }
    if (isStale(m)) continue;
    const lane = laneOf(m);
    if (ackOnly(m) || lane) {
      try {
        port.ack(address, m.id, { seenRequired: true }); seen++;
        if (lane) {
          lanes[lane] = (lanes[lane] ?? 0) + 1;
          try { mkdirSync(dirname(laneLog), { recursive: true }); appendFileSync(laneLog, `${JSON.stringify({ at: now.toISOString(), mail: m.id, from: m.from, lane, line: firstLine(m.body).slice(0, 200) })}\n`); } catch { /* the count in organ-observe.json still says it */ }
        }
      } catch { /* unread → next tick */ }
    }
  }
  const mails = batch.filter(m => !isStale(m) && !ackOnly(m) && !laneOf(m)).slice(0, pol.perTick);
  const p = prescriptionsPath(stateRoot, spec.id);
  const rows: string[] = []; const routed: Record<string, number> = {};
  // receipts already sent to a peer inside the window (the ledger keeps `receipt: true` on the intake line)
  const windowStart = now.getTime() - pol.route.receiptPerPeer.windowMin * MIN_MS;
  // a line carries `receipt: true` only after the reply was posted (a failed reply is retried on the next read of the mail)
  const receipts = new Map<string, number>(); const answered = new Set<number>(); const failures = new Map<number, number>();
  try {
    for (const line of readFileSync(p, 'utf8').split('\n')) {
      if (line.includes('"why":"행동 없음') && !line.includes('"receipt":true')) { const m = /"mail":(\d+)/u.exec(line); if (m) failures.set(Number(m[1]), (failures.get(Number(m[1])) ?? 0) + 1); }
      if (!line.includes('"receipt":true')) continue;
      try {
        const r = JSON.parse(line) as { from?: string; at?: string; receipt?: boolean; mail?: number };
        if (!r.receipt) continue;
        if (typeof r.mail === 'number') answered.add(r.mail);
        if (r.from && Date.parse(r.at ?? '') >= windowStart) receipts.set(r.from, (receipts.get(r.from) ?? 0) + 1);
      } catch { /* torn line */ }
    }
  } catch { /* no ledger yet */ }
  const existing = new Map(readRx(p).map(r => [r.id, r] as const));
  for (const mail of mails) {
    const route = routeOf(pol, mail.kind);
    const prefix = pol.route.goalCell.claimPrefix.replace('{mail}', () => String(mail.id)).replace('{sender}', () => mail.from);
    const body = mail.body.replace(/\s+/gu, ' ');
    const claim = `${prefix} ${body.trim()}`;
    const symptom = route.door === 'fleet-goal' && pol.route.fullClaimSenders.includes(mail.from.toUpperCase())
      ? claim
      : `mail #${mail.id} from ${mail.from}: ${body.slice(0, 160)}`;
    const live = ownerOf(route.actor);
    const row = rxRow({ id: `${spec.id}:mail#${mail.id}`, elan: address, kpi: 'organ_mail_unanswered',
      symptom: live.why ? `${symptom} · [책임 승계] ${live.why}` : symptom,
      actor: live.owner, door: route.door,
      due: new Date(now.getTime() + pol.dueMin * MIN_MS).toISOString(), verify: `probe:door-ran:${route.door}#mail${mail.id}`,
      succession: [address] }, now, ledger);
    const extra = (receipt: boolean) => () => ({ organ: spec.id, unit: `mail#${mail.id}`, since: now.toISOString(), owner: live.owner, mail: mail.id, from: mail.from, ...(receipt ? { receipt } : {}) });
    const prior = existing.get(row.id);
    // the row is written BEFORE the door runs (once per mail id): a crash between door and ack re-reads the mail next tick, finds
    // the row, and runs the door again only while that row is still open — a verified row never delegates twice
    if (!prior) appendRxOnce(p, [row], extra(false));
    let done: string | null = prior?.status === 'verified' ? `${route.door} already ran` : null;
    let noAction = `${route.door} door not wired in this body`;
    const wired = (route.door === 'fleet-goal' && !!port.fileGoal) || (route.door === 'cos-card' && !!port.cosCard);
    if (!done) {
      try {
        if (route.door === 'fleet-goal' && port.fileGoal) {
          noAction = 'the cell door refused the goal cell (the row stays open for its owner)';
          const cell = pol.route.goalCell.id.replace('{ORGAN}', address).replace('{organ}', spec.id).replace('{mail}', String(mail.id));
          const title = `${prefix} ${firstLine(mail.body)}`.slice(0, pol.route.goalCell.titleMaxChars);
          const guidance = pol.route.goalGuidance.find(rule => rule.sender === mail.from.toUpperCase() && rule.bodyPattern.test(body));
          const goalBody = guidance ? `${mail.body}\n\n${guidance.text}` : mail.body;
          const got = port.fileGoal(cell, title, address, mail.id, goalBody, claim);
          if (got) done = `fleet-goal cell ${got} filed (the fleet conductor authors its goal)`;
        } else if (route.door === 'cos-card' && port.cosCard) {
          noAction = 'the COS card was not posted (the row stays open for its owner)';
          if (port.cosCard(address, `[${address} 기관 → COS 카드] ${mail.from} mail#${mail.id}: ${mail.body.slice(0, 2000)}`, `msg:${mail.id}`)) done = `cos-card posted for mail#${mail.id}`; // not-policy: a card carries the ask
        }
      } catch (e) { noAction = `${route.door} door failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)} (the row stays open for its owner)`; } // not-policy: one reason line
      if (done) appendRx(p, [{ ...row, status: 'verified', why: done }], extra(false));
      else appendRx(p, [{ ...row, why: `행동 없음: ${noAction}` }], extra(false));
    }
    // one answer per mail (capped per peer): the delegation that happened, or «행동 없음: 이유» — never a bare «접수»
    if (!answered.has(mail.id) && (receipts.get(mail.from) ?? 0) < pol.route.receiptPerPeer.max) {
      try {
        port.reply(mail.from, address, `[${address} 기관 접수] #${mail.id} → ${done ? `위임: ${done}` : `행동 없음: ${noAction}`} · 원장 행 ${row.id} (주인 ${live.owner})`, mail.id);
        receipts.set(mail.from, (receipts.get(mail.from) ?? 0) + 1); answered.add(mail.id);
        appendRx(p, [{ ...(readRx(p).find(r => r.id === row.id) ?? row) }], extra(true));
      } catch { continue; } // the answer was not posted: the mail stays unread — the next tick answers it (the door does not run twice)
    }
    // a door that failed keeps the mail unread too: the next tick retries the door on the open row, door_retry_max reads in all —
    // then the mail is acked and the row stays open with its «행동 없음» reason for its owner (never a slice blocked for a day)
    rows.push(row.id);
    routed[route.door] = (routed[route.door] ?? 0) + 1;
    if (!done && wired && (failures.get(mail.id) ?? 0) + 1 < pol.route.doorRetryMax) continue;
    try { port.ack(address, mail.id, { seenRequired: true }); }
    catch { continue; } // the seen receipt failed: leave the mail unread — the next tick retries it (its row is already written)
  }
  return { read: mails.length, rows, ...(stale ? { stale } : {}), ...(seen ? { seen } : {}), ...(Object.keys(routed).length ? { routed } : {}), ...(Object.keys(lanes).length ? { lanes } : {}) };
}

/** Live: one observation of this coordinator's organ with its writes (organ tick · prescription row · KPI file). */
export async function observeCoordinatorOrgan(o: { stateRoot: string; agentId: string; now?: Date; organs?: readonly OrganSpec[]; mail?: OrganMailPort;
  /** OWNER-LIVENESS-GATE (B4): the liveness reader (the live runner passes liveOwnerLiveness · scenes inject) · absent / false = off */
  liveness?: import('../elan-ledger/owner-liveness.js').OwnerLiveness | false;
  /** TC-ACT-DOORS: the act port (tests inject · absent = the live cell door) · `false` = acts off (dry body) */
  actPort?: import('./act-doors.js').ActPort | false;
  /** ELAN-BRAIN-RESULT-WIRING: the resident brain's pick for this node — the front red already prescribed on this head is re-issued once
   *  (a fresh row · fresh due) instead of waiting silently; no front red = the pick is answered with why (never dropped) */
  brainPick?: { readonly action: string; readonly target: string; readonly why?: string; readonly at?: string };
  /** TC-STAGE-JAM-PRESCRIBE: the stage facts (scenes inject · absent = the bottleneck doctor's last observation) · null = unreadable */
  stageFacts?: import('./stage-jam-live.js').StageFactsPort;
  /** TC-STAGE-JAM-PRESCRIBE: the targets in force (scenes inject · absent = the phase ledger · kit/op-phase liveTargetsInForce) */
  stageTargets?: (now: Date) => import('./stage-jam.js').StageTargets;
  /** TC-SUBCOORD-WATCH: the sub-coordinators' own last ticks (scenes inject · absent = <state>/loop-agents/<id>/last-tick.json) */
  subTicks?: () => Readonly<Record<string, import('./subcoord-watch.js').SubTick | null>> }): Promise<CoordinatorObservation> {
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
    // TC-ELAN-ACTS-ON-MAIL: this body has no assignment door — say so (assign → null) so a split slot fails in the same tick with its
    // reason instead of «running» with nobody in it until the wall budget (before: no deps → 24 h phantom slots → a kill every tick)
    const tick = await runOrganTick(spec, o.stateRoot, self, now, { assign: () => null });
    const j = judgeCoordinator(spec, o.agentId, self, now);
    obs = { ...j, captain: tick.state.captain?.role ?? null };
    const p = prescriptionsPath(o.stateRoot, spec.id);
    const pol = mailPolicy();
    const { resolveLiveOwner } = await import('../elan-ledger/owner-liveness.js');
    // the live body passes the shared reader (elan-organ.observe runner) · absent / false = no gate (scenes that test other things)
    const lv = o.liveness || null;
    const dead: string[] = [];
    const ownerOf = (a: string): { owner: string; why: string | null } => {
      if (!lv) return { owner: a, why: null };
      // r1d [core]: the organ itself is never a candidate (self_owned_rx) — the walk skips it and goes on to the next deputy / up;
      // nobody live past it = dead (red line ⊕ COS card), never a silent keep
      const r = resolveLiveOwner(a, lv, { exclude: [spec.id.toUpperCase()] });
      if (r.dead) dead.push(`${a}: ${r.why}`);
      return r;
    };
    // TC-STAGE-JAM-PRESCRIBE (A7): the stage facts are read once per tick (stale = unmeasured) → the first short pipeline stage → one
    // technical-cause Rx to that stage's owner (once per head) ⊕ one wake line. It runs FIRST: a runaway tick (r1 m5) halts every
    // other act of this tick — no row, no card, no sweep, no door, no mail intake — only the OP line the step itself sent.
    const sj = await import('./stage-jam-live.js');
    const stage = j.outcome === 'off' ? null : sj.stageJamInputs(spec.id, o.stateRoot, now, o.stageFacts, o.stageTargets);
    // TC-SUBCOORD-WATCH: the sub-coordinators' own last ticks — read once · their verify facts ride the same sweep · a stalled sub's
    // age also reaches the stage owner check. r1 m1: for a sub this watch reads, ITS liveness verdict wins over the doctor's number — the
    // stage owner reroute, the stalled row and that row's verify all read one fact (a doctor 0 never verifies a sub this rule finds silent)
    const sw = stage?.policy.subcoords ? await import('./subcoord-watch.js') : null;
    const subTicks = sw && stage ? (o.subTicks ? o.subTicks() : sw.subWatchInputs(stage.policy, (() => { const { loopBodyLive } = require('../mail-door/loop-liveness.js') as typeof import('../mail-door/loop-liveness.js'); const live = loopBodyLive({ stateRoot: o.stateRoot, now: () => now }); const marks = join(dirname(p), 'subcoord-events.json'); return (a: string) => sw.liveSubTick(o.stateRoot, a, now, live, { marks }); })())) : {};
    const subFacts: Record<string, number> = sw && stage ? sw.subWatchFacts(stage.policy, subTicks, stage.targets) : {};
    let halt = false;
    if (stage) {
      // r1 m2: the wake line goes out on the live store of this state root when no port was given (never a silent Rx-only tick)
      const notifyPort = o.mail ?? liveOrganMail(defaultMsgStorePathOf(o.stateRoot));
      try {
        const inputs = stage.facts ? { ...stage, facts: { ...stage.facts, ...Object.fromEntries(Object.entries(subFacts).filter(([k]) => k.startsWith('organ_stalled:'))) } } : stage;
        const sjo = sj.stageJamStep({ spec, stateRoot: o.stateRoot, now, rxFile: p, inputs, ownerOf, ledger: organLedgerPolicy(pol), mail: notifyPort });
        obs = { ...obs, stageJam: sjo };
        if (sjo.result === 'runaway') { halt = true; obs = { ...obs, why: `${obs.why} · 🛑 stage runaway — this tick acts 0 (${sjo.why})` }; }
      } catch (e) { obs = { ...obs, why: `${obs.why} · stage-jam failed: ${e instanceof Error ? e.message : String(e)}` }; }
      // TC-SUBCOORD-WATCH: stalled → deputy Rx · misjudge / off-phase → defect cell · breached ∧ acted 0 → Rx to the sub (not on a halted tick)
      if (sw && !halt) {
        try { const r = sw.subWatchStep({ spec, now, rxFile: p, policy: stage.policy, ticks: subTicks, targets: stage.targets, ledger: organLedgerPolicy(pol), link: sj.liaisonLink(), mail: notifyPort }); if (r) obs = { ...obs, subcoords: r }; }
        catch (e) { obs = { ...obs, why: `${obs.why} · subcoord watch failed: ${e instanceof Error ? e.message : String(e)}` }; }
      }
    }
    // a split that opened no body = delegation failed → one card per unit to the card owner (once per unit · the row records it)
    const bound = new Set(tick.moves.filter(m => m.kind === 'bind' && m.slot).map(m => m.slot!));
    // read from the tick's moves (never the end state — a same-tick dissolve resets the slots)
    const unbound = tick.moves.filter(m => (m.kind === 'split' || m.kind === 'resplit') && m.slot && !bound.has(m.slot)).flatMap(m => m.units ?? []);
    const carded: string[] = [];
    const have = new Map(readRx(p).map(r => [r.id, r] as const));
    const retry = [...have.values()].filter(r => r.id.startsWith(`${spec.id}:slot-unbound:`) && (r.status === 'open' || r.status === 'handoff')).map(r => r.id.slice(`${spec.id}:slot-unbound:`.length));
    for (const unit of halt ? [] : [...new Set([...unbound, ...retry])]) {
      const row = rxRow({ id: `${spec.id}:slot-unbound:${unit}`, elan: spec.id.toUpperCase(), kpi: 'organ_slot_unbound',
        symptom: `unit ${unit}: the ${spec.id} organ split it to a task Elan but no body was bound (this body has no assignment door)`,
        actor: pol.slotUnboundCardTo, door: 'cos-card', due: new Date(now.getTime() + pol.dueMin * MIN_MS).toISOString(),
        verify: `probe:door-ran:cos-card#${unit}`, succession: [] }, now, organLedgerPolicy(pol));
      const extra = () => ({ organ: spec.id, unit: `slot-unbound:${unit}`, since: now.toISOString(), owner: pol.slotUnboundCardTo });
      const prior = have.get(row.id);
      if (prior?.status === 'verified') continue;
      if (!prior) appendRxOnce(p, [row], extra);
      // the card goes out while the row is open — a refused or failed post is retried on the next split, one card once it lands
      let posted = false;
      try { posted = !!o.mail?.cosCard?.(spec.id.toUpperCase(), `[${spec.id.toUpperCase()} 기관 → COS 카드] ${unit}: 분해(task Elan) 위임이 몸 없이 실패 — 함대 골·손 배정·분해 중 하나를 골라 주세요 (24h 대기 금지 · TC-ELAN-ACTS-ON-MAIL)`, `cell:${unit.split('@')[0]}`); }
      catch { posted = false; }
      if (posted) { appendRx(p, [{ ...row, status: 'verified', why: `cos-card posted for ${unit}` }], extra); carded.push(unit); }
    }
    if (carded.length) obs = { ...obs, unbound: carded };
    // one sweep on this tick's KPI read: verify holds → verified · due passed → the next succession address (kit/elan-ledger)
    const read = (k: string): number | null => (k === 'oldest_cell_wait_min' ? j.kpi.oldestCellWaitMin : k === 'seat_cells_waiting' ? j.kpi.seatCellsWaiting
      : (typeof subFacts[k] === 'number' ? subFacts[k]! : typeof stage?.facts?.[k] === 'number' ? stage.facts[k] as number : null));
    if (j.outcome !== 'off' && !halt) sweepRxFile(p, now, read, organLedgerPolicy(pol));
    // the same unit on the same since (head) is prescribed once
    // the organ's own rows inside the last hour are capped (coordinator-authority.yaml assign.per_hour_max) — over the cap = no new row
    const cap = assignCap(spec.id);
    // r1b m-a: the stage-jam and sub-coordinator rows have their own caps (tc-stage-jam.yaml per_stage_hour_max · per_hour_max ·
    // subcoords.per_tick_max) — they never spend the general prescription's hour
    const ownCap = (id: string): boolean => [`${spec.id}:mail#`, `${spec.id}:slot-unbound:`, `${spec.id}:stage-jam:`, `${spec.id}:subcoord:`].some(x => id.startsWith(x));
    const lastHour = readRx(p).filter(r => now.getTime() - Date.parse(r.at) < 60 * MIN_MS && r.id.startsWith(`${spec.id}:`) && !ownCap(r.id)).length; // not-policy: «per hour» = 60 min
    if (halt) { if (j.prescription) obs = { ...obs, prescription: null }; }
    else if (j.prescription && cap !== null && lastHour >= cap) obs = { ...obs, prescription: null, why: `${obs.why} · prescription cap ${cap}/h reached` };
    else if (j.prescription) {
      // B4: the row's accountable owner must be live — a stale loop body hands the row to its deputy (then up) in the same tick
      const live = ownerOf(j.prescription.actor);
      const rx = live.owner === j.prescription.actor ? j.prescription
        : { ...j.prescription, actor: live.owner, owner: live.owner, succession: j.prescription.succession.filter(a => a !== live.owner), symptom: `${j.prescription.symptom} · [책임 승계] ${live.why}` };
      if (rx !== j.prescription) obs = { ...obs, prescription: rx };
      const { organ, unit, since, owner } = rx;
      const wrote = appendRxOnce(p, [rx], () => ({ organ, unit, since, owner })).length > 0;
      let brain: CoordinatorObservation['brainPick'] | undefined;
      if (o.brainPick) {
        const pick = `${o.brainPick.action}:${o.brainPick.target}`;
        if (wrote) brain = { pick, row: rx.id, why: 'new head prescribed this tick' };
        else {
          // one re-issue per pick set (the id carries the pick stamp · a retried walk after a crash writes no second row) — the
          // owner sees a fresh due · the cap above still bounds the hour
          const re = { ...rx, id: `${rx.id}#brain@${o.brainPick.at ?? now.toISOString()}`,
            symptom: `[두뇌 재처방] ${rx.symptom}${o.brainPick.why ? ` · ${o.brainPick.why.slice(0, 160)}` : ''}` };
          const reWrote = appendRxOnce(p, [re], () => ({ organ, unit, since, owner })).length > 0;
          // a retried walk finds its own row (same pick stamp): the pick is done, but this tick wrote nothing — no new act
          brain = { pick, row: re.id, why: reWrote ? 'front red re-issued' : 'already re-issued for this pick (retried walk)' };
          obs = { ...obs, prescription: re, ...(reWrote ? { prescribedNew: true } : {}) };
        }
      }
      if (wrote) obs = { ...obs, prescribedNew: true };
      if (brain) obs = { ...obs, brainPick: brain };
    } else if (o.brainPick) obs = { ...obs, brainPick: { pick: `${o.brainPick.action}:${o.brainPick.target}`, row: null, why: j.outcome === 'breach' ? 'no front red unit' : `no breach (${j.outcome})` } };
    // TC-ACT-DOORS A1: the organ drains its own machine-mail cells through its act door (capped · undo first · fail-open)
    if (j.outcome !== 'off' && o.actPort !== false && !halt) {
      try {
        const ad = await import('./act-doors.js');
        const door = ad.loadActDoors(spec.id).find(d => d.id === 'mail-drain');
        if (door) {
          // m4: the query selects only cells whose title names a machine sender (no head-of-queue starvation by person cells)
          // the drain closes only declared machine senders' cells — a derived sender's cell came from a request (kept)
          const machine = Object.fromEntries(Object.entries(pol.route.machineSenders).filter(([, v]) => !v.infoOnly));
          // m1: a cell closes only when its ORIGINAL mail is read and no person stands behind it (absent original = kept)
          const get = o.mail?.get ?? (o.actPort === undefined ? liveOrganMail().get : undefined);
          const orig = (id: number) => { const m = get?.(id) ?? null; return m === null ? null : { personBehind: mailPersonBehind(m, pol) }; };
          // r1b m4: the cap applies AFTER the exclusions — page through the machine-titled cells until the hour's room is full
          const items: import('./act-doors.js').ActItem[] = []; let seenCells = 0;
          // r1c m4: a persistent cursor — each tick continues where the last stopped (wraps to the start once the end is reached), so
          // any number of excluded cells ahead never hides the machine backlog behind them
          const cursorFile = join(dirname(p), 'mail-drain.cursor');
          let off = (() => { try { const n = Number(readFileSync(cursorFile, 'utf8')); return Number.isFinite(n) && n >= 0 ? n : 0; } catch { return 0; } })();
          const start = off; let wrapped = false; const took = new Set<string>();
          for (let page = 0; page < 50 && items.length < door.perHourMax; page++) { // not-policy: a per-tick scan bound (the cursor carries the rest)
            // after a wrap, scan only up to where this tick started (each cell at most once per tick)
            const limit = wrapped ? Math.min(200, start - off) : 200;
            if (limit <= 0) break;
            const cells = ad.yellowMachineMailCells(o.stateRoot, `${spec.id.toUpperCase()}-MAIL-`, Object.keys(machine), limit, off);
            if (!cells.length) { if (wrapped || start === 0) break; off = 0; wrapped = true; continue; }
            // r1f should: the cursor advances only past cells actually judged — when the hour's room fills mid-page, the rest of the
            // page is the next tick's start (never skipped)
            let used = 0;
            for (const c of cells) {
              if (items.length >= door.perHourMax) break;
              used += 1;
              for (const it of ad.mailDrainItems([c], machine, orig)) { const k = `${it.id}@${it.version ?? ''}`; if (!took.has(k)) { took.add(k); items.push(it); } }
            }
            seenCells += used; off += used;
            if (used < cells.length) break;
          }
          try { mkdirSync(dirname(cursorFile), { recursive: true }); writeFileSync(cursorFile, String(off)); } catch { /* next tick starts over */ }
          // r1b m3: items carry their own (id, version) — no id→version map (one id on two boards stays two items)
          const port = o.actPort ?? ad.liveCellActPort({ seat: spec.id.toUpperCase(), timeoutSec: pol.route.goalCell.timeoutSec });
          const r: ReturnType<typeof ad.runActDoor> = items.length ? ad.runActDoor({ stateRoot: o.stateRoot, organ: spec.id, door, items, port, now }) : { acted: [], capped: 0, undoFile: null };
          const cells = { length: seenCells };
          // REFUSAL-MEMORY: remembered = items refused this hour (not retried) · breaker = the door refused its hourly cap (stopped)
          obs = { ...obs, acts: { door: door.id, acted: r.acted.filter(x => x.ok).length, failed: r.acted.filter(x => !x.ok).length, capped: r.capped, yellowSeen: cells.length, undoFile: r.undoFile,
            ...(r.remembered ? { remembered: r.remembered } : {}), ...(r.breaker ? { breaker: true } : {}) } };
        }
      } catch (e) { obs = { ...obs, why: `${obs.why} · act door failed: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    // SUPER-ELAN-MAIL-INTAKE: the organ reads its own mail (its address) — the kind runner passes the live msg store · absent = none
    if (o.mail && j.outcome !== 'off' && !halt) {
      try { obs = { ...obs, mail: intakeOrganMail(spec, o.agentId, o.stateRoot, now, o.mail, pol, ownerOf) }; }
      catch (e) { obs = { ...obs, why: `${obs.why} · mail intake failed: ${e instanceof Error ? e.message : String(e)}` }; }
    }
    // B4: a chain with nobody live is one red incident line ⊕ one COS card per tick (never a silent row on a dead owner)
    if (dead.length) {
      obs = { ...obs, ownerless: dead, why: `${obs.why} · 🔴 owner chain dead: ${dead.length}` };
      // one card per organ per day (a marker beside the organ ledger) — the red line repeats every tick, the card does not
      const mark = join(dirname(p), `owner-dead-${now.toISOString().slice(0, 10)}.card`);
      if (!existsSyncFs(mark)) {
        try { if (o.mail?.cosCard?.(spec.id.toUpperCase(), `[${spec.id.toUpperCase()} 기관 → COS 카드 · 🔴 책임 주인 전멸] ${dead.join(' / ').slice(0, 1500)} — 살아 있는 주인을 정해 주세요(OWNER-LIVENESS-GATE)`, `organ:${spec.id}:owner-dead`)) { mkdirSync(dirname(mark), { recursive: true }); writeFileSync(mark, now.toISOString()); } } catch { /* the observation still carries ownerless */ }
      }
    }
  }
  const out = observationPath(o.stateRoot, o.agentId);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(obs)); renameSync(tmp, out);
  return obs;
}
