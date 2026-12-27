import { createHash } from 'node:crypto';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// A confirmation names the exact contents, not just a mutable guide identifier.
const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const validUse = (use: string): boolean => /^[a-z0-9][a-z0-9-]{0,63}$/.test(use);
const validHash = (hash: string): boolean => /^[a-f0-9]{64}$/.test(hash);
function directory(root: string): string {
  const base = resolve(root);
  const dirs = [base, join(base, '.elanous'), join(base, '.elanous', 'design'), join(base, '.elanous', 'design', 'style-guides')];
  for (const path of dirs) {
    try { if (lstatSync(path).isSymbolicLink()) throw new Error('Refusing a symbolic link'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return dirs[3]!;
}
function file(root: string, use: string, hash: string, ext: string): string {
  if (!validUse(use) || !validHash(hash)) throw new Error('Invalid guide reference');
  return join(directory(root), `${use}.${hash}.${ext}`);
}
function read(root: string, use: string, hash: string): string {
  const path = file(root, use, hash, 'txt');
  if (lstatSync(path).isSymbolicLink()) throw new Error('Refusing a symbolic link');
  const text = readFileSync(path, 'utf8');
  if (digest(text) !== hash || !text.trim()) throw new Error('Guide does not match its reference');
  return text;
}
function writeOnce(path: string, data: string): void {
  // The final name is published only after the complete bytes exist. A killed writer
  // may leave a private temporary directory, but it can never leave a partial record.
  const temporary = mkdtempSync(join(dirname(path), '.guide-'));
  try {
    const pending = join(temporary, 'pending');
    writeFileSync(pending, data, { flag: 'wx', mode: 0o600 });
    try { linkSync(pending, path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
/** Save a draft. Re-saving the same contents does not confirm it. */
export function saveStyleGuide(root: string, use: string, text: string): string {
  if (!validUse(use) || !text.trim() || text.length > 16000) throw new Error('Invalid guide');
  const hash = digest(text);
  const target = file(root, use, hash, 'txt');
  mkdirSync(directory(root), { recursive: true, mode: 0o700 });
  writeOnce(target, text);
  if (read(root, use, hash) !== text) throw new Error('Guide could not be saved');
  return hash;
}
/** Read the exact draft for a person to review before confirming. */
export function readStyleGuide(root: string, use: string, hash: string): string {
  return read(root, use, hash);
}
/** A signed-in member confirms the exact version they reviewed. */
export function confirmStyleGuide(root: string, use: string, hash: string, memberId: string): void {
  if (!memberId.trim()) throw new Error('Member connection required');
  read(root, use, hash);
  writeOnce(file(root, use, hash, 'human-confirmed'), JSON.stringify({ use, hash, memberId }));
  if (confirmedStyleGuide(root, use, hash) === null) throw new Error('Confirmation could not be saved');
}
/** Find confirmed versions for exactly one use; hash order is stable, not a claim of recency. */
export function listConfirmedStyleGuides(root: string, use: string): { hash: string; text: string }[] {
  if (!validUse(use)) throw new Error('Invalid guide use');
  let names: string[];
  try { names = readdirSync(directory(root)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  const prefix = `${use}.`;
  const suffix = '.human-confirmed';
  const hashes = names.filter(name => name.startsWith(prefix) && name.endsWith(suffix))
    .map(name => name.slice(prefix.length, -suffix.length)).filter(validHash).sort();
  const guides: { hash: string; text: string }[] = [];
  for (const hash of hashes) {
    const text = confirmedStyleGuide(root, use, hash);
    if (text !== null) guides.push({ hash, text });
  }
  return guides;
}

/** An absent confirmation is not an error and must never return the draft. */
export function confirmedStyleGuide(root: string, use: string, hash: string): string | null {
  const text = read(root, use, hash);
  const marker = file(root, use, hash, 'human-confirmed');
  try {
    if (lstatSync(marker).isSymbolicLink()) throw new Error('Invalid confirmation');
    const record = JSON.parse(readFileSync(marker, 'utf8')) as { use?: unknown; hash?: unknown; memberId?: unknown };
    if (record.use !== use || record.hash !== hash || typeof record.memberId !== 'string' || !record.memberId.trim()) throw new Error('Invalid confirmation');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return text;
}
