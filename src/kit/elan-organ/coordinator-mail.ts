// Coordinator mail transport, policy, and intake. Used by the live observation tick.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadCellDoorPolicy, sceneAt, sceneRegistry } from '../cell-door/index.js';
import { appendRx, appendRxOnce, loadElanLedgerPolicy, readRx, rxPath, rxRow, type ElanLedgerPolicy } from '../elan-ledger/index.js';
import { organId } from '../../loop-agent/organ-id.js';
import { loadOrgans, type OrganSpec } from './spec.js';
import { withFileLockSync } from '../../storage/file-lock.js';
import { decideMainLineageLanding, repairMainLineage, type MainLineageRepairResult } from '../../land-graph/main-lineage-repair.js';
import { loadIncidentPolicy, raise, readIncidents } from '../incident/index.js';
import { loadPullPolicy } from '../work-pull/policy.js';

const MIN_MS = 60_000; // not-policy: unit conversion
export const prescriptionsPath = (stateRoot: string, organ: string): string => rxPath(stateRoot, 'organ', { organ }, loadElanLedgerPolicy());

/** The release board as the place where the cells of a cause live. */
export const boardCauseCells: NonNullable<OrganMailPort['causeCells']> = {
  join: (id, ref, by) => {
    const board = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
    const history = board.checklistHistory(id);
    if (!history.length) return 'none';
    const versions = [...new Set(history.map(h => h.version).reverse())];
    const found = versions.flatMap(v => board.listChecklist(v).items.filter(i => i.id === id).map(i => ({ v, i })))[0];
    if (!found || found.i.status === 'green' || found.i.status === 'done') return 'closed';
    const body = found.i.body ?? '';
    if (!body.split('\n').includes(ref))
      // It throws when the cell changed since it was read: the mail stays unread and the next tick adds its line.
      board.setItemIfSnapshot(found.v, id, { body: body.trim() ? `${body}\n${ref}` : ref }, by,
        { title: found.i.title, status: found.i.status, evidence: found.i.evidence, body: found.i.body });
    return 'open';
  },
};

/** The organ's own mail (its address · TC · UX · MK): unacked mails · a receipt reply · ack. Tests inject; live = the msg store. */
export interface OrganMail { id: number; from: string; body: string; at?: string; kind?: string;
  /** MACHINE-MAIL-NOT-CELL r1: the message fields that say a person stands behind it — such a mail never takes a machine lane */
  crownDirective?: string; needsAck?: boolean; intent?: string; originKind?: string; delegatedByCrown?: boolean; refs?: readonly string[] }
