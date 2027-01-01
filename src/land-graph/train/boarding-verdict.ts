// TRAIN-CULPRIT-REBOARD-AFTER-HANDOFF — replay both shared books even on a cold start.
// The queue is PR|note, with no per-line clock on legacy and automatic retries. Never
// infer a fresh admission from a file mtime (another PR can rewrite the entire queue).
import { readJsonlTail, type JsonlTailState } from '../../kit/incremental-tail/index.js';
import { queueDropFile as queueDropPath } from './queue-drop-path.js'; import { queueDropFile as queueDropMainFile } from './queue-drop-file.js';
import type { TrainReservations } from './upgrade-handoff.js';

interface Fact { pr: number; head: string; at: number }
export interface BoardingIdentity { head: string; queuedAt?: number }
export type BoardingVerdicts = () => (pr: number, car: BoardingIdentity) => string | undefined;

export function boardingIdentity(head: string, note?: string): BoardingIdentity {
  const stamp = note?.match(/(?:^|\s)(?:queuedAt|at)=([^\s]+)/)?.[1];
  return stamp ? { head, queuedAt: Date.parse(stamp) } : { head };
}

function book(file: string, culprit: boolean) {
  let cursor: JsonlTailState<Fact> | null = null;
  const index = new Map<number, Fact[]>();
  const decode = (line: string): Fact | null => {
    if (culprit && !line.includes('"train.culprit"')) return null;
    try {
      const r = JSON.parse(line);
      if (culprit && r.event !== 'train.culprit') return null;
      if (!Number.isSafeInteger(r.pr) || typeof r.head !== 'string' || !/^[a-f0-9]{12,40}$/i.test(r.head)) return null;
      return { pr: r.pr, head: r.head.toLowerCase(), at: Date.parse(r.at) };
    } catch { return null; } // torn row
  };
  return () => {
    const next = readJsonlTail(file, cursor, { decode, decodeTrailing: decode });
    cursor = next.state;
    if (next.kind === 'full' || next.kind === 'missing') index.clear();
    for (const row of next.rows.slice(next.rows.length - next.added)) {
      const rows = index.get(row.pr) ?? [];
      rows.push(row);
      index.set(row.pr, rows);
    }
    return (pr: number, car: BoardingIdentity) => {
      const head = car.head.toLowerCase();
      return index.get(pr)?.some(r => (head.startsWith(r.head) || r.head.startsWith(head))
        && !(car.queuedAt !== undefined && car.queuedAt > r.at));
    };
  };
}

export function boardingVerdicts(ledger: string, queue: string): BoardingVerdicts {
  const culprits = book(ledger, true);
  const drops = book(queueDropPath(queue), false);
  const mainDrops = book(queueDropMainFile(queue), false);
  return () => {
    const culprit = culprits();
    const dropped = drops();
    const mainDropped = mainDrops();
    return (pr, car) => culprit(pr, car) ? 'culprit' : dropped(pr, car) || mainDropped(pr, car) ? 'dropped' : undefined;
  };
}

// Keep file locks until the retiring run releases them. A PR number alone (old
// worker protocol) cannot prove a head match, so keep that reservation until drain.
export function remainingReservations(r: TrainReservations, read?: BoardingVerdicts): TrainReservations {
  if (!r.prs.length) return { files: r.files, prs: [] };
  if (!read || !r.identities) return r;
  const identities = r.identities;
  let blocked: ReturnType<BoardingVerdicts>;
  try { blocked = read(); }
  catch { return r; } // keep locks on I/O failure; the pick logs the failure and defers
  const prs = r.prs.filter(pr => !identities[pr] || !blocked(pr, identities[pr]));
  if (!prs.length) return { files: r.files, prs };
  return { files: r.files, prs, identities: Object.fromEntries(prs.map(pr => [pr, identities[pr]])) };
}
