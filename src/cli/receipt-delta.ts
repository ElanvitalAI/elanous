// RECEIPT-DELTA-CARRY-1 — classify the change since the receipt's measured head.
// An unreadable comparison never carries a receipt forward.
import { readFileSync } from "node:fs";
import { parse } from "yaml";

import { security4Hits } from '../judge-butler/done-when.js';
import { gitAt } from '../git-fs/smart-run.js';

export type ReceiptDeltaVerdict =
  | { verdict: 'preserve'; affectedChecks: string[] }
  | { verdict: 'delta'; parentHead: string; affectedChecks: string[] }
  | { verdict: 'full'; affectedChecks: string[] };

const sha = /^[0-9a-f]{40}$/iu;
const source = /^(?:src|scripts|test)\/.+\.(?:[cm]?[jt]sx?)$/u;

/** Compare a new head against the head covered by an existing receipt, not the current working tree. */
export function receiptDelta(repo: string, previousHead: string, head: string): ReceiptDeltaVerdict {
  const full: ReceiptDeltaVerdict = { verdict: 'full', affectedChecks: [] };
  if (!sha.test(previousHead) || !sha.test(head)) return full;
  const git = gitAt(repo);
  if (git(['merge-base', '--is-ancestor', previousHead, head]).status !== 0) return full;
  const changed = git(['diff', '--name-only', '-z', previousHead, head]);
  if (changed.status !== 0) return full;
  const files = changed.stdout.split('\0').filter(Boolean);
  if (files.every(file => file.startsWith('docs/') || file.endsWith('.md'))) {
    return { verdict: 'preserve', affectedChecks: [] };
  }
  if (files.length === 1 && /^\.rules\/reviews(?:\/|$)/u.test(files[0]!)) {
    const file = files[0]!;
    const before = git(['show', `${previousHead}:${file}`]);
    const after = git(['show', `${head}:${file}`]);
    if (before.status === 0 && after.status === 0 && before.stdout.endsWith('\n')
      && after.stdout.startsWith(before.stdout)
      && /^[^\n]+\n$/u.test(after.stdout.slice(before.stdout.length))) {
      return { verdict: 'preserve', affectedChecks: [] };
    }
  }
  if (files.length === 1 && source.test(files[0]!)) {
    const file = files[0]!;
    const checks = new Set<string>(['changed-tsc']);
    if (/\.test\.[cm]?[jt]sx?$/u.test(file)) {
      checks.add(file);
    } else {
      const sibling = file.replace(/(\.[cm]?[jt]sx?)$/u, '.test$1');
      if (git(['cat-file', '-e', `${head}:${sibling}`]).status === 0) checks.add(sibling);
    }
    return { verdict: 'delta', parentHead: previousHead, affectedChecks: [...checks] };
  }
  return full;
}

/** Select a bounded, additive-head delta. Renames, deletes and non-source
 * changes require the existing pregate. The remote runner expands the scope. */
export function planPregateDelta(repo: string, parentHead: string, head: string, limits = loadReceiptDeltaPolicy()): PregateDeltaPlan | null {
  if (!sha.test(parentHead) || !sha.test(head) || parentHead === head) return null;
  const git = gitAt(repo);
  if (git(['merge-base', '--is-ancestor', parentHead, head]).status !== 0) return null;
  const range = [parentHead, head];
  const names = git(['diff', '--no-ext-diff', '--no-renames', '--name-status', '-z', ...range]);
  const counts = git(['diff', '--no-ext-diff', '--numstat', '-z', ...range]);
  if (names.status !== 0 || counts.status !== 0) return null;
  const entries = names.stdout.split('\0').slice(0, -1);
  const files = entries.filter((_, i) => i % 2 === 1);
  if (!files.length || files.length > limits.max_files || entries.some((entry, i) =>
    i % 2 === 0 ? entry !== 'M' : !limits.source_prefixes.some(p => entry.startsWith(p)) ||
      !source.test(entry) || !/^[\w./-]+\.tsx?$/u.test(entry) || entry.endsWith('.d.ts') ||
      limits.full_prefixes.some(p => entry.startsWith(p)))) return null;
  let lines = 0;
  for (const row of counts.stdout.split('\0').filter(Boolean)) {
    const m = /^(\d+)\t(\d+)\t/u.exec(row);
    if (!m) return null;
    lines += Number(m[1]) + Number(m[2]);
  }
  if (lines > limits.max_lines || security4Hits(files).length) return null;
  const focused = files.map(file => /\.test\.tsx?$/u.test(file) ? file : file.replace(/(\.tsx?)$/u, '.test$1'))
    .filter(file => git(['cat-file', '-e', `${head}:${file}`]).status === 0);
  return { parentHead, files, focused: [...new Set(focused)] };
}

export interface PregateDeltaPlan { parentHead: string; files: string[]; focused: string[] }
interface DeltaPolicy {
  max_depth: number;
  max_files: number;
  max_lines: number;
  max_affected: number;
  source_prefixes: string[];
  full_prefixes: string[];
}
export function loadReceiptDeltaPolicy(): DeltaPolicy {
  const policy = parse(readFileSync(new URL('../../graphs/recipes/L-RECEIPT-DELTA.yaml', import.meta.url), 'utf8')).delta as DeltaPolicy;
  if (![policy.max_depth, policy.max_files, policy.max_lines, policy.max_affected].every(n => Number.isSafeInteger(n) && n > 0) ||
      ![policy.source_prefixes, policy.full_prefixes].every(paths => Array.isArray(paths) && paths.every(p => typeof p === 'string' && p.endsWith('/')))) {
    throw new Error('Invalid receipt delta policy');
  }
  return policy;
}

export interface PregateDeltaLink extends PregateDeltaPlan {
  parentLane: string;
  parentDigest: string;
  measuredMain: string;
}

export function greenPregateSteps(steps: unknown, ratchet = false): boolean {
  if (!Array.isArray(steps) || steps.some(step => !step || step.exit !== 0)) return false;
  const names = new Set(steps.map(step => step.name));
  return names.has('diff-check') && names.has('changed-tsc') && names.has('focused') && (!ratchet || names.has('ratchet'));
}