export interface OrganMailPort {
  unread(address: string, max: number): OrganMail[];
  /** LANDING-MAIN-LINEAGE: the landing desk's real decision, after mail facts are filed. */
  mainLineageDecision?(body: string, repairEnabled: boolean): MainLineageRepairResult;
  reply(to: string, from: string, body: string, replyTo: number): void;
  /** «seen» receipt then ack (the wake-seen result contract reads that receipt · kit/outcome-check) · seenRequired = a failed
   *  receipt throws before the ack (the mail stays unread for the next tick). */
  ack(address: string, id: number, o?: { readonly seenRequired?: boolean }): void;
  /** TC-STAGE-JAM-PRESCRIBE: one wake line to a prescription's owner (intent request · once per key) · true = posted. */
  notify?(to: string, from: string, body: string, key: string): boolean;
  /** TC-ELAN-ACTS-ON-MAIL fleet-goal door: one yellow code cell through the cell door · the cell id, or null = the door refused. */
  /** `mail` = the source mail id · or a ledger ref string (TC-SUBCOORD-WATCH: a defect the organ measured, not a mail) */
  fileGoal?(cell: string, title: string, owner: string, mail: number | string, body: string, claim: string): string | null;
  /** TC-TICK-FILES-A-CELL-ONCE: false = this tick has spent its filing time; the caller leaves the rest for the next tick. Absent = no limit. */
  fileRoom?(): boolean;
  /** The cells the board already holds for a cause: an open one takes the mail's reference; absent = the board is not asked. */
  causeCells?: { join(id: string, ref: string, by: string): 'none' | 'open' | 'closed' };
  /** TC-ELAN-ACTS-ON-MAIL cos-card door: one forward to COS (a person's judgement) · true = posted. */
  cosCard?(from: string, body: string, ref: string): boolean;
  /** TC-ACT-DOORS: one stored mail by id (the mail-drain door reads the original before closing its cell) · null = gone */
  get?(id: number): OrganMail | null;
  /** DSP boundary confirmation: probe the named paths on the named host, outside the intake process. */
  probeHostPaths?(host: string, paths: readonly string[]): boolean;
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
    const registry = sceneRegistry(resolve(import.meta.dir, '../../..'), loadCellDoorPolicy());
    const kind = sceneAt(registry, g.world, cell) ? 'scene' : 'new-scene';
    run([...g.contractArgv, cell, '--claim', claim, '--proof', `${kind}:${g.world}/${cell}`, '--edge', `${src} 원문이 요구한 경계`,
      '--kind', g.kind, '--event', `Synthetic ${src} request reaches its measured result`, '--no-scaffold', '--out', contract]);
    // ② the cell on the board (the mail's whole ask travels with it · `eln msg thread <id>` is the original)
    run([...g.argv, cell, title, '--contract', contract, '--owner', owner, '--priority', g.priority, '--kind', g.kind,
      '--done', `${claim} · 완료 경계 증거 명령: ${proof}`, '--proof-universe', g.proofUniverse, '--proof-command', proof,
      '--body', `${body}\n\n— filed by the ${owner} organ mail intake from ${src} (graphs/policies/coordinator-organs.yaml mail_route · TC-ELAN-ACTS-ON-MAIL) · the fleet conductor authors the goal`]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  return cell;
}
/** TC-TICK-FILES-A-CELL-ONCE: on 12-23 four of twelve TC ticks died at their 600 s limit. Every tick filed the same three cells again: they
 *  were on the board since 12-17, the door refuses an id it has, and a refusal read as «not filed yet». A cell that is on a board is filed.
 *  One tick starts no new filing once it has spent `budgetMs` on filing. */
export function onceFiler(d: { readonly onBoard: (cell: string) => boolean; readonly file: NonNullable<OrganMailPort['fileGoal']>; readonly budgetMs: number; readonly clock?: () => number }):
  Required<Pick<OrganMailPort, 'fileGoal' | 'fileRoom'>> {
  const clock = d.clock ?? (() => performance.now()); let spent = 0;
  return {
    fileRoom: () => spent < d.budgetMs,
    fileGoal: (cell, ...rest) => {
      const from = clock();
      try { return d.onBoard(cell) ? cell : d.file(cell, ...rest); } finally { spent += clock() - from; }
    },
  };
}
/** A person stands behind this mail (crown · human origin · crown-delegated · relayed · decision/question from a non-machine sender · relay body mark) — such a
 *  mail never takes a machine lane and its cell is never drained (TC-ACT-DOORS uses the same test). */
/** The machine-sender row this mail travels under — a derived (infoOnly) sender's mail is a machine event only when it is explicitly
 *  informational (intent info|alert · or, without an intent, kind info|notice|alert) — OP 12-17 (가): a loop actor's real ask still files. */
export function machineSenderOf(m: OrganMail, pol: MailPolicy): { readonly lane: string } | null {
  const sender = m.from.toUpperCase();
  // A merged lead also sends ordinary requests. Only inherit an alias lane for its event refs.
  const event = pol.route.canonicalEvents?.find(e => e.sender === sender && m.refs?.some(ref => ref.startsWith(e.prefix)));
  if (event) return event;
  const row = pol.route.machineSenders[sender];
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
export function liveOrganMail(storePath?: string, repoPath?: string): OrganMailPort {
  const m = require('../../msg/msg-store.js') as typeof import('../../msg/msg-store.js');
  const withStore = <T>(f: (s: import('../../msg/msg-store.js').MsgStore) => T): T => { const s = m.openMsgStore(storePath ?? m.defaultMsgStorePath()); try { return f(s); } finally { s.close(); } };
  return {
    causeCells: boardCauseCells,
    unread: (address, max) => withStore(s => {
      const out: OrganMail[] = [];
      // msg-store.ts listByRecipient(recipient, after, limit): unacknowledged messages with `m.id > after ORDER BY m.id ASC LIMIT limit`, and it refuses a limit
      // over 1,000. So the last id is the cursor, and a question behind a thousand waiting mails is read: scene MAIL-CELL-BEHIND-A-FULL-PAGE, real store.
      for (;;) {
        const size = Math.max(1, Math.min(1000, max - out.length));
        const page = s.listByRecipient(address, out.at(-1)?.id ?? 0, size).map(organMailOf);
        out.push(...page);
        if (page.length < size || out.length >= max) return out;
      }
    }),
    get: id => withStore(s => { const x = s.getMessage(id); return x ? organMailOf(x) : null; }),
    probeHostPaths: (host, paths) => {
      try {
        const { loadFleetConductorPolicy } = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
        const policy = loadFleetConductorPolicy();
        const [command, ...args] = policy.placement.sshArgv;
        const script = paths.map(path => {
          const tilde = path === '~' || path.startsWith('~/');
          const rest = tilde ? path.slice(1) : path;
          return `test -d ${tilde ? '"$HOME"' : ''}'${rest.replaceAll("'", "'\\''")}'`;
        }).join(' && ');
        return Boolean(command && spawnSync(command, [...args, host, script], { encoding: 'utf8', timeout: policy.placement.readTimeoutSec * 1000 }).status === 0);
      } catch { return false; }
    },
    mainLineageDecision: (body, repairEnabled) => decideMainLineageLanding(body, repairEnabled, { repair: facts => {
      const repo = repoPath ?? (require('../../release-loop/green-triage.js') as typeof import('../../release-loop/green-triage.js')).HQ_REPO_DIR;
      return repairMainLineage(repo, facts);
    } }),
    // COORD-INBOX-REPLY r1: one answer per (organ, mail) in the store itself — a crash between this post and the ledger's receipt line
    // re-runs the reply on the next tick and finds the key (no second answer)
    reply: (to, from, body, replyTo) => {
      const { appendOnce } = require('../../msg/append-once.js') as typeof import('../../msg/append-once.js');
      withStore(s => { appendOnce(s, organReplyKey(from, replyTo), () => ({ from, to, kind: 'reply', body, replyTo } as import('../../msg/msg-store.js').MessageEnvelope)); });
    },
    ack: (address, id, o) => {
      withStore(s => {
        // the organ read it: the same «seen» a seat's CLI ack leaves (wake-seen contract) — written BEFORE the ack, so a failed
        // receipt leaves the mail unread and the next tick retries (a stale mail is acked even when the receipt fails)
        try { s.recordReceipt({ messageId: id, recipient: address, state: 'seen', source: 'loop-agent' }); }
        catch (e) { if (o?.seenRequired) throw e; }
        s.ackMessage(address, id, 'acked');
      });
    },
    ...onceFiler({ file: liveFileGoal, budgetMs: mailPolicy().route.goalCell.budgetSec * 1000, // not-policy: unit conversion
      onBoard: cell => (require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js')).checklistHistory(cell).length > 0 }),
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
    canonicalEvents?: readonly { sender: string; prefix: string; lane: string }[];
    machineSenders: Readonly<Record<string, { readonly lane: string; readonly infoOnly?: true }>>;
    /** a body this matches is a person's ask relayed by a machine (crown id · forwarded-from) — never a machine lane */
    humanRelayBody: RegExp;
    goalGuidance: readonly { sender: string; bodyPattern: RegExp; text: string; dueFromSendMin?: number }[];
    goalCell: { on: number; id: string; causes: readonly { id: string; ref: string; bodyPattern: RegExp; title: string; result: string; measure: string }[]; argv: readonly string[]; contractArgv: readonly string[]; world: string; priority: string; kind: string; proofUniverse: string; proofCli: string; proofCommand: string; timeoutSec: number; budgetSec: number }; successionTail: readonly string[] };
  slotUnboundCardTo: string;
}
const DEFAULT_MAIL_POLICY_PATH = join(import.meta.dir, '../../../graphs/policies/coordinator-organs.yaml');
let mailPolicyCache: { policy: MailPolicy; at: number; mtime: number } | null = null;
export function mailPolicy(path = DEFAULT_MAIL_POLICY_PATH): MailPolicy {
  const nowMs = Date.now();
  const mtime = statSync(path).mtimeMs;
  if (path === DEFAULT_MAIL_POLICY_PATH && mailPolicyCache && mailPolicyCache.mtime === mtime && nowMs - mailPolicyCache.at < 60_000) return mailPolicyCache.policy;
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = (parse(readFileSync(path, 'utf8')) ?? {}) as Record<string, unknown>;
  const n = (v: unknown, k: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`coordinator-organs.yaml ${k}`); return v; };
  const strs = (v: unknown, k: string): string[] => { if (!Array.isArray(v) || !v.every(x => typeof x === 'string' && x)) throw new Error(`coordinator-organs.yaml ${k}`); return v as string[]; };
  const str = (v: unknown, k: string): string => { if (typeof v !== 'string' || !v) throw new Error(`coordinator-organs.yaml ${k}`); return v; };
  const r = (doc.mail_route ?? {}) as Record<string, unknown>;
  const rp = (r.receipt_per_peer ?? {}) as Record<string, unknown>;
  const gc = (r.goal_cell ?? {}) as Record<string, unknown>;
  if (gc.on !== 0 && gc.on !== 1) throw new Error('coordinator-organs.yaml mail_route.goal_cell.on: 0 or 1 required');
  if (!Array.isArray(gc.causes)) throw new Error('coordinator-organs.yaml mail_route.goal_cell.causes');
  const causes = gc.causes.map((raw, i) => {
    const o = (raw ?? {}) as Record<string, unknown>; const k = `mail_route.goal_cell.causes[${i}]`;
    const id = str(o.id, `${k}.id`);
    if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/u.test(id)) throw new Error(`${k}.id: invalid cell id`);
    return { id, ref: str(o.ref, `${k}.ref`), bodyPattern: new RegExp(str(o.body_pattern, `${k}.body_pattern`), 'u'),
      title: str(o.title, `${k}.title`), result: str(o.result, `${k}.result`), measure: str(o.measure, `${k}.measure`) };
  });
  if (new Set(causes.map(c => c.id)).size !== causes.length) throw new Error('mail_route.goal_cell.causes: duplicate id');
  const guidance = r.goal_guidance ?? [];
  if (!Array.isArray(guidance)) throw new Error('coordinator-organs.yaml mail_route.goal_guidance: expected a list');
  const goalGuidance = guidance.map((x, i) => {
    const row = (x ?? {}) as Record<string, unknown>;
    const key = `mail_route.goal_guidance[${i}]`;
    return { sender: str(row.sender, `${key}.sender`).toUpperCase(),
      ...(row.due_from_send_min === undefined ? {} : { dueFromSendMin: n(row.due_from_send_min, `${key}.due_from_send_min`) }),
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
  const canonicalEvents: { sender: string; prefix: string; lane: string }[] = [];
  ms.forEach((x, i) => {
    const o = (x ?? {}) as Record<string, unknown>; const key = `mail_route.machine_senders[${i}]`;
    const sender = str(o.sender, `${key}.sender`).toUpperCase();
    if (machineSenders[sender]) throw new Error(`coordinator-organs.yaml ${key}: duplicate sender ${sender}`);
    const lane = str(o.lane, `${key}.lane`);
    machineSenders[sender] = { lane };
    if (o.canonical_ref_prefix !== undefined) {
      canonicalEvents.push({ sender: organId(sender), prefix: str(o.canonical_ref_prefix, `${key}.canonical_ref_prefix`), lane });
    }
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
  const policy: MailPolicy = {
    perTick: n(doc.mail_per_tick, 'mail_per_tick'), dueMin: n(doc.mail_due_min, 'mail_due_min'),
    maxAgeMin: n(doc.mail_max_age_min, 'mail_max_age_min'), staleAckPerTick: n(doc.mail_stale_ack_per_tick, 'mail_stale_ack_per_tick'),
    route: {
      ackOnlyKinds: strs(r.ack_only_kinds, 'mail_route.ack_only_kinds'),
      ackOnlyBody: new RegExp(str(r.ack_only_body, 'mail_route.ack_only_body'), 'u'), noReader,
      receiptPerPeer: { max: n(rp.max, 'mail_route.receipt_per_peer.max'), windowMin: n(rp.window_min, 'mail_route.receipt_per_peer.window_min') },
      routes, doorRetryMax: Math.max(1, n(r.door_retry_max, 'mail_route.door_retry_max')),
      fullClaimSenders: strs(r.full_claim_senders ?? [], 'mail_route.full_claim_senders').map(sender => sender.toUpperCase()),
      machineSenders, canonicalEvents,
      humanRelayBody: new RegExp(str(r.human_relay_body, 'mail_route.human_relay_body'), 'iu'),
      goalGuidance,
      goalCell: { on: n(gc.on, 'mail_route.goal_cell.on'), causes, id: str(gc.id, 'mail_route.goal_cell.id'),
        argv: strs(gc.argv, 'mail_route.goal_cell.argv'),
        contractArgv: strs(gc.contract_argv, 'mail_route.goal_cell.contract_argv'), world: str(gc.world, 'mail_route.goal_cell.world'), priority: str(gc.priority, 'mail_route.goal_cell.priority'),
        kind: str(gc.kind, 'mail_route.goal_cell.kind'), proofUniverse: str(gc.proof_universe, 'mail_route.goal_cell.proof_universe'),
        proofCli: str(gc.proof_cli, 'mail_route.goal_cell.proof_cli'), proofCommand: str(gc.proof_command, 'mail_route.goal_cell.proof_command'), timeoutSec: n(gc.timeout_sec, 'mail_route.goal_cell.timeout_sec'),
        budgetSec: n(gc.budget_sec, 'mail_route.goal_cell.budget_sec') },
      successionTail: tail,
    },
    slotUnboundCardTo: str(doc.slot_unbound_card_to, 'slot_unbound_card_to'),
  };
  if (path === DEFAULT_MAIL_POLICY_PATH) mailPolicyCache = { policy, at: nowMs, mtime };
  return policy;
}
/** The elan-ledger policy with the organ family's own succession tail (mail_route.succession_tail · no DIRECTOR). */
export const organLedgerPolicy = (pol: MailPolicy = mailPolicy()): ElanLedgerPolicy => {
  const p = loadElanLedgerPolicy();
  return { ...p, rx: { ...p.rx, successionTail: pol.route.successionTail, noReader: pol.route.noReader } };
};
/** COORD-INBOX-REPLY r1: the provenance key of an organ's one answer to one mail. */
export const organReplyKey = (organ: string, mail: number): string => `organ-reply:${organ.toUpperCase()}:${mail}`;
/** COORD-INBOX-REPLY: the senders whose asks carry a reply duty — the overdue watch's own list (one source · prescription-mail.yaml
 *  overdue.watch_senders) · r3: an unreadable policy = null (unknown duty — the intake keeps such asks unread instead of acking them
 *  without an answer; the next tick with a readable policy answers each once). */
export function replyDutySenders(): ReadonlySet<string> | null {
  try {
    const { readPrescriptionMailPolicy } = require('../mail-door/prescription-mail.js') as typeof import('../mail-door/prescription-mail.js');
    const pol = readPrescriptionMailPolicy();
    return pol ? new Set(pol.overdue.watchSenders.map(x => x.toUpperCase())) : null;
  } catch { return null; }
}
/** The route of one mail kind (absent kind = request · first match · '*' = the rest). */
export const routeOf = (pol: MailPolicy, kind: string | undefined): MailRoute =>
  pol.route.routes.find(r => r.kinds.includes((kind ?? 'request').toLowerCase())) ?? pol.route.routes.find(r => r.kinds.includes('*')) ?? pol.route.routes[pol.route.routes.length - 1]!;
const firstLine = (body: string): string => (body.split('\n').find(l => l.trim()) ?? '').replace(/\s+/g, ' ').trim();

type MailCause = MailPolicy['route']['goalCell']['causes'][number];
export function causeOf(mail: OrganMail, pol: MailPolicy): MailCause | undefined {
  const refs = (mail.refs ?? []).filter(r => r.startsWith('incident:'));
  return refs.length ? pol.route.goalCell.causes.find(c => refs.includes(c.ref))
    : pol.route.goalCell.causes.find(c => c.bodyPattern.test(mail.body));
}

interface DspConfirmationResult {
  readonly authorPriority?: {
    readonly mailId: number;
    readonly cellId: string;
    readonly mailFound: boolean;
    readonly mailMatchesCell: boolean;
    readonly mailFrom: string | null;
    readonly version: string | null;
    readonly owner: string | null;
    readonly writer: string | null;
    readonly author: string | null;
    readonly priority: string | null;
    readonly confirmed: boolean;
  };
  readonly batchPaths?: {
    readonly batchId: string;
    readonly cellId: string;
    readonly host: string | null;
    readonly repoPath: string | null;
    readonly workPath: string | null;
    readonly testHost: string | null;
    readonly pathsAccessible: boolean;
    readonly confirmed: boolean;
  };
  readonly summary: string;
}

function confirmDspBoundaryRequest(mail: OrganMail, stateRoot: string, port: OrganMailPort): DspConfirmationResult | null {
  if (mail.from.toUpperCase() !== 'DSP') return null;
  const authorMatch = /mail#(\d+)\(([A-Z0-9-]+)\s+기존\s*작성자·우선순위\)/u.exec(mail.body);
  const batchMatch = /(b-[a-z0-9-]+)\(([A-Z0-9-]+)\s+접근\s*가능한\s*저장소\/시험\s*호스트\s*경로\)/u.exec(mail.body);
  if (!authorMatch && !batchMatch) return null;

  const parts: string[] = [];
  let authorPriority: DspConfirmationResult['authorPriority'];
  if (authorMatch) {
    const mailId = Number(authorMatch[1]);
    const cellId = authorMatch[2]!;
    const sourceMail = port.get?.(mailId) ?? null;
    let mailMatchesCell = false;
    let version: string | null = null;
    let owner: string | null = null;
    let writer: string | null = null;
    let priority: string | null = null;
    try {
      const board = require('../../release-loop/checklist.js') as typeof import('../../release-loop/checklist.js');
      const versions = [...new Set(board.checklistHistory(cellId).map(h => h.version).reverse())];
      const found = versions.flatMap(v => board.listChecklist(v).items.filter(i => i.id === cellId).map(i => ({ v, i })))[0];
      if (found) {
        version = found.v;
        owner = found.i.owner ?? null;
        writer = found.i.writer?.seat ?? null;
        priority = found.i.priority ?? null;
        const boardText = `${found.i.source ?? ''}\n${found.i.body ?? ''}`;
        mailMatchesCell = Boolean(sourceMail && new RegExp(`(?:^|\\s)msg:${mailId}(?:$|\\s)`, 'u').test(boardText));
      }
    } catch { /* checklist unreadable = unconfirmed */ }
    const author = writer ?? owner;
    const confirmed = Boolean(sourceMail && mailMatchesCell && author && priority);
    authorPriority = { mailId, cellId, mailFound: Boolean(sourceMail), mailMatchesCell, mailFrom: sourceMail?.from ?? null, version, owner, writer, author, priority, confirmed };
    parts.push(confirmed
      ? `mail#${mailId}(${cellId} 작성자=${author}, 우선순위=${priority}, 보드=${version})`
      : `mail#${mailId}(${cellId} 미확인)`);
  }

  let batchPaths: DspConfirmationResult['batchPaths'];
  if (batchMatch) {
    const batchId = batchMatch[1]!;
    const cellId = batchMatch[2]!;
    let host: string | null = null;
    let repoPath: string | null = null;
    let workPath: string | null = null;
    let testHost: string | null = null;
    let pathsAccessible = false;
    try {
      const ledgerFile = join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json');
      const raw = JSON.parse(readFileSync(ledgerFile, 'utf8')) as {
        batches?: Record<string, { host?: string; goals?: string[]; workDir?: string; repoPath?: string; testHost?: string }>;
        goals?: Record<string, { host?: string; batch?: string; repoPath?: string; testHost?: string }>;
      };
      const batch = raw.batches?.[batchId];
      const goal = raw.goals?.[cellId];
      if (batch && (!Array.isArray(batch.goals) || batch.goals.includes(cellId))) {
        const { hostPath } = require('../../worker/host-layout.js') as typeof import('../../worker/host-layout.js');
        host = batch.host ?? goal?.host ?? null;
        repoPath = batch.repoPath ?? goal?.repoPath ?? hostPath('repo', { owner: 'fleet' });
        workPath = batch.workDir ?? hostPath('work', { owner: 'fleet', id: batchId });
        testHost = batch.testHost ?? goal?.testHost ?? host;
        pathsAccessible = Boolean(repoPath && workPath && host && testHost
          && port.probeHostPaths?.(host, [repoPath])
          && port.probeHostPaths?.(testHost, [workPath]));
      }
    } catch { /* conductor ledger unreadable = unconfirmed */ }
    const confirmed = Boolean(host && repoPath && workPath && testHost && pathsAccessible);
    batchPaths = { batchId, cellId, host, repoPath, workPath, testHost, pathsAccessible, confirmed };
    parts.push(confirmed
      ? `${batchId}(${cellId} 호스트=${host}, 저장소=${repoPath}, 시험경로=${workPath}, 시험호스트=${testHost})`
      : `${batchId}(${cellId} 경로 미확인)`);
  }

  return {
    ...(authorPriority ? { authorPriority } : {}),
    ...(batchPaths ? { batchPaths } : {}),
    summary: parts.join(' · '),
  };
}

/** The cause lock serializes finding, creating and updating a cell across intake ticks. */
function fileCause(mail: OrganMail, cause: MailCause, owner: string, root: string, port: OrganMailPort, pol: MailPolicy, guidanceText?: string): string | null {
  const c = pol.route.goalCell;
  const lockDir = join(dirname(prescriptionsPath(root, owner.toLowerCase())), 'mail-causes');
  mkdirSync(lockDir, { recursive: true });
  return withFileLockSync(join(lockDir, `${cause.id}.lock`), () => {
    let previous: string | undefined;
    for (let episode = 1; ; episode++) { // not-policy: sequence numbers are identifiers
      const id = c.id.replace('{ORGAN}', owner).replace('{cause}', cause.id).replace('{episode}', String(episode));
      const state = port.causeCells?.join(id, `msg:${mail.id}`, owner) ?? 'none';
      if (state === 'none') {
        if (port.fileRoom && !port.fileRoom()) return null;
        const body = `${mail.body}${guidanceText ? `\n\n${guidanceText}` : ''}\n\nmsg:${mail.id}${previous ? `\nPrevious cell: ${previous}` : ''}`;
        return port.fileGoal?.(id, cause.title, owner, mail.id, body, `${cause.result}: \`${cause.measure}\` reports 0`) ?? null;
      }
      if (state === 'open') return id;
      previous = id;
    }
  }, { staleMs: (c.budgetSec + c.timeoutSec) * 1000, breakDeadHolder: true }); // not-policy: unit conversion
}

/** Read the organ's own mail · ack-only kinds (answers · notices · its own mail) = ack ⊕ seen, nothing else · every other mail = one
 *  Rx row routed to the owner of a door (mail_route) and that door run now (fleet goal cell · COS card) · a receipt to the sender
 *  (capped per peer · never to itself · never for an answer). Errors leave the mail unread (next tick). */
export function intakeOrganMail(spec: OrganSpec, agentId: string, stateRoot: string, now: Date, port: OrganMailPort, pol: MailPolicy = mailPolicy(),
  /** OWNER-LIVENESS-GATE (B4): accountable owner → the live owner on its chain (absent = as routed) */
  ownerOf: (address: string) => { owner: string; why: string | null } = a => ({ owner: a, why: null }),
  /** COORD-INBOX-REPLY r3: the reply-duty senders (null = policy unreadable) */
  dutyOf: () => ReadonlySet<string> | null = replyDutySenders): { read: number; rows: string[]; stale?: number; seen?: number; routed?: Record<string, number>; lanes?: Record<string, number> } {
  const address = spec.id.toUpperCase();
  const ledger = organLedgerPolicy(pol);
  // ORGAN-MAIL-STALE (12-10 09:0x live: TC 467 unread, oldest from retired hand tabs — 5 receipts a tick went to dead seats and the
  // intake rows filled the hourly cap): a mail older than mail_max_age_min is acked without a row or a reply (counted in `stale`) —
  // its sender is gone or already answered elsewhere · the backlog drains at mail_stale_ack_per_tick without crowding fresh mail.
  // TC-ELAN-ACTS-ON-MAIL: ack-only mail costs no row either — it is acked in the same pass, so 24 GATE-DESK answers at the head of
  // the box no longer starve the wake behind them (the batch reads past them up to the stale budget).
  const p = prescriptionsPath(stateRoot, spec.id);
  const existing = new Map(readRx(p).map(r => [r.id, r] as const));
  // A mail that stays unread (cause not known, switch off) must not hide the ones behind it, so the whole box is read; the work of one tick is bounded below.
  const batch = port.unread(address, Number.MAX_SAFE_INTEGER);
  const noted = (m: OrganMail): boolean => existing.has(`${spec.id}:mail#${m.id}`);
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
  const expired = (m: OrganMail): boolean => isStale(m) && (ackOnly(m) || !!laneOf(m)
    || routeOf(pol, m.kind).door !== 'fleet-goal' || (pol.route.goalCell.on !== 0 && !personBehind(m) && !!causeOf(m, pol)));
  // A mail without a door costs a slot of the tick once, to be written down.
  const waits = (m: OrganMail): boolean => routeOf(pol, m.kind).door === 'fleet-goal'
    && (pol.route.goalCell.on === 0 || (noted(m) && !owes(m) && (personBehind(m) || !causeOf(m, pol))));
  // COORD-INBOX-REPLY: written down but the answer did not go out (the write failed · the duty list was unreadable) → it takes its turn again
  const owes = (m: OrganMail): boolean => !answered.has(m.id) && !!replyDuty?.has(m.from.toUpperCase());
  let stale = 0; let seen = 0; const lanes: Record<string, number> = {};
  // r1 m2: every lane event is one durable line (<organ ledger dir>/machine-lane.jsonl) — the copy stays visible past this tick
  const laneLog = join(dirname(prescriptionsPath(stateRoot, spec.id)), 'machine-lane.jsonl');
  // COORD-INBOX-REPLY (r1): the senders whose asks carry a reply duty — see the receipt loop below
  const replyDuty = dutyOf();
  // r3: a reply-duty sender's mail while the duty list is unreadable — kept unread (never acked without its answer)
  const dutyUnknown = (m: OrganMail): boolean => replyDuty === null && !ackOnly(m);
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
  for (const m of batch) {
    if (expired(m) && stale < pol.staleAckPerTick) {
      // a reply-duty ask past the window still gets its one answer («행동 없음: 창 지남») before the ack · a failed answer = unread
      if (dutyUnknown(m)) continue;
      // r3: a mail the ledger already answered (`receipt: true` on its line · an answer stored before a crash) gets no second answer
      // r5: ack-only first — with the duty list unreadable an ack-only mail never reaches the set (dutyUnknown is false for it)
      if (!ackOnly(m) && !answered.has(m.id) && replyDuty!.has(m.from.toUpperCase())) {
        try { port.reply(m.from, address, `[${address} 기관 접수] #${m.id} → 행동 없음: 접수 창(${pol.maxAgeMin}분) 지남 — 아직 필요하면 다시 보내 주세요`, m.id); } // not-policy: one reason line
        catch { continue; }
      }
      port.ack(address, m.id); stale++; continue;
    }
    if (expired(m)) continue;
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
  const mails = batch.filter(m => !expired(m) && !ackOnly(m) && !laneOf(m) && !waits(m)).slice(0, pol.perTick);
  const rows: string[] = []; const routed: Record<string, number> = {};
  // COORD-INBOX-REPLY (12-19 live: OP → TC 19 asks in 12h · 8 never answered): the per-peer receipt cap (receipt_per_peer) met a
  // reply-duty sender — the 3rd ask in the window was acked with no answer and the COS «미회신» watch fired on it every hour. A sender
  // the overdue watch holds to a reply (prescription-mail.yaml overdue.watch_senders · the same list the alarm reads) gets exactly one
  // answer per mail (`answered` ⊕ the store's organ-reply key keep it idempotent) · the cap still guards every other peer.
  let left = 0;
  // one answer per mail (capped per peer): the delegation that happened, or «행동 없음: 이유» — never a bare «접수»
  const answer = (mail: OrganMail, row: { readonly id: string } & Parameters<typeof appendRx>[1][number], what: string, owner: string, said: Parameters<typeof appendRx>[2]): 'ok' | 'duty-unknown' | 'failed' => {
    if (answered.has(mail.id)) return 'ok';
    const underCap = (receipts.get(mail.from) ?? 0) < pol.route.receiptPerPeer.max;
    // r3: over the cap with the duty list unreadable — the mail stays unread (the next tick knows whether it owes an answer)
    if (!underCap && dutyUnknown(mail)) return 'duty-unknown';
    if (!underCap && !replyDuty!.has(mail.from.toUpperCase())) return 'ok';
    try {
      port.reply(mail.from, address, `[${address} 기관 접수] #${mail.id} → ${what} · 원장 행 ${row.id} (주인 ${owner})`, mail.id);
      receipts.set(mail.from, (receipts.get(mail.from) ?? 0) + 1); answered.add(mail.id);
      appendRx(p, [{ ...(readRx(p).find(r => r.id === row.id) ?? row) }], said);
      return 'ok';
    } catch { return 'failed'; }
  };
  for (const mail of mails) {
    const route = routeOf(pol, mail.kind);
    if (route.door === 'fleet-goal' && pol.route.goalCell.on === 0) { left++; continue; }
    const cause = route.door === 'fleet-goal' && !personBehind(mail) ? causeOf(mail, pol) : undefined;
    if (cause && port.fileRoom && !port.fileRoom()) { left++; continue; }
    // Recover a missing supply-hole ledger entry from a recognized detector alert. Never
    // reopen a resolved episode from an old redelivery; the detector owns re-detection.
    const hole = /^\[사건 (supply-hole:[A-Z0-9-]+) · (P[0-9])\]/u.exec(mail.body);
    if (cause && address === 'TC' && mail.from === 'WORK-STIMULUS-PULL' && mail.kind === 'event' && hole) {
      const incidentPolicy = loadIncidentPolicy().policy;
      const stimulus = loadPullPolicy().stimulus;
      const sent = Date.parse(mail.at ?? '');
      if (!incidentPolicy || !stimulus || !Number.isFinite(sent) || sent > now.getTime() || hole[2] !== stimulus.supplyHole.severity) continue;
      const io = { stateRoot, policy: incidentPolicy };
      if (!readIncidents(io).some(i => i.key === hole[1])) {
        const result = raise(io, { key: hole[1]!, owner: address, severity: stimulus.supplyHole.severity,
          clockMin: stimulus.supplyHole.clockMin, by: stimulus.supplyHole.detector, detail: mail.body }, new Date(sent));
        if (result.outcome !== 'opened' && result.outcome !== 'merged') continue;
      }
    }
    const body = mail.body.replace(/\s+/gu, ' ');
    const claim = `[${mail.from} mail#${mail.id}] ${body.trim()}`;
    const guidance = route.door === 'fleet-goal'
      ? pol.route.goalGuidance.find(rule => rule.sender === mail.from.toUpperCase() && rule.bodyPattern.test(body))
      : undefined;
    const sent = Date.parse(mail.at ?? '');
    const due = guidance?.dueFromSendMin === undefined
      ? now.getTime() + pol.dueMin * MIN_MS
      : (Number.isFinite(sent) ? Math.min(sent, now.getTime()) : now.getTime()) + guidance.dueFromSendMin * MIN_MS;
    const symptom = (route.door === 'fleet-goal' || mail.from.toUpperCase() === 'TRAIN-MANAGER') && pol.route.fullClaimSenders.includes(mail.from.toUpperCase())
      ? claim
      : `mail #${mail.id} from ${mail.from}: ${body.slice(0, 160)}`;
    const live = ownerOf(route.actor);
    const id = `${spec.id}:mail#${mail.id}`;
    const prior = existing.get(id);
    const row = rxRow({ id, elan: address, kpi: 'organ_mail_unanswered',
      symptom: live.why ? `${symptom} · [책임 승계] ${live.why}` : symptom,
      actor: live.owner, door: route.door,
      due: prior?.due ?? new Date(due).toISOString(), verify: `probe:door-ran:${route.door}#mail${mail.id}`,
      succession: [address] }, now, ledger);
    const extra = (receipt: boolean) => () => ({ organ: spec.id, unit: `mail#${mail.id}`, since: now.toISOString(), owner: live.owner, mail: mail.id, from: mail.from, ...(receipt ? { receipt } : {}) });
    // the row is written BEFORE the door runs (once per mail id): a crash between door and ack re-reads the mail next tick, finds
    // the row, and runs the door again only while that row is still open — a verified row never delegates twice
    if (route.door === 'fleet-goal' && !cause) {
      const confirmation = confirmDspBoundaryRequest(mail, stateRoot, port);
      const why = `${personBehind(mail) ? 'Human request remains with its owner' : 'cause not known'}${guidance ? ` · ${guidance.text.replaceAll('{due}', row.due)}` : ''}${confirmation ? ` · 확인: ${confirmation.summary}` : ''}`;
      if (!prior) appendRxOnce(p, [{ ...row, why }], () => ({ ...extra(false)(), ...(confirmation ? { confirmation } : {}) }));
      rows.push(row.id); routed[route.door] = (routed[route.door] ?? 0) + 1;
      // no cell is made, and the sender hears that: the answer is owed whatever became of the ask · the mail itself stays unread for its owner
      // (an old mail of a sender without that duty gets none, as before)
      const what = `행동 없음: ${personBehind(mail) ? '사람의 부탁이라 주인이 읽습니다' : '까닭을 모르는 우편이라 칸을 만들지 않았고 주인이 읽습니다'}${confirmation ? ` · 확인: ${confirmation.summary}` : ''}`;
      if (!isStale(mail) || replyDuty?.has(mail.from.toUpperCase())) answer(mail, row, what, live.owner, () => ({ ...extra(true)(), ...(confirmation ? { confirmation } : {}) }));
      continue;
    }
    if (!prior) appendRxOnce(p, [row], extra(false));
    let done: string | null = prior?.status === 'verified' ? `${route.door} already ran` : null;
    let noAction = `${route.door} door not wired in this body`;
    // LANDING-MAIN-LINEAGE: TRAIN-MANAGER's unrelated-history incident is a
    // landing decision, not merely a filed receipt. The normal cell door still
    // records the ask; this optional supervised door performs the decision.
    let lineageBlocked = false;
    if (!done && mail.from.toUpperCase() === 'TRAIN-MANAGER' && /unrelated histories/iu.test(mail.body) && port.mainLineageDecision) {
      const decision = port.mainLineageDecision(mail.body, true);
      if (decision.status !== 'GREEN') {
        lineageBlocked = true;
        noAction = `landing decision RED: ${decision.reason}`;
      }
    }
    const wired = (route.door === 'fleet-goal' && !!port.fileGoal) || (route.door === 'cos-card' && !!port.cosCard);
    if (!done) {
      try {
        if (lineageBlocked) {
          // A filed goal cannot turn a blocked landing decision into a completed repair.
        } else if (route.door === 'fleet-goal' && port.fileGoal) {
          noAction = 'the cell door refused the goal cell (the row stays open for its owner)';
          const got = fileCause(mail, cause!, address, stateRoot, port, pol, guidance?.text.replaceAll('{due}', row.due));
          if (got) done = `fleet-goal cell ${got} filed (the fleet conductor authors its goal)`;
        } else if (route.door === 'cos-card' && port.cosCard) {
          noAction = 'the COS card was not posted (the row stays open for its owner)';
          if (port.cosCard(address, `[${address} 기관 → COS 카드] ${mail.from} mail#${mail.id}: ${mail.body.slice(0, 2000)}`, `msg:${mail.id}`)) done = `cos-card posted for mail#${mail.id}`; // not-policy: a card carries the ask
        }
      } catch (e) { noAction = `${route.door} door failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)} (the row stays open for its owner)`; } // not-policy: one reason line
      if (done) appendRx(p, [{ ...row, status: 'verified', why: done }], extra(false));
      else appendRx(p, [{ ...row, why: `행동 없음: ${noAction}` }], extra(false));
    }
    const told = answer(mail, row, done ? `위임: ${done}` : `행동 없음: ${noAction}`, live.owner, extra(true));
    if (told === 'duty-unknown') { rows.push(row.id); routed[route.door] = (routed[route.door] ?? 0) + 1; continue; }
    if (told === 'failed') continue; // the answer was not posted: the mail stays unread — the next tick answers it (the door does not run twice)
    // a door that failed keeps the mail unread too: the next tick retries the door on the open row, door_retry_max reads in all —
    // then the mail is acked and the row stays open with its «행동 없음» reason for its owner (never a slice blocked for a day)
    rows.push(row.id);
    routed[route.door] = (routed[route.door] ?? 0) + 1;
    if (!done && wired && (failures.get(mail.id) ?? 0) + 1 < pol.route.doorRetryMax) continue;
    try { port.ack(address, mail.id, { seenRequired: true }); }
    catch { continue; } // the seen receipt failed: leave the mail unread — the next tick retries it (its row is already written)
  }
  // UNKNOWN-MAIL-TOLD-BEFORE-READ: a mail whose cause nobody knows was marked read after mail_max_age_min, and only its sender had heard. Its
  // owner gets one letter for all of them first. A letter takes every one in the last quarter of its time along, so the next is hours away.
  // No letter → they stay unread.
  const reader = pol.route.successionTail[0]; const ageMin = (m: OrganMail): number => (now.getTime() - Date.parse(m.at ?? '')) / MIN_MS;
  const unknown = !reader || !port.notify || !replyDuty || pol.route.goalCell.on === 0 ? [] : batch.filter(m => !ackOnly(m) && !laneOf(m)
    && routeOf(pol, m.kind).door === 'fleet-goal' && !personBehind(m) && !causeOf(m, pol) && (noted(m) || rows.includes(`${spec.id}:mail#${m.id}`)) && !owes(m) && ageMin(m) > pol.maxAgeMin * 0.75); // not-policy: a share of the policy's own window
  if (unknown.some(isStale)) {
    const kinds = new Map<string, number[]>();
    for (const m of unknown) { const k = `${m.from} · ${firstLine(m.body).replace(/[0-9a-f]{7,40}|\d+/gu, '#').slice(0, 110)}`; kinds.set(k, [...(kinds.get(k) ?? []), m.id]); } // not-policy: one line a kind
    const most = [...kinds].sort((a, b) => b[1].length - a[1].length); const shown = most.slice(0, 15); // not-policy: a letter a person reads
    const text = [`[${address} 기관] 까닭을 모르는 우편 ${unknown.length}통이 ${Math.round(pol.maxAgeMin / 60)}시간 동안 남아 읽음으로 넘깁니다. 칸은 만들지 않았습니다. 많이 나오는 것은 coordinator-organs.yaml 의 causes 에 까닭으로 더해 주세요.`, // not-policy: minutes to hours
      ...shown.map(([k, ids]) => `- ${ids.length}통 · ${k} · #${ids.slice(-3).join(' #')}`), // not-policy: three examples
      ...(most.length > shown.length ? [`- 그 밖에 ${most.length - shown.length}가지`] : [])].join('\n');
    try {
      port.notify!(reader!, address, text, `mail-unknown:${address}:${Math.min(...unknown.map(m => m.id))}`); // false = this letter is already there
      for (const m of unknown) { port.ack(address, m.id); stale++; }
    } catch { /* not told, or not marked → the next tick */ }
  }
  return { read: mails.length - left, rows, ...(stale ? { stale } : {}), ...(seen ? { seen } : {}), ...(Object.keys(routed).length ? { routed } : {}), ...(Object.keys(lanes).length ? { lanes } : {}) };
}

/** Live: one observation of this coordinator's organ with its writes (organ tick · prescription row · KPI file). */
