// CHAT-LIST-ONLY-MINE — whose conversation is it? A person's list holds what the person began, what was sent to them and what their
// own Automations answered. The work the computer does by itself (seats, programs, put-away records) is kept apart, never removed.
import { operationalChat, programBrief } from '../share/operational-chat.js';
import { isHarnessSessionOrigin, type SessionMeta } from './index.js';

export function systemChat(meta: SessionMeta): boolean {
  if (meta.begunBy) return meta.begunBy !== 'automation';
  return meta.rotatedArchiveOf !== undefined || meta.sourceKind === 'scheduled' || isHarnessSessionOrigin(meta.origin)
    || operationalChat({ id: meta.id, title: meta.title }) || programBrief(meta);
}
