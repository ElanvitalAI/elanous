// ── `eln announce status <announceId|latest> [--scope] [--json]` (ANNOUNCE-UPTAKE) ──
// 공지 하나가 자리마다 어디까지 들어갔나(L0..L5) — 계층(OP · coordinators · hands)별 수. 읽기 전용.
// 종료 코드: 0 = 정상 · 1 = 그 공지가 원장에 없음 · 2 = 인자/원장 오류.
import type { Command } from 'commander';
import { normalizeAnnounceScope } from '../msg/announce.js';
import { announceStatus, formatAnnounceStatus, resolveAnnounceId, type AnnounceTier } from '../msg/announce-status.js';
import {
  ackBulletin,
  formatBulletinAckLedger,
  normalizeBulletinAckState,
  postBulletin,
  readBulletinAckLedger,
  remindBulletin,
} from '../msg/bulletin-ack.js';
import { openMsgStore, type MsgStore } from '../msg/msg-store.js';
import { registeredSeats, type SeatEntry } from '../seat-address/seat-address.js';
import { wakeRecipient } from '../loops/msg-wake.js';
import { seatRole } from '../seat/seat-role.js';

export interface AnnounceCliDeps {
  openStore?: () => MsgStore;
  seats?: () => readonly SeatEntry[];
  out?: Pick<Console, 'log' | 'error'>;
  setExitCode?: (code: number) => void;
  now?: () => Date;
}

/** Federation roles → tier: OP · the coordinator role · every other seat is a hand. */
export function announceTierOf(seat: string, seats: readonly SeatEntry[]): AnnounceTier {
  if (seat.trim().toUpperCase() === 'OP') return 'OP';
  return seatRole(seat, seats) === 'coordinator' ? 'coordinators' : 'hands';
}

