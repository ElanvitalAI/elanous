// The chats when Elanous moves between Windows and Ubuntu on one PC: what the app asks of Elanous in Ubuntu, what that answers, and the words for
// the person. The moving itself is src/session/chats-between-sides.ts.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import policyPack from '../../graphs/policies/desktop-win-native-fallback.yaml';
import type { ChatsMoved, NotMoved, Side } from '../session/chats-between-sides.js';
import { limitedModeLocale } from '../ui/windows-limited-mode.js';

/** `windows`: the folder of Elanous on Windows, as Windows writes it. */
export interface ChatsAsk { readonly from: Side; readonly windows: string; readonly locale?: string }
/** `null`: the step as a whole did not end, so nobody knows which chats came along. */
export interface ChatsTold { readonly from: Side; readonly result: ChatsMoved | null }

const LINE = 'ELANOUS_CHATS ', SHOWN = 5; // not-policy: how many names fit one message
const WHY: readonly NotMoved[] = ['full', 'gone', 'unreadable'];

export const chatsLine = (result: ChatsMoved): string => LINE + JSON.stringify(result);

function checked(value: unknown): ChatsMoved | null {
  const { from, all, moved, both, failed } = (value ?? {}) as Record<string, unknown>;
  if ((from !== 'windows' && from !== 'ubuntu') || ![all, moved, both].every(n => Number.isSafeInteger(n) && (n as number) >= 0) || !Array.isArray(failed)) return null;
  return { from, all: all as number, moved: moved as number, both: both as number,
    failed: failed.flatMap(({ title, why }: { title?: unknown; why?: unknown }) => typeof title === 'string' && WHY.includes(why as NotMoved) ? [{ title, why: why as NotMoved }] : []) };
}

export function parseChatsLine(stdout: string): ChatsMoved | null {
  const line = stdout.split(/\r?\n/u).filter(one => one.startsWith(LINE)).at(-1); // a login shell may say something first
  try { return line ? checked(JSON.parse(line.slice(LINE.length))) : null; } catch { return null; }
}

/** How many of the chats came along, and the names of those that did not. Empty: there was none to move. */
export function chatsText({ from, result }: ChatsTold, locale?: string): string {
  const t = policyPack.windows.upgrade[limitedModeLocale(locale)].chats;
  const fill = (text: string): string => text.replace('{side}', t.sides[from]);
  if (!result) return fill(t.unknown);
  if (!result.all) return '';
  const count = (text: string): string => text.replace('{moved}', String(result.moved)).replace('{all}', String(result.all));
  const lines = [count(result.failed.length ? t.some : result.all === 1 ? t.one : t.every)];
  if (result.both) lines.push((result.both === 1 ? t.both_one : t.both).replace('{both}', String(result.both)));
  if (result.failed.length) {
    lines.push(t.failed, ...result.failed.slice(0, SHOWN).map(({ title, why }) => `• ${title} (${t.why[why]})`), ...(result.failed.length > SHOWN ? [t.more.replace('{more}', String(result.failed.length - SHOWN))] : []), fill(t.kept));
  }
  return lines.join('\n');
}

/** «Elanous now runs in …», what came along, and in Ubuntu that an AI asks for its sign-in once more. */
export function movedText(mode: 'wsl' | 'native', chats: ChatsTold | null, locale?: string): string {
  const t = policyPack.windows.upgrade[limitedModeLocale(locale)];
  return [mode === 'wsl' ? t.moved_wsl : t.moved_native, chats && chatsText(chats, locale), mode === 'wsl' && t.sign_in_again].filter(Boolean).join('\n\n');
}

/** The result waits in a file: after a restart of Windows the app that says it opens later than the move ends. */
export function createChatsNote(stateDir: string) {
  const path = join(stateDir, 'chats-note.json');
  return {
    write(told: ChatsTold): void {
      try {
        mkdirSync(dirname(path), { recursive: true });
        // ps1-encoding: not-ps1 the app's own JSON note
        writeFileSync(path, `${JSON.stringify(told)}\n`);
      } catch (error) { console.warn('[desktop] the result of moving the chats was not kept', error); }
    },
    /** Read once, then gone. */
    take(): ChatsTold | null {
      if (!existsSync(path)) return null;
      try {
        const { from, result } = JSON.parse(readFileSync(path, 'utf8')) as ChatsTold;
        return from === 'windows' || from === 'ubuntu' ? { from, result: checked(result) } : null;
      } catch { return null; } finally { rmSync(path, { force: true }); }
    },
  };
}
