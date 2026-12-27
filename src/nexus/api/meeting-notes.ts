import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { debug } from '../../debug/log.js';
import { acquireLockAsync } from '../../storage/file-lock.js';
import { dispatchTaskCreate } from '../../task-orchestrator/runtimes/create.js';
import { handleTaskApprovePost } from './tasks-create.js';
import type { MetaApiOpts } from './meta-api-opts.js';

export type MeetingActionItemStatus = 'pending' | 'approved' | 'rejected';
export type MeetingSensitivityReason = 'spends-money' | 'deletes' | 'sends-outside';
export type MeetingApprovalSurface = 'iphone' | 'desktop' | 'watch' | 'api';

export interface MeetingActionItem {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  /** Left null when not explicitly stated in the transcript; never guessed. */
  readonly owner: string | null;
  /** Left null when not explicitly stated in the transcript; never guessed. */
  readonly dueDate: string | null;
  /** True when the action spends money, deletes, or sends outside. */
  readonly requiresIphoneApproval: boolean;
  readonly sensitivityReasons: readonly MeetingSensitivityReason[];
  readonly status: MeetingActionItemStatus;
  readonly taskId?: string;
  readonly approvedAt?: string;
  readonly approvedSurface?: MeetingApprovalSurface;
  readonly rejectedAt?: string;
}

export interface MeetingRecordingPolicy {
  readonly explicitUserPress: boolean;
  readonly continuousListening: boolean;
  readonly recordingIndicatorShown: boolean;
  readonly attendeesNotified: boolean;
}

export interface MeetingNoteRecord {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly decisions: readonly string[];
  readonly actionItems: readonly MeetingActionItem[];
  readonly transcriptChars: number;
  readonly recordingPolicy: MeetingRecordingPolicy;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly idempotencyKey?: string;
}

export interface ExtractedMeetingActionItem {
  readonly title: string;
  readonly description?: string;
  readonly owner?: string | null;
  readonly dueDate?: string | null;
  readonly spendsMoney?: boolean;
  readonly deletes?: boolean;
  readonly sendsOutside?: boolean;
}

export interface ExtractedMeetingNote {
  readonly title?: string;
  readonly summary: string;
  readonly decisions: readonly string[];
  readonly actionItems: readonly ExtractedMeetingActionItem[];
}

export type MeetingNoteExtractor = (input: {
  readonly transcript: string;
  readonly title?: string;
}) => Promise<ExtractedMeetingNote>;

export interface MeetingNotesOpts {
  readonly instanceRoot: string;
  readonly checkAuth?: (req: Request) => boolean;
  readonly metaApi?: MetaApiOpts;
  readonly extract?: MeetingNoteExtractor;
  readonly now?: () => Date;
  readonly maxTranscriptChars?: number;
}

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const NOTE_ID_PATTERN = /^[a-f0-9-]{8,64}$/;
const ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{2,64}$/;

const CORS_HEADERS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization, idempotency-key, x-elanous-approval-surface',
  'access-control-max-age': '600',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...CORS_HEADERS,
    },
  });
}

function badRequest(reason: string): Response {
  return json({ ok: false, error: 'bad_request', reason }, 400);
}

const UNASSIGNED_TOKENS = new Set(['unknown', 'unassigned', 'none', 'n/a', 'na', 'tbd', 'null', '미정', '없음', '미지정']);

function normalizeOptionalField(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || UNASSIGNED_TOKENS.has(trimmed.toLowerCase())) return null;
  return trimmed;
}

const SPENDS_MONEY_RE = /\b(spend|pay|purchase|buy|invoice|transfer|refund|charge|billing|wire)\b|결제|송금|구매|지출|환불/i;
const DELETES_RE = /\b(delete|remove|drop|purge|wipe|destroy|erase)\b|삭제|제거|파기/i;
const SENDS_OUTSIDE_RE = /\b(send|email|mail|post|publish|share|tweet|webhook|broadcast)\b|전송|발송|메일|공유|게시|외부/i;

