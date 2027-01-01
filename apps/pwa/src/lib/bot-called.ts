import type { DaemonClient } from './daemon-client';
import type { ChatPersonaIdentity } from './chat-message-types';

/** «글벗 · writer» is a name and what the bot does: people call the name. */
export const botCallName = (displayName: string): string => (displayName.split(' · ')[0] ?? '').trim() || displayName.trim();
/** What a bot does, in one language: a line that says it twice («English · 한국어») shows the half of the screen. */
export function botAbout(about: string | undefined, korean: boolean, words: (text: string) => string): string {
  const halves = (about ?? '').split(' · ');
  const inKorean = halves.filter((half) => /[가-힣]/u.test(half));
  return halves.length === 2 && inKorean.length === 1 ? halves.find((half) => (half === inKorean[0]) === korean)! : words(about ?? '');
}
const plain = (text: string): string => text.normalize('NFC').toLowerCase();

/** The first word after «@» when a message begins with one, else null. */
export const firstCalled = (text: string): string | null => /^\s*@([^\s@]+)/u.exec(text)?.[1] ?? null;

/** «@name the rest»: the bot whose whole name the message begins with, and the rest. Of two that fit, the longer name. */
export function calledBot<B extends { readonly displayName: string }>(text: string, bots: readonly B[]): { bot: B; said: string } | null {
  const words = text.trim().normalize('NFC');
  if (!words.startsWith('@')) return null;
  const after = words.slice(1);
  let best: { bot: B; name: string } | null = null;
  for (const bot of bots) {
    for (const name of [botCallName(bot.displayName), bot.displayName.trim()].map((n) => n.normalize('NFC'))) {
      if (!name || !plain(after).startsWith(plain(name)) || !/^(?:$|[\s,:])/u.test(after.slice(name.length))) continue;
      if (!best || name.length > best.name.length) best = { bot, name };
    }
  }
  return best && { bot: best.bot, said: after.slice(best.name.length).replace(/^[\s,:]+/u, '') };
}

/** What stands after a Korean name in «…이라는 봇»: a last syllable with a closing consonant takes «이라는». */
export function calledSo(name: string): string {
  const code = (name.normalize('NFC').at(-1) ?? '').charCodeAt(0);
  return code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 === 0 ? '라는' : '이라는';
}

/** The bots by id, to put a name beside an answer that was stored with only the id of its bot. null = could not be read. */
export async function botNames(client: Pick<DaemonClient, 'fetchJson'>): Promise<ReadonlyMap<string, ChatPersonaIdentity> | null> {
  try {
    const { personas } = await client.fetchJson<{ personas?: readonly ChatPersonaIdentity[] }>('/v1/personas');
    return new Map((personas ?? []).map(({ personaId, displayName, avatarUrl, brandColor }) =>
      [personaId, { personaId, displayName, ...(avatarUrl ? { avatarUrl } : {}), ...(brandColor ? { brandColor } : {}) }]));
  } catch { return null; }
}

/** `botNames`, asked only when a stored conversation has an answer of a bot. */
export async function namesFor(client: Pick<DaemonClient, 'fetchJson'>, stored: readonly { readonly botTurnOwner?: unknown }[]): Promise<ReadonlyMap<string, ChatPersonaIdentity> | null> {
  return stored.some((m) => typeof m.botTurnOwner === 'string' && m.botTurnOwner) ? botNames(client) : null;
}
