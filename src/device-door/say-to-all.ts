import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactSecretText } from '../debug/secret-redaction.js';
import type { MakeDoorRule } from './door-rules.js';

export const ANNOUNCEMENT_DEFAULT_MS = 60_000; // not-policy: default time for a sentence
const TEXT_MOST = 1_000; // not-policy: same bound as a device sentence
interface Announcement { text: string; until: number }
const fileAt = (root: string): string => join(root, 'device-door', 'announcement.json');

/** Publish atomically: a door in another process reads the same latest sentence. */
export function publishAnnouncement(root: string, text: string, duration: number, now = Date.now()): void {
  const sentence = redactSecretText(text).replace(/[\p{C}\s]+/gu, ' ').trim();
  if (!sentence || sentence.length > TEXT_MOST || !Number.isSafeInteger(duration) || duration <= 0 || !Number.isSafeInteger(now + duration)) throw new Error('Provide a nonempty sentence and a positive duration.');
  const file = fileAt(root), temp = `${file}.${randomUUID()}.tmp`;
  mkdirSync(join(root, 'device-door'), { recursive: true, mode: 0o700 });
  try { writeFileSync(temp, JSON.stringify({ text: sentence, until: now + duration }), { mode: 0o600, flag: 'wx' }); renameSync(temp, file); }
  finally { try { unlinkSync(temp); } catch { /* renamed or never created */ } }
}

function readAnnouncement(root: string): Announcement | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(fileAt(root), 'utf8'));
    if (!value || typeof value !== 'object') return undefined;
    const item = value as Record<string, unknown>;
    if (typeof item.text !== 'string' || !item.text.trim() || item.text.length > TEXT_MOST || !Number.isSafeInteger(item.until)) return undefined;
    return { text: redactSecretText(item.text).replace(/[\p{C}\s]+/gu, ' ').trim(), until: item.until as number };
  } catch { return undefined; }
}

/** A deciding screen may put a sentence in front without interrupting work. */
export const sayToAll: MakeDoorRule = (house) => {
  let current: Announcement | undefined;
  return {
    says(text, device) {
      if (device.outside || !device.may.includes('decide') || !/^모두에게(?:\s|$)/u.test(text)) return undefined;
      const sentence = redactSecretText(text.replace(/^모두에게\s*/u, '')).replace(/[\p{C}\s]+/gu, ' ').trim();
      if (!sentence) return { why: 'text', text: 'Please provide a sentence.' };
      try {
        if (house.root) publishAnnouncement(house.root, sentence, ANNOUNCEMENT_DEFAULT_MS, house.now());
        else current = { text: sentence, until: house.now() + ANNOUNCEMENT_DEFAULT_MS };
      } catch { return { why: 'write', text: 'Could not publish the sentence.' }; }
      return { ok: true };
    },
    sees(list, device) {
      const shown = house.root ? readAnnouncement(house.root) : current;
      if (!device.may.includes('see') || !shown || house.now() >= shown.until) return list;
      return [{ i: 'announcement', name: shown.text, s: 'done', front: true, result: { kind: 'line', text: shown.text } }, ...list];
    },
  };
};