export function detectSensitivityReasons(item: ExtractedMeetingActionItem): MeetingSensitivityReason[] {
  const text = `${item.title} ${item.description ?? ''}`;
  const reasons: MeetingSensitivityReason[] = [];
  if (item.spendsMoney || SPENDS_MONEY_RE.test(text)) reasons.push('spends-money');
  if (item.deletes || DELETES_RE.test(text)) reasons.push('deletes');
  if (item.sendsOutside || SENDS_OUTSIDE_RE.test(text)) reasons.push('sends-outside');
  return reasons;
}

/** Default LLM-backed meeting extractor; strips any code fences and requires valid JSON. */
export async function extractMeetingNoteWithLLM(input: {
  readonly transcript: string;
  readonly title?: string;
}): Promise<ExtractedMeetingNote> {
  const llm = await import('../../llm.js');
  const prompt = [
    'Extract structured meeting notes from the transcript below as strict JSON only.',
    'Schema: {"title": string, "summary": string, "decisions": string[], "actionItems": [{"title": string, "description"?: string, "owner": string|null, "dueDate": string|null, "spendsMoney"?: boolean, "deletes"?: boolean, "sendsOutside"?: boolean}]}',
    'Rules:',
    '- If an owner/assignee was NOT explicitly stated in the transcript, set "owner" to null. Never guess.',
    '- If a dueDate/deadline was NOT explicitly stated in the transcript, set "dueDate" to null. Never guess.',
    '- Set spendsMoney=true if the action spends/transfers money; deletes=true if it deletes data; sendsOutside=true if it sends/emails/publishes outside.',
    input.title ? `Suggested title: ${input.title}` : '',
    '',
    'Transcript:',
    input.transcript,
  ].filter(Boolean).join('\n');

  const raw = (await llm.streamLLM([{ role: 'user', content: prompt }], () => {}, { maxTokens: 900, temperature: 0 })).trim();
  if (!raw) throw new Error('empty extraction response');
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const parsed = JSON.parse(cleaned) as Record<string, unknown>;
  if (!parsed || typeof parsed !== 'object' || typeof parsed.summary !== 'string' || !parsed.summary.trim()) {
    throw new Error('invalid extraction summary');
  }
  if (!Array.isArray(parsed.decisions) || !Array.isArray(parsed.actionItems)) {
    throw new Error('invalid extraction arrays');
  }
  return {
    ...(typeof parsed.title === 'string' && parsed.title.trim() ? { title: parsed.title.trim() } : {}),
    summary: parsed.summary.trim(),
    decisions: parsed.decisions.filter((d): d is string => typeof d === 'string' && d.trim().length > 0).map(d => d.trim()),
    actionItems: parsed.actionItems
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && typeof (item as Record<string, unknown>).title === 'string')
      .map(item => ({
        title: String(item.title).trim(),
        ...(typeof item.description === 'string' && item.description.trim() ? { description: item.description.trim() } : {}),
        owner: normalizeOptionalField(item.owner),
        dueDate: normalizeOptionalField(item.dueDate),
        spendsMoney: item.spendsMoney === true,
        deletes: item.deletes === true,
        sendsOutside: item.sendsOutside === true,
      }))
      .filter(item => item.title.length > 0),
  };
}

