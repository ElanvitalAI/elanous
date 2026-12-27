import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { carrierLock } from '../fleet-conductor/lend-chunk.js';
import { nextStep, type StepHistory, type StepPolicy } from './green-steps.js';

type Book = { step: number; changedAt: number; lowered: string[] };
export function advanceStep(root: string, input: StepHistory, now: number, policy: StepPolicy): ReturnType<typeof nextStep> {
  const dir = join(root, 'green-command-step'); mkdirSync(dir, { recursive: true });
  const unlock = carrierLock(dir); if (!unlock) throw Error('step book is busy');
  try {
    const file = join(dir, 'book.json'); let book: Book;
    try { book = JSON.parse(readFileSync(file, 'utf8')) as Book; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; book = { step: input.step, changedAt: input.changedAt, lowered: [...input.lowered] }; }
    const history = { ...input, step: book.step, changedAt: book.changedAt, lowered: book.lowered };
    const result = nextStep(history, now, policy);
    if (result.move === 'down') {
      const bad = history.outcomes.find(o => o.endedAt <= now && o.false.length && !book.lowered.includes(o.batch));
      const loss = history.lost.find(l => l.at <= now && l.total > 0 && l.gone * 2 >= l.total && !book.lowered.includes(l.id));
      const id = bad?.batch ?? loss?.id; if (!id) throw Error('step down has no event');
      book.lowered.push(id); book.step = result.step; book.changedAt = now;
    } else if (result.move === 'up') { book.step = result.step; book.changedAt = now; }
    const temp = `${file}.${process.pid}.tmp`; writeFileSync(temp, JSON.stringify(book)); renameSync(temp, file);
    return result;
  } finally { unlock(); }
}
