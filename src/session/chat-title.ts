// CHAT-LIST-ONLY-MINE — the name a conversation has in a list. A record of before may carry the mark of a tool, the number of a
// Telegram chat or the name a camera gave; the list says what the person asked instead. Nothing stored is changed. Pure: page and server read it.
import { cameraName } from '../share/camera-name.js';
import { inShort, offeredAsk, readShared } from '../share/shared-thing.js';

/** The page says it in the language of the screen. */
export const TELEGRAM_CHAT = 'Telegram chat';
const MARKS = /^(?:\s*(?:⇢|\[(?:tool_result|tool_use|resource_link|image|audio|document)\]))+\s*/u;
const NAME_MAX = 60; // not-policy: the same length a new conversation is named with

/** A row the store keeps for the model after a tool ran. It takes the person's side there and nobody said it. */
export const toolRow = (text: string): boolean => text.trim() !== '' && text.replace(MARKS, '').trim() === '';

const inWords = (text: string): string => {
  const line = inShort(text).replace(/^\[attached\] .+$/gmu, '').replace(MARKS, '').replace(/\s+/g, ' ').trim();
  return line.length > NAME_MAX ? line.slice(0, NAME_MAX).trim() : line;
};

/** `asked`: what stands on the person's side, the oldest first. Empty: nothing names it, and the list says «New chat». */
export function listedTitle(stored: string, asked: readonly string[]): string {
  if (/^tg:-?\d+(?::\d+)?$/.test(stored.trim())) return TELEGRAM_CHAT;
  const bare = stored.replace(/^\s*\[attached\] [^\r\n]*\r?$/gmu, '').replace(MARKS, '').trim();
  if (bare && !cameraName(bare)) return bare;
  for (const row of asked) {
    const shared = readShared(row), said = shared ? shared.said : row;
    if (toolRow(row) || !said.trim() || offeredAsk(said)) continue;
    const words = inWords(said);
    if (words) return words;
  }
  return bare || asked.map((row) => readShared(row)?.things[0]?.title ?? '').find(Boolean) || '';
}
