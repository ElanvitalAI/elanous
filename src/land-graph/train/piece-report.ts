// What one piece of a check prints on the gate host and how HQ reads it. It stands apart from night-piece.ts, which is a program:
// the desk reads pieces, and a program with a top-level await cannot be bundled into it.
import type { RemoteRunOutcome } from '../../self-implement/gate-remote.js';

/** What a piece prints as its last line. */
export interface PieceReport { ran: number; failing: string[]; cut?: string }
/** A piece of the nightly run ends in time: `left` are the files it had no time for, `unable` the scenes its server could not measure, with the reason. */
export interface NightReport extends PieceReport { left?: string[]; unable?: string[]; /** the first piece only: product files that no product code reaches */ uncalled?: string[] }
export const PIECE_REPORT = '__CLEAR_PIECE__=';

/** One verdict from a finished remote run: only a printed report can be «ok» or «fail». */
export function readPiece(o: RemoteRunOutcome): { state: 'ok' | 'fail' | 'unknown'; why?: string; failing?: string[] } {
  if (o.kind !== 'ran') {
    if (o.kind === 'busy') return { state: 'unknown', why: 'host busy' };
    const interrupted = o.stage === 'run-timeout' || o.stage === 'memory' || o.stage === 'killed';
    const file = interrupted ? lastSuiteFile(o.stderr ?? '') : undefined;
    return { state: 'unknown', why: interrupted
      ? `${o.reason.slice(0, 200)}; test file: ${file ?? 'unknown'}` : o.reason.slice(0, 300) };
  }
  const out = o.stdout.toString();
  const line = out.split('\n').reverse().find(l => l.startsWith(PIECE_REPORT));
  if (!line) return { state: 'unknown', why: `rc ${o.rc} without a report: ${(out + o.stderr.toString()).trim().slice(-300)}` };
  let rep: PieceReport;
  try { rep = JSON.parse(line.slice(PIECE_REPORT.length)) as PieceReport; } catch { return { state: 'unknown', why: 'invalid piece report' }; }
  if (!rep || !Number.isSafeInteger(rep.ran) || rep.ran < 0 || !Array.isArray(rep.failing)
    || !rep.failing.every(f => typeof f === 'string' && f.length > 0)) return { state: 'unknown', why: 'incomplete piece report' };
  if (rep.cut) return { state: 'unknown', why: rep.cut, failing: rep.failing };
  if (o.rc !== 0) return { state: 'unknown', why: `piece process rc ${o.rc}` };
  if (!rep.ran) return { state: 'unknown', why: 'empty piece report' };
  return rep.failing.length ? { state: 'fail', failing: rep.failing } : { state: 'ok' };
}

/** Only Bun's complete file headings are evidence; missing or truncated output is explicitly unknown. */
export function lastSuiteFile(stderr: string): string | undefined {
  return [...stderr.matchAll(/^(?:\.\/)?((?:src|test|scripts|apps)\/[^\r\n]+\.test\.(?:ts|tsx)):\r?\n/gmu)].at(-1)?.[1];
}
