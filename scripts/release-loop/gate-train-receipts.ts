import { standsAcrossMain } from '../../src/kit/receipt-carry/across-main.js';
/** Safe test carry from passed host-regate receipts into a release cut. */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { gateAssignableTestsAtCommit } from './gate-baseline-receipt.js';
import { gitClosureTree, testsReachingChanged } from './gate-closure.js';
import { changedFilesBetween } from './gate-partial.js';
import { gateReceiptSelfKey, loadGateReceipts, type GateReceipt } from '../../src/self-implement/gate-receipt-registry.js';
import { gitAt } from '../../src/git-fs/smart-run.js';
import { SPAWN_SYNC_MAX_BUFFER } from '../../src/util/spawn-sync-output.js';

const SHA = /^[0-9a-f]{40}$/i;
const TEST = /^(?:[\w.-]+\/)*[\w.-]+\.test\.(?:tsx?|jsx?|mts|cts)$/;
const INERT = /\.(?:md|mdx|txt)$/i;

function git(repo: string, args: string[]): string | null {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  return result.status === 0 && !result.error ? result.stdout.trim() : null;
}

function ancestor(repo: string, base: string, head: string): boolean {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: repo, maxBuffer: SPAWN_SYNC_MAX_BUFFER });
  return result.status === 0 && !result.error;
}

function blob(repo: string, commit: string, file: string): string | null {
  return git(repo, ['rev-parse', `${commit}:${file}`]);
}

function candidateTests(tree: ReturnType<typeof gitClosureTree>, receipt: GateReceipt): string[] {
  // The registry stores the changed-file radius, not the expanded importer/neighbor list that the
  // host gate selected. Only changed test files are certainly in that measurement; never infer
  // pass evidence for siblings or importers that the receipt did not persist explicitly.
  return [...new Set(receipt.radiusFiles.filter((file) => TEST.test(file) && tree.files.includes(file)))].sort();
}

export interface GateTrainReceiptPlan {
  priorCommit: string;
  files: string[];
  carriedFiles: string[];
  totalFiles: number;
  reasons: string[];
  reasonCounts: Record<string, number>;
  planReasons: string[];
  receipts: string[];
}

/** Missing/invalid evidence only reduces carry; it never makes a gate pass. */
export function planGateTrainReceiptCarry(input: {
  repo: string;
  commit: string;
  receiptPath: string;
  bunVersion: string;
  lockfileHash: string;
  envFingerprint: string;
}): GateTrainReceiptPlan | null {
  if (!SHA.test(input.commit) || !input.bunVersion || !input.lockfileHash || !/^[0-9a-f]{64}$/i.test(input.envFingerprint)) return null;
  const tests = gateAssignableTestsAtCommit(input.repo, input.commit);
  if (!tests?.length) return null;
  const receipts = Object.values(loadGateReceipts(input.receiptPath));
  const currentTree = gitClosureTree(input.repo, input.commit);
  const carried = new Set<string>();
  const accepted: GateReceipt[] = [];
  const reasonCounts = new Map<string, number>();
  const recordReason = (reason: string) => reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
  const changedByBase = new Map<string, string[]>();

  for (const receipt of receipts) {
    if (receipt.verdict !== 'passed' || gateReceiptSelfKey(receipt) !== receipt.key) { recordReason('invalid-or-non-passing receipt'); continue; }
    if (!receipt.checks.some((check) => check === 'test-interference:with-neighbours' || check === 'test-interference:changed-only')) {
      recordReason('receipt lacks passing test-interference check'); continue;
    }
    if (receipt.bunVersion !== input.bunVersion || receipt.lockfileHash !== input.lockfileHash
      || receipt.envFingerprint !== input.envFingerprint) { recordReason('bun/lockfile/environment differs'); continue; }
    if (!ancestor(input.repo, receipt.baseCommit, input.commit)) { recordReason('receipt base is not an ancestor of cut'); continue; }
    if (receipt.radiusFiles.some((file) => !currentTree.files.includes(file)
      || blob(input.repo, receipt.headCommit, file) !== blob(input.repo, input.commit, file))) {
      recordReason('receipt radius changed or missing at cut'); continue;
    }
    let measuredChanges: string[];
    try { measuredChanges = changedFilesBetween(input.repo, receipt.baseCommit, receipt.headCommit); }
    catch { recordReason('receipt base-to-head diff unavailable'); continue; }
    if (measuredChanges.some((file) => !receipt.radiusFiles.includes(file))) {
      recordReason('receipt radius does not cover base-to-head changes'); continue;
    }
    const candidates = candidateTests(currentTree, receipt);
    if (!candidates?.length) { recordReason('receipt test radius is empty or opaque'); continue; }

    let changed: string[];
    try {
      changed = changedByBase.get(receipt.baseCommit) ?? changedFilesBetween(input.repo, receipt.baseCommit, input.commit);
      changedByBase.set(receipt.baseCommit, changed);
    } catch { recordReason('cut diff from receipt base unavailable'); continue; }
    const outside = changed.filter((file) => !receipt.radiusFiles.includes(file) && !INERT.test(file));
    const nonCodeOutside = outside.find((file) => !/\.(?:[cm]?[jt]sx?)$/.test(file));
    if (nonCodeOutside) {
      recordReason(`non-code release input changed outside receipt radius: ${nonCodeOutside}`); continue;
    }
    let safeCandidates = candidates;
    if (outside.length) {
      const affected = testsReachingChanged(currentTree, outside, candidates);
      if (!affected.ok) { recordReason('cut import closure opaque'); continue; }
      const affectedSet = new Set(affected.tests);
      safeCandidates = candidates.filter((test) => !affectedSet.has(test));
      if (!safeCandidates.length) { recordReason('merge-skew changes reach every receipt test'); continue; }
    }
    for (const test of safeCandidates) carried.add(test);
    accepted.push(receipt);
  }

  const noCarry = (reason: string): GateTrainReceiptPlan => ({
    priorCommit: accepted[0]?.baseCommit ?? input.commit, files: [...tests], carriedFiles: [], totalFiles: tests.length,
    reasons: [...new Set([...reasonCounts.keys(), ...(reason === 'no safe receipt coverage' && reasonCounts.size ? [] : [reason])])].sort(),
    reasonCounts: Object.fromEntries([...reasonCounts.entries()].sort(([a], [b]) => a.localeCompare(b))),
    planReasons: [reason], receipts: accepted.map((receipt) => receipt.key).sort(),
  });
  if (!carried.size || !accepted.length) return noCarry(receipts.length ? 'no safe receipt coverage' : 'gate receipt registry empty');
  const selected = tests.filter((file) => !carried.has(file));
  // The caller falls back to a full sweep rather than skipping all test Pods.
  if (!selected.length) return noCarry('all tests carried; keep at least one measured sweep');
  const latest = [...accepted].sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0]!;
  return { priorCommit: latest.baseCommit, files: selected, carriedFiles: [...carried].sort(), totalFiles: tests.length,
    reasons: [...reasonCounts.keys()].sort(), reasonCounts: Object.fromEntries([...reasonCounts.entries()].sort(([a], [b]) => a.localeCompare(b))),
    planReasons: [], receipts: accepted.map((receipt) => receipt.key).sort() };
}

