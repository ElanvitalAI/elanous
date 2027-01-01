// demo-PRACTICE-SIMPLE-TRACKS — the Copilot «Practice» preset (graphs/policies/copilot-practice.yaml): one 10-minute goal per track
// (MICE · Design · Management & site support with three choices) with its own done-when, runnable in any plain folder on Windows, macOS or Linux.
// Starting one writes the track's seed files into the chosen folder (an existing file is kept, never overwritten) and runs the
// conductor with the track's checks as done-when (CopilotGoalInput.preset — the brain plans, it does not rewrite the checks).
// 세 얼굴: 관측 = the run's own ledger (goal · clarified = these checks) / 판단 근거 = the checks are `file` and `judge` only, so
//          nothing depends on a shell, python or grep (Windows) / 수복과 인계 = a bad policy fails at load with the track named.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { CopilotCheck } from './events.js';
import { parseCheck, unsafePath } from './goal.js';

export const COPILOT_PRACTICE_PATH = resolve(import.meta.dir, '../../graphs/policies/copilot-practice.yaml');

export interface CopilotPracticeTrack {
  readonly id: string;
  readonly track: string;
  readonly label: string;
  readonly minutes: number;
  readonly goal: string;
  readonly deliverable: string;
  readonly seed: Readonly<Record<string, string>>;
  readonly doneWhen: readonly CopilotCheck[];
}

/** The check kinds a practice goal may use: no command (a shell differs per OS). */
export const PRACTICE_CHECK_KINDS: ReadonlySet<CopilotCheck['kind']> = new Set(['file', 'judge']);

export function parseCopilotPractice(text: string): CopilotPracticeTrack[] {
  const doc = parseYaml(text) as { tracks?: unknown };
  if (!Array.isArray(doc?.tracks)) throw new Error('copilot-practice: tracks missing');
  const seen = new Set<string>();
  return doc.tracks.map((raw, i) => {
    const t = raw as Record<string, unknown>;
    const id = typeof t.id === 'string' ? t.id : '';
    const where = `copilot-practice: track ${id || `#${i + 1}`}`;
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(id) || seen.has(id)) throw new Error(`${where}: id must be unique kebab-case`);
    seen.add(id);
    for (const k of ['track', 'label', 'goal', 'deliverable'] as const) if (typeof t[k] !== 'string' || !(t[k] as string).trim()) throw new Error(`${where}: ${k} missing`);
    const minutes = Number(t.minutes);
    if (!Number.isFinite(minutes) || minutes <= 0) throw new Error(`${where}: minutes missing`);
    const seed = (t.seed && typeof t.seed === 'object' ? t.seed : {}) as Record<string, unknown>;
    for (const [p, v] of Object.entries(seed)) if (typeof v !== 'string' || unsafePath(p)) throw new Error(`${where}: seed ${p} must be text inside the folder`);
    const rawChecks = Array.isArray(t.doneWhen) ? t.doneWhen : [];
    const doneWhen = rawChecks.map((c, n) => parseCheck(c, n));
    if (doneWhen.length === 0 || doneWhen.some((c) => c === null)) throw new Error(`${where}: every doneWhen check must parse`);
    const checks = doneWhen as CopilotCheck[];
    if (new Set(checks.map((c) => c.id)).size !== checks.length) throw new Error(`${where}: check ids repeat`);
    for (const c of checks) {
      if (!PRACTICE_CHECK_KINDS.has(c.kind)) throw new Error(`${where}: check ${c.id} is ${c.kind} — practice checks are file or judge (no shell)`);
      if ((c.kind === 'file' && unsafePath(c.path)) || (c.kind === 'judge' && c.paths.some(unsafePath))) throw new Error(`${where}: check ${c.id} leaves the folder`);
    }
    return { id, track: t.track as string, label: t.label as string, minutes, goal: (t.goal as string).trim(), deliverable: t.deliverable as string, seed: seed as Record<string, string>, doneWhen: checks };
  });
}

export function loadCopilotPractice(path = process.env.ELANOUS_COPILOT_PRACTICE ?? COPILOT_PRACTICE_PATH): CopilotPracticeTrack[] {
  if (!existsSync(path)) throw new Error(`copilot-practice policy missing: ${path}`);
  return parseCopilotPractice(readFileSync(path, 'utf8'));
}

/** Write the track's seed files into the folder; a file that is already there is kept. */
export function seedPractice(track: CopilotPracticeTrack, workdir: string): { written: string[]; kept: string[] } {
  const written: string[] = [];
  const kept: string[] = [];
  for (const [p, text] of Object.entries(track.seed)) {
    const file = join(workdir, ...p.split(/[\\/]/));
    if (existsSync(file)) { kept.push(p); continue; }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    written.push(p);
  }
  return { written, kept };
}
