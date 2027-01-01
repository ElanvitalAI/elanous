import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { IncidentIo } from '../kit/incident/index.js';
import { mkdtempSync, renameSync, rmSync, existsSync, readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { parse } from 'yaml';
import { ALWAYS_RATCHETS_POLICY_PATH } from '../../scripts/ratchets/always-ratchets.js';
import type { Plan } from './hand-ratchets.js';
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

function evictTreeRequireCache(req: NodeRequire, repoRoot: string, entry: string): void {
  const root = realpathSync(repoRoot);
  const isTreeModule = (file: string): boolean => {
    const path = relative(root, file);
    return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith('../'));
  };
  // Bun does not populate module.children for these TypeScript requires, so invalidate by filename rather than dependency graph.
  for (const [id, mod] of Object.entries(req.cache)) {
    if (id === entry || (mod && isTreeModule(mod.filename))) delete req.cache[id];
  }
}

function loadTreeRatchet<T extends object>(repoRoot: string, rel: string, bundled: T, shape: Readonly<Record<keyof T & string, Shape>>): T {
  const target = join(repoRoot, rel);
  if (!existsSync(target)) return bundled;
  try {
    const req = createRequire(import.meta.url);
    const resolved = req.resolve(target);
    // Each call reads the tree as it is now: a module or one of its tree-local dependencies cached from an earlier call
    // (same path · edited or switched checkout) would judge with stale rules against the current baseline.
    evictTreeRequireCache(req, repoRoot, resolved);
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
  readonly warning?: string;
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

function checkHostLiterals(repoRoot: string, mergeBase: string): string[] {
  const { exempt, newHostLiterals } = hostRatchet(repoRoot);
  const diff = execFileSync('git', ['diff', '--unified=0', '--no-color', '--no-ext-diff', mergeBase, '--', 'src/', 'graphs/'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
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

// The host ratchet already sees only additions. Scan the two whole-tree ratchets
// against the immutable merge base, including that revision's rules and baselines.
function baselineFailures(root: string, base: string): string[] {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const cache = join(git('rev-parse', '--path-format=absolute', '--git-common-dir'), 'push-ratchets-v1', base + '.json');
  try {
    const hit = JSON.parse(readFileSync(cache, 'utf8'));
    if (hit.base === base && Array.isArray(hit.failures) && hit.failures.every((s: unknown) => typeof s === 'string')) return hit.failures;
  } catch { /* missing or corrupt: remeasure */ }
  const dir = mkdtempSync(join(tmpdir(), 'push-ratchets-'));
  try {
    const paths = git('ls-tree', '--name-only', base, '--', 'src', 'graphs', 'scripts', 'packs', 'agent.yaml');
    if (paths) {
      const tar = join(dir, 'base.tar');
      git('archive', '--format=tar', '--output=' + tar, base, '--', ...paths.split('\n'));
      execFileSync('tar', ['-xf', tar, '-C', dir]);
    }
    const failures = [...checkLlmCatalogLiterals(dir), ...checkResourceFactsLiterals(dir)];
    try {
      mkdirSync(dirname(cache), { recursive: true });
      const pending = cache + '.' + process.pid;
      writeFileSync(pending, JSON.stringify({ base, failures }));
      renameSync(pending, cache);
    } catch { /* a read-only cache does not invalidate this measurement */ }
    return failures;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function finding(line: string) {
  const model = /^\[model\] (.+) (\d+) > (\d+)$/.exec(line);
  const resource = /^\[resource\] (.+): (\w+) (\d+) > (\d+)$/.exec(line);
  const name = model ? 'llm-catalog-literals ' + model[1] : resource ? 'resource-facts-literals ' + resource[1] : null;
  const match = model ?? resource;
  if (!match || !name) return null;
  const count = Number(match.at(-2));
  return { name, key: JSON.stringify([name, resource?.[2]]), count, excess: count - Number(match.at(-1)) };
}

/**
 * Run working-tree ratchet-preflight for hardcoded host, model, and resource literals
 * before pushing a PR head so land-graph refusals are caught locally before upload.
 */
export function runPushRatchetPreflight(repoRoot: string, options?: { baseRef?: string; incidents?: IncidentIo }): RatchetPreflightResult {
  const hasTree = existsSync(join(repoRoot, 'src'))
    || existsSync(join(repoRoot, 'graphs'))
    || existsSync(join(repoRoot, 'packs'))
    || existsSync(join(repoRoot, 'scripts'));
  if (!hasTree) {
    return { ok: true, repoRoot, violations: [] };
  }

  // A missing diff is not an empty diff. Pin both checks to the same ancestor.
  const ref = options?.baseRef ?? 'origin/main';
  const base = resolveDiffMergeBase(repoRoot, ref);
  const refuse = (reason: string): RatchetPreflightResult => ({
    ok: false, repoRoot, violations: [reason], message: 'push ratchet-preflight refused: ' + reason,
  });
  if (!base) return refuse('cannot resolve merge base with ' + ref + '. Fetch the base and retry.');
  let violations: string[];
  try {
    violations = checkHostLiterals(repoRoot, base);
  } catch {
    return refuse('cannot check host literals against merge base ' + base);
  }
  const branch = [...checkLlmCatalogLiterals(repoRoot), ...checkResourceFactsLiterals(repoRoot)];
  const inherited: string[] = [];
  let warning: string | undefined;
  if (branch.length) {
    try {
      const prior = new Map(baselineFailures(repoRoot, base).map(finding).filter(f => f != null).map(f => [f.key, f]));
      for (const line of branch) {
        const f = finding(line);
        const old = f && prior.get(f.key);
        if (f && old && f.count <= old.count && f.excess <= old.excess) inherited.push(f.name);
        else violations.push(line);
      }
    } catch {
      violations.push(...branch);
      warning = '[git] warning: could not measure merge base ' + base;
    }
    if (inherited.length) {
      warning = '[git] warning: pre-existing on main ' + base + ' · ' + [...new Set(inherited)].join(', ');
      try {
        const { reportMainRed } = createRequire(import.meta.url)('./push-main-red.js') as typeof import('./push-main-red.js');
        warning += ' · ' + reportMainRed(base, inherited, options?.incidents);
      } catch (error) { warning += ' · MAIN-RED handoff failed: ' + String(error).replace(/\s+/g, ' '); }
    }
  }
  if (!violations.length) return { ok: true, repoRoot, violations, warning };

  const preview = violations.slice(0, 12).map((line) => `  - ${line}`).join('\n');
  const extra = violations.length > 12 ? `\n  ... and ${violations.length - 12} more` : '';
  const message = [
    `push ratchet-preflight refused: detected ${violations.length} new hardcoded host/model/resource value(s) in working tree (${repoRoot}):`,
    `${preview}${extra}`,
    'Fix: read host/model/resource values from catalog/resource-facts instead of hardcoding them in src/ or graphs/, then retry push.',
  ].join('\n');

  return { ok: false, repoRoot, violations, message, warning };
}

export function handRatchetPolicy() {
  const policy = parse(readFileSync(new URL('../../graphs/policies/hand-pre-pr-ratchet-light.yaml', import.meta.url), 'utf8'));
  if (!Number.isSafeInteger(policy.timeoutMs) || policy.timeoutMs <= 0) throw new Error('invalid light ratchet budget');
  return policy as { timeoutMs: number; allowlist: string; baseline: string; fixtureDir: string; rules: string };
}

/** Called after the manager stages the candidate, before its commit and first push. */
export function prepareHandPr(root: string, branch: string, ref?: string): Plan {
  const skip = (reason: string): Plan => ({ edits: [], notes: ['skip rules-and-ratchets light · ' + reason] });
  if (!existsSync(join(root, ALWAYS_RATCHETS_POLICY_PATH))) return { edits: [], notes: [] };
  const base = resolveDiffMergeBase(root, ref);
  if (!base) return skip('merge base unavailable');
  let plan: Plan;
  try {
    const worker = createRequire(import.meta.url).resolve('./hand-ratchets.js');
    const raw = execFileSync('bun', [worker, realpathSync(root), base, process.env.ELANOUS_REVIEW_WORK_ITEM || process.env.GITHUB_HEAD_REF || branch], {
      encoding: 'utf8', timeout: handRatchetPolicy().timeoutMs, stdio: ['ignore', 'pipe', 'pipe'],
    });
    plan = JSON.parse(raw);
    if (plan.edits.length) {
      // An excluded or concurrently modified file must never ride along with an automatic edit.
      const unstaged = execFileSync('git', ['--literal-pathspecs', 'diff', '--name-only', '-z', '--', ...plan.edits.map(e => e.file)],
        { cwd: root, encoding: 'utf8' });
      if (unstaged) return skip('repair target has unstaged changes');
    }
  } catch (error) {
    return skip((error as NodeJS.ErrnoException).code ?? 'local worker unavailable');
  }
  root = realpathSync(root);
  for (const { file, before } of plan.edits) {
    const path = join(root, file);
    let parent = dirname(path);
    while (!existsSync(parent)) parent = dirname(parent);
    if (!path.startsWith(root + '/') || realpathSync(parent) !== parent
      || (before === null ? existsSync(path) : realpathSync(path) !== path || readFileSync(path, 'utf8') !== before)) {
      throw new Error('ratchet repair target changed: ' + file);
    }
  }
  for (const { file, before, after } of plan.edits) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, after, { flag: before === null ? 'wx' : 'w' });
  }
  return plan;
}
