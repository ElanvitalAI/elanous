// PROJECT-SPACE-ONBOARD (0.4.12 · PLAN-MULTI-PROJECT-COORDINATOR-DEC.md 축 ①):
// `els project add <repo>` → 1 workspace + 1 coordinator (`eln`) + N hands (default 2, selectable runtime)
// with dedicated git worktrees & branches and declarative `federation.yaml` config (`parseWorkspaceConfig` valid).
// Zero HQ-specific paths (`seat-state`, `elanous-hq`, `OP`) — works identically on a fresh user machine.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { checkGitCwd, nativeFilePath, platformPaths } from '../platform/win-path.js';
import { basename, dirname, resolve } from 'node:path';
import { parseDocument, stringify as stringifyYaml } from 'yaml';
import { parseWorkspaceConfig, type WorkspaceConfig } from './workspace-config.js';

export const defaultProjectHandCount = (): number => 2; // 출처: PLAN-MULTI-PROJECT-COORDINATOR-DEC.md 축 ① — 기본 손 2
export const PROJECT_HAND_RUNTIMES = ['eln', 'codex', 'claude', 'grok', 'agy'] as const;
export type ProjectHandRuntime = (typeof PROJECT_HAND_RUNTIMES)[number];

export interface ProjectOnboardInput {
  readonly repoPath: string;
  readonly name?: string;
  /** Number of hand tabs to provision (default 2). */
  readonly hands?: number;
  /** Default hand runtime (`eln` | `codex` | `claude` | `grok` | `agy`). */
  readonly runtime?: ProjectHandRuntime;
  /** Per-hand runtime overrides (index 0 = hand-1, etc.). */
  readonly handRuntimes?: readonly ProjectHandRuntime[];
  /** Base branch/ref for worktrees (defaults to detected HEAD branch or `HEAD`). */
  readonly baseBranch?: string;
  /** Directory under which worktrees are created (default `<repo>/.elanous/worktrees`). */
  readonly worktreeRoot?: string;
  /** Host name in federation.yaml (default `'local'`). */
  readonly host?: string;
  /** Target declarative federation/workspace YAML file (default `<repo>/.elanous/federation.yaml`). */
  readonly configPath?: string;
  /** Dry run: build plan and validate YAML without creating worktrees or writing files. */
  readonly dryRun?: boolean;
}

export interface ProjectHandPlan {
  readonly seatId: string;
  readonly index: number;
  readonly runtime: ProjectHandRuntime;
  readonly branch: string;
  readonly worktreePath: string;
}

export interface ProjectSpacePlan {
  readonly projectName: string;
  readonly slug: string;
  readonly spaceId: string;
  readonly repoPath: string;
  readonly host: string;
  readonly baseBranch: string;
  readonly coordinatorSeat: string;
  readonly hands: readonly ProjectHandPlan[];
  readonly configPath: string;
  readonly metadataPath: string;
}

export interface GitCommandResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export interface ProjectOnboardDeps {
  readonly runGit?: (cwd: string, args: readonly string[]) => GitCommandResult;
  readonly now?: () => Date;
}

export interface ProjectOnboardResult {
  readonly plan: ProjectSpacePlan;
  readonly config: WorkspaceConfig;
  readonly yaml: string;
  readonly createdWorktrees: readonly string[];
  readonly reusedWorktrees: readonly string[];
  readonly dryRun: boolean;
}

export function isProjectHandRuntime(value: string): value is ProjectHandRuntime {
  return (PROJECT_HAND_RUNTIMES as readonly string[]).includes(value);
}

/** Normalize a repo path or explicit name into `{ slug, spaceId }` safe for git branches and seat IDs. */
export function normalizeProjectIdentity(repoPath: string, explicitName?: string): { readonly slug: string; readonly spaceId: string } {
  const raw = (explicitName?.trim() || basename(resolve(repoPath))).replace(/\.git$/i, '');
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'project';
  const spaceId = slug.toUpperCase().replace(/[^A-Z0-9-]+/g, '-');
  return { slug, spaceId };
}

function defaultRunGit(cwd: string, args: readonly string[]): GitCommandResult {
  const proc = Bun.spawnSync(['git', ...args], { cwd, stdout: 'pipe', stderr: 'pipe' });
  return {
    ok: proc.exitCode === 0,
    stdout: new TextDecoder().decode(proc.stdout).trim(),
    stderr: new TextDecoder().decode(proc.stderr).trim(),
  };
}

