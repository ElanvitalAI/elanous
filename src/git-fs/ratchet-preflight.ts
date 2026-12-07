import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { exempt as exemptHostFile, newHostLiterals } from '../../scripts/ratchets/host-literals-new.js';
import {
  growth as growthLlmCatalog,
  readBaseline as readLlmCatalogBaseline,
  scanRepo as scanLlmCatalog,
} from '../../scripts/ratchets/llm-catalog-literals.js';
import {
  KINDS as RESOURCE_KINDS,
  growth as growthResourceFacts,
  readBaseline as readResourceFactsBaseline,
  scanRepo as scanResourceFacts,
  type Counts as ResourceCounts,
} from '../../scripts/ratchets/resource-facts-literals.js';

export interface RatchetPreflightResult {
  readonly ok: boolean;
  readonly repoRoot: string;
  readonly violations: readonly string[];
  readonly message?: string;
}

function resolveDiffMergeBase(repoRoot: string, explicitBase?: string): string | undefined {
  const candidates = explicitBase
    ? [explicitBase]
    : [process.env.RATCHET_BASE_REF, 'origin/main', 'main'].filter((v): v is string => Boolean(v && v.trim()));
  for (const ref of candidates) {
    try {
      const sha = execFileSync('git', ['merge-base', ref, 'HEAD'], { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (sha) return sha;
    } catch { /* Try next candidate base ref. */ }
  }
  return undefined;
}

function collectUntrackedHostDiff(repoRoot: string): string {
  let raw = '';
  try {
    raw = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '--', 'src/', 'graphs/'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return '';
  }
  const chunks: string[] = [];
  for (const rel of raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)) {
    const normalized = rel.replace(/\\/g, '/');
    if (exemptHostFile(normalized)) continue;
    try {
      const body = readFileSync(join(repoRoot, rel), 'utf8');
      chunks.push(`+++ b/${normalized}`);
      for (const line of body.split(/\r?\n/)) {
        chunks.push(`+${line}`);
      }
    } catch { /* Ignore unreadable untracked entries. */ }
  }
  return chunks.join('\n');
}

function checkHostLiterals(repoRoot: string, baseRef?: string): string[] {
  const mergeBase = resolveDiffMergeBase(repoRoot, baseRef);
  let diff = '';
  if (mergeBase) {
    try {
      diff = execFileSync('git', ['diff', '--unified=0', '--no-color', '--no-ext-diff', mergeBase, '--', 'src/', 'graphs/'], {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      diff = '';
    }
  }
  const untrackedDiff = collectUntrackedHostDiff(repoRoot);
  const combinedDiff = untrackedDiff ? `${diff}\n${untrackedDiff}` : diff;
  if (!combinedDiff.trim()) return [];
  return newHostLiterals(combinedDiff).map((hit) => `[host] ${hit.file}: ${hit.line}`);
}

function checkLlmCatalogLiterals(repoRoot: string): string[] {
  const baselinePath = join(repoRoot, 'scripts/ratchets/llm-catalog-literals.baseline.json');
  const baseCounts = existsSync(baselinePath) ? readLlmCatalogBaseline(baselinePath).counts : {};
  const nowCounts = scanLlmCatalog(repoRoot);
  return growthLlmCatalog(nowCounts, baseCounts).map((entry) => `[model] ${entry}`);
}

function emptyResourceCounts(): ResourceCounts {
  return Object.fromEntries(RESOURCE_KINDS.map((k) => [k, {}])) as ResourceCounts;
}

function checkResourceFactsLiterals(repoRoot: string): string[] {
  const baselinePath = join(repoRoot, 'scripts/ratchets/resource-facts-literals.baseline.json');
  const baseCounts: ResourceCounts = existsSync(baselinePath) ? readResourceFactsBaseline(baselinePath) : emptyResourceCounts();
  const nowCounts = scanResourceFacts(repoRoot);
  return growthResourceFacts(nowCounts, baseCounts).map((entry) => `[resource] ${entry}`);
}

/**
 * Run working-tree ratchet-preflight for hardcoded host, model, and resource literals
 * before pushing a PR head so land-graph refusals are caught locally before upload.
 */
export function runPushRatchetPreflight(repoRoot: string, options?: { baseRef?: string }): RatchetPreflightResult {
  const hasTree = existsSync(join(repoRoot, 'src'))
    || existsSync(join(repoRoot, 'graphs'))
    || existsSync(join(repoRoot, 'packs'))
    || existsSync(join(repoRoot, 'scripts'));
  if (!hasTree) {
    return { ok: true, repoRoot, violations: [] };
  }

  const violations = [
    ...checkHostLiterals(repoRoot, options?.baseRef),
    ...checkLlmCatalogLiterals(repoRoot),
    ...checkResourceFactsLiterals(repoRoot),
  ];

  if (violations.length === 0) {
    return { ok: true, repoRoot, violations: [] };
  }

  const preview = violations.slice(0, 12).map((line) => `  - ${line}`).join('\n');
  const extra = violations.length > 12 ? `\n  ... and ${violations.length - 12} more` : '';
  const message = [
    `push ratchet-preflight refused: detected ${violations.length} new hardcoded host/model/resource value(s) in working tree (${repoRoot}):`,
    `${preview}${extra}`,
    'Fix: read host/model/resource values from catalog/resource-facts instead of hardcoding them in src/ or graphs/, then retry push.',
  ].join('\n');

  return { ok: false, repoRoot, violations, message };
}
