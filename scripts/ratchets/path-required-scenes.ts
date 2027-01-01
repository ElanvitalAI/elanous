/** Shared by pregate focused and RATCHET_PREFLIGHT. Directory prefixes end in /.
 * --changed-from accepts NUL- or newline-separated paths: feed it `git diff -z --name-only` so non-ASCII paths are never C-quoted. */
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { validatePatternEntry } from './always-ratchets.js';

export const PATH_REQUIRED_SCENES_POLICY_PATH = 'graphs/policies/path-required-scenes.yaml';
interface Rule { id: string; paths: string[]; scenes: string[] }
interface Pending { scene: string; cell: string; on_missing: 'skip-until-present' }
interface Policy { schema: 1; rules: Rule[]; pending?: Pending[]; policy_scenes?: { max_scenes: number; timeout_sec: number } }

function validateScene(scene: string): void {
  if (typeof scene !== 'string' || scene.includes('*') || !scene.endsWith('.test.ts')) {
    throw new Error(`Expected literal .test.ts path: ${scene}`);
  }
  validatePatternEntry(scene);
}

export function parsePathRequiredScenesPolicy(text: string): Policy {
  const policy = parse(text) as Policy;
  if (policy?.schema !== 1 || !Array.isArray(policy.rules) || !policy.rules.length ||
      (policy.pending !== undefined && !Array.isArray(policy.pending))) {
    throw new Error('Expected schema 1, nonempty rules and optional pending list');
  }
  if (policy.policy_scenes !== undefined && (!Number.isSafeInteger(policy.policy_scenes.max_scenes) || policy.policy_scenes.max_scenes < 1 ||
      !Number.isSafeInteger(policy.policy_scenes.timeout_sec) || policy.policy_scenes.timeout_sec < 1)) {
    throw new Error('Expected positive policy scene count and timeout');
  }
  const ids = new Set<string>();
  const scenes = new Set<string>();
  for (const rule of policy.rules) {
    if (typeof rule?.id !== 'string' || !rule.id.trim() || ids.has(rule.id) ||
        !Array.isArray(rule.paths) || !rule.paths.length || !Array.isArray(rule.scenes) || !rule.scenes.length) {
      throw new Error('Expected unique rule id and nonempty paths and scenes');
    }
    ids.add(rule.id);
    for (const path of rule.paths) {
      if (typeof path !== 'string' || !/^[A-Za-z0-9_./-]+$/.test(path) || path.startsWith('-') ||
          path.replace(/\/$/, '').split('/').some(p => !p || ['.', '..', '.git', 'node_modules'].includes(p))) {
        throw new Error(`Unsafe rule path: ${path}`);
      }
    }
    for (const scene of rule.scenes) {
      validateScene(scene);
      scenes.add(scene);
    }
  }
  const seen = new Set<string>();
  for (const entry of policy.pending ?? []) {
    validateScene(entry?.scene);
    if (!scenes.has(entry.scene) || seen.has(entry.scene) || entry.on_missing !== 'skip-until-present' ||
        entry.cell !== 'FLEET-E2E-INTEGRATION-SCENE' ||
        entry.scene !== 'src/ux-sim/sim-world/fleet/capsule-e2e-chain.sim.test.ts') {
      throw new Error(`Invalid pending scene: ${entry.scene}`);
    }
    seen.add(entry.scene);
  }
  return policy;
}

export function resolveRequiredScenes(policy: Policy, changed: readonly string[], present: (scene: string) => boolean) {
  const pending = new Set(policy.pending?.map(p => p.scene));
  const skipped = new Set<string>();
  const tests = new Set<string>();
  const matched: string[] = [];
  for (const rule of policy.rules) {
    const hit = rule.paths.some(path => changed.some(file => path.endsWith('/') ? file.startsWith(path) : file === path));
    if (hit) matched.push(rule.id);
    for (const scene of rule.scenes) {
      if (!present(scene)) {
        if (!pending.has(scene)) throw new Error(`Missing required scene: ${scene}`);
        if (hit) skipped.add(scene);
      } else if (hit) tests.add(scene);
    }
  }
  return { matched, tests: [...tests].sort(), skipped: [...skipped].sort() };
}

