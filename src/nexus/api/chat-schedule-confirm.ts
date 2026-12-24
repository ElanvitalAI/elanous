import { confirmSchedule, proposeSchedule } from '../../domains/chat-schedule.js';
import { jsonResponse } from './json-response.js';

export async function handleChatScheduleConfirm(req: Request, confirm: (args: Record<string, unknown>) => ReturnType<typeof confirmSchedule> = confirmSchedule): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'Invalid JSON body.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'Invalid proposal.' }, 400);
  const result = await confirm(body as Record<string, unknown>);
  return jsonResponse(result, 'error' in result ? 400 : 200);
}

export async function handleChatSchedulePropose(req: Request): Promise<Response> {
  let body: unknown;
  try { body = await req.json(); } catch { return jsonResponse({ error: 'Invalid JSON body.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return jsonResponse({ error: 'Invalid proposal.' }, 400);
  const result = proposeSchedule(body as Record<string, unknown>);
  return jsonResponse(result, 'error' in result ? 400 : 200);
}
