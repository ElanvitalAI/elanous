import { createHash, randomUUID } from 'node:crypto';
import { spawnElanous } from '../instance/spawn-elanous.js';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verbBodyMatrix } from './verb-body-matrix.js';

type Matrix = ReturnType<typeof verbBodyMatrix> & { generatedAt: string };
interface Summary { version: 1; generatedAt: string; refreshedAt?: string; standard: Matrix; byBody: Matrix }
const pathOf = (root: string) => join(root, '.verb-matrix-summary.json');
const digest = (s: string) => createHash('sha256').update(s).digest('hex');

/** Atomic publication: interrupted refreshes cannot replace the previous answer. */
export function refreshVerbMatrixSummary(root: string): void {
  const standard = verbBodyMatrix(root), byBody = verbBodyMatrix(root, true);
  const generatedAt = standard.generatedAt;
  const summary: Summary = { version: 1, generatedAt, refreshedAt: new Date().toISOString(), standard: { ...standard, generatedAt }, byBody: { ...byBody, generatedAt } };
  const file = pathOf(root), temp = `${file}.${randomUUID()}.tmp`;
  try {
    mkdirSync(root, { recursive: true });
    const payload = JSON.stringify(summary);
    writeFileSync(temp, JSON.stringify({ payload, digest: digest(payload) }));
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

export function readPublishedVerbMatrixSummary(root: string): Summary | undefined {
  try {
    const envelope = JSON.parse(readFileSync(pathOf(root), 'utf8'));
    if (typeof envelope.payload !== 'string' || digest(envelope.payload) !== envelope.digest) return undefined;
    const s = JSON.parse(envelope.payload) as Summary;
    if (s.version !== 1 || !Number.isFinite(Date.parse(s.generatedAt)) ||
      (s.refreshedAt !== undefined && !Number.isFinite(Date.parse(s.refreshedAt))) ||
      ![s.standard, s.byBody].every(m => m && m.generatedAt === s.generatedAt && Array.isArray(m.cells) &&
        Number.isSafeInteger(m.unreadable) && m.unreadable >= 0 && Number.isSafeInteger(m.rejected) && m.rejected >= 0)) return undefined;
    return s;
  } catch { return undefined; }
}

/** A reader never waits on a full ledger scan. Missing or old snapshots trigger a detached refresh. */
export function readVerbMatrixSummary(root: string): Summary | undefined {
  const summary = readPublishedVerbMatrixSummary(root);
  if (!summary || Date.now() - Date.parse(summary.refreshedAt ?? summary.generatedAt) >= 60_000) {
    try {
      const child = spawnElanous([root], {
        bin: join(import.meta.dir, 'verb-body-matrix-refresh.ts'),
        stateDir: root, detached: true, stdio: 'ignore', windowsHide: true,
      });
      child.on('error', () => {});
      child.unref();
    } catch { /* no snapshot remains explicitly unavailable; next query can retry */ }
  }
  return summary;
}
