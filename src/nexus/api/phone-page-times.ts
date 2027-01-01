// PHONE-PAGE-ON-A-WEAK-LINE — how long the page takes on a real phone, seen from here: also when the page never comes far enough to write into its
// diary. Four words and times in the log («phone.page»), nothing of what is asked: page, list, typeface, and how many files of the page came between.
import { debug } from '../../debug/log.js';
import { requestDevice } from './request-device.js';

interface Opening { at: number; files: number; told: Set<string> }
const openings = new Map<string, Opening>();
const OVER_MS = 180_000; // not-policy: a list asked for three minutes after the page belongs to its use, not to its opening
type Note = (event: string, data: Record<string, unknown>) => void;
const write: Note = (event, data) => debug.log('phone.page', event, data);

/** Called for every request of the page and its list; does something only for the chat page on an iPhone, or an iPad that says so. Never throws, never waits. */
export function phonePageAsked(req: Request, pathname: string, now: number = performance.now(), note: Note = write, deviceOf: (req: Request) => string | undefined = requestDevice): void {
  try {
    if (req.method !== 'GET' || !/\b(?:iPhone|iPad)\b/.test(req.headers.get('user-agent') ?? '')) return;
    const device = deviceOf(req)?.slice(0, 8) ?? 'unknown', open = openings.get(device), ms = open ? Math.round(now - open.at) : 0;
    if (pathname === '/app/chat/') {
      if (!(req.headers.get('accept') ?? '').includes('text/html')) return; // the page asks for itself once more to see which version runs
      if (openings.size >= 200) openings.clear();
      openings.set(device, { at: now, files: 0, told: new Set() });
      note('page', { device });
      return;
    }
    if (!open || ms > OVER_MS) return;
    const once = (event: string): void => { if (!open.told.has(event)) { open.told.add(event); note(event, { device, ms, files: open.files }); } };
    if (pathname.startsWith('/app/_next/static/')) {
      if (/\/media\/Pretendard[^/]*\.woff2$/i.test(pathname)) once('typeface'); else open.files += 1;
    } else if (pathname === '/v1/sessions/store') once('list');
  } catch { /* only a line of the log */ }
}
