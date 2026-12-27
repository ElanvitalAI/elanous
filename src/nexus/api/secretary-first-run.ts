import { appendMessage, getOrCreatePersonaSession, listSessions, loadSession } from '../../session/index.js';
import { effectiveStateRoot } from '../../instance/resolve.js';
import { deleteSecretAsync, getSecretAsync, setSecretAsync } from '../config/secrets/index.js';
import { readSchedule } from '../../connections/calendar-port.js';
import {
  startSecretaryFirstRun,
  submitSecretaryCalendarStep,
  submitSecretaryMorningStep,
  type SecretaryCard,
  type SecretaryFirstRunStep1,
  type SecretaryFirstRunStep2,
} from '../../secretary/first-run.js';

export const SECRETARY_CARD_PREFIX = 'secretary-card:';
const CALENDAR_SECRET_PREFIX = 'secretary-calendar:';
export interface SecretaryFirstRunDispatchOptions {
  readSchedule?: import('../../secretary/first-run.js').ReadScheduleFn;
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function calendarSecretId(botId: string): string {
  return `${CALENDAR_SECRET_PREFIX}${botId}`;
}

function bodyObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function isStep1(value: unknown): value is SecretaryFirstRunStep1 {
  return bodyObject(value)?.step === 1 && typeof bodyObject(value)?.botId === 'string';
}

function isStep2(value: unknown): value is SecretaryFirstRunStep2 {
  return bodyObject(value)?.step === 2 && typeof bodyObject(value)?.botId === 'string';
}

function cardMessage(card: SecretaryCard): string {
  // The marker contains only rendered schedule data. The vault address never enters the transcript.
  return `${SECRETARY_CARD_PREFIX}${JSON.stringify(card)}`;
}

function saveCard(card: SecretaryCard): void {
  const session = getOrCreatePersonaSession(card.botId, { source: 'pwa', origin: 'pwa', title: 'Secretary' });
  appendMessage(session.id, { role: 'assistant', content: cardMessage(card), ts: new Date().toISOString() });
}

function latestCard(botId: string): SecretaryCard | null {
  const session = listSessions({ limit: 600 /* not-policy: bounded resident-session scan; no product threshold */ }).filter((row) => row.personaId === botId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (!session) return null;
  const loaded = loadSession(session.id);
  const message = loaded?.messages.slice().reverse().find((row) => row.role === 'assistant' && row.content.startsWith(SECRETARY_CARD_PREFIX));
  if (!message) return null;
  try {
    const value = JSON.parse(message.content.slice(SECRETARY_CARD_PREFIX.length)) as SecretaryCard;
    return value.botId === botId ? value : null;
  } catch { return null; }
}

/** Authenticated live road for the secretary sheet and first card. */
export async function dispatchSecretaryFirstRun(req: Request, path: string, opts: SecretaryFirstRunDispatchOptions = {}): Promise<Response | null> {
  const match = /^\/v1\/secretary\/([^/]+)(?:\/card)?$/u.exec(path);
  if (!match) return null;
  const botId = decodeURIComponent(match[1]!);
  if (req.method === 'GET' && path.endsWith('/card')) return json({ card: latestCard(botId) });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let parsed: unknown;
  try { parsed = await req.json(); } catch { return json({ error: 'invalid-json' }, 400); }
  const body = bodyObject(parsed);
  if (!body || body.botId !== botId || typeof body.action !== 'string') return json({ error: 'invalid-body' }, 400);
  try {
    if (body.action === 'start') {
      return json({ sheet: startSecretaryFirstRun({ botId, name: typeof body.name === 'string' ? body.name : undefined, locale: typeof body.locale === 'string' ? body.locale : undefined, timeZone: typeof body.timeZone === 'string' ? body.timeZone : undefined }) });
    }
    if (body.action === 'calendar' && isStep1(body.sheet)) {
      const choice = body.choice;
      if (choice !== 'address' && choice !== 'file' && choice !== 'later') return json({ error: 'invalid-calendar-choice' }, 400);
      const secretId = calendarSecretId(botId);
      const previousSecret = await getSecretAsync(secretId);
      if (choice === 'address' || choice === 'file') {
        const value = choice === 'address' ? body.address : body.fileContent;
        if (typeof value !== 'string' || !value.trim()) return json({ error: 'calendar-value-required' }, 400);
        await setSecretAsync(secretId, value);
      }
      try {
        const sheet = await submitSecretaryCalendarStep(body.sheet, {
          choice,
          ...(choice === 'address' ? { address: typeof body.address === 'string' ? body.address : undefined } : {}),
          ...(choice === 'file' ? { fileContent: typeof body.fileContent === 'string' ? body.fileContent : undefined } : {}),
          connectionName: choice === 'later' ? undefined : secretId,
          readSchedule: choice === 'address' ? (opts.readSchedule ?? readSchedule) : undefined,
        });
        return json({ sheet });
      } catch (error) {
        if (choice === 'address' || choice === 'file') {
          if (previousSecret === undefined) await deleteSecretAsync(secretId).catch(() => {});
          else await setSecretAsync(secretId, previousSecret).catch(() => {});
        }
        return json({ error: error instanceof Error ? error.message.replace(/^Calendar could not be read: /u, 'Calendar could not be read: ') : 'calendar-read-failed' }, 400);
      }
    }
    if (body.action === 'morning' && isStep2(body.sheet)) {
      const result = await submitSecretaryMorningStep(body.sheet, {
        time: body.time === null ? null : typeof body.time === 'string' ? body.time : undefined,
        weekends: body.weekends === true,
        root: effectiveStateRoot(),
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
        hasAiConnection: body.hasAiConnection === true,
        readSchedule: opts.readSchedule ?? readSchedule,
      });
      saveCard(result.card);
      return json(result);
    }
    return json({ error: 'unknown-action' }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'secretary-first-run-failed' }, 400);
  }
}