/** Pure planner: builds the 1 space + 1 eln coordinator + N hands + worktrees/branches plan with zero HQ paths. */
export function buildProjectSpacePlan(input: ProjectOnboardInput, platform: NodeJS.Platform = process.platform): ProjectSpacePlan {
  const { resolve, join, basename } = platformPaths(platform);
  if (!input.repoPath || !input.repoPath.trim()) throw new Error('repoPath is required');
  const repoPath = resolve(input.repoPath);
  checkGitCwd(repoPath, platform);
  const handCount = input.hands ?? defaultProjectHandCount();
  if (!Number.isSafeInteger(handCount) || handCount < 1) {
    throw new Error(`hands must be a positive integer (got ${String(input.hands)})`);
  }
  const defaultRuntime: ProjectHandRuntime = input.runtime ?? 'eln';
  if (!isProjectHandRuntime(defaultRuntime)) {
    throw new Error(`unsupported hand runtime: ${String(defaultRuntime)} (expected ${PROJECT_HAND_RUNTIMES.join('|')})`);
  }

  const { slug, spaceId } = normalizeProjectIdentity(repoPath, input.name?.trim() || basename(repoPath));
  const host = input.host?.trim() || 'local';
  const baseBranch = input.baseBranch?.trim() || 'HEAD';
  const worktreeRoot = resolve(input.worktreeRoot ?? join(repoPath, '.elanous', 'worktrees'));
  const configPath = resolve(input.configPath ?? join(repoPath, '.elanous', 'federation.yaml'));
  const metadataPath = join(repoPath, '.elanous', 'project.json');
  const coordinatorSeat = `${spaceId}-COORD`;

  const hands: ProjectHandPlan[] = [];
  for (let i = 1; i <= handCount; i += 1) {
    const rt = input.handRuntimes?.[i - 1] ?? defaultRuntime;
    if (!isProjectHandRuntime(rt)) {
      throw new Error(`unsupported runtime for hand ${i}: ${String(rt)}`);
    }
    hands.push({
      seatId: `${spaceId}-HAND-${i}`,
      index: i,
      runtime: rt,
      branch: `${slug}/hand-${i}`,
      worktreePath: nativeFilePath(join(worktreeRoot, `${slug}-hand-${i}`), platform),
    });
  }

  return {
    projectName: input.name?.trim() || basename(repoPath),
    slug,
    spaceId,
    repoPath,
    host,
    baseBranch,
    coordinatorSeat,
    hands,
    configPath,
    metadataPath,
  };
}

/** Convert a single project plan into raw YAML object sections compatible with `parseWorkspaceConfig`. */
function planToRawSections(plan: ProjectSpacePlan): {
  seats: Record<string, Record<string, unknown>>;
  spaces: Record<string, Record<string, unknown>>;
} {
  const seats: Record<string, Record<string, unknown>> = {
    [plan.coordinatorSeat]: {
      role: 'coordinator',
      description: `${plan.projectName} project coordinator`,
      runtime: 'eln',
      host: plan.host,
      cwd: plan.repoPath,
      title: `${plan.spaceId} · coord`,
      max_parallel: plan.hands.length,
    },
  };
  for (const hand of plan.hands) {
    seats[hand.seatId] = {
      role: 'hand',
      description: `${plan.projectName} hand ${hand.index} (${hand.branch})`,
      runtime: hand.runtime,
      host: plan.host,
      cwd: hand.worktreePath,
      title: `${hand.seatId} · ${plan.spaceId}`,
      parent: plan.coordinatorSeat,
      max_parallel: 1,
    };
  }
  const spaces: Record<string, Record<string, unknown>> = {
    [plan.spaceId]: {
      coordinator: plan.coordinatorSeat,
      description: `Project space for ${plan.projectName} (${plan.repoPath})`,
      seats: [plan.coordinatorSeat, ...plan.hands.map((h) => h.seatId)],
    },
  };
  return { seats, spaces };
}

/** Merge a project plan into existing federation YAML text (or create a fresh v1 document). */
export function mergeProjectIntoWorkspaceYaml(plan: ProjectSpacePlan, existingYaml?: string): string {
  const baseObj: Record<string, unknown> = existingYaml?.trim()
    ? ((parseDocument(existingYaml).toJS({ maxAliasCount: 0 }) as Record<string, unknown>) ?? {})
    : {};
  const existingSeats = (baseObj.seats && typeof baseObj.seats === 'object' && !Array.isArray(baseObj.seats))
    ? { ...(baseObj.seats as Record<string, unknown>) }
    : {};
  const existingSpaces = (baseObj.spaces && typeof baseObj.spaces === 'object' && !Array.isArray(baseObj.spaces))
    ? { ...(baseObj.spaces as Record<string, unknown>) }
    : {};
  const added = planToRawSections(plan);

  const merged: Record<string, unknown> = {
    ...baseObj,
    version: 1,
    seats: { ...existingSeats, ...added.seats },
    spaces: { ...existingSpaces, ...added.spaces },
  };
  return stringifyYaml(merged);
}

