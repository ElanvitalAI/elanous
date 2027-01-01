// Scripts are registered only by files already on this computer. An approval refers to both
// the relative file name and every byte reviewed, not merely to the name shown on a phone.
import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const MAX_SCRIPT_BYTES = 65536; // not-policy: a bounded desktop review, not an executable download
export const SECONDS_MAX = 300; // not-policy: a button, not a service
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}\.sh$/;
export interface ScriptReview {
  readonly file: string;
  readonly id: string;
  readonly name: { readonly en: string; readonly ko: string };
  readonly takes: 'text' | 'none';
  /** How long it may run, when the person set less than the five minutes. */
  readonly seconds?: number;
  /** `false`: written into the file by the person and read at the computer: it runs at one press. Otherwise every press asks for the finger. */
  readonly asks?: false;
  readonly content: string;
  readonly digest: string;
}

/** Read without following a final symlink and reject a file that cannot be reviewed in full. */
export function reviewScript(root: string, file: string): ScriptReview {
  if (!NAME.test(file) || basename(file) !== file) throw new Error('invalid script name');
  const fd = openSync(join(root, 'actions', file), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_SCRIPT_BYTES) throw new Error('script is not a reviewable file');
    const bytes = readFileSync(fd);
    if (bytes.length > MAX_SCRIPT_BYTES || bytes.includes(0)) throw new Error('script is not a reviewable text file');
    const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const lines = content.split(/\r?\n/);
    if (!lines[0]?.startsWith('#!')) throw new Error('script needs an interpreter line');
    const head = /^# elanous-action: (.+)$/.exec(lines[1] ?? '');
    if (!head) throw new Error('script needs an elanous-action header');
    const row = JSON.parse(head[1]!) as Record<string, unknown>;
    const name = row.name as Record<string, unknown> | null;
    if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(row.id) || !name || typeof name !== 'object' || typeof name.en !== 'string' || !name.en.trim() || typeof name.ko !== 'string' || !name.ko.trim() || (row.takes !== 'text' && row.takes !== 'none') || (row.asks !== undefined && typeof row.asks !== 'boolean') || (row.seconds !== undefined && !(Number.isInteger(row.seconds) && Number(row.seconds) >= 1 && Number(row.seconds) <= SECONDS_MAX))) throw new Error('invalid script header');
    return { file, id: row.id, name: { en: name.en, ko: name.ko }, takes: row.takes, ...(row.seconds === undefined ? {} : { seconds: Number(row.seconds) }), ...(row.asks === false ? { asks: false as const } : {}), content, digest: createHash('sha256').update(bytes).digest('hex') };
  } finally { closeSync(fd); }
}

/** Save only the review the person actually saw. A change while the dialog was open is refused. */
export function approveScript(root: string, reviewed: ScriptReview): void {
  const current = reviewScript(root, reviewed.file);
  if (current.digest !== reviewed.digest || current.content !== reviewed.content || current.id !== reviewed.id) throw new Error('script changed during review');
  const dir = join(root, 'action-approvals');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = join(dir, `${current.id}.json`), temporary = join(dir, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, JSON.stringify({ file: current.file, digest: current.digest }), { mode: 0o600, flag: 'wx' });
    renameSync(temporary, target);
  } finally { rmSync(temporary, { force: true }); }
}

/** Missing, unreadable, malformed, changed and redirected files are never approved. */
export function approvedScript(root: string, file: string): ScriptReview | null {
  try {
    const current = reviewScript(root, file);
    const saved = JSON.parse(readFileSync(join(root, 'action-approvals', `${current.id}.json`), 'utf8')) as { file?: unknown; digest?: unknown };
    return saved.file === current.file && saved.digest === current.digest ? current : null;
  } catch { return null; }
}
