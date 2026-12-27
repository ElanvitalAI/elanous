import { editBotNote, forgetBotMemory, forgetBotNote, recallBotNotes } from '../../bot-memory/recall.js';
import { memoryRoot } from '../../seat-memory/memory-files.js';
import { awaitGlobalPersonaLoad, getGlobalPersonaRegistry } from '../../persona/global-registry.js';
import { resolvePersonaAddress } from '../../intake-plane/persona-answer.js';

/** Owner-authenticated by the HTTP server before dispatch, including reads. */
export async function dispatchBotMemory(req: Request, path: string, root = memoryRoot()): Promise<Response | null> {
  const match = /^\/v1\/bots\/([A-Za-z0-9][A-Za-z0-9_-]{0,63})\/memory(?:\/([A-Za-z0-9][A-Za-z0-9_-]{0,63}))?$/.exec(path);
  if (!match) return null;
  const [, bot, id] = match as unknown as [string, string, string | undefined];
  await awaitGlobalPersonaLoad();
  const persona = resolvePersonaAddress(bot, getGlobalPersonaRegistry());
  if (!persona?.bot || persona.personaId !== bot) return Response.json({ error: 'bot not found' }, { status: 404 });
  try {
    if (req.method === 'GET' && !id) {
      const result = await recallBotNotes(root, bot, { kind: 'chat' });
      // A partially unreadable store is an error, not an empty list.
      if (result.omitted.reasons.unreadable) return Response.json({ error: 'memory unreadable' }, { status: 500 });
      return Response.json({ notes: result.notes });
    }
    if (req.method === 'DELETE') {
      const removed = id ? await forgetBotNote(root, bot, id) : await forgetBotMemory(root, bot);
      return Response.json({ removed });
    }
    if (req.method === 'PATCH' && id) {
      const body: unknown = await req.json();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return Response.json({ error: 'invalid edit' }, { status: 400 });
      const edit = body as Record<string, unknown>;
      if (Object.keys(edit).some(k => k !== 'text' && k !== 'roomOk') || (edit.text !== undefined && typeof edit.text !== 'string') || (edit.roomOk !== undefined && typeof edit.roomOk !== 'boolean')) return Response.json({ error: 'invalid edit' }, { status: 400 });
      return Response.json({ note: await editBotNote(root, bot, id, edit as { text?: string; roomOk?: boolean }) });
    }
    return Response.json({ error: 'method not allowed' }, { status: 405 });
  } catch { return Response.json({ error: 'memory operation failed' }, { status: 500 }); }
}
