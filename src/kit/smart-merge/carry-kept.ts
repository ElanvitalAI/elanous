// JUDGE-KEEPS-CARRY-ANSWERS — whether the receipt of one commit stands for another is a fact about two commits that never change
// (carryProof: main matters only through the merges between them). The judge asked git for it again in every round, for hundreds of
// pairs of landed pull requests (12-27: more than ten minutes of a round that was cut before it signed). Answers are kept in one file of
// lines; an answer that could not be read is not kept and is asked again.
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { carryProofAt, type CarryProof } from './delta.js';

const FILE = 'carry-answers.v1.jsonl';
const KEEP = 40_000; // not-policy: lines kept when the file is written anew; about 7 MB
const NAME = /^[0-9a-f]{12,40}$/u; // receipts name a head by 12 letters; such a name can become ambiguous later, never another commit
const settled = (p: CarryProof): boolean => p.ok || /^(old head is not an ancestor|own commit |PR-own change differs)/u.test(p.reason ?? '');
const books = new Map<string, Map<string, CarryProof>>();

function book(file: string): Map<string, CarryProof> {
  const open = books.get(file); if (open) return open;
  const rows = new Map<string, CarryProof>(); let lines = 0;
  try {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      if (!line) continue;
      lines++;
      try {
        const [from, to, ok, detail] = JSON.parse(line) as [string, string, boolean, string | number];
        if (NAME.test(from) && NAME.test(to)) rows.set(`${from} ${to}`, ok ? { ok: true, merges: Number(detail) || 0 } : { ok: false, reason: String(detail) });
      } catch { /* a cut line is asked again */ }
    }
    if (lines > KEEP) {
      const last = [...rows].slice(-KEEP / 2);
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, last.map(([key, p]) => `${JSON.stringify([...key.split(' '), p.ok, p.ok ? p.merges : p.reason])}\n`).join('')); renameSync(temp, file);
    }
  } catch { /* no file yet, or it cannot be read: every pair is asked */ }
  books.set(file, rows); return rows;
}

/** `carryProofAt`, answered from `home` when the same two commits were asked before. A disk that cannot be written only costs the keeping. */
export function carryProofKept(home: string, repo: string, oldHead: string, head: string, prove: typeof carryProofAt = carryProofAt): CarryProof {
  if (!NAME.test(oldHead) || !NAME.test(head)) return prove(repo, oldHead, head);
  const file = join(home, FILE), rows = book(file), key = `${oldHead} ${head}`, kept = rows.get(key);
  if (kept) return kept;
  const answer = prove(repo, oldHead, head);
  if (settled(answer)) {
    rows.set(key, answer);
    try { mkdirSync(dirname(file), { recursive: true }); appendFileSync(file, `${JSON.stringify([oldHead, head, answer.ok, answer.ok ? answer.merges : answer.reason])}\n`); } catch { /* asked again in the next process */ }
  }
  return answer;
}

/** Tests only: what a new process would see. */
export const forgetCarryBooks = (): void => books.clear();
