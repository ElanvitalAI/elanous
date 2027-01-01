// PHONE-DIARY — the door where a phone hands in its rows and takes what this computer asks. It is known by its own key, so the rows of one phone
// never stand under another, and a browser, a member or an open network has no diary here.
import limits from '../../../graphs/policies/phone-diary.yaml';
import { matchPhoneKey } from '../../auth/phone-keys.js';
import { isHeadquarters } from '../../cli/phone.js';
import { debug } from '../../debug/log.js';
import { takeRows, waitingOrders } from '../../phone-diary/store.js';
import type { DiaryAnswer } from '../../phone-diary/words.js';
import { requestDevice } from './request-device.js';

export { PHONE_DIARY_PATH } from '../../phone-diary/words.js';
const no = (error: string, status: number): Response => Response.json({ error }, { status, headers: { 'cache-control': 'no-store' } });

export async function handlePhoneDiary(req: Request, headquarters: () => Promise<boolean> = isHeadquarters): Promise<Response> {
  if (req.method !== 'POST') return no('method', 405);
  const phone = matchPhoneKey(req.headers.get('authorization')?.replace(/^Bearer /u, '').trim(), { device: requestDevice(req) });
  if (!phone) return no('not-a-phone', 403);
  if (Number(req.headers.get('content-length')) > limits.body_max_bytes) return no('too-large', 413);
  const text = await req.text();
  if (text.length > limits.body_max_bytes) return no('too-large', 413);
  let body: { rows?: unknown; now?: unknown; app?: unknown };
  try { body = JSON.parse(text) as typeof body; } catch { return no('not-json', 400); }
  const rows = body?.rows;
  if (!Array.isArray(rows) || rows.length > limits.rows_max) return no('rows', 400);
  try {
    takeRows(phone.id, rows, body.now);
    const answer: DiaryAnswer = { ok: true, standard: await headquarters(), orders: waitingOrders(phone.id, {}, body.app === true) };
    return Response.json(answer, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    // The rows stay on the phone and come again.
    debug.log('phone.diary', 'not-taken', { phone: phone.id, code: (error as NodeJS.ErrnoException).code ?? 'other' }, { level: 'error' });
    return no('not-taken', 503);
  }
}