export function inventoryPolicyScenes(root: string, changed: readonly string[], limit: number) {
  const walk = (dir: string): string[] => {
    const entries = readdirSync(join(root, dir), { withFileTypes: true });
    return entries.flatMap(entry => {
      const path = `${dir}/${entry.name}`;
      if (entry.isSymbolicLink()) throw new Error(`Symlink in inventory: ${path}`);
      return entry.isDirectory() ? walk(path) : entry.isFile() ? [path] : [];
    });
  };
  const changedPolicies = [...new Set(changed.filter(p => /^graphs\/policies\/(?!.*(?:^|\/)\.\.?\/)[A-Za-z0-9_./-]+$/u.test(p)))];
  if (!changedPolicies.length) return { references: {} as Record<string, string[]>, selected: [] as string[], omitted: [] as string[] };
  const policies = [...new Set([...walk('graphs/policies'), ...changedPolicies])];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mentions = (text: string, path: string) => [path, basename(path)].some(name =>
    new RegExp(`(^|[^A-Za-z0-9_.\\/-])${escape(name)}(?=$|[^A-Za-z0-9_.\\/-])`, 'u').test(text));
  const candidates = walk('src/ux-sim/sim-world').filter(p => p.endsWith('.ts')).flatMap(path => {
    const text = readFileSync(join(root, path), 'utf8');
    if (!changedPolicies.some(p => mentions(text, p))) return [];
    return [{ path, count: policies.filter(p => mentions(text, p)).length }];
  }).sort((a, b) => a.count - b.count || a.path.localeCompare(b.path, 'en'));
  // A file that several scenes share is no scene itself: no pack names it, and there is nothing to run.
  const references = policySceneReferences(root, candidates.map(c => c.path).filter(path => !path.endsWith('.test.ts')));
  const scenes = candidates.filter(c => c.path.endsWith('.test.ts') || references[c.path]!.length);
  return { references: Object.fromEntries(scenes.slice(0, limit).filter(c => references[c.path]).map(c => [c.path, references[c.path]!])), selected: scenes.slice(0, limit).map(c => c.path), omitted: scenes.slice(limit).map(c => c.path) };
}

function policySceneReferences(root: string, selected: readonly string[]): Record<string, string[]> {
  const refs: Record<string, string[]> = Object.fromEntries(selected.map(p => [p, []]));
  if (!selected.length) return refs;
  const walk = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e => {
    const p = `${dir}/${e.name}`;
    if (e.isSymbolicLink()) throw new Error(`Symlink in scene packs: ${p}`);
    return e.isDirectory() ? walk(p) : e.isFile() && p.endsWith('.yaml') ? [p] : [];
  });
  for (const file of walk('src/ux-sim/worlds/packs')) {
    const pack = parse(readFileSync(join(root, file), 'utf8')) as { world?: unknown; scenarios?: unknown };
    if (typeof pack?.world !== 'string' || !Array.isArray(pack.scenarios)) continue;
    for (const row of pack.scenarios) {
      if (typeof row?.module === 'string' && refs[row.module] && typeof row.id === 'string' &&
          /^[A-Za-z0-9_.-]+$/.test(pack.world) && /^[A-Za-z0-9_.-]+$/.test(row.id)) {
        refs[row.module]!.push(`${pack.world}/${row.id}`);
      }
    }
  }
  for (const path of selected) refs[path] = [...new Set(refs[path])].sort();
  return refs;
}

// Only ENOENT is pending-eligible. Reject symlinks even when their target is absent.
function scenePresent(root: string, scene: string): boolean {
  let current = root;
  for (const part of scene.split('/')) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return false;
    if (stat.isSymbolicLink()) throw new Error(`Symlink in scene path: ${scene}`);
    if (current === join(root, scene) && !stat.isFile()) throw new Error(`Not a regular file: ${scene}`);
  }
  return true;
}

export function runPathRequiredScenesCli(
  argv: readonly string[],
  repoRoot = resolve(import.meta.dir, '../..'),
  io: { log: (line: string) => void; error: (line: string) => void } = console,
): number {
  try {
    const [mode, input, ...args] = argv;
    if (!(mode === '--list' || mode === '--json') ||
        !(input === '--changed' || (input === '--changed-from' && args.length === 1))) {
      throw new Error('Usage: --list|--json --changed <paths...> | --changed-from <file>');
    }
    const raw = input === '--changed-from' ? readFileSync(args[0]!, 'utf8') : '';
    // A Git path may contain newlines. Only split text lists on line breaks.
    const changed = input === '--changed' ? args : raw.split(raw.includes('\0') ? '\0' : /\r?\n/).filter(Boolean);
    const root = realpathSync(repoRoot);
    const source = PATH_REQUIRED_SCENES_POLICY_PATH;
    const policy = parsePathRequiredScenesPolicy(readFileSync(join(root, source), 'utf8'));
    const result = resolveRequiredScenes(policy, changed, scene => scenePresent(root, scene));
    if (mode === '--json') {
      if (!policy.policy_scenes && changed.includes(PATH_REQUIRED_SCENES_POLICY_PATH)) throw new Error('The policy scene limits must not be removed');
      const policyScenes = policy.policy_scenes ? inventoryPolicyScenes(root, changed, policy.policy_scenes.max_scenes) : undefined;
      io.log(JSON.stringify({ schema: policy.schema, source, ...result, ...(policyScenes ? { policyScenes: { ...policyScenes, omittedCount: policyScenes.omitted.length, timeoutSec: policy.policy_scenes!.timeout_sec } } : {}) }, null, 2));
    }
    else for (const test of result.tests) io.log(test);
    return 0;
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) process.exitCode = runPathRequiredScenesCli(process.argv.slice(2));
