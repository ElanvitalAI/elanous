import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getElanousConfigDir } from '../elanous-config-dir.js';

export interface HomeButton { readonly place: string; readonly press: string; readonly hold: 'pause' }
const valid = (s: unknown): s is string => typeof s === 'string' && s.length > 0 && s.trim() === s && !/[\x00-\x1f\x7f]/u.test(s);
const filename = (place: string, root: string) => join(root, 'home-buttons', `${createHash('sha256').update(place).digest('hex')}.json`);

/** The host alone configures what a physical button means. */
export function saveHomeButton(button: HomeButton, root = getElanousConfigDir()): void {
  if (!valid(button.place) || !valid(button.press) || button.hold !== 'pause') throw new Error('A place, a sentence and --hold pause are required.');
  const path = filename(button.place, root), dir = join(root, 'home-buttons');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = join(dir, `.${randomUUID()}.tmp`);
  writeFileSync(temp, JSON.stringify(button), { flag: 'wx', mode: 0o600 });
  renameSync(temp, path);
}

export function readHomeButton(place: string, root = getElanousConfigDir()): HomeButton | undefined {
  if (!valid(place)) return undefined;
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(filename(place, root), 'utf8')); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  if (!raw || typeof raw !== 'object') throw new Error('Invalid home button configuration.');
  const button = raw as Partial<HomeButton>;
  if (button.place !== place || !valid(button.press) || button.hold !== 'pause') throw new Error('Invalid home button configuration.');
  return button as HomeButton;
}
