// The text and contract of a goal that ended live in one file per goal, not in ledger.json (CONDUCTOR-LEDGER-TRIM).
//
// S: every step of the conductor reads the whole ledger and writes it back, and several steps run at once.
// C: 12-25 the file was 117 MB, 100 MB of it goals, 7 of 10 ended. One read and write took 0.7 GB; three steps together held 11 GB and HQ swapped.
// Q: how does the text leave the ledger without every reader of a goal learning about files?
// A: `packGoals` writes the file first and then gives the row without the text; `openGoals` puts the two fields back as values that are read from
//    the file the first time somebody asks. A row that nobody asks about costs nothing, and a goal that comes back has its text again.
// 세 얼굴: 관측 = `textFile` on the row and the file it names / 판단 근거 = the goal's status / 수복 = an unreadable file is said by name, the row
// keeps the name of its file, and the goal reads as one without a text (it is written anew, never run with an empty one). A file that cannot be
// written leaves the text in the ledger.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { GoalRow, GoalStatus } from './graph-nodes.js';

type Goals = Record<string, GoalRow>;
type Text = Pick<GoalRow, 'goal' | 'contract'>;

const FIELDS = ['goal', 'contract'] as const;
const ENDED: readonly GoalStatus[] = ['done', 'failed', 'carded'];

/** Named by a hash and not by the goal: the HQ backup takes this whole folder, but leaves out every file with «token», «secret» or «credential»
 *  in its name (hq-backup-chain.yaml exclude_globs), and goals are called that. The goal's id is inside the file. */
export const goalTextFile = (id: string): string => join('goal-text', `${createHash('sha256').update(id).digest('hex').slice(0, 24)}.json`);

/** The file each opened row reads from. Such a row has no `textFile`: it reads like one that never lost its text. */
const opened = new WeakMap<GoalRow, string>();
/** Nobody gave the row a text of its own since `openGoals`. */
const untouched = (g: GoalRow): boolean => FIELDS.every(f => !!Object.getOwnPropertyDescriptor(g, f)?.get);
const same = (a: Text, b: Text): boolean => a.goal === b.goal && JSON.stringify(a.contract) === JSON.stringify(b.contract);

function readText(dir: string, file: string, id: string): Text | null {
  try {
    const t = JSON.parse(readFileSync(join(dir, file), 'utf8')) as (Text & { id?: string }) | null;
    if (t?.id === id && FIELDS.some(f => t[f] !== undefined)) return t;
    throw new Error(t?.id === id ? 'the file has no text' : 'it is not the text of this goal');
  } catch (e) {
    console.error(`fleet-conductor: the text of ${id} is not readable (${file}): ${String(e).slice(0, 160)}`);
    return null;
  }
}

/** Rows whose text is in a file get it back when it is asked for. A row that has its own text again keeps that one. */
export function openGoals(dir: string, goals: Goals): Goals {
  for (const g of Object.values(goals)) {
    const file = g.textFile;
    if (!file) continue;
    delete g.textFile;
    if (FIELDS.some(f => g[f] !== undefined)) continue;
    opened.set(g, file);
    let text: Text | null | undefined;
    for (const f of FIELDS) Object.defineProperty(g, f, {
      configurable: true, enumerable: true,
      get: () => (text === undefined ? text = readText(dir, file, g.id) : text)?.[f],
      set: (value: unknown) => { Object.defineProperty(g, f, { configurable: true, enumerable: true, writable: true, value }); },
    });
  }
  return goals;
}

/** The rows as ledger.json keeps them. `goals` itself is not changed. A file is written before the row that names it is given back, so a process
 *  that dies in between leaves a ledger that still has the text. */
export function packGoals(dir: string, goals: Goals): Goals {
  return Object.fromEntries(Object.entries(goals).map(([id, g]) => {
    const ended = ENDED.includes(g.status), from = opened.get(g);
    if (ended && from && untouched(g)) return [id, bare(g, from)];
    const text: Text = { goal: g.goal, contract: g.contract };
    // A text that could not be read is not a goal without a text: the row keeps the name of the file.
    if (FIELDS.every(f => text[f] === undefined)) return [id, from && untouched(g) ? bare(g, from) : g];
    if (!ended) return [id, from ? { ...bare(g), ...text } : g];
    const file = goalTextFile(g.id), had = from === file ? readText(dir, file, g.id) : null;
    if (!had || !same(had, text)) {
      const path = join(dir, file), tmp = `${path}.${process.pid}.tmp`;
      try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(tmp, JSON.stringify({ id: g.id, ...text })); renameSync(tmp, path); }
      catch (e) {   // no room or no right to write: the ledger keeps this text, and its other rows are saved
        try { rmSync(tmp, { force: true }); } catch { /* the folder itself is not one */ }
        console.error(`fleet-conductor: the text of ${g.id} stays in the ledger, its file could not be written (${file}): ${String(e).slice(0, 160)}`);
        return [id, from ? { ...bare(g), ...text } : g];
      }
    }
    return [id, bare(g, file)];
  }));
}

function bare(g: GoalRow, textFile?: string): GoalRow {
  const keys = Object.keys(g).filter(k => k !== 'textFile' && !(FIELDS as readonly string[]).includes(k)) as (keyof GoalRow)[];
  return { ...Object.fromEntries(keys.map(k => [k, g[k]])), ...(textFile ? { textFile } : {}) } as unknown as GoalRow;
}