/**
 * Onboard a git repository into an els project space:
 * 1. Verify git repository & detect base branch if omitted.
 * 2. Provision per-hand git worktrees and branches (idempotent if already checked out).
 * 3. Merge the space, eln coordinator, and N hands into `federation.yaml` and validate via `parseWorkspaceConfig`.
 * 4. Persist `<repo>/.elanous/project.json` metadata.
 */
export function onboardProjectSpace(input: ProjectOnboardInput, deps: ProjectOnboardDeps = {}): ProjectOnboardResult {
  const runGit = deps.runGit ?? defaultRunGit;
  const now = deps.now ?? (() => new Date());
  const dryRun = input.dryRun === true;

  const repoPath = resolve(input.repoPath);
  checkGitCwd(repoPath);
  if (!existsSync(repoPath)) {
    throw new Error(`repository path does not exist: ${repoPath}`);
  }
  const top = runGit(repoPath, ['rev-parse', '--show-toplevel']);
  if (!top.ok || !top.stdout) {
    throw new Error(`not a git repository: ${repoPath} (${top.stderr || 'rev-parse failed'})`);
  }
  const canonicalRepo = resolve(top.stdout);

  let baseBranch = input.baseBranch?.trim();
  if (!baseBranch) {
    const branchRes = runGit(canonicalRepo, ['rev-parse', '--abbrev-ref', 'HEAD']);
    baseBranch = branchRes.ok && branchRes.stdout && branchRes.stdout !== 'HEAD' ? branchRes.stdout : 'HEAD';
  }

  const plan = buildProjectSpacePlan({
    ...input,
    repoPath: canonicalRepo,
    baseBranch,
  });

  const existingYaml = existsSync(plan.configPath) ? readFileSync(plan.configPath, 'utf8') : undefined;
  const yaml = mergeProjectIntoWorkspaceYaml(plan, existingYaml);
  const parsed = parseWorkspaceConfig(yaml, plan.configPath);
  if (parsed.errors.length > 0 || !parsed.config) {
    throw new Error(`generated workspace config invalid: ${parsed.errors.join('; ')}`);
  }

  const createdWorktrees: string[] = [];
  const reusedWorktrees: string[] = [];

  if (!dryRun) {
    for (const hand of plan.hands) {
      if (existsSync(hand.worktreePath)) {
        reusedWorktrees.push(hand.worktreePath);
        continue;
      }
      mkdirSync(dirname(hand.worktreePath), { recursive: true });
      const branchExists = runGit(canonicalRepo, ['show-ref', '--verify', '--quiet', `refs/heads/${hand.branch}`]).ok;
      const args = branchExists
        ? ['worktree', 'add', hand.worktreePath, hand.branch]
        : ['worktree', 'add', '-b', hand.branch, hand.worktreePath, plan.baseBranch];
      const added = runGit(canonicalRepo, args);
      if (!added.ok) {
        throw new Error(`failed to create worktree ${hand.worktreePath} (${hand.branch}): ${added.stderr || added.stdout}`);
      }
      createdWorktrees.push(hand.worktreePath);
    }

    mkdirSync(dirname(plan.configPath), { recursive: true });
    writeFileSync(plan.configPath, yaml, 'utf8');
    mkdirSync(dirname(plan.metadataPath), { recursive: true });
    writeFileSync(
      plan.metadataPath,
      JSON.stringify({
        version: 1,
        projectName: plan.projectName,
        slug: plan.slug,
        spaceId: plan.spaceId,
        repoPath: plan.repoPath,
        coordinatorSeat: plan.coordinatorSeat,
        hands: plan.hands,
        configPath: plan.configPath,
        onboardedAt: now().toISOString(),
      }, null, 2) + '\n',
      'utf8',
    );
  }

  return {
    plan,
    config: parsed.config,
    yaml,
    createdWorktrees,
    reusedWorktrees,
    dryRun,
  };
}

/** Read back all onboarded project spaces from a federation.yaml file. */
export function listOnboardedProjects(configPath: string): readonly {
  readonly spaceId: string;
  readonly coordinator: string;
  readonly hands: readonly string[];
  readonly repoPath: string;
}[] {
  if (!existsSync(configPath)) return [];
  const parsed = parseWorkspaceConfig(readFileSync(configPath, 'utf8'), configPath);
  if (!parsed.config || parsed.errors.length > 0) {
    throw new Error(`invalid workspace config ${configPath}: ${parsed.errors.join('; ')}`);
  }
  return Object.entries(parsed.config.spaces).map(([spaceId, space]) => {
    const coord = parsed.config!.seats[space.coordinator];
    return {
      spaceId,
      coordinator: space.coordinator,
      hands: space.seats.filter((s) => s !== space.coordinator),
      repoPath: coord?.cwd ?? '',
    };
  });
}
