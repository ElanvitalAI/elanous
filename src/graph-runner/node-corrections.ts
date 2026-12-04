// GRAPH-NODE-CORRECTIONS (0.4.12 P1):
// Per-run append-only `corrections.jsonl` reader/writer drained at graph node boundaries,
// plus durable resume-with-correction injection for both cmd/bash contexts and LLM prompt nodes.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { dirname } from 'node:path';

export type GraphCorrectionSource = 'file' | 'resume';

export interface GraphNodeCorrection {
  readonly id: string;
  readonly seq: number;
  readonly text: string;
  readonly source: GraphCorrectionSource;
  readonly nodeId?: string;
  readonly author?: string;
  readonly createdAt: string;
}

export interface AppliedNodeCorrectionRecord {
  readonly id: string;
  readonly seq: number;
  readonly text: string;
  readonly source: GraphCorrectionSource;
  readonly appliedAtNodeId: string;
  readonly appliedAt: string;
  readonly author?: string;
}

/** Canonical per-run corrections JSONL ledger co-located with the run state file (`<statePath>.corrections.jsonl`). */
export function graphRunCorrectionsPath(statePath: string): string {
  return `${statePath}.corrections.jsonl`;
}

/** Appends one correction record to `corrections.jsonl` with 0600 permissions. */
export function appendGraphCorrection(
  correctionsPath: string,
  input: {
    readonly text: string;
    readonly source?: GraphCorrectionSource;
    readonly nodeId?: string;
    readonly author?: string;
    readonly createdAt?: string;
    readonly id?: string;
  },
): GraphNodeCorrection {
  const text = input.text.trim();
  if (!text) throw new Error('correction text must be non-empty');
  mkdirSync(dirname(correctionsPath), { recursive: true });
  const existingCount = readGraphCorrections(correctionsPath).length;
  const record: GraphNodeCorrection = {
    id: input.id?.trim() || randomUUID(),
    seq: existingCount + 1,
    text,
    source: input.source ?? 'file',
    ...(input.nodeId?.trim() ? { nodeId: input.nodeId.trim() } : {}),
    ...(input.author?.trim() ? { author: input.author.trim() } : {}),
    createdAt: input.createdAt ?? new Date().toISOString(),
  };
  appendFileSync(correctionsPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  return record;
}

/** Reads valid correction records from `corrections.jsonl` (missing file -> []; malformed lines skipped safely). */
export function readGraphCorrections(correctionsPath: string): GraphNodeCorrection[] {
  if (!existsSync(correctionsPath)) return [];
  const raw = readFileSync(correctionsPath, 'utf8');
  const out: GraphNodeCorrection[] = [];
  const lines = raw.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const row = parsed as Record<string, unknown>;
    const text = typeof row.text === 'string' ? row.text.trim() : '';
    if (!text) continue;
    const seq = typeof row.seq === 'number' && Number.isInteger(row.seq) && row.seq >= 1 ? row.seq : i + 1;
    const id = typeof row.id === 'string' && row.id.trim()
      ? row.id.trim()
      : `line-${i + 1}-${createHash('sha256').update(line).digest('hex').slice(0, 12)}`;
    const source: GraphCorrectionSource = row.source === 'resume' ? 'resume' : 'file';
    const nodeId = typeof row.nodeId === 'string' && row.nodeId.trim() ? row.nodeId.trim() : undefined;
    const author = typeof row.author === 'string' && row.author.trim() ? row.author.trim() : undefined;
    const createdAt = typeof row.createdAt === 'string' && row.createdAt.trim() ? row.createdAt.trim() : '';
    out.push({
      id,
      seq,
      text,
      source,
      ...(nodeId ? { nodeId } : {}),
      ...(author ? { author } : {}),
      createdAt,
    });
  }
  return out;
}

/** Drains unapplied corrections from `corrections.jsonl` eligible at `nextNodeId` boundary. */
export function drainPendingNodeCorrections(
  correctionsPath: string,
  alreadyAppliedIds: ReadonlySet<string>,
  nextNodeId: string,
): GraphNodeCorrection[] {
  const all = readGraphCorrections(correctionsPath);
  return all.filter((entry) => {
    if (alreadyAppliedIds.has(entry.id)) return false;
    if (entry.nodeId && entry.nodeId !== nextNodeId) return false;
    return true;
  });
}

/** Formats active node corrections into a concise prompt block for LLM/prompt nodes. */
export function formatNodeCorrectionsPromptBlock(
  corrections: ReadonlyArray<Pick<AppliedNodeCorrectionRecord, 'text' | 'source' | 'appliedAtNodeId'>>,
): string {
  if (corrections.length === 0) return '';
  const lines = corrections.map((c, idx) => `${idx + 1}. [${c.source}@${c.appliedAtNodeId}] ${c.text}`);
  return `\n\n[Operator Corrections]\n${lines.join('\n')}`;
}
