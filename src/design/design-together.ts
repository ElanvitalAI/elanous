/**
 * DESIGN-TWO-COMPUTERS — the documents of two computers of one person are the same, without a cloud.
 * One of them keeps a meeting place (a folder of plain files) that answers `syncDesign` as the member's space does; the other one reaches it
 * through the ssh line that is already there: one question and one answer per line. Both sides keep their own rules: what did not change is
 * not sent, two changes of one part keep both versions, nothing is deleted.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { DesignSyncAnswer, DesignSyncCall } from './design-sync.js';

/** Its own notes: the cloud and the other computer never mix up what each of them has seen. */
export const togetherDir = (stateDir: string): string => join(stateDir, 'design-together');

const FILES = '/v1/members/files', MARK = 'elanous-design ';
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function placeName(place: string): string {
  const file = join(place, 'name');
  try { return readFileSync(file, 'utf8').trim(); } catch { /* the first time */ }
  mkdirSync(place, { recursive: true, mode: 0o700 });
  writeFileSync(file, `here-${randomUUID()}\n`, { mode: 0o600, flag: 'wx' });
  return readFileSync(file, 'utf8').trim();
}

/** A file inside the place, or null for a name that leads out of it. */
function inside(place: string, path: string): string | null {
  let parts: string[];
  try { parts = path.slice(FILES.length + 1).split('/').map(decodeURIComponent); } catch { return null; }
  return parts.length > 1 && parts[0] === 'design' && parts.every(part => /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u.test(part)) ? join(place, ...parts) : null;
}

function filesOf(place: string): { path: string; sha256: string; bytes: number }[] {
  const rows: { path: string; sha256: string; bytes: number }[] = [];
  const walk = (at: string): void => {
    let names: string[];
    try { names = readdirSync(join(place, at)); } catch { return; }
    for (const name of names) {
      const path = `${at}/${name}`;
      if (statSync(join(place, path)).isDirectory()) walk(path);
      else if (!name.endsWith('.part')) { const bytes = readFileSync(join(place, path)); rows.push({ path, sha256: sha(bytes), bytes: bytes.byteLength }); }
    }
  };
  walk('design');
  return rows;
}

/** The folder answers as the member's file space does. */
export function meetingPlace(place: string): DesignSyncCall {
  return async (method, path, init) => {
    if (method === 'GET' && path === '/v1/members/org-code') return Response.json({ memberId: placeName(place), memberships: [] });
    if (method === 'GET' && path.startsWith(`${FILES}?`)) {
      const files = filesOf(place);
      return Response.json({ files, usedBytes: files.reduce((sum, row) => sum + row.bytes, 0), limitBytes: Number.MAX_SAFE_INTEGER, maxFileBytes: Number.MAX_SAFE_INTEGER });
    }
    const file = path.startsWith(`${FILES}/`) ? inside(place, path) : null;
    if (!file) return new Response(null, { status: 404 });
    let now: Uint8Array<ArrayBuffer> | null;
    try { now = new Uint8Array(readFileSync(file)); } catch { now = null; }
    if (method === 'GET') return now ? new Response(now) : new Response(null, { status: 404 });
    if (method !== 'PUT' || !init?.body) return new Response(null, { status: 405 });
    if ((now ? `"${sha(now)}"` : null) !== (init.headers?.['if-match'] ?? null)) return new Response(null, { status: 412 });
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const part = `${file}.${randomUUID().slice(0, 8)}.part`;
    writeFileSync(part, init.body, { mode: 0o600 });
    renameSync(part, file);
    return Response.json({ ok: true });
  };
}

interface Asked { readonly n: number; readonly method: string; readonly path: string; readonly headers?: Record<string, string>; readonly body?: string }
interface Answered { readonly n: number; readonly status: number; readonly body: string }
const line = (value: unknown): string => `${MARK}${JSON.stringify(value)}\n`;
/** A login shell may say things of its own on the same line: only marked lines count. */
const marked = <T>(text: string): T | null => { try { return text.startsWith(MARK) ? JSON.parse(text.slice(MARK.length)) as T : null; } catch { return null; } };

/** On the other computer: every question goes out as a line, its answer comes in as one. */
export function throughTheLine(input: Readable, output: Writable): { readonly call: DesignSyncCall; readonly done: (answer: DesignSyncAnswer) => void } {
  const waiting = new Map<number, { yes: (answer: Response) => void; no: (error: Error) => void }>();
  let n = 0, over = false;
  const lines = createInterface({ input });
  lines.on('line', text => {
    const answer = marked<Answered>(text), asker = answer && waiting.get(answer.n);
    if (!answer || !asker) return;
    waiting.delete(answer.n);
    asker.yes(new Response(answer.body ? Buffer.from(answer.body, 'base64') : null, { status: answer.status }));
  });
  lines.on('close', () => { over = true; for (const { no } of waiting.values()) no(new Error('the line ended')); waiting.clear(); });
  return {
    call: (method, path, init) => new Promise((yes, no) => {
      if (over || !output.writable) { no(new Error('the line ended')); return; }
      waiting.set(++n, { yes, no });
      output.write(line({ n, method, path, headers: init?.headers, ...(init?.body ? { body: Buffer.from(init.body).toString('base64') } : {}) } satisfies Asked));
    }),
    done: answer => { output.write(line({ done: answer })); lines.close(); },
  };
}

/** At the meeting place: answers the other computer until it says how its look ended. null: it never said so. */
export async function answerTheLine(input: Readable, output: Writable, call: DesignSyncCall): Promise<DesignSyncAnswer | null> {
  let done: DesignSyncAnswer | null = null;
  for await (const text of createInterface({ input })) {
    const asked = marked<Asked & { readonly done?: DesignSyncAnswer }>(text);
    if (asked?.done) { done = asked.done; break; }
    if (!asked?.method) continue;
    const answer = await call(asked.method, asked.path, { headers: asked.headers, ...(asked.body ? { body: new Uint8Array(Buffer.from(asked.body, 'base64')) } : {}) });
    output.write(line({ n: asked.n, status: answer.status, body: Buffer.from(await answer.arrayBuffer()).toString('base64') } satisfies Answered));
  }
  output.end();
  return done;
}
