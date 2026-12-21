import { existsSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { submitFailure } from '../../kit/failure-inbox/index.js';
import { writeJsonAtomic } from '../../kit/homeostasis/ledger.js';
import type { Receipt } from '../land-graph.js';
import { contentRed, TSC_STEP } from '../red-receipt.js';
import { dropQueueLine, queueDropFile, queueDropReader } from './queue-drop.js';

export interface Repair {
  pr: number;
  head: string;
  cls: string;
  core: string[];
}

export function receiptRepair(pr: number, head: string, r: Receipt): Repair | undefined {
  if (r.head !== head || r.reusedFrom || r.disagreeingGreenHost || !r.red) return;
  const failed = r.red.failed.filter(s => s.exit !== 0 && (s.name === TSC_STEP || s.name === 'focused') &&
    contentRed({ red: { failed: [s] }, focusedBaseline: r.focusedBaseline }));
  if (!failed.length) return;
  const core = failed.map(s => `${s.name} exit ${s.exit}`);
  if (failed.some(s => s.name === 'focused')) core.push(...(r.focusedBaseline?.newFailures ?? r.focused));
  try {
    const raw = JSON.parse(readFileSync(join(r.dir, 'receipt.json'), 'utf8'));
    if (raw.pr === pr && raw.head === head && typeof raw.failureTail === 'string') core.push(raw.failureTail);
  } catch { /* the measured steps still identify the failure */ }
  return { pr, head, cls: failed.some(s => s.name === TSC_STEP) ? 'tsc' : 'baseline-failing-focused', core };
}

export function submitRepair({ pr, head, cls, core }: Repair, root: string, now: number) {
  return submitFailure(core[0] || cls, { kind: 'pr', ref: String(pr), head, cls,
    evidence: JSON.stringify(core), by: 'TRAIN' }, root, now);
}

// Keep delivery durable across a busy conductor or a serve restart. Only the handoff retries.
export function regateRepairs(root: string, file: string, queue: Parameters<typeof dropQueueLine>[0],
  ledger: (event: Record<string, unknown>) => void, now: () => number) {
  const pending = file + '.repairs';
  const drops = queueDropReader(queueDropFile(file));
  async function deliver(path: string) {
    try {
      const { pr, head, cls, core }: Repair = JSON.parse(readFileSync(path, 'utf8'));
      const drop = drops().get(pr);
      if (drop?.head !== head || drop.by !== 'TRAIN') return;
      const row = await submitRepair({ pr, head, cls, core }, root, now());
      unlinkSync(path); // durable inbox owns retries from here
      ledger({ event: row.status !== 'new' ? 'train.repair-goal' : 'train.repair-pending', pr, head, id: row.goalId, cls, why: row.error });
    } catch (error) { ledger({ event: 'train.repair-pending', error: String(error) }); }
  }
  return {
    async flush() {
      if (existsSync(pending)) for (const name of readdirSync(pending)) if (name.endsWith('.json')) await deliver(join(pending, name));
    },
    async drop(repair: Repair) {
      const { pr, head, cls } = repair;
      try {
        if (!Number.isSafeInteger(pr) || pr <= 0 || !/^[a-f0-9]{40}$/.test(head)) throw Error('Invalid repair identity');
        const path = join(pending, `${pr}-${head}.json`);
        writeJsonAtomic(path, repair);
        const result = dropQueueLine(queue, queueDropFile(file), { pr, head, by: 'TRAIN', why: cls, current: true }, () => new Date(now()));
        if (!result) {
          ledger({ event: 'train.drop-busy', pr, head });
          return false;
        }
        ledger({ event: 'train.queue-drop', ...result.drop, removed: result.removed, kept: result.kept });
        await deliver(path);
        return true;
      } catch (error) { ledger({ event: 'train.drop-error', pr, head, error: String(error) }); return false; }
    },
  };
}
