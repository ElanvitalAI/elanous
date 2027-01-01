// DRAW-TOGETHER — a sentence draws into a drawing that is open in the chat and has no file. The drawing comes with the request, the steps go back; nothing is kept.
import { askDrawing, DRAWING_ANSWER_TOKENS, DRAWING_SILENCE_MS, DRAWING_WISH_MOST } from './excalidraw-ask.js';
import type { DrawingThing } from './excalidraw-ops.js';
import type { ContentBlock } from '../../llm/types.js';
import { debug } from '../../debug/log.js';

const BODY_MOST = 6_000_000, THINGS_MOST = 5000; // not-policy: a drawing of a chat with one small picture of it
export type DrawBrain = (system: string, user: string | ContentBlock[], maxTokens: number) => Promise<string>;
const brainOfTheChat: DrawBrain = async (system, user, maxTokens) => (await import('../../llm.js')).streamLLM(
  [{ role: 'system', content: system }, { role: 'user', content: user }], () => {}, { maxTokens, temperature: 0, streamIdleTimeoutMs: DRAWING_SILENCE_MS });

interface Box { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
interface Asked { readonly things: readonly DrawingThing[]; readonly words: string; readonly around: string; readonly picture?: { readonly mediaType: string; readonly base64: string; readonly at: Box } }

const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const boxOf = (value: unknown): Box | undefined => {
  const box = value as Partial<Box> | null | undefined;
  return box && number(box.x) && number(box.y) && number(box.width) && number(box.height) && box.width > 0 && box.height > 0 ? { x: box.x, y: box.y, width: box.width, height: box.height } : undefined;
};
const said = (box: Box): string => `${Math.round(box.x)},${Math.round(box.y)} ${Math.round(box.width)}x${Math.round(box.height)}`;

/** The request, or nothing when it is no drawing with a wish. */
export function drawAsked(value: unknown): Asked | null {
  const given = value as { elements?: unknown; text?: unknown; chosen?: unknown; last?: unknown; view?: unknown; picture?: unknown } | null;
  if (!given || typeof given !== 'object' || typeof given.text !== 'string') return null;
  const words = given.text.trim(), list = given.elements;
  if (!words || words.length > DRAWING_WISH_MOST || !Array.isArray(list) || list.length > THINGS_MOST) return null;
  if (!list.every((one: unknown) => !!one && typeof one === 'object' && typeof (one as DrawingThing).id === 'string' && typeof (one as DrawingThing).type === 'string')) return null;
  const things = list as DrawingThing[], known = new Set(things.map((one) => one.id)), names = (Array.isArray(given.chosen) ? given.chosen : []).filter((id): id is string => typeof id === 'string' && known.has(id));
  const view = boxOf(given.view), shot = given.picture as { mediaType?: unknown; base64?: unknown; at?: unknown } | undefined, at = boxOf(shot?.at);
  const picture = at && typeof shot?.base64 === 'string' && /^[A-Za-z0-9+/=]+$/u.test(shot.base64) && (shot.mediaType === 'image/jpeg' || shot.mediaType === 'image/png') ? { mediaType: shot.mediaType, base64: shot.base64, at } : undefined;
  const around = [
    names.length ? `«Here» and «this» mean what the person has chosen: ${names.map((id) => JSON.stringify(id)).join(', ')}.` : typeof given.last === 'string' && known.has(given.last) ? `«Here» most likely means what the person drew last: ${JSON.stringify(given.last)}.` : '',
    view ? `The person sees the part at ${said(view)}. New things that stand beside nothing go into it.` : '',
    picture ? `The picture shows the drawing as it looks at ${said(picture.at)}: a point in it is that place plus its share of the width and height. Point at what is in the picture with places.` : '',
  ].filter(Boolean).join('\n');
  return { things, words, around, ...(picture ? { picture } : {}) };
}

const json = (body: unknown, status: number): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** POST { elements, text, chosen?, last?, view?, picture? } → { ok, say, ops }. The owner of this computer only: http-server asks before this runs. */
export async function handleDrawAsk(req: Request, brain: DrawBrain = brainOfTheChat): Promise<Response> {
  if (req.method !== 'POST') return json({ ok: false, reason: 'method' }, 405);
  if (Number(req.headers.get('content-length') ?? 0) > BODY_MOST) return json({ ok: false, reason: 'too-large' }, 413);
  const text = await req.text().catch(() => '');
  if (text.length > BODY_MOST) return json({ ok: false, reason: 'too-large' }, 413);
  let asked: Asked | null = null;
  try { asked = drawAsked(JSON.parse(text)); } catch { /* answered below */ }
  if (!asked) return json({ ok: false, reason: 'bad-request' }, 400);
  const { things, words, around, picture } = asked, started = Date.now();
  try {
    const answer = await askDrawing(things, around ? `${words}\n\nWhere the person is in the drawing:\n${around}` : words, (system, user) => {
      req.signal.throwIfAborted();
      return brain(system, picture ? [{ type: 'text', text: user }, { type: 'image', mediaType: picture.mediaType, base64: picture.base64 }] : user, DRAWING_ANSWER_TOKENS);
    });
    debug.log('draw.together', answer.ok ? 'drawn' : 'not-drawn', { things: things.length, steps: answer.ok ? answer.ops.length : 0, picture: !!picture, ms: Date.now() - started });
    return answer.ok ? json({ ok: true, say: answer.say, ops: answer.ops }, 200) : json({ ok: false, reason: 'not-drawn' }, 422);
  } catch (error) {
    if (req.signal.aborted) return json({ ok: false, reason: 'stopped' }, 499);
    const slow = error instanceof Error && error.name === 'StreamIdleTimeoutError';
    debug.log('draw.together', 'failed', { why: error instanceof Error ? error.message : String(error), ms: Date.now() - started }, { level: 'warn' });
    return json({ ok: false, reason: slow ? 'too-slow' : 'no-brain' }, slow ? 504 : 502);
  }
}
