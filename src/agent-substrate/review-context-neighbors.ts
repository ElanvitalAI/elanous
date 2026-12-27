import { isAbsolute, posix, relative, resolve } from 'node:path';
import { promptLimit } from './pr-review-prompt.js';
import type { ReviewVerdict } from './pr-review-result.js';
import { isReadOnlyReviewTool } from './review-channel.js';

export interface NeighborFilesSummary {
  neighborFilesCount: number;
  neighborFiles: string[];
  neighborFilesPolicyMin: number;
  shallowReview: boolean;
}

export interface AcpToolCallLike {
  kind?: unknown;
  title?: unknown;
  rawInput?: unknown;
  locations?: unknown;
  status?: unknown;
}

/** Policy minimum for files opened outside the changed-file set (`graphs/policies/pr-review-prompt.yaml`). */
export function minNeighborFilesPolicy(): number {
  return promptLimit('min_neighbor_files');
}

function normalizeSlash(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Normalize a file path to a clean repo-relative form when possible; return null for empty/escaping paths. */
export function normalizeReviewFilePath(raw: string, cwd?: string): string | null {
  const trimmed = raw.trim().replace(/^['"`]|['"`]$/g, '');
  if (!trimmed || trimmed === '.' || trimmed === '..') return null;
  const slashed = normalizeSlash(trimmed);
  let rel = slashed;
  if (cwd) {
    const absCwd = normalizeSlash(resolve(cwd));
    if (isAbsolute(trimmed) || slashed.startsWith('/')) {
      const absTarget = normalizeSlash(resolve(trimmed));
      const r = normalizeSlash(relative(absCwd, absTarget));
      if (!r || r === '.' || r.startsWith('../') || r === '..' || isAbsolute(r)) return null;
      rel = r;
    }
  }
  rel = posix.normalize(rel);
  if (!rel || rel === '.' || rel === '..' || rel.startsWith('../')) return null;
  return rel;
}

function extractPathsFromRawInput(rawInput: unknown): string[] {
  if (!rawInput || typeof rawInput !== 'object') return [];
  const rec = rawInput as Record<string, unknown>;
  const out: string[] = [];
  for (const key of ['file_path', 'filePath', 'path', 'file', 'target_file', 'targetFile']) {
    const value = rec[key];
    if (typeof value === 'string' && value.trim()) out.push(value.trim());
  }
  if (Array.isArray(rec.paths)) {
    for (const item of rec.paths) {
      if (typeof item === 'string' && item.trim()) out.push(item.trim());
    }
  }
  return out;
}

function extractPathFromTitle(title: string): string[] {
  const match = /^(?:Read|View|Open|Grep|Search)\s+(?:file\s*:?\s*)?([^\s]+)$/iu.exec(title.trim());
  const candidate = match?.[1];
  if (!candidate) return [];
  // Ignore generic labels like "Read file" where the token has neither slash nor extension.
  if (!/[/.\\]/u.test(candidate)) return [];
  return [candidate];
}

/** Extract opened file paths from an ACP tool call / permission request if it is a read-only tool. */
export function extractOpenedFilePathsFromToolCall(call: AcpToolCallLike, cwd?: string): string[] {
  const kind = typeof call.kind === 'string' ? call.kind : undefined;
  const title = typeof call.title === 'string' ? call.title : '';
  const status = typeof call.status === 'string' ? call.status : undefined;
  if (status === 'failed' || status === 'cancelled') return [];
  if (!isReadOnlyReviewTool(kind, title) && kind !== 'read' && kind !== 'search') return [];

  const candidates: string[] = [];
  if (Array.isArray(call.locations)) {
    for (const loc of call.locations) {
      if (loc && typeof loc === 'object' && typeof (loc as { path?: unknown }).path === 'string') {
        candidates.push((loc as { path: string }).path);
      }
    }
  }
  candidates.push(...extractPathsFromRawInput(call.rawInput));
  if (candidates.length === 0 && title) {
    candidates.push(...extractPathFromTitle(title));
  }

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const norm = normalizeReviewFilePath(raw, cwd);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      normalized.push(norm);
    }
  }
  return normalized;
}

/** Summarize files opened outside the changed-file set and mark passing reviews below policy minimum as shallow. */
export function summarizeNeighborFiles(input: {
  openedFiles: readonly string[];
  changedFiles: readonly string[];
  verdict?: ReviewVerdict | null;
  reviewed?: boolean;
  cwd?: string;
  policyMin?: number;
}): NeighborFilesSummary {
  const changedSet = new Set<string>();
  for (const file of input.changedFiles) {
    const norm = normalizeReviewFilePath(file, input.cwd);
    if (norm) changedSet.add(norm);
  }

  const neighborFiles: string[] = [];
  const seen = new Set<string>();
  for (const file of input.openedFiles) {
    const norm = normalizeReviewFilePath(file, input.cwd);
    if (!norm || changedSet.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    neighborFiles.push(norm);
  }

  const neighborFilesPolicyMin = input.policyMin ?? minNeighborFilesPolicy();
  const neighborFilesCount = neighborFiles.length;
  const shallowReview = input.reviewed === true && input.verdict === 'pass' && neighborFilesCount < neighborFilesPolicyMin;
  return {
    neighborFilesCount,
    neighborFiles,
    neighborFilesPolicyMin,
    shallowReview,
  };
}

/** Render the neighbor-file summary line for the CLI results screen (English user-facing string). */
export function renderNeighborFilesStatus(summary: NeighborFilesSummary): string {
  const list = summary.neighborFiles.length ? summary.neighborFiles.join(', ') : '(none)';
  const shallow = summary.shallowReview
    ? ` — shallow review (opened ${summary.neighborFilesCount} < policy min ${summary.neighborFilesPolicyMin})`
    : '';
  return `Neighbor files opened outside diff: ${summary.neighborFilesCount} (${list})${shallow}`;
}

/** Render neighbor-file status from a saved/enriched review JSON record when fields are present. */
export function renderNeighborFilesStatusFromRecord(row: Record<string, unknown>): string | null {
  if (typeof row.neighborFilesCount !== 'number') return null;
  const neighborFiles = Array.isArray(row.neighborFiles)
    ? row.neighborFiles.filter((f): f is string => typeof f === 'string')
    : [];
  const neighborFilesPolicyMin = typeof row.neighborFilesPolicyMin === 'number'
    ? row.neighborFilesPolicyMin
    : minNeighborFilesPolicy();
  const shallowReview = row.shallowReview === true;
  return renderNeighborFilesStatus({
    neighborFilesCount: row.neighborFilesCount,
    neighborFiles,
    neighborFilesPolicyMin,
    shallowReview,
  });
}