function notesDir(instanceRoot: string): string {
  const dir = join(instanceRoot, 'meeting-notes');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function locksDir(instanceRoot: string): string {
  const dir = join(instanceRoot, 'meeting-notes-locks');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function notePath(instanceRoot: string, id: string): string {
  return join(notesDir(instanceRoot), `${id}.json`);
}

function writeNoteAtomic(instanceRoot: string, note: MeetingNoteRecord): void {
  const target = notePath(instanceRoot, note.id);
  const tmp = `${target}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(note, null, 2), { mode: 0o600 });
  renameSync(tmp, target);
}

function readNote(instanceRoot: string, id: string): MeetingNoteRecord | null {
  if (!NOTE_ID_PATTERN.test(id)) return null;
  const target = notePath(instanceRoot, id);
  if (!existsSync(target)) return null;
  try {
    return JSON.parse(readFileSync(target, 'utf8')) as MeetingNoteRecord;
  } catch {
    return null;
  }
}

export function listMeetingNotes(instanceRoot: string): MeetingNoteRecord[] {
  const dir = notesDir(instanceRoot);
  const files = readdirSync(dir).filter(f => f.endsWith('.json') && !f.endsWith('.tmp'));
  const notes: MeetingNoteRecord[] = [];
  for (const file of files) {
    try {
      notes.push(JSON.parse(readFileSync(join(dir, file), 'utf8')) as MeetingNoteRecord);
    } catch {
      // Skip corrupted/partial entry rather than crashing the list.
    }
  }
  return notes.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function findByIdempotencyKey(instanceRoot: string, key: string): MeetingNoteRecord | null {
  return listMeetingNotes(instanceRoot).find(n => n.idempotencyKey === key) ?? null;
}

function validateRecordingPolicy(raw: unknown): { ok: true; policy: MeetingRecordingPolicy } | { ok: false; reason: string } {
  if (raw === undefined) {
    return {
      ok: true,
      policy: {
        explicitUserPress: true,
        continuousListening: false,
        recordingIndicatorShown: true,
        attendeesNotified: true,
      },
    };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'recordingPolicy must be an object' };
  }
  const p = raw as Record<string, unknown>;
  if (p.explicitUserPress !== true) return { ok: false, reason: 'recording must start only through an explicit user press' };
  if (p.continuousListening !== false) return { ok: false, reason: 'continuous listening is not allowed' };
  if (p.recordingIndicatorShown !== true) return { ok: false, reason: 'recording indicator must always be shown' };
  if (p.attendeesNotified !== true) return { ok: false, reason: 'attendees must be notified before recording' };
  return {
    ok: true,
    policy: {
      explicitUserPress: true,
      continuousListening: false,
      recordingIndicatorShown: true,
      attendeesNotified: true,
    },
  };
}

function parseApprovalSurface(req: Request, body: Record<string, unknown>): MeetingApprovalSurface {
  const raw = typeof body.approvalSurface === 'string'
    ? body.approvalSurface
    : req.headers.get('x-elanous-approval-surface') ?? 'api';
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'iphone' || normalized === 'desktop' || normalized === 'watch' || normalized === 'api') {
    return normalized;
  }
  return 'api';
}

export async function handleMeetingNotes(req: Request, opts: MeetingNotesOpts): Promise<Response> {
  const method = req.method.toUpperCase();
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (opts.checkAuth && !opts.checkAuth(req)) return json({ ok: false, error: 'unauthorized' }, 401);

  const pathname = new URL(req.url).pathname;
  const now = opts.now ?? (() => new Date());

  if (pathname === '/v1/notes/meeting') {
    if (method === 'GET') {
      return json({ ok: true, notes: listMeetingNotes(opts.instanceRoot) });
    }
    if (method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return badRequest('body must be an object');
      body = parsed as Record<string, unknown>;
    } catch {
      return badRequest('invalid JSON body');
    }

    // Never allow raw audio payloads to enter the note ledger or logs.
    for (const forbidden of ['audioBase64', 'audioBytes', 'recordingBytes', 'audioData']) {
      if (body[forbidden] !== undefined) {
        return badRequest('raw audio recordings must not be stored in meeting notes');
      }
    }

    const maxChars = opts.maxTranscriptChars ?? 50_000;
    const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
    if (!transcript) return badRequest('transcript is required');
    if (transcript.length > maxChars) {
      return badRequest(`transcript exceeds ${maxChars} chars`);
    }

    const titleInput = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : undefined;
    const policyCheck = validateRecordingPolicy(body.recordingPolicy);
    if (!policyCheck.ok) return badRequest(policyCheck.reason);

    const rawKey = req.headers.get('idempotency-key') ?? (typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined);
    if (rawKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(rawKey)) {
      return badRequest('invalid idempotencyKey');
    }

    const createNote = async (): Promise<Response> => {
      if (rawKey) {
        const existing = findByIdempotencyKey(opts.instanceRoot, rawKey);
        if (existing) return json({ ok: true, note: existing, deduplicated: true }, 200);
      }

      let extracted: ExtractedMeetingNote;
      try {
        extracted = await (opts.extract ?? extractMeetingNoteWithLLM)({ transcript, title: titleInput });
        if (!extracted || typeof extracted.summary !== 'string' || !extracted.summary.trim()
          || !Array.isArray(extracted.decisions) || !Array.isArray(extracted.actionItems)) {
          throw new Error('malformed extraction result');
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        debug.log('notes.meeting', 'extract-failed', { reason, transcriptChars: transcript.length });
        return json({ ok: false, error: 'extraction_failed', reason }, 502);
      }

      const timestamp = now().toISOString();
      const id = randomUUID();
      const actionItems: MeetingActionItem[] = extracted.actionItems.map((item, idx) => {
        const sensitivityReasons = detectSensitivityReasons(item);
        return {
          id: `item-${idx + 1}`,
          title: item.title.trim(),
          ...(item.description?.trim() ? { description: item.description.trim() } : {}),
          owner: normalizeOptionalField(item.owner),
          dueDate: normalizeOptionalField(item.dueDate),
          requiresIphoneApproval: sensitivityReasons.length > 0,
          sensitivityReasons,
          status: 'pending',
        };
      });

      const note: MeetingNoteRecord = {
        id,
        title: titleInput ?? extracted.title?.trim() ?? 'Meeting Note',
        summary: extracted.summary.trim(),
        decisions: extracted.decisions.map(d => d.trim()).filter(Boolean),
        actionItems,
        transcriptChars: transcript.length,
        recordingPolicy: policyCheck.policy,
        createdAt: timestamp,
        updatedAt: timestamp,
        ...(rawKey ? { idempotencyKey: rawKey } : {}),
      };

      writeNoteAtomic(opts.instanceRoot, note);
      // Never log transcript or audio content; only safe counts and IDs.
      debug.log('notes.meeting', 'created', {
        noteId: note.id,
        decisions: note.decisions.length,
        actionItems: note.actionItems.length,
        transcriptChars: note.transcriptChars,
      });
      return json({ ok: true, note, deduplicated: false }, 201);
    };

    if (rawKey) {
      const lockKey = createHash('sha256').update(`create:${rawKey}`).digest('hex');
      const lock = await acquireLockAsync(join(locksDir(opts.instanceRoot), `${lockKey}.lock`), { breakDeadHolder: true, maxTries: 4_800 });
      try { return await createNote(); }
      finally { lock.release(); }
    }
    return createNote();
  }

  const singleMatch = /^\/v1\/notes\/meeting\/([^/]+)$/.exec(pathname);
  if (singleMatch) {
    if (method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);
    const note = readNote(opts.instanceRoot, singleMatch[1]!);
    if (!note) return json({ ok: false, error: 'not_found' }, 404);
    return json({ ok: true, note });
  }

  const actionMatch = /^\/v1\/notes\/meeting\/([^/]+)\/action-items\/([^/]+)\/(approve|reject)$/.exec(pathname);
  if (actionMatch) {
    if (method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
    const noteId = actionMatch[1]!;
    const itemId = actionMatch[2]!;
    const verb = actionMatch[3] as 'approve' | 'reject';
    if (!NOTE_ID_PATTERN.test(noteId) || !ITEM_ID_PATTERN.test(itemId)) {
      return badRequest('invalid noteId or itemId');
    }

    let body: Record<string, unknown> = {};
    try {
      const text = await req.text();
      if (text.trim()) {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return badRequest('body must be an object');
        body = parsed as Record<string, unknown>;
      }
    } catch {
      return badRequest('invalid JSON body');
    }

    const lockKey = createHash('sha256').update(`note:${noteId}`).digest('hex');
    const lock = await acquireLockAsync(join(locksDir(opts.instanceRoot), `${lockKey}.lock`), { breakDeadHolder: true, maxTries: 4_800 });
    try {
      const note = readNote(opts.instanceRoot, noteId);
      if (!note) return json({ ok: false, error: 'not_found' }, 404);
      const itemIndex = note.actionItems.findIndex(item => item.id === itemId);
      if (itemIndex === -1) return json({ ok: false, error: 'not_found', reason: 'action-item-not-found' }, 404);
      const currentItem = note.actionItems[itemIndex]!;

      if (verb === 'reject') {
        if (currentItem.status === 'approved') {
          return json({ ok: false, error: 'conflict', reason: 'action-item-already-approved' }, 409);
        }
        if (currentItem.status === 'rejected') {
          return json({ ok: true, note, actionItem: currentItem, deduplicated: true }, 200);
        }
        const timestamp = now().toISOString();
        const rejectedItem: MeetingActionItem = { ...currentItem, status: 'rejected', rejectedAt: timestamp };
        const updatedNote: MeetingNoteRecord = {
          ...note,
          updatedAt: timestamp,
          actionItems: note.actionItems.map((it, idx) => (idx === itemIndex ? rejectedItem : it)),
        };
        writeNoteAtomic(opts.instanceRoot, updatedNote);
        debug.log('notes.meeting', 'action-item-rejected', { noteId, itemId });
        return json({ ok: true, note: updatedNote, actionItem: rejectedItem, deduplicated: false }, 200);
      }

      // verb === 'approve'
      if (currentItem.status === 'rejected') {
        return json({ ok: false, error: 'conflict', reason: 'action-item-already-rejected' }, 409);
      }
      if (currentItem.status === 'approved' && currentItem.taskId) {
        return json({ ok: true, note, actionItem: currentItem, taskId: currentItem.taskId, deduplicated: true }, 200);
      }

      const approvalSurface = parseApprovalSurface(req, body);
      if (currentItem.requiresIphoneApproval && approvalSurface !== 'iphone') {
        debug.log('notes.meeting', 'iphone-approval-required', {
          noteId,
          itemId,
          approvalSurface,
          sensitivityReasons: currentItem.sensitivityReasons,
        });
        return json({
          ok: false,
          error: 'iphone_approval_required',
          reason: 'Action item spends money, deletes, or sends outside and requires iPhone approval',
          sensitivityReasons: currentItem.sensitivityReasons,
        }, 403);
      }

      const descParts = [
        `Meeting note: ${note.title} (${note.id})`,
        currentItem.description ? `Details: ${currentItem.description}` : undefined,
        currentItem.owner ? `Owner: ${currentItem.owner}` : 'Owner: unassigned',
        currentItem.dueDate ? `Due: ${currentItem.dueDate}` : 'Due: none',
      ].filter(Boolean);

      const created = await dispatchTaskCreate({
        title: currentItem.title,
        description: descParts.join('\n'),
        surface: { kind: 'llm-direct', prompt: `${currentItem.title}\n${descParts.join('\n')}` },
        external: {
          provider: 'intake',
          ref: `meeting-note:${note.id}:${currentItem.id}`,
          ...(currentItem.owner ? { assignee: currentItem.owner } : {}),
        },
        externalSurfaceDefaulted: true,
      });

      if (!created.taskId) {
        debug.log('notes.meeting', 'task-create-failed', { noteId, itemId, reason: created.output });
        return json({ ok: false, error: 'task_create_failed', reason: created.output }, 503);
      }

      if (created.task?.status === 'backlog' && created.task?.approval?.state === 'pending') {
        const approveReq = new Request(`http://nexus.local/v1/tasks/${encodeURIComponent(created.taskId)}/approve`, {
          method: 'POST',
          headers: req.headers,
        });
        const approveRes = handleTaskApprovePost(approveReq, created.taskId, opts.metaApi ?? { noAuth: true });
        if (!approveRes.ok) {
          debug.log('notes.meeting', 'task-approve-failed', { noteId, itemId, taskId: created.taskId, status: approveRes.status });
          return json({ ok: false, error: 'task_approve_failed', status: approveRes.status }, 503);
        }
      }

      const timestamp = now().toISOString();
      const approvedItem: MeetingActionItem = {
        ...currentItem,
        status: 'approved',
        taskId: created.taskId,
        approvedAt: timestamp,
        approvedSurface: approvalSurface,
      };
      const updatedNote: MeetingNoteRecord = {
        ...note,
        updatedAt: timestamp,
        actionItems: note.actionItems.map((it, idx) => (idx === itemIndex ? approvedItem : it)),
      };
      writeNoteAtomic(opts.instanceRoot, updatedNote);
      debug.log('notes.meeting', 'action-item-approved', {
        noteId,
        itemId,
        taskId: created.taskId,
        approvalSurface,
      });
      return json({
        ok: true,
        note: updatedNote,
        actionItem: approvedItem,
        taskId: created.taskId,
        deduplicated: false,
      }, 200);
    } finally {
      lock.release();
    }
  }

  return json({ ok: false, error: 'not_found' }, 404);
}
