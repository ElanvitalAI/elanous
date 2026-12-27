import { resolve } from 'node:path';
import { withRunWriteLock } from './runner/state-store.js';
import { readPublishedVerbMatrixSummary, refreshVerbMatrixSummary } from './verb-body-matrix-summary.js';
import { startedHere } from '../version/node-script.js';

if (startedHere(import.meta)) {
  const root = process.argv[2];
  if (!root) throw new Error('verb matrix refresh needs a state root');
  withRunWriteLock(resolve(root, '.verb-matrix-refresh'), () => {
    const summary = readPublishedVerbMatrixSummary(resolve(root));
    if (!summary || Date.now() - Date.parse(summary.refreshedAt ?? summary.generatedAt) >= 60_000) refreshVerbMatrixSummary(resolve(root));
  });
}
