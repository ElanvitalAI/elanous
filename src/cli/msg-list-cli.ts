import { organLabel } from '../loop-agent/organ-id.js';
import type { Command } from 'commander';
import { join } from 'node:path';
import { elanousStateRoot } from '../autopilot/state-paths.js';
import { canonicalMessageAddress, defaultMsgStorePath, openMsgStore, type Message, type MsgStore } from '../msg/msg-store.js';
import { formatReceiptClockStatus, getReceipt } from '../hq/msg-receipt-clocks.js';
import { recordReceiptClock } from '../hq/msg-receipt-clock-sink.js';
import type { LedgerNotHere } from '../hq/ledger-read-view.js';
import { readQueryCache } from '../storage/short-lived-read-cache.js';
import { receiptConsumes } from '../kit/mail-importance/consume.js';

interface MessageListOptions { to?: string; thread?: string; after?: string; limit?: string; all?: boolean; json?: boolean }

function integer(raw: string | undefined, flag: string, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  if (!/^(0|[1-9]\d*)$/.test(raw)) throw new Error(`${flag} must be an integer between ${min} and ${max}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${flag} must be an integer between ${min} and ${max}`);
  return value;
}

const KIND_EMOJI: Readonly<Record<string, string>> = {
  coord: '🤝', report: '📋', info: 'ℹ️', question: '❓', alert: '🚨', progress: '⏳', incident: '🔥', coach: '🎓',
};

export function formatMessage(message: Message, clockStatus?: string, ackState?: string): string {
  const kind = message.kind ? ` ${Object.hasOwn(KIND_EMOJI, message.kind) ? KIND_EMOJI[message.kind] : ''}[${message.kind}]` : '';
  const clock = clockStatus === undefined ? '' : ` [${clockStatus}]`;
  const ack = ackState === undefined ? '' : ` (${ackState})`;
  return `#${message.id} ${message.createdAt} ${organLabel(message.from)} → ${organLabel(message.to)}${kind}${clock}${ack}: ${message.body}`;
}

/** MSG-FILTERS-RELAX: per-row ack state for history reads — `unread` · `acked` · `done` (fail-soft: `unknown`). */
function readAckStates(store: MsgStore, messages: Message[], recipient: string): Map<number, string> {
  const states = new Map<number, string>();
  for (const message of messages) {
    try {
      const status = store.messageStatus(recipient, message.id);
      // MAIL-INFO-AUTO-CONSUME — an acked row of a consume-on-delivery kind (info · report · bulletin …) was consumed, not acked.
      const acked = status === 'acked' && receiptConsumes(message, 'delivered') ? 'consumed' : status;
      states.set(message.id, acked === 'acked' || acked === 'done' || acked === 'consumed' ? acked : status === 'delivered' ? 'unread' : 'unknown');
    } catch { states.set(message.id, 'unknown'); }
  }
  return states;
}

/** [seat-mail #14 wiring] 각 행의 3계기 상태(미기록 '-'). 표가 없거나 읽기가 실패하면 빈 맵(전부 '-'). fail-soft. */
function readClockStatuses(store: MsgStore, messages: Message[], recipient: string): Map<number, string> {
  const statuses = new Map<number, string>();
  try {
    const table = store.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'msg_receipt_clocks'").get();
    if (table === null) return statuses;
    for (const message of messages) statuses.set(message.id, formatReceiptClockStatus(getReceipt(store.db, message.id, recipient)));
  } catch { /* 상태 열은 fail-soft — 본체 목록은 그대로 */ }
  return statuses;
}

/** Register only msg list so the hot read route does not load post/watch/mirror producers. */
/** LIAISON-MAP (D): a remote ledger's thread — that host's own `msg list --thread <id> --json` over the shared remote runner
 *  (task-orchestrator defaultRemoteRun · ssh BatchMode). The host is a registered resource-facts host (checked by the caller). */
export function remoteThread(host: string, id: number): Message[] {
  const { defaultRemoteRun } = require('../task-orchestrator/surfaces/pod-pool.js') as typeof import('../task-orchestrator/surfaces/pod-pool.js');
  const r = defaultRemoteRun(host, `${REMOTE_MSG_CLI} msg list --thread ${id} --json`);
  if (r.status !== 0) throw new Error(`${host}:${id} — remote read failed (${(r.stderr || `exit ${r.status}`).trim().split('\n')[0]})`);
  return JSON.parse(r.stdout) as Message[];
}
/** The installed CLI on a federation host (the same entrance the mail relay calls there). */
const REMOTE_MSG_CLI = 'eln';
/** Registered hosts (kit/resource-facts) — the host:id allow-list · [] when unreadable. */
function registeredHosts(): string[] {
  try { return (require('../kit/resource-facts/index.js') as typeof import('../kit/resource-facts/index.js')).resourceFacts().hosts.map(h => h.host); } catch { return []; }
}