export function gateReceiptRegistryPath(repo: string): string | null {
  const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return common ? join(common, 'elanous-host-regate', 'gate-receipts.json') : null;
}

/** Compare the two PR-owned patches against their respective main merge bases. */
export function classifyTrainPregateCarry(input: {
  repo: string; main: string; receiptHead: string; head: string; focused: readonly string[];
}): { kind: 'same' | 'outside' | 'regate'; why: string } {
  const { repo, main, receiptHead, head, focused } = input;
  const unmeasured = { kind: 'regate', why: 'PR-owned diff or focused dependency closure unreadable' } as const;
  if (![receiptHead, head].every(sha => SHA.test(sha))) return unmeasured;
  const run = gitAt(repo);
  const read = (args: string[]) => {
    const result = run(args);
    return result.status === 0 ? result.stdout : null;
  };
  const tip = read(['rev-parse', '--verify', main])?.trim();
  if (!tip) return unmeasured;
  const oldBase = read(['merge-base', tip, receiptHead])?.trim();
  const base = read(['merge-base', tip, head])?.trim();
  if (!oldBase || !base) return unmeasured;

  const patches = (from: string, to: string) => {
    const names = read(['diff', '--name-only', '--no-renames', '-z', from, to]);
    if (names === null) return null;
    const result = new Map<string, string>();
    for (const file of names.split('\0').filter(Boolean)) {
      const diff = read(['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
        '--no-renames', '--binary', '--full-index', '--unified=0', from, to, '--', file]);
      if (!diff) return null;
      // Preserve binary identities and mode changes. Text line offsets can move when main is merged.
      const isText = diff.includes('\n@@ ');
      const text = isText ? diff.replace(/^index .*\n/mu, '') : diff;
      result.set(file, isText && oldBase !== base
        ? text.replace(/^@@ -\d+(,\d+)? \+\d+(,\d+)? @@.*$/gmu, '@@$1:$2@@') : text);
    }
    return result;
  };

  const old = patches(oldBase, receiptHead);
  const current = patches(base, head);
  if (!old || !current) return unmeasured;
  const changed = [...new Set([...old.keys(), ...current.keys()])].filter(file => old.get(file) !== current.get(file));
  if (!standsAcrossMain(run, 'pregate-green', receiptHead, tip).stands)
    return { kind: 'regate', why: 'Main impact requires a fresh pregate' };
  if (!changed.length) return { kind: 'same', why: 'same PR-owned diff across main merge bases' };
  // Include changes inherited from main when measuring the focused scope. Configuration, binaries
  // and other inputs that the static import graph cannot reason about require a fresh pregate.
  const treeDiff = read(['diff', '--name-only', '--no-renames', '-z', receiptHead, head]);
  if (treeDiff === null) return unmeasured;
  const inputs = [...new Set([...changed, ...treeDiff.split('\0').filter(Boolean)])];
  if (!focused.length || inputs.some(file => !/\.(?:[cm]?[jt]sx?)$/u.test(file) && !INERT.test(file))) return unmeasured;
  try {
    for (const commit of [receiptHead, head]) {
      const tree = gitClosureTree(repo, commit);
      if (focused.some(file => !tree.files.includes(file))) return unmeasured;
      const affected = testsReachingChanged(tree, inputs, focused);
      if (!affected.ok) return unmeasured;
      if (affected.tests.length) return { kind: 'regate', why: `changed inputs reach focused tests: ${affected.tests.join(', ')}` };
    }
  } catch { return unmeasured; }
  return { kind: 'outside', why: `PR changes outside focused test dependencies: ${changed.join(', ')}` };
}
