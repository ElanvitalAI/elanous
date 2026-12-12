import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import * as bundledHost from '../../scripts/ratchets/host-literals-new.js';
import * as bundledLlm from '../../scripts/ratchets/llm-catalog-literals.js';
import * as bundledResource from '../../scripts/ratchets/resource-facts-literals.js';
import type { Counts as ResourceCounts } from '../../scripts/ratchets/resource-facts-literals.js';

type HostRatchet = Pick<typeof bundledHost, 'exempt' | 'newHostLiterals'>;
type LlmRatchet = Pick<typeof bundledLlm, 'growth' | 'readBaseline' | 'scanRepo'>;
type ResourceRatchet = Pick<typeof bundledResource, 'KINDS' | 'growth' | 'readBaseline' | 'scanRepo'>;

/**
 * GIT-PUSH-RATCHET-EXPIRY-REGRESSION (0.4.13 P0 · 12-12): the preflight judged the pushed tree with the rules of the checkout
 * that RUNS the CLI (its bundled scripts/ratchets) but the baseline of the pushed tree. A CLI tree older than the pushed tree
 * (e.g. a seat checkout before #45511 pushing a branch after it) refused `graphs/policies/land-review-hold.yaml: expiry 1 > 0`
 * although the pushed tree's own ratchet registers that file. Rules and baseline must come from the same revision: the pushed
 * tree's own ratchet module when it has one (loadable · every needed export of the right shape), else the bundled one.
 */
type Shape = 'function' | 'array';

function loadTreeRatchet<T extends object>(repoRoot: string, rel: string, bundled: T, shape: Readonly<Record<keyof T & string, Shape>>): T {
  const target = join(repoRoot, rel);
  if (!existsSync(target)) return bundled;
  try {
    const req = createRequire(import.meta.url);
    const resolved = req.resolve(target);
    // Each call reads the tree as it is now: a module cached from an earlier call (same path · edited or switched checkout)
    // would judge with stale rules against the current baseline — the very skew this repairs.
    delete req.cache[resolved];
    const mod = req(resolved) as Record<string, unknown>;
    const ok = (Object.entries(shape) as [string, Shape][]).every(([k, want]) =>
      want === 'array' ? Array.isArray(mod[k]) : typeof mod[k] === 'function');
    return ok ? (mod as T) : bundled;
  } catch {
    return bundled; // An unloadable tree module must not open the gate: the bundled rules still judge.
  }
}

const hostRatchet = (root: string): HostRatchet =>
  loadTreeRatchet<HostRatchet>(root, 'scripts/ratchets/host-literals-new.ts', bundledHost, { exempt: 'function', newHostLiterals: 'function' });
const llmRatchet = (root: string): LlmRatchet =>
  loadTreeRatchet<LlmRatchet>(root, 'scripts/ratchets/llm-catalog-literals.ts', bundledLlm, { growth: 'function', readBaseline: 'function', scanRepo: 'function' });
const resourceRatchet = (root: string): ResourceRatchet =>
  loadTreeRatchet<ResourceRatchet>(root, 'scripts/ratchets/resource-facts-literals.ts', bundledResource, { KINDS: 'array', growth: 'function', readBaseline: 'function', scanRepo: 'function' });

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

function collectUntrackedHostDiff(repoRoot: string, exemptHostFile: HostRatchet['exempt']): string {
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
  const { exempt, newHostLiterals } = hostRatchet(repoRoot);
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
  const untrackedDiff = collectUntrackedHostDiff(repoRoot, exempt);
  const combinedDiff = untrackedDiff ? `${diff}\n${untrackedDiff}` : diff;
  if (!combinedDiff.trim()) return [];
  return newHostLiterals(combinedDiff).map((hit) => `[host] ${hit.file}: ${hit.line}`);
}

function checkLlmCatalogLiterals(repoRoot: string): string[] {
  const { growth: growthLlmCatalog, readBaseline: readLlmCatalogBaseline, scanRepo: scanLlmCatalog } = llmRatchet(repoRoot);
  const baselinePath = join(repoRoot, 'scripts/ratchets/llm-catalog-literals.baseline.json');
  const baseCounts = existsSync(baselinePath) ? readLlmCatalogBaseline(baselinePath).counts : {};
  const nowCounts = scanLlmCatalog(repoRoot);
  return growthLlmCatalog(nowCounts, baseCounts).map((entry) => `[model] ${entry}`);
}

function emptyResourceCounts(kinds: ResourceRatchet['KINDS']): ResourceCounts {
  return Object.fromEntries(kinds.map((k) => [k, {}])) as ResourceCounts;
}

function checkResourceFactsLiterals(repoRoot: string): string[] {
  const { KINDS, growth: growthResourceFacts, readBaseline: readResourceFactsBaseline, scanRepo: scanResourceFacts } = resourceRatchet(repoRoot);
  const baselinePath = join(repoRoot, 'scripts/ratchets/resource-facts-literals.baseline.json');
  const baseCounts: ResourceCounts = existsSync(baselinePath) ? readResourceFactsBaseline(baselinePath) : emptyResourceCounts(KINDS);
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
