import { closeSync, existsSync, fsyncSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { openForFlush } from '../../platform/durable-dir.js';
import { debug } from '../../debug/log.js';
import { resolveAttachmentPath } from '../../boot/attachment-store.js';
import { handedOn, keptShelf } from '../../boot/attachment-keep.js';
import { sessionRoot } from '../../session/index.js';
import { runGh } from '../../decisions/decision-cards.js';
import { openMsgStore, canonicalSeatId } from '../../msg/msg-store.js';
import { dispatchCeoTask, type CeoCommandDeps } from '../../seat-dispatch/ceo-commands.js';
import { appendSeatRequestRows, withSeatRequestLedgerLock } from '../../seat-dispatch/seat-request-ledger.js';
import { acknowledgeSeatAnswers, askSeat, deliverSeatAnswers, parseSeatAsk, type SeatAskDeps } from '../../seat-dispatch/seat-ask.js';
import { getUserConfig } from '../../user-config/reader.js';
import { effectiveInstanceRoot } from '../../instance/resolve.js';
import { submitIntakeWork } from '../../intake-plane/submit-intake-work.js';
import { parseSeatAddress, resolveSeat } from '../../seat-address/seat-address.js';
import trackData from '../../../scripts/coord-tracks.json';
import { jsonResponse } from './json-response.js';
import { publishInsideEvent } from './inside-events.js';

export const SEAT_REQUESTS_PATH = '/v1/seat-requests';

// 출처: #39459 WEBCHAT-REJECTED-TOKEN-NO-CRASH — seatAskClientId 허용 켈라스.
// PWA randomId()(daemon-session generateSessionId)는 원점이 insecure(http://LAN-IP)면
// `s-<ts36>-<rand36>` 폴백을 낸다 — 회원 sessionId 정책(webchat-session-owner
// MEMBER_SESSION_ID)과 같은 폴백을 ask·poll·ack 3경로가 일관되게 받는다(JUD-B #123198).
// OP 결정 #123699 — 수리 폴백 rand 는 crypto.getRandomValues 64bit(hex 16자 ⊆ base36
// ≤16자)라 기존 정책을 그대로 통과한다(서버 변경 0 · hex32 유니언 폐기).
const SEAT_ASK_CLIENT_ID = /^(?:[a-f0-9-]{36}|s-[0-9a-z]{1,16}-[0-9a-z]{1,16})$/i;

function seatAskClientId(req: Request): string | null {
  const clientId = req.headers.get('x-seat-ask-client');
  return clientId !== null && SEAT_ASK_CLIENT_ID.test(clientId) ? clientId : null;
}

interface SeatRequestItem {
  receiptId: string;
  seat: string;
  text: string;
  queuedAt: string;
  status: 'queued';
  attachments?: string[];
  channel?: 'posted' | 'failed' | 'unknown';
  channelError?: string;
}

interface PendingRequest {
  status: 'pending';
  key: string;
  seat: string;
  text: string;
  queuedAt: string;
  ref: string;
  attachments?: string[];
  reason?: string;
  closedAt?: string;
}

interface RejectedRequest extends Omit<PendingRequest, 'status'> {
  status: 'rejected' | 'done';
}

type RecordEntry = (SeatRequestItem & { key: string }) | PendingRequest | RejectedRequest;

export interface SeatRequestsDeps {
  root?: () => string;
  submit?: typeof submitIntakeWork;
  now?: () => string;
  append?: (path: string, entry: RecordEntry) => void;
  resolveAttachment?: typeof resolveAttachmentPath;
  dispatch?: typeof dispatchCeoTask;
  ceoDeps?: () => CeoCommandDeps;
  askDeps?: SeatAskDeps;
}

const seats = trackData.tracks.filter((entry): entry is typeof entry & { title: string } => 'title' in entry)
  .map(({ id, title }) => ({ id, title }));

function requestSeat(address: string) {
  return resolveSeat(address) ?? trackData.tracks.find((entry) => entry.id.toLowerCase() === address.replace(/^@/, '').toLowerCase());
}
const inFlight = new Map<string, { payload: string; task: Promise<Response> }>();

function unknownSeat(): Response {
  debug.log('seat-address.pwa', 'rejected', { reason: 'unknown-seat' });
  return jsonResponse({ error: 'unknown-seat', seats }, 400);
}

function file(root: string): string {
  return join(root, 'seat-requests', 'requests.jsonl');
}

function append(path: string, entry: RecordEntry): void {
  appendSeatRequestRows(path, [entry]);
}

function records(path: string): Map<string, RecordEntry> {
  let data: string;
  try { data = readFileSync(path, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' && !existsSync(path)) data = '';
    else throw error;
  }
  const entries = new Map<string, RecordEntry>();
  for (const line of data.split('\n')) {
    if (!line) continue;
    const entry = JSON.parse(line) as RecordEntry;
    if (typeof entry.key !== 'string' || typeof entry.seat !== 'string' || typeof entry.text !== 'string'
      || typeof entry.queuedAt !== 'string' || !['pending', 'queued', 'rejected', 'done'].includes(entry.status)
      || (entry.status === 'queued' && typeof entry.receiptId !== 'string')
      || (entry.status !== 'queued' && typeof entry.ref !== 'string')) {
      throw new Error('invalid seat request journal');
    }
    entries.set(entry.key, entry);
  }
  const dir = join(dirname(path), 'outcomes');
  let names: string[];
  try { names = readdirSync(dir); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return entries;
    throw error;
  }
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const item = JSON.parse(readFileSync(join(dir, name), 'utf8')) as RecordEntry;
    if (item.key !== name.slice(0, -5) || (item.status !== 'queued' && item.status !== 'rejected')) {
      throw new Error('invalid seat request outcome');
    }
    const current = entries.get(item.key);
    if (current?.status === 'queued' || current?.status === 'done' || current?.closedAt) continue;
    if (current?.status === 'pending') {
      if (item.status === 'rejected' && current.ref !== item.ref) continue;
      if (item.status === 'queued' && current.queuedAt !== item.queuedAt) continue;
    }
    entries.set(item.key, item);
  }
  return entries;
}

function outcomeFile(path: string, key: string): string {
  return join(dirname(path), 'outcomes', `${key}.json`);
}

function persistOutcome(path: string, entry: RecordEntry, write: typeof append): RecordEntry {
  return withSeatRequestLedgerLock(path, () => {
    const current = records(path).get(entry.key);
    if (current && ('closedAt' in current || current.status === 'done')) return current;
    if (current?.status === 'queued') return current;
    try {
      write(path, entry);
      const sidecar = outcomeFile(path, entry.key);
      if (existsSync(sidecar)) unlinkSync(sidecar);
    } catch {
      // A committed external delivery still needs a durable outcome if the journal write failed.
      const target = outcomeFile(path, entry.key);
      mkdirSync(dirname(target), { recursive: true });
      const temp = `${target}.${randomUUID()}.tmp`;
      try {
        writeFileSync(temp, JSON.stringify(entry));
        const fd = openForFlush(temp);
        try { fsyncSync(fd); } finally { closeSync(fd); }
        renameSync(temp, target);
      } catch (error) {
        try { unlinkSync(temp); } catch { /* no temp file */ }
        throw error;
      }
    }
    return entry;
  });
}

function receipt(item: SeatRequestItem): Response {
  return jsonResponse({ receiptId: item.receiptId, seat: item.seat, queuedAt: item.queuedAt,
    // Only a CEO-seat dispatch knows whether the channel line went out; anything else is reported as unknown.
    attachments: item.attachments?.length ?? 0, channel: item.channel ?? 'unknown',
    ...(item.channelError ? { channelError: item.channelError } : {}) }, 202);
}

function defaultCeoDeps(): CeoCommandDeps {
  const cfg = getUserConfig();
  const replyTarget = (cfg.raw?.decisions as { replyGhPr?: unknown } | undefined)?.replyGhPr;
  return { ownerId: null, replyTarget: typeof replyTarget === 'string' ? replyTarget : null, runGh,
    append: (message) => { const store = openMsgStore(); try { return store.append(message); } finally { store.close(); } },
    hasMessage: (seat, ref) => {
      const store = openMsgStore();
      try {
        return store.db.query("SELECT 1 FROM msg_messages WHERE recipient = ? AND kind = 'ceo-task' AND body LIKE ? LIMIT 1")
          .get(seat, `%\n요청: ${ref}`) !== null;
      } finally { store.close(); }
    } };
}

function canonicalSeatIdSafe(id: string): string {
  try { return canonicalSeatId(id); } catch { return id; }
}

function unavailable(): Response {
  debug.log('seat-address.pwa', 'rejected', { reason: 'journal-unavailable' });
  return jsonResponse({ error: 'enqueue-failed' }, 503);
}

export async function handleSeatRequests(req: Request, deps: SeatRequestsDeps = {}): Promise<Response> {
  const path = file((deps.root ?? effectiveInstanceRoot)());
  if (req.method === 'GET') {
    const params = new URL(req.url).searchParams;
    if (params.get('answers') === '1') {
      const clientId = seatAskClientId(req);
      if (!clientId) return jsonResponse({ error: 'bad_request' }, 400);
      const base = deps.askDeps;
      const messages: Array<{ id: string; text: string; status: 'answered' | 'expired' }> = [];
      await deliverSeatAnswers({ ...base, channel: 'pwa', clientId, send: async (origin, text) => {
        if (origin.channel !== 'pwa' || origin.clientId !== clientId) return;
        const match = /\(([^)]+)\)/.exec(text);
        if (match) messages.push({ id: match[1]!, text, status: text.startsWith('CTO 답변') ? 'answered' : 'expired' });
      } });
      return jsonResponse({ items: messages });
    }
    const requestedSeat = params.get('seat');
    const seat = requestedSeat ? requestSeat(requestedSeat) : undefined;
    if (requestedSeat && !seat) return unknownSeat();
    const rawLimit = params.get('limit');
    const limit = rawLimit === null ? 20 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) return jsonResponse({ error: 'bad_request' }, 400);
    try {
      const items = [...records(path).values()].filter((entry): entry is RecordEntry & SeatRequestItem => entry.status === 'queued')
        .reverse().filter((item) => !seat || item.seat === seat.id).slice(0, limit)
        .map(({ receiptId, seat: id, text, queuedAt, status }) => ({ receiptId, seat: id, text, queuedAt, status }));
      return jsonResponse({ items, seats });
    } catch { return unavailable(); }
  }
  if (req.method !== 'POST') return jsonResponse({ error: 'method-not-allowed' }, 405);

  if (new URL(req.url).searchParams.get('answers') === 'ack') {
    const clientId = seatAskClientId(req);
    if (!clientId) return jsonResponse({ error: 'bad_request' }, 400);
    let body: unknown;
    try { body = await req.json(); } catch { return jsonResponse({ error: 'bad_request' }, 400); }
    const ids = (body as { ids?: unknown } | null)?.ids;
    if (!Array.isArray(ids) || ids.length > 100 || ids.some((id) => typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id))) {
      return jsonResponse({ error: 'bad_request' }, 400);
    }
    acknowledgeSeatAnswers(clientId, ids as string[], deps.askDeps?.open);
    return jsonResponse({ ok: true });
  }

  let body: unknown;
  try { body = await req.json(); }
  catch { return jsonResponse({ error: 'bad_request' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'bad_request' }, 400);
  const input = body as Record<string, unknown>;
  if (typeof input.text !== 'string' || !input.text.trim()
    || (input.seat !== undefined && typeof input.seat !== 'string')) {
    debug.log('seat-address.pwa', 'rejected', { reason: 'invalid-body' });
    return jsonResponse({ error: 'bad_request' }, 400);
  }
  // An implicit address must start the text; parseSeatAddress also accepts later lines.
  const parsed = input.text.startsWith('@') ? parseSeatAddress(input.text) : null;
  const prefix = parsed ? `@${parsed.seats.join(',')}` : '';
  const firstAddress = parsed && input.text.startsWith(prefix)
    && (input.text.length === prefix.length || /[ \t\r\n]/.test(input.text[prefix.length]!)) ? parsed : null;
  const address = input.seat ?? (firstAddress?.seats.length === 1 ? firstAddress.seats[0] : undefined)
    ?? (parseSeatAsk(input.text) ? 'TC' : undefined);
  const seat = address ? requestSeat(address) : undefined;
  if (!seat) return unknownSeat();
  const text = input.seat === undefined ? (firstAddress?.body ?? input.text).trim() : input.text.trim();
  if (canonicalSeatIdSafe(seat.id) === 'TC' && parseSeatAsk(text)) {
    if (input.attachments !== undefined) return jsonResponse({ error: 'attachments-unsupported' }, 400);
    const clientId = seatAskClientId(req);
    if (!clientId) return jsonResponse({ error: 'bad_request' }, 400);
    let ask: string;
    try {
      ask = await askSeat(text, { channel: 'pwa', clientId }, (deps.ceoDeps ?? defaultCeoDeps)(),
        deps.askDeps ?? { channel: 'pwa', send: async () => { throw new Error('PWA seat ask requires polling'); } });
    } catch { return unavailable(); }
    return jsonResponse({ reply: ask }, 202);
  }
  if (!text) {
    debug.log('seat-address.pwa', 'rejected', { reason: 'empty-text', seat: seat.id });
    return jsonResponse({ error: 'bad_request' }, 400);
  }
  if (input.attachments !== undefined && (!Array.isArray(input.attachments) || input.attachments.length > 4
    || input.attachments.some((attachment: unknown) => !attachment || typeof attachment !== 'object' || Array.isArray(attachment)
      || typeof (attachment as { id?: unknown }).id !== 'string' || !(attachment as { id: string }).id.trim()))) {
    debug.log('seat.dispatch', 'refused', { seat: seat.id, reason: 'invalid-attachments' });
    return jsonResponse({ error: 'bad_request' }, 400);
  }
  const attachmentIds = (input.attachments as Array<{ id: string }> | undefined)?.map(({ id }) => id) ?? [];
  // Intake (non-CEO seats) carries text only — refuse attachments there instead of accepting and dropping them.
  if (attachmentIds.length && !['OP', 'TC', 'MK', 'UX'].includes(canonicalSeatIdSafe(seat.id))) {
    debug.log('seat.dispatch', 'refused', { seat: seat.id, reason: 'attachments-unsupported' });
    return jsonResponse({ error: 'attachments-unsupported', seat: seat.id }, 400);
  }
  debug.log('seat-address.pwa', 'parsed', { seat: seat.id, textLength: text.length });
  const now = (deps.now ?? (() => new Date().toISOString()))();
  const header = req.headers.get('idempotency-key');
  if (header !== null && (!header.trim() || header.length > 200)) return jsonResponse({ error: 'bad_request' }, 400);
  const payload = JSON.stringify([seat.id, text, attachmentIds]);
  const key = header === null ? createHash('sha256').update(randomUUID()).digest('hex')
    : createHash('sha256').update(`client\0${header}`).digest('hex');
  const lock = `${path}\0${key}`;
  const pending = inFlight.get(lock);
  if (pending) {
    if (pending.payload !== payload) return jsonResponse({ error: 'idempotency-conflict' }, 409);
    return pending.task.then((response) => response.clone());
  }
  // Install the lock before starting disk or queue work; a second caller must
  // wait for the first instead of independently submitting the same key.
  let start!: () => void;
  const gate = new Promise<void>((resolve) => { start = resolve; });
  const task = (async (): Promise<Response> => {
    await gate;
    // A settled request answers from the journal before attachments are resolved — a retry
    // must return its receipt even when the uploaded file is gone. The locked re-check below still guards races.
    let settled: RecordEntry | undefined;
    try { settled = records(path).get(key); }
    catch { return unavailable(); }
    if (settled) {
      if (settled.seat !== seat.id || settled.text !== text
        || JSON.stringify(settled.attachments ?? []) !== JSON.stringify(attachmentIds)) return jsonResponse({ error: 'idempotency-conflict' }, 409);
      if ('closedAt' in settled || settled.status === 'done') {
        return jsonResponse({ error: 'request-closed', status: settled.status, reason: 'reason' in settled ? settled.reason : undefined }, 409);
      }
      if (settled.status === 'queued') return receipt(settled);
    }
    const attachments: Array<{ name: string; path: string }> = [];
    for (const id of attachmentIds) {
      const resolved = (deps.resolveAttachment ?? resolveAttachmentPath)(id);
      if (!resolved) {
        debug.log('seat.dispatch', 'refused', { seat: seat.id, reason: 'unknown-attachment' });
        return jsonResponse({ error: 'unknown-attachment', id }, 400);
      }
      handedOn(keptShelf(sessionRoot()), id); // the seat reads it when it comes to it
      const metadata = (input.attachments as Array<{ name?: unknown }>)[attachments.length];
      attachments.push({ name: typeof metadata?.name === 'string' && metadata.name.trim() ? metadata.name : basename(resolved), path: resolved });
    }
    let initial: { intent?: PendingRequest; response?: Response };
    try {
      initial = withSeatRequestLedgerLock(path, () => {
        const existing = records(path).get(key);
        if (existing) {
          if (existing.seat !== seat.id || existing.text !== text
            || JSON.stringify(existing.attachments ?? []) !== JSON.stringify(attachmentIds)) {
            return { response: jsonResponse({ error: 'idempotency-conflict' }, 409) };
          }
          if ('closedAt' in existing || existing.status === 'done') {
            return { response: jsonResponse({ error: 'request-closed', status: existing.status,
              reason: 'reason' in existing ? existing.reason : undefined }, 409) };
          }
          if (existing.status === 'queued') return { response: receipt(existing) };
        }
        const intent: PendingRequest = existing?.status === 'pending'
          ? existing : { key, seat: seat.id, text, queuedAt: now, status: 'pending', ref: `pwa:${randomUUID()}`,
            ...(attachmentIds.length ? { attachments: attachmentIds } : {}) };
        if (existing?.status !== 'pending') {
          (deps.append ?? append)(path, intent);
          if (existing?.status === 'rejected') {
            const sidecar = outcomeFile(path, key);
            if (existsSync(sidecar)) unlinkSync(sidecar);
          }
        }
        return { intent };
      });
    } catch { return unavailable(); }
    if (initial.response) return initial.response;
    const intent = initial.intent!;
    const ceoSeat = canonicalSeatId(seat.id);
    if (['OP', 'TC', 'MK', 'UX'].includes(ceoSeat)) {
      let result: Awaited<ReturnType<typeof dispatchCeoTask>>;
      try {
        result = await (deps.dispatch ?? dispatchCeoTask)(ceoSeat, text, (deps.ceoDeps ?? defaultCeoDeps)(), { attachments, via: 'pwa', ref: intent.ref });
      } catch {
        debug.log('seat.dispatch', 'refused', { seat: seat.id, reason: 'dispatch-failed' });
        return unavailable();
      }
      const item: RecordEntry & SeatRequestItem = {
        key, receiptId: intent.ref, seat: seat.id, text, queuedAt: intent.queuedAt, status: 'queued',
        ...(attachmentIds.length ? { attachments: attachmentIds } : {}), channel: result.channel,
        ...(result.channelError ? { channelError: result.channelError } : {}),
      };
      let persisted: RecordEntry;
      try { persisted = persistOutcome(path, item, deps.append ?? append); }
      catch { return unavailable(); }
      if (persisted.status !== 'queued') return jsonResponse({ error: 'request-closed', status: persisted.status, reason: persisted.reason }, 409);
      publishInsideEvent({ kind: 'seat', seat: item.seat, receiptId: item.receiptId, status: item.status, ts: item.queuedAt });
      return receipt(persisted);
    }
    let result: Awaited<ReturnType<typeof submitIntakeWork>>;
    try {
      result = await (deps.submit ?? submitIntakeWork)({
        text: `@${seat.title ?? seat.id} ${text}`,
        track: 'graph',
        origin: { kind: 'external', ledgerSource: 'pwa', provider: 'other', ref: intent.ref, reportTo: { channel: 'pwa' } },
      });
    } catch { return unavailable(); }
    if (!result.ok || result.track !== 'graph') {
      debug.log('seat-address.pwa', 'rejected', { reason: result.ok ? 'unexpected-track' : result.reason, seat: seat.id });
      try { persistOutcome(path, { ...intent, status: 'rejected' }, deps.append ?? append); }
      catch { return unavailable(); }
      return unavailable();
    }
    const item: RecordEntry & SeatRequestItem = { key, receiptId: result.acceptanceId, seat: seat.id, text, queuedAt: intent.queuedAt,
      status: 'queued', ...(attachmentIds.length ? { attachments: attachmentIds } : {}) };
    let persisted: RecordEntry;
    try { persisted = persistOutcome(path, item, deps.append ?? append); }
    catch { return unavailable(); }
    if (persisted.status !== 'queued') return jsonResponse({ error: 'request-closed', status: persisted.status, reason: persisted.reason }, 409);
    debug.log('seat-address.pwa', 'enqueued', { seat: seat.id, receiptId: item.receiptId });
    publishInsideEvent({ kind: 'seat', seat: item.seat, receiptId: item.receiptId, status: item.status, ts: item.queuedAt });
    return receipt(persisted);
  })();
  inFlight.set(lock, { payload, task });
  start();
  try { return await task; }
  finally { inFlight.delete(lock); }
}
