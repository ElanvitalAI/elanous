// CHILD-HARNESS-BATCH-REMOTE-SPAWN-6 — the receipt a placed worker batch prints back over ssh, held on HQ.
// S: liveBatchRemote read the worker's `eln fleet batch --json` stdout through a 16 MiB capture cap.
// C: a larger receipt (a child that printed its whole log as the summary) made the capture reject; the batch read that as a lost
//    host, held the claim one lease and re-ran the same goal on the next worker — a finished result became two wasted runs.
// Q: how does a remote result above the inline limit reach HQ intact?
// A: past remote-universe.yaml batch_result.inline_max_mb the receipt is written byte-exact under the nexus root and the envelope
//    carries artifactPath with a short summary (the artifact line ⊕ the receipt's last line, so CHILD_RESULT still parses).
// 세 얼굴: 관측 = the envelope's artifactPath ⊕ its first summary line (byte count · path) ·
//          판단 근거 = batch_result.{inline_max_mb, artifact_max_mb} against the bytes read ·
//          수복과 인계 = a receipt past artifact_max_mb or one that does not parse is removed and fails the goal without redispatch ·
//          result directories older than artifact_keep_h are swept when the next receipt spills.
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BatchEnvelope } from './fleet-batch.js';
import { nexusRootDir } from '../nexus/paths.js';

export interface ResultSpillLimits {
  readonly inlineMaxBytes: number;
  readonly artifactMaxBytes: number;
  readonly artifactKeepMs: number;
  readonly artifactRoot: string;
}

/** One receipt's stdout: in memory up to the inline limit, then the whole of it in `<root>/result-*\/receipt.json`. */
export interface ResultSpill {
  /** Takes one stdout chunk · throws past the artifact cap (the caller stops the child). */
  write(chunk: Buffer): void;
  readonly bytes: number;
  /** Set once the receipt left memory. */
  readonly path: string | null;
  /** The write that threw was the artifact cap. */
  readonly refused: boolean;
  text(): string;
  /** Removes the artifact (a failed or lost run keeps nothing). */
  discard(): void;
}

const RESULT_PREFIX = 'result-';

/** Production root: the HQ's own nexus root (a test or sim universe resolves its own). */
export const defaultArtifactRoot = (artifactDir: string): string => join(nexusRootDir(), artifactDir);

function sweep(root: string, keepMs: number, now: number): void {
  for (const name of readdirSync(root)) {
    if (!name.startsWith(RESULT_PREFIX)) continue;
    const dir = join(root, name);
    try { if (now - statSync(dir).mtimeMs > keepMs) rmSync(dir, { recursive: true, force: true }); } catch { /* raced by another sweep */ }
  }
}

export function createResultSpill(limits: ResultSpillLimits, now: () => number = Date.now): ResultSpill {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let dir: string | null = null;
  let path: string | null = null;
  let refused = false;
  return {
    get bytes() { return bytes; },
    get path() { return path; },
    get refused() { return refused; },
    write(chunk) {
      bytes += chunk.length;
      if (bytes > limits.artifactMaxBytes) {
        refused = true;
        throw new Error(`remote receipt exceeded the ${limits.artifactMaxBytes}-byte artifact cap — refused`);
      }
      if (!path && bytes > limits.inlineMaxBytes) {
        mkdirSync(limits.artifactRoot, { recursive: true, mode: 0o700 });
        sweep(limits.artifactRoot, limits.artifactKeepMs, now());
        dir = mkdtempSync(join(limits.artifactRoot, RESULT_PREFIX));
        path = join(dir, 'receipt.json');
        writeFileSync(path, Buffer.concat(chunks), { mode: 0o600, flag: 'wx' });
        chunks.length = 0;
      }
      if (path) appendFileSync(path, chunk);
      else chunks.push(chunk);
    },
    text() { return path ? readFileSync(path, 'utf8') : Buffer.concat(chunks).toString('utf8'); },
    discard() {
      if (dir) rmSync(dir, { recursive: true, force: true });
      dir = null;
      path = null;
    },
  };
}

/** The HQ envelope of a spilled receipt: artifactPath ⊕ a two-line summary — the artifact line, then the receipt's last line
 *  (capped at `tailChars`), so a CHILD_RESULT or salvaged-PR line still reads as the last line. */
export function spilledEnvelope(envelope: BatchEnvelope, spill: Pick<ResultSpill, 'bytes' | 'path'>, inlineMaxBytes: number, tailChars: number): BatchEnvelope {
  const text = envelope.summary.trimEnd();
  const last = text.slice(text.lastIndexOf('\n') + 1).trim().slice(-tailChars);
  return {
    ...envelope,
    artifactPath: spill.path!,
    summary: `remote receipt (${spill.bytes} bytes) exceeded the ${inlineMaxBytes}-byte inline limit · artifact ${spill.path}${last ? `\n${last}` : ''}`,
  };
}
