// MADE-SAYS-WHAT-IS-THERE — before the chat says «made», the thing is opened and read. A frame with a title and a text box is a frame.
import { closeSync, openSync, readSync, statSync } from 'node:fs';
import policy from '../../../graphs/policies/made-check.yaml';

export interface MadePage { state: 'empty' | 'frame' | 'filled'; chars: number; blocks: number }

const NOT_READ = /<(script|style|template|noscript|head|button|select|textarea|option|output|label|svg)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
/** Elements a visitor does not see: the `hidden` attribute, `display:none`, `visibility:hidden` written on the element. */
const HIDDEN = /<([a-z][\w-]*)\b(?=[^>]*(?:\shidden(?=[\s=>\/])|style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)))[^>]*>[\s\S]*?<\/\1\s*>/gi;
const words = (html: string): string => html.replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, '');

/** What a visitor would find on the page. A page drawn by its own script (an app root and a bundle) cannot be judged from its text. */
export function readMadePage(html: string): MadePage & { drawnByScript?: true } {
  if (!html.trim()) return { state: 'empty', chars: 0, blocks: 0 };
  const seen = html.replace(NOT_READ, ' ').replace(HIDDEN, ' ');
  const chars = words(seen).length;
  const blocks = [...seen.matchAll(/<(h[1-6]|p|li|td|figcaption|blockquote|dt|dd|a)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)].filter((m) => words(m[2]!).length > 0).length
    + (seen.match(/<(img|picture|video|canvas)\b/gi)?.length ?? 0);
  const filled = chars >= policy.page.min_chars && blocks >= policy.page.min_blocks;
  const drawnByScript = !filled && /<div\b[^>]*\bid=["'](root|app|__next)["'][^>]*>\s*<\/div>/i.test(html) && /<script\b[^>]*\bsrc=/i.test(html);
  return { state: filled ? 'filled' : 'frame', chars, blocks, ...(drawnByScript ? { drawnByScript: true as const } : {}) };
}

/** The file as it is on disk now · null = there is none, or it is not a page. */
export function readMadeFile(path: string): MadePage | null {
  let size: number;
  try { const s = statSync(path); if (!s.isFile()) return null; size = s.size; } catch { return null; }
  if (size === 0) return { state: 'empty', chars: 0, blocks: 0 };
  if (!/\.html?$/i.test(path)) return null;
  const fd = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(size, policy.page.read_bytes));
    const read = readMadePage(buffer.toString('utf8', 0, readSync(fd, buffer, 0, buffer.length, 0)));
    return read.drawnByScript ? null : read;
  } finally { closeSync(fd); }
}
