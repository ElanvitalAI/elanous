// TRIO-ONE-RUN — one run number over chat, browser, screen, design and watch.
// The browser keeps its steps under this number in its own ledger (browser-world/receipts.ts); the other surfaces add a line here.
// Only a surface, a short code and a time are kept: no request text, no page text, no typed value.
//
// Observe: surfaceRows lists what every surface did under one number, oldest first. Judge: a surface that starts its own number is
// missing from that list, so the card shows one surface less. Repair: a line that cannot be written is logged and never stops the run.
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { StepLedger, validBrowserActorKey } from '../browser-world/receipts.js';
import { parseWorldPolicy } from '../browser-world/policy.js';
import { debug } from '../debug/log.js';

export const RUN_SURFACES = ['chat', 'browser', 'screen', 'design', 'watch'] as const;
export type RunSurface = typeof RUN_SURFACES[number];
export interface SurfaceRow {
  readonly run: string;
  readonly surface: RunSurface;
  /** A short code such as «approved» or «done». */
  readonly what: string;
  readonly at: string;
  /** The number a part keeps for its own evidence folder. */
  readonly part?: string;
  /** Card-level road decision; fixed explanatory text, never page content. */
  readonly road?: 'api' | 'browser' | 'screen';
  readonly roadReason?: string;
}

export const newRunNumber = (): string => `run-${randomUUID()}`;
export const validRunNumber = validBrowserActorKey;
const fileIn = (root: string): string => join(root, 'rtcu', 'run-surfaces.jsonl');

/** Add one line. `root` is the instance folder. */
export function noteRun(root: string, row: Omit<SurfaceRow, 'at'>, now: () => Date = () => new Date()): boolean {
  if (!validRunNumber(row.run)) return false;
  try {
    mkdirSync(join(root, 'rtcu'), { recursive: true });
    appendFileSync(fileIn(root), `${JSON.stringify({ ...row, at: now().toISOString() })}\n`, { mode: 0o600 });
    return true;
  } catch (error) {
    debug.log('rtcu.run-surfaces', 'not-written', { run: row.run, surface: row.surface, error: error instanceof Error ? error.name : 'error' });
    return false;
  }
}

/** A request that starts a graph keeps its own number: the graph run writes its browser steps under the graph's number, and this
 * line says the two belong together. Call it once for each graph the request starts. */
export function linkGraphRun(root: string, run: string, graphRun: string, now: () => Date = () => new Date()): boolean {
  if (!validRunNumber(run) || !validRunNumber(graphRun)) return false;
  try {
    mkdirSync(join(root, 'rtcu'), { recursive: true });
    appendFileSync(fileIn(root), `${JSON.stringify({ run, graphRun, at: now().toISOString() })}\n`, { mode: 0o600 });
    return true;
  } catch (error) {
    debug.log('rtcu.run-surfaces', 'not-linked', { run, error: error instanceof Error ? error.name : 'error' });
    return false;
  }
}

function graphRunsOf(root: string, run: string): string[] {
  if (!existsSync(fileIn(root))) return [];
  return [...new Set(readFileSync(fileIn(root), 'utf8').split('\n').flatMap(line => {
    try {
      const row = JSON.parse(line) as { run?: unknown; graphRun?: unknown };
      return row.run === run && validRunNumber(row.graphRun) && row.graphRun !== run ? [row.graphRun] : [];
    } catch { return []; }   // a torn line is skipped
  }))];
}

function ownRows(root: string, run: string): SurfaceRow[] {
  if (!existsSync(fileIn(root))) return [];
  return readFileSync(fileIn(root), 'utf8').split('\n').flatMap(line => {
    try {
      const row = JSON.parse(line) as SurfaceRow;
      return row.run === run && RUN_SURFACES.includes(row.surface) && typeof row.what === 'string' && Number.isFinite(Date.parse(row.at)) ? [row] : [];
    } catch { return []; }   // a torn line is skipped
  });
}

/** What every surface did under this number, oldest first. Reads only. */
export function surfaceRows(root: string, run: string): SurfaceRow[] {
  if (!validRunNumber(run)) return [];
  const steps = new StepLedger(root, parseWorldPolicy());
  const browser = [run, ...graphRunsOf(root, run)].flatMap(number => steps.list({ run: number }).reverse())
    .map((step): SurfaceRow => ({ run, surface: 'browser', what: `${step.action}: ${step.status}`, at: step.at }));
  const rows = [run, ...graphRunsOf(root, run)].flatMap(number => ownRows(root, number).map(row => ({ ...row, run })));
  return [...rows, ...browser].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** «chat 2 · browser 1 · screen 1» — only the surfaces that took part. */
export function surfaceLine(rows: readonly SurfaceRow[]): string {
  return RUN_SURFACES.map(surface => [surface, rows.filter(row => row.surface === surface).length] as const)
    .filter(([, n]) => n > 0).map(([surface, n]) => `${surface} ${n}`).join(' · ');
}
