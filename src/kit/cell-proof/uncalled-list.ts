// WHO-CALLS-THIS-IN-THE-PRODUCT: no cell is signed while a product file of its own landing is reached by tests and scenes only (gate-desk/product-reach.ts).
import { readFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import type { gitAt } from '../../git-fs/smart-run.js';
import { landedPrs } from '../gate-desk/main-suite.js';
import { isTestTool, UNCALLED_FILE, type UncalledList } from '../gate-desk/product-reach.js';

const DAYS = 3; // not-policy: after three nights without a new list the rule is silent
export interface Uncalled { /** why the cell is not signed, or undefined. `landings` = its own landed pull requests with their files */
  why(landings: readonly { pr: number; files: readonly string[] | null }[], evidence: string): string | undefined }

/** Throws without a list, or with an old one: the judge then asks nothing, and its round says so. */
export function readUncalled(stateRoot: string, git: ReturnType<typeof gitAt>, today: string, now: Date): Uncalled {
  const { main, at, files } = JSON.parse(readFileSync(join(stateRoot, 'gate-desk', UNCALLED_FILE), 'utf8')) as UncalledList;
  if (!(now.getTime() - Date.parse(at) <= DAYS * 86_400_000)) throw new Error(`the last list is from ${at}`);
  const listed = new Set(files), log = git(['log', '--first-parent', '--format=%s', `${main}..${today}`]);
  if (log.status !== 0) throw new Error(`what landed after main ${main.slice(0, 12)} cannot be read`); // not-policy: length of a short commit
  const later = landedPrs(log.stdout);
  /** The way out of a false alarm, and of a call that another cell brought today: the named place is on main, is no test, is reached itself, and its text names the file. */
  const named = (file: string, evidence: string): boolean => [...evidence.matchAll(/([\w./@()[\]-]+) is called by ([\w./@()[\]-]*[\w)\]])/gu)].some(([, of, place]) => {
    if (of !== file || place === file || isTestTool(place!) || listed.has(place!)) return false;
    const text = git(['show', `${today}:${place}`]), name = posix.basename(file).replace(/\.\w+$/u, '');
    return text.status === 0 && text.stdout.includes(name === 'index' ? posix.basename(posix.dirname(file)) : name);
  });
  return { why: (landings, evidence) => {
    // A landing after that night may have brought the call, so the list says nothing about its cell.
    if (landings.some(l => later.has(l.pr))) return undefined;
    const file = landings.flatMap(l => l.files ?? []).find(f => listed.has(f) && !named(f, evidence));
    return file && `nothing in the product calls ${file} yet (main ${main.slice(0, 12)}), only tests or scenes do. Call it, or name the place that calls it in the evidence: «${file} is called by <path>»`; // not-policy: length of a short commit
  } };
}
