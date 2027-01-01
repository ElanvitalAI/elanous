/** GET /v1/chat-copy: what the settings card shows. POST { on: true | false }: the switch. Sign-in is checked by the dispatcher.
 *  A refusal is an answer, not an error: the card says it in a plain line. */
import { chatCopyCard, chatCopyOff, chatCopySwitchOn, type ChatCopyPlace } from '../../cli/chat-copy-run.js';
import { chatCopySwitched } from '../../session/locked-copy-hook.js';
import { jsonResponse } from './json-response.js';

export async function handleChatCopy(req: Request, place?: ChatCopyPlace): Promise<Response> {
  if (req.method === 'GET') return jsonResponse(await chatCopyCard(place), 200);
  const body = await req.json().catch(() => null) as { on?: unknown } | null;
  if (typeof body?.on !== 'boolean') return jsonResponse({ error: 'invalid-shape' }, 400);
  let refused: string | undefined;
  try {
    if (body.on) refused = await chatCopySwitchOn(place) ?? undefined;
    else {
      const done = await chatCopyOff(place);
      if (typeof done === 'string') refused = done; else if (!done.off) refused = 'still-there';
    }
  } catch { refused = body.on ? 'no-vault-read' : 'still-there'; } // the keys of the vault could not be read
  chatCopySwitched();
  return jsonResponse({ ...await chatCopyCard(place), ...(refused ? { refused } : {}) }, 200);
}
