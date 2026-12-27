import { screenLedgerPolicy } from './screen-ledger-policy.js';
import { redactSecretText } from '../debug/secret-redaction.js';
// Observation: durable acknowledged-prefix counts; no captured frames or typed values.
// Basis: the same run, request and ordered command prefix. Recovery: uncertain input
// or a changed prefix requires inspection; an explicit resume never replays that prefix.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { effectiveInstanceRoot } from '../instance/resolve.js';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
interface Checkpoint { identity: string; completed: string[]; prefix: string[]; pending: boolean; done: boolean }

export function openTaskCheckpoint(root: string | undefined, identity: readonly unknown[], resume: boolean) {
  const dir = join(root ?? effectiveInstanceRoot(), 'computer-use', 'checkpoints');
  const id = digest(identity);
  const file = join(dir, id + '.json');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = file + '.lock';
  // A crashed owner leaves a lock for inspection, never an automatic duplicate delivery.
  mkdirSync(lock);
  try {
    let state: Checkpoint;
    try {
      state = JSON.parse(readFileSync(file, 'utf8'));
      if (state.identity !== id || !Array.isArray(state.completed)
        || !Array.isArray(state.prefix) || state.prefix.length !== state.completed.length
        || !state.prefix.every(s => typeof s === 'string')
        || !state.completed.every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s))
        || typeof state.pending !== 'boolean' || typeof state.done !== 'boolean') throw Error('Invalid checkpoint');
      if (!resume || state.pending) throw Error('Inspect the existing screen task before continuing');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      if (resume) throw Error('No matching screen task checkpoint');
      state = { identity: id, completed: [], prefix: [], pending: false, done: false };
    }
    const save = () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file + '.tmp', JSON.stringify(state) + '\n', { mode: 0o600 });
      renameSync(file + '.tmp', file);
    };
    save();
    const count = state.completed.length;
    return {
      count, prefix: [...state.prefix], done: state.done,
      completedPrefix: () => [...state.prefix],
      cancelPending() { state.pending = false; save(); },
      matches: (index: number, line: string) => state.completed[index] === digest(line) || state.prefix[index] === line,
      begin() { state.pending = true; save(); },
      acknowledge(line: string) {
        state.completed.push(digest(line));
        const verb = line.trim().split(/\s+/, 1)[0]!;
        state.prefix.push(screenLedgerPolicy.typeVerbs.some(v => v.toLowerCase() === verb.toLowerCase())
          ? `${verb} [redacted]` : redactSecretText(line));
        state.pending = false;
        save();
      },
      finish() { state.done = true; save(); },
      close() { rmdirSync(lock); },
    };
  } catch (error) { rmdirSync(lock); throw error; }
}
