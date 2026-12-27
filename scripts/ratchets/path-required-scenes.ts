/** Shared by pregate focused and RATCHET_PREFLIGHT. Directory prefixes end in /.
 * --changed-from accepts NUL- or newline-separated paths: feed it `git diff -z --name-only` so non-ASCII paths are never C-quoted. */
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { validatePatternEntry } from './always-ratchets.js';

export const PATH_REQUIRED_SCENES_POLICY_PATH = 'graphs/policies/path-required-scenes.yaml';
interface Rule { id: string; paths: string[]; scenes: string[] }
interface Pending { scene: string; cell: string; on_missing: 'skip-until-present' }
interface Policy { schema: 1; rules: Rule[]; pending?: Pending[] }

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
    if (mode === '--json') io.log(JSON.stringify({ schema: policy.schema, source, ...result }, null, 2));
    else for (const test of result.tests) io.log(test);
    return 0;
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

if (import.meta.main) process.exitCode = runPathRequiredScenesCli(process.argv.slice(2));