export function registerAnnounceCommands(program: Command, deps: AnnounceCliDeps = {}): void {
  const out = deps.out ?? console;
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  const announce = program.command('announce').description('Federation announces — how far each seat took one in (uptake levels)');
  announce.command('status <announceId>').description('Per-seat uptake level L0..L5 of one announce (or latest), grouped by tier')
    .option('--scope <scope>', 'federation | coordinators (default: the scope the announce was posted with)')
    .option('--json')
    .action((ref: string, opts: { scope?: string; json?: boolean }) => {
      let store: MsgStore | null = null;
      try {
        const scope = opts.scope === undefined ? undefined : normalizeAnnounceScope(opts.scope);
        const seats = (deps.seats ?? registeredSeats)();
        store = (deps.openStore ?? (() => openMsgStore()))();
        const id = resolveAnnounceId(store.db, ref.trim());
        const status = id === null ? null : announceStatus(store.db, id, {
          tierOf: seat => announceTierOf(seat, seats), allSeats: () => seats.map(seat => seat.id),
        }, scope === undefined ? {} : { scope });
        if (status === null) { out.error(`announce ${ref}: not found in the message ledger`); setExitCode(1); return; }
        if (opts.json) out.log(JSON.stringify(status, null, 2));
        else for (const line of formatAnnounceStatus(status)) out.log(line);
      } catch (error) {
        out.error(`announce status: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(2);
      } finally { try { store?.close(); } catch { /* read-only use */ } }
    });

  announce.command('post <body>').description('Post one 1:N bulletin announce + initialize its ack ledger (zero N-DM fanout)')
    .requiredOption('--from <seat>', 'Sender seat')
    .option('--to <seats>', 'Comma-separated target seats (defaults to registered federation seats in scope)')
    .option('--scope <scope>', 'federation | coordinators (default federation)')
    .option('--id <announceId>', 'Explicit announce id (idempotent)')
    .option('--json')
    .action((body: string, opts: { from: string; to?: string; scope?: string; id?: string; json?: boolean }) => {
      let store: MsgStore | null = null;
      try {
        const scope = normalizeAnnounceScope(opts.scope);
        const seats = (deps.seats ?? registeredSeats)();
        const explicit = opts.to
          ? opts.to.split(',').map(s => s.trim()).filter(Boolean)
          : seats
            .filter(seat => scope === 'federation' || announceTierOf(seat.id, seats) !== 'hands')
            .map(seat => seat.id);
        store = (deps.openStore ?? (() => openMsgStore()))();
        const result = postBulletin(store, {
          from: opts.from,
          body,
          targets: explicit,
          scope,
          ...(opts.id !== undefined ? { announceId: opts.id } : {}),
          ...(deps.now ? { now: deps.now() } : {}),
        });
        if (opts.json) out.log(JSON.stringify(result, null, 2));
        else out.log(`bulletin ${result.announceId} (#${result.message.id}) · scope ${result.scope} · targets ${result.targets.length} · ${result.created ? 'posted' : 'existing'}`);
      } catch (error) {
        out.error(`announce post: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(2);
      } finally { try { store?.close(); } catch { /* close best-effort */ } }
    });

  announce.command('ack <announceId>').description('Record a seat ack in the bulletin ack ledger without sending a reply mail')
    .requiredOption('--as <seat>', 'Acknowledging seat')
    .option('--state <state>', 'delivered | seen | acked | applied (default acked)')
    .option('--apply <line>', 'One-line «적용:» note (promotes state to applied)')
    .option('--json')
    .action((announceId: string, opts: { as: string; state?: string; apply?: string; json?: boolean }) => {
      let store: MsgStore | null = null;
      try {
        const state = opts.state !== undefined ? normalizeBulletinAckState(opts.state) : undefined;
        store = (deps.openStore ?? (() => openMsgStore()))();
        const result = ackBulletin(store, {
          announceId,
          seat: opts.as,
          ...(state !== undefined ? { state } : {}),
          ...(opts.apply !== undefined ? { applyLine: opts.apply } : {}),
          ...(deps.now ? { now: deps.now() } : {}),
        });
        if (opts.json) out.log(JSON.stringify(result, null, 2));
        else out.log(`bulletin ack ${result.announceId} · ${result.seat} -> ${result.state}${result.applyLine ? ` · 적용: ${result.applyLine}` : ''}`);
      } catch (error) {
        out.error(`announce ack: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally { try { store?.close(); } catch { /* close best-effort */ } }
    });

  announce.command('remind <announceId>').description('Wake each unacknowledged target once')
    .action(async (ref: string) => {
      let store: MsgStore | null = null;
      try {
        store = (deps.openStore ?? (() => openMsgStore()))();
        const id = resolveAnnounceId(store.db, ref.trim());
        if (id === null) throw new Error(`bulletin ${ref}: not found`);
        const seats = await remindBulletin(store, id, (seat, messageId, from) =>
          wakeRecipient(seat, messageId, { from, kind: 'announce' }, {}));
        out.log(`bulletin ${id} · reminders: ${seats.join(', ') || 'none'}`);
      } catch (error) {
        out.error(`announce remind: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(1);
      } finally { try { store?.close(); } catch { /* close best-effort */ } }
    });

  announce.command('ledger <announceId>').description('Inspect the per-seat ack ledger for one 1:N bulletin (or latest)')
    .option('--json')
    .action((ref: string, opts: { json?: boolean }) => {
      let store: MsgStore | null = null;
      try {
        const seats = (deps.seats ?? registeredSeats)();
        store = (deps.openStore ?? (() => openMsgStore()))();
        const id = resolveAnnounceId(store.db, ref.trim());
        const ledger = id === null ? null : readBulletinAckLedger(store.db, id, { fallbackSeats: seats.map(s => s.id) });
        if (ledger === null) { out.error(`bulletin ${ref}: not found in the message ledger`); setExitCode(1); return; }
        if (opts.json) out.log(JSON.stringify(ledger, null, 2));
        else for (const line of formatBulletinAckLedger(ledger)) out.log(line);
      } catch (error) {
        out.error(`announce ledger: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(2);
      } finally { try { store?.close(); } catch { /* read-only use */ } }
    });
}
