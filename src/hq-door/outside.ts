// HQ-OUTSIDE — the one list of what passes the outside door of a headquarters (graphs/policies/hq-outside.yaml), and the key the door shows to the
// headquarters' service. S: the door answered Design by itself. C: chats and the board live in the service, whose own key opens everything.
// Q: how does the door reach a few things without holding that key? A: a key of its own that the service honours for this list only, so a mistake
// in the door opens nothing the service does not allow, and a mistake in the list of routes still stands behind the door.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import policy from '../../graphs/policies/hq-outside.yaml';
import { getElanousConfigDir } from '../elanous-config-dir.js';
import { readKept } from './kept.js';

export interface OutsideRule { readonly part: string; readonly yes: boolean; readonly live: boolean; readonly file: boolean }
interface Row extends OutsideRule { readonly method: string; readonly path: RegExp; readonly names: ReadonlySet<string> }
interface RawRule { do: string; with?: string[]; yes?: boolean; live?: boolean; file?: boolean }
const raw = policy as unknown as { schema: number; body_bytes: number; file_bytes: number; under_way_most: number; yes_ms: number; parts: Record<string, { closed?: boolean; pages: string[]; requests: RawRule[] }> };
/** One piece of a path: letters, digits and a few signs. No `%`, no dots alone: what one program reads as another path never fits. */
const PIECE = '(?!\\.{1,2}(?:/|$))[A-Za-z0-9._:~-]{1,200}';
const rows: Row[] = Object.entries(raw.parts).flatMap(([part, { requests }]) => requests.map((rule): Row => {
  const hit = /^(GET|POST|PATCH|DELETE) (\/v1\/[a-z0-9/*-]+)$/u.exec(rule.do);
  if (!hit) throw new Error(`hq-outside.yaml: ${rule.do}`);
  return { part, yes: rule.yes === true, live: rule.live === true, file: rule.file === true, method: hit[1]!, names: new Set(rule.with ?? []),
    path: new RegExp(`^${hit[2]!.split('/').map((p) => (p === '*' ? PIECE : p)).join('/')}$`, 'u') };
}));
if (raw.schema !== 1 || ![raw.body_bytes, raw.file_bytes, raw.under_way_most, raw.yes_ms].every((n) => Number.isSafeInteger(n) && n > 0)) throw new Error('hq-outside.yaml is malformed');
export const outsideLimits = { bodyBytes: raw.body_bytes, fileBytes: raw.file_bytes, underWayMost: raw.under_way_most, yesMs: raw.yes_ms };
export const OUTSIDE_PARTS: readonly string[] = Object.keys(raw.parts);
/** Written in the list, but not to be opened yet: the command that opens a part refuses it. */
export const partIsClosed = (part: string): boolean => raw.parts[part]?.closed === true;

/** The rule that lets this request pass, when its part is open. */
export function outsideRule(method: string, url: URL, open: readonly string[]): OutsideRule | null {
  const row = rows.find((one) => one.method === method && open.includes(one.part) && one.path.test(url.pathname));
  if (!row) return null;
  const names = [...url.searchParams.keys()];
  return names.every((name) => row.names.has(name)) && new Set(names).size === names.length ? row : null;
}
/** Which open part shows this page of the app. The page's data file (index.txt) goes with it. */
export function outsidePage(pathname: string, open: readonly string[]): string | null {
  const page = pathname.endsWith('/index.txt') ? pathname.slice(0, -'index.txt'.length) : pathname;
  return Object.entries(raw.parts).find(([part, { pages }]) => open.includes(part) && pages.includes(page))?.[0] ?? null;
}

/** Every app page of the door carries this: it keeps nothing in the browser, and it is emptied when the session is locked (apps/pwa OutsideLock). */
export const DOOR_SIGN = '<meta name="elanous-hq-door" content="1">';
/** What an app page of the door is told at its first paint: the open parts and their paths, so that it asks for nothing that would be refused. */
export function outsideSigns(open: readonly string[]): string {
  const parts = open.filter((part) => Object.hasOwn(raw.parts, part));
  const paths = [...new Set(parts.flatMap((part) => raw.parts[part]!.requests.map((rule) => rule.do.split(' ')[1]!)))];
  return `<meta name="elanous-hq-outside" content="${['design', ...parts].join(',')}"><meta name="elanous-hq-outside-paths" content="${paths.join(',')}">`;
}

const KEY = /^elo_[A-Za-z0-9_-]{43}$/u;
export const OUTSIDE_KEY_PREFIX = 'elo_';
const keyFile = (dir: string): string => join(dir, 'relay', 'hq-outside-key');
/** Null when there is none, or when others can read it. */
export function readOutsideKey(dir = getElanousConfigDir()): string | null {
  try {
    const st = lstatSync(keyFile(dir));
    if (!st.isFile() || (process.platform !== 'win32' && (st.mode & 0o077) !== 0)) return null;
    const key = readFileSync(keyFile(dir), 'utf8').trim();
    return KEY.test(key) ? key : null;
  } catch { return null; }
}
/** Only the door makes it, at its start. */
export function ownOutsideKey(dir = getElanousConfigDir()): string {
  const kept = readOutsideKey(dir);
  if (kept) return kept;
  mkdirSync(join(dir, 'relay'), { recursive: true, mode: 0o700 });
  writeFileSync(keyFile(dir), `elo_${randomBytes(32).toString('base64url')}\n`, { mode: 0o600, flag: 'wx' });
  const made = readOutsideKey(dir);
  if (!made) throw new Error('the key of the outside door could not be made');
  return made;
}

const offeredKey = (req: Request): string | null => {
  const offered = /^Bearer (\S+)$/u.exec(req.headers.get('authorization') ?? '')?.[1] ?? '';
  return KEY.test(offered) ? offered : null;
};
/** The service's side of the list: the door's key, a door that stands open, a part that is open, a request of that part. Anything unreadable is a no. */
export function outsideAllowed(req: Request, dir = getElanousConfigDir()): boolean {
  const offered = offeredKey(req), key = offered && readOutsideKey(dir);
  if (!offered || !key || !timingSafeEqual(Buffer.from(offered), Buffer.from(key))) return false;
  try { const kept = readKept(dir); return kept.open && outsideRule(req.method, new URL(req.url), kept.parts) !== null; } catch { return false; }
}
const CARRIES_KEY = new RegExp(`(?:^|\\s)${OUTSIDE_KEY_PREFIX}`, 'iu');
/** Did this request come through the outside door? The key itself says so, however it is written: there is no mark beside it that a later change could
 *  lose. Every gate asks this first (meta-auth.ts), and so does every turn of a chat (acp/nobody-to-ask.ts). */
export const cameFromOutside = (req: Request): boolean => CARRIES_KEY.test(req.headers.get('authorization') ?? '');