export function registerMsgListCommand(msg: Command, deps: {
  openStore?: () => MsgStore;
  /** LIAISON-MAP (D): seam for the remote thread read (sims · tests). */
  remote?: (host: string, id: number) => Message[];
  hosts?: () => readonly string[];
  cacheReads?: boolean;
  /** HQ-VIEW-NOT-HERE: is the real mail ledger at HQ, not here? (default: asked only for this host's own store) */
  notHere?: () => LedgerNotHere | null;
  out?: Pick<Console, 'log' | 'error'>;
  setExitCode?: (code: number) => void;
} = {}): void {
  const open = deps.openStore ?? (() => openMsgStore());
  const out = deps.out ?? console;
  const setExitCode = deps.setExitCode ?? ((code: number) => { process.exitCode = code; });
  msg.command('list').description('List messages for one recipient or one thread without acknowledging them — information (info · report · bulletin …) is consumed on delivery and listed with --all')
    .option('--to <seat>').option('--thread <id>', 'request ID (or host:id — a remote ledger\'s number, e.g. <host>:3440); list it and its replies, regardless of recipient')
    .option('--after <id>', 'exclusive message ID (default: acknowledged cursor for a recipient, 0 for a thread); includes acknowledged mail')
    .option('--all', 'include acknowledged mail from the first message, with each row\'s ack state')
    .option('--limit <count>', 'maximum messages (1–1000)').option('--json')
    .action((opts: MessageListOptions) => {
      let store: MsgStore | undefined;
      try {
        if (opts.thread !== undefined && opts.to !== undefined) throw new Error('--thread cannot be used with --to');
        // LIAISON-MAP (D): host:id — the relayed copy here (ref origin:host:id) · else the remote ledger itself
        if (opts.thread !== undefined && opts.thread.includes(':')) {
          const { parseHostId, originRef } = require('../kit/liaison/index.js') as typeof import('../kit/liaison/index.js');
          const hosts = (deps.hosts ?? registeredHosts)();
          const hid = parseHostId(hosts, opts.thread);
          if (!hid) throw new Error(`--thread ${opts.thread}: host:id needs a registered host (eln world facts hosts: ${hosts.join(' · ') || 'unreadable'})`);
          store = open();
          const local = store.db.query(`SELECT id FROM msg_messages WHERE refs_json LIKE ? ORDER BY id ASC LIMIT 1`).get(`%${JSON.stringify(originRef(hid.host, hid.id))}%`) as { id: number } | null;
          const rows: Array<Message & { host?: string }> = local ? store.listThread(local.id, 0, 1000) : (deps.remote ?? remoteThread)(hid.host, hid.id).map(m => ({ ...m, host: hid.host }));
          store.close(); store = undefined;
          if (opts.json) out.log(JSON.stringify(rows));
          else {
            if (!rows.length) out.log('No messages.');
            for (const m of rows) out.log(`${m.host ? `[@${m.host}] ` : ''}${formatMessage(m)}`);
            out.log(local ? `(${hid.host}:${hid.id} = 본부 #${local.id} · 중계본)` : `(${hid.host}:${hid.id} · 원격 원장에서 읽음)`);
          }
          return;
        }
        const to = opts.thread === undefined
          ? (opts.to === undefined ? (() => { throw new Error('--to is required'); })() : canonicalMessageAddress(opts.to))
          : undefined;
        const threadId = opts.thread === undefined ? undefined : integer(opts.thread, '--thread', 0, 1, Number.MAX_SAFE_INTEGER);
        const limit = integer(opts.limit, '--limit', 100, 1, 1000);
        const explicitAfter = opts.after === undefined ? undefined : integer(opts.after, '--after', 0, 0, Number.MAX_SAFE_INTEGER);
        // MSG-FILTERS-RELAX: `--all` and an explicit `--after` are history reads — acknowledged mail stays in the list.
        const after = explicitAfter ?? (opts.all ? 0 : undefined);
        const history = after !== undefined;
        store = open();
        // PROXY-LANE-P0-EXEMPT — a pull reader (codex/Claude seat) starts its turn here: the queued proxy info posts become
        // ONE digest mail row with every body before the list is read. Fail-open: the entries stay for the next read.
        if (to !== undefined && !history && store.storePath !== ':memory:') {
          const s0 = store;
          try {
            const { flushProxyDigest } = require('../msg/proxy-lane.js') as typeof import('../msg/proxy-lane.js');
            const { divertedRootForStore } = require('../msg/post-gate.js') as typeof import('../msg/post-gate.js');
            flushProxyDigest((row) => s0.post(row, { dedupe: false }), to, divertedRootForStore(s0.storePath));
          } catch { /* fail-open */ }
        }
        const cursor = to === undefined || after !== undefined ? null : store.getCursor(to);
        const key = { command: 'msg-list', to, threadId, after, cursor, history, sequence: store.latestId(), limit };
        // COS 문: a history read of a door seat also lists the rows the door moved to its steward (`forwarded-from:<seat>`) —
        // the original addressee stays auditable in its own list
        const forwardedTo = (seat: string, from: number): Message[] => (store!.db.query(`SELECT id FROM msg_messages WHERE recipient <> ? AND id > ? AND refs_json LIKE ? ORDER BY id ASC LIMIT ?`)
          .all(seat, from, `%${JSON.stringify(`forwarded-from:${seat}`)}%`, limit) as Array<{ id: number }>).map(r => store!.getMessage(r.id)).filter((m): m is Message => m !== null);
        const load = () => threadId === undefined
          ? (history
            ? [...store!.list(to!, after ?? cursor!, limit, { includeAcked: true }), ...forwardedTo(to!, after ?? 0)].sort((a, b) => a.id - b.id).slice(0, limit)
            : store!.list(to!, after ?? cursor!, limit, { includeAcked: history }))
          : store!.listThread(threadId, after ?? 0, limit);
        const messages = deps.cacheReads === false ? load() : readQueryCache({
          root: join(elanousStateRoot(), 'cache', 'cli-read-query'), key,
          sourcePaths: [`${defaultMsgStorePath()}`, `${defaultMsgStorePath()}-wal`], ttlMs: 500, load,
        });
        const elsewhere = messages.length ? null : deps.notHere ? deps.notHere() : deps.openStore ? null : (require('../hq/ledger-read-view.js') as typeof import('../hq/ledger-read-view.js')).ledgerNotHere('msg list');
        if (elsewhere) {
          store.close(); store = undefined;
          if (opts.json) out.log(JSON.stringify(elsewhere));
          out.error(elsewhere.say);
          setExitCode(elsewhere.exit);
          return;
        }
        const nextAfter = messages.at(-1)?.id ?? after ?? cursor ?? 0;
        const remaining = to === undefined ? null : store.unreadCountAfter(to, nextAfter);
        // MAIL-INFO-AUTO-CONSUME ② — consumed information is out of the default view (its delivery receipt wrote the ack row) and
        // in --all as `consumed`. A plain kindless post is conversation, so undelivered information stays listed — never hidden.
        // [seat-mail #14 wiring] 상태 열은 수신자 모드에서만 — 스토어가 살아있는 동안 읽는다(thread 모드는 기존 양식).
        const clockStatuses = to === undefined ? undefined : readClockStatuses(store, messages, to);
        const ackStates = to === undefined || !history ? undefined : readAckStates(store, messages, to);
        if (opts.json) {
          out.log(JSON.stringify(ackStates === undefined ? messages : messages.map(message => ({ ...message, ackState: ackStates.get(message.id) ?? 'unknown' }))));
          if (to !== undefined) for (const message of messages) recordReceiptClock(store.db, { messageId: message.id, recipient: to, event: 'seen' });
          if (remaining !== null && remaining > 0) out.error(`+${remaining} 더 · --after ${nextAfter}`);
        }
        else {
          if (!messages.length) out.log('No messages.');
          for (const message of messages) {
            out.log(formatMessage(message, clockStatuses === undefined ? undefined : clockStatuses.get(message.id) ?? '-', ackStates?.get(message.id)));
            if (to !== undefined) recordReceiptClock(store.db, { messageId: message.id, recipient: to, event: 'seen' });
          }
          if (remaining !== null) out.log(`+${remaining} 더 · --after ${nextAfter}`);
        }
        store.close();
        store = undefined;
      } catch (error) {
        store?.close();
        out.error(`msg: ${error instanceof Error ? error.message : String(error)}`);
        setExitCode(2);
      }
    });
}
