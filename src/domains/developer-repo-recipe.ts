import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

export interface RepoRecipeSpec {
  version: 1;
  repo: string;
  install: string[];
  checks: string[];
}

export interface CleanRunStepResult {
  phase: 'install' | 'check';
  command: string;
  exitCode: number;
  ok: boolean;
}

export interface CleanRunResult {
  ok: boolean;
  steps: CleanRunStepResult[];
  failedStep?: string;
  exitCode?: number;
  error?: string;
}

export interface DeveloperRepoRecipeInput {
  action: 'connect' | 'approve' | 'reject' | 'check-pr' | 'status';
  repoId: string;
  repoPath?: string;
  recipePath?: string;
  approver?: string;
  prNumber?: string | number;
  changedFiles?: unknown;
  recipeSha256?: string;
  recipeContent?: string;
  timeoutMs?: number;
}

const defaultRecipePath = '.elanous/repo-recipe.yaml';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} must be a non-empty string`);
  return value.trim();
}

export function normalizeRecipePath(value?: string): string {
  const raw = (value ?? defaultRecipePath).trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (!raw || raw.startsWith('/')) throw new Error('recipePath must be a relative path inside the repository');
  const normalized = posix.normalize(raw);
  if (!normalized || normalized === '.' || normalized.startsWith('../') || normalized === '..') {
    throw new Error('recipePath must stay within the repository');
  }
  return normalized;
}

function parseAndValidateRecipe(content: string, fallbackRepo: string): RepoRecipeSpec {
  const parsed = parseYaml(content) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Recipe must be a YAML mapping');
  const obj = parsed as Record<string, unknown>;
  const install = Array.isArray(obj.install) ? obj.install : [];
  const checks = Array.isArray(obj.checks) ? obj.checks : [];
  if (!install.every(item => typeof item === 'string' && item.trim().length > 0)) {
    throw new Error('Recipe install commands must be non-empty strings');
  }
  if (checks.length === 0 || !checks.every(item => typeof item === 'string' && item.trim().length > 0)) {
    throw new Error('Recipe checks must contain at least one non-empty command');
  }
  return {
    version: 1,
    repo: typeof obj.repo === 'string' && obj.repo.trim() ? obj.repo.trim() : fallbackRepo,
    install: install.map(s => s.trim()),
    checks: checks.map(s => s.trim()),
  };
}

/** Inspect a connected repository and produce its install-and-check recipe YAML. */
export function detectRepoRecipe(repoPath: string, repoId: string, recipePath = defaultRecipePath): {
  spec: RepoRecipeSpec;
  content: string;
  sha256: string;
} {
  if (!existsSync(repoPath) || !statSync(repoPath).isDirectory()) {
    throw new Error(`Repository directory not found: ${repoPath}`);
  }
  const existingPath = join(repoPath, normalizeRecipePath(recipePath));
  if (existsSync(existingPath)) {
    const existing = readFileSync(existingPath, 'utf8');
    const spec = parseAndValidateRecipe(existing, repoId);
    const content = stringifyYaml(spec);
    return { spec, content, sha256: sha256(content) };
  }

  const install: string[] = [];
  const checks: string[] = [];
  const pkgPath = join(repoPath, 'package.json');

  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, unknown>;
      dependencies?: Record<string, unknown>;
      devDependencies?: Record<string, unknown>;
    };
    const hasDeps = Boolean(
      (pkg.dependencies && Object.keys(pkg.dependencies).length > 0)
      || (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0),
    );
    const hasBunLock = existsSync(join(repoPath, 'bun.lock')) || existsSync(join(repoPath, 'bun.lockb'));
    const hasNpmLock = existsSync(join(repoPath, 'package-lock.json'));
    const hasPnpmLock = existsSync(join(repoPath, 'pnpm-lock.yaml'));
    const hasYarnLock = existsSync(join(repoPath, 'yarn.lock'));

    const pm = hasNpmLock ? 'npm' : hasPnpmLock ? 'pnpm' : hasYarnLock ? 'yarn' : 'bun';
    if (hasBunLock) install.push('bun install --frozen-lockfile');
    else if (hasNpmLock) install.push('npm ci');
    else if (hasPnpmLock) install.push('pnpm install --frozen-lockfile');
    else if (hasYarnLock) install.push('yarn install --frozen-lockfile');
    else if (hasDeps) install.push(`${pm} install`);

    const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
    for (const key of ['typecheck', 'lint', 'test', 'check']) {
      const script = scripts[key];
      if (typeof script === 'string' && script.trim()) {
        checks.push(key === 'test' && pm === 'bun' ? 'bun test' : `${pm} run ${key}`);
      }
    }
  } else if (existsSync(join(repoPath, 'Cargo.toml'))) {
    install.push('cargo fetch');
    checks.push('cargo test');
  } else if (existsSync(join(repoPath, 'Makefile'))) {
    const makefile = readFileSync(join(repoPath, 'Makefile'), 'utf8');
    if (/^test\s*:/m.test(makefile)) checks.push('make test');
  }

  if (checks.length === 0) {
    throw new Error('Could not detect install and check commands for repository');
  }

  const spec: RepoRecipeSpec = { version: 1, repo: repoId, install, checks };
  const content = stringifyYaml(spec);
  return { spec, content, sha256: sha256(content) };
}

/** Run the generated recipe in a fresh clean directory before offering it for human approval. */
export function verifyRecipeInCleanFolder(
  repoPath: string,
  recipePath: string,
  recipeContent: string,
  spec: RepoRecipeSpec,
  timeoutMs = 30_000,
): CleanRunResult {
  const cleanDir = mkdtempSync(join(tmpdir(), 'dev-recipe-clean-'));
  const steps: CleanRunStepResult[] = [];
  try {
    if (existsSync(join(repoPath, '.git'))) {
      const cloned = spawnSync('git', ['clone', '--local', '--no-hardlinks', repoPath, cleanDir], {
        encoding: 'utf8',
        timeout: timeoutMs,
      });
      if (cloned.status !== 0) {
        return {
          ok: false,
          steps,
          failedStep: 'git clone --local',
          exitCode: cloned.status ?? 1,
          error: cloned.stderr?.trim() || 'Clean checkout failed',
        };
      }
    } else {
      cpSync(repoPath, cleanDir, {
        recursive: true,
        filter: (src) => {
          const name = src.split('/').pop() ?? '';
          return !['.git', 'node_modules', '.cache', 'dist', 'build'].includes(name);
        },
      });
    }

    const targetRecipe = join(cleanDir, normalizeRecipePath(recipePath));
    mkdirSync(dirname(targetRecipe), { recursive: true });
    writeFileSync(targetRecipe, recipeContent, 'utf8');

    const cleanHome = join(cleanDir, '.elanous-clean-home');
    mkdirSync(cleanHome, { recursive: true });
    // Next's ProcessEnv augmentation requires NODE_ENV, but a child environment can omit it.
    const cleanEnv = {
      PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
      HOME: cleanHome,
      TMPDIR: cleanHome,
    } as unknown as NodeJS.ProcessEnv;

    const commands: Array<{ phase: 'install' | 'check'; command: string }> = [
      ...spec.install.map(command => ({ phase: 'install' as const, command })),
      ...spec.checks.map(command => ({ phase: 'check' as const, command })),
    ];

    for (const item of commands) {
      const res = spawnSync('sh', ['-c', item.command], {
        cwd: cleanDir,
        env: cleanEnv,
        timeout: timeoutMs,
        encoding: 'utf8',
      });
      const exitCode = res.error || res.signal || res.status === null ? 1 : res.status;
      const ok = exitCode === 0;
      steps.push({ phase: item.phase, command: item.command, exitCode, ok });
      if (!ok) {
        const detail = res.error?.message || res.stderr?.trim() || res.stdout?.trim() || `Command exited with ${exitCode}`;
        return {
          ok: false,
          steps,
          failedStep: item.command,
          exitCode,
          error: `Clean-folder ${item.phase} failed (${item.command}): ${detail}`,
        };
      }
    }

    return { ok: true, steps };
  } finally {
    rmSync(cleanDir, { recursive: true, force: true });
  }
}

function openRecipeDb(root: string): Database {
  const dir = join(root, 'developer');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new Database(join(dir, 'repo-recipes.sqlite'), { create: true });
  db.run('PRAGMA busy_timeout = 30000');
  db.run(`CREATE TABLE IF NOT EXISTS repo_recipes (
    repo_id TEXT PRIMARY KEY,
    repo_path TEXT NOT NULL,
    recipe_path TEXT NOT NULL,
    recipe_content TEXT NOT NULL,
    recipe_sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    clean_run_ok INTEGER NOT NULL,
    clean_run_summary TEXT NOT NULL,
    approver TEXT,
    approved_sha256 TEXT,
    approved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS pr_recipe_approvals (
    repo_id TEXT NOT NULL,
    pr_number TEXT NOT NULL,
    recipe_sha256 TEXT NOT NULL,
    status TEXT NOT NULL,
    approver TEXT,
    approved_at TEXT,
    PRIMARY KEY (repo_id, pr_number, recipe_sha256)
  )`);
  return db;
}

/** Resolve a train checkout to its connected recipe without guessing a repoId.
 * Multiple connections to the same directory are ambiguous and must not be silently selected.
 * An absent database is not created by this read.
 */
export function findConnectedRecipeForCheckout(root: string, checkout: string): { repoId: string; recipePath: string } | null {
  const dbPath = join(root, 'developer', 'repo-recipes.sqlite');
  if (!existsSync(dbPath)) return null;
  const target = realpathSync(checkout);
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.query('SELECT repo_id, repo_path, recipe_path FROM repo_recipes').all() as Array<{
      repo_id: string; repo_path: string; recipe_path: string;
    }>;
    const matches = rows.filter(row => {
      try { return realpathSync(row.repo_path) === target; }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
      }
    });
    if (matches.length > 1) throw new Error(`Multiple recipe connections for checkout: ${checkout}`);
    const row = matches[0];
    return row ? { repoId: row.repo_id, recipePath: row.recipe_path } : null;
  } finally {
    db.close();
  }
}

interface RepoRecipeRow {
  repo_id: string;
  repo_path: string;
  recipe_path: string;
  recipe_content: string;
  recipe_sha256: string;
  status: string;
  clean_run_ok: number;
  clean_run_summary: string;
  approver: string | null;
  approved_sha256: string | null;
  approved_at: string | null;
}

/** Execute a Developer Studio repo-recipe action with durable SQLite state. */
export function runDeveloperRepoRecipe(root: string, rawInput: unknown): Record<string, unknown> {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
    throw new Error('Input must be an object');
  }
  const input = rawInput as DeveloperRepoRecipeInput;
  const repoId = requireNonEmptyString(input.repoId, 'repoId');
  const action = requireNonEmptyString(input.action, 'action');
  const db = openRecipeDb(root);

  try {
    if (action === 'connect') {
      const repoPath = requireNonEmptyString(input.repoPath, 'repoPath');
      const recipePath = normalizeRecipePath(input.recipePath);
      const timeoutMs = typeof input.timeoutMs === 'number' && input.timeoutMs > 0 ? input.timeoutMs : 30_000;

      return db.transaction(() => {
        const existing = db.query('SELECT * FROM repo_recipes WHERE repo_id = ?').get(repoId) as RepoRecipeRow | null;
        if (existing && (existing.status === 'pending-approval' || existing.status === 'approved')) {
          return {
            ok: true,
            repoId,
            status: existing.status,
            offeredForApproval: existing.status === 'pending-approval',
            approved: existing.status === 'approved',
            recipePath: existing.recipe_path,
            recipeSha256: existing.recipe_sha256,
            recipeContent: existing.recipe_content,
            cleanRun: JSON.parse(existing.clean_run_summary),
            replayed: true,
          };
        }

        const detected = detectRepoRecipe(repoPath, repoId, recipePath);
        const cleanRun = verifyRecipeInCleanFolder(repoPath, recipePath, detected.content, detected.spec, timeoutMs);
        const now = new Date().toISOString();
        const status = cleanRun.ok ? 'pending-approval' : 'verification-failed';

        db.query(`INSERT INTO repo_recipes (
          repo_id, repo_path, recipe_path, recipe_content, recipe_sha256, status,
          clean_run_ok, clean_run_summary, approver, approved_sha256, approved_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)
        ON CONFLICT(repo_id) DO UPDATE SET
          repo_path = excluded.repo_path,
          recipe_path = excluded.recipe_path,
          recipe_content = excluded.recipe_content,
          recipe_sha256 = excluded.recipe_sha256,
          status = excluded.status,
          clean_run_ok = excluded.clean_run_ok,
          clean_run_summary = excluded.clean_run_summary,
          updated_at = excluded.updated_at`).run(
          repoId, repoPath, recipePath, detected.content, detected.sha256, status,
          cleanRun.ok ? 1 : 0, JSON.stringify(cleanRun), now, now,
        );

        if (!cleanRun.ok) {
          return {
            ok: false,
            repoId,
            status,
            offeredForApproval: false,
            approved: false,
            recipePath,
            recipeSha256: detected.sha256,
            cleanRun,
            error: cleanRun.error ?? 'Clean-folder verification failed',
            replayed: false,
          };
        }

        const writtenPath = join(repoPath, recipePath);
        mkdirSync(dirname(writtenPath), { recursive: true });
        writeFileSync(writtenPath, detected.content, 'utf8');

        return {
          ok: true,
          repoId,
          status,
          offeredForApproval: true,
          approved: false,
          recipePath,
          recipeSha256: detected.sha256,
          recipeContent: detected.content,
          cleanRun,
          replayed: false,
        };
      }).immediate();
    }

    if (action === 'approve' || action === 'reject') {
      const approver = requireNonEmptyString(input.approver, 'approver');
      const now = new Date().toISOString();

      return db.transaction(() => {
        const row = db.query('SELECT * FROM repo_recipes WHERE repo_id = ?').get(repoId) as RepoRecipeRow | null;
        if (!row) throw new Error(`Unknown repository: ${repoId}`);
        if (row.clean_run_ok !== 1) {
          throw new Error('Cannot approve or reject a recipe that did not pass clean-folder verification');
        }

        if (input.prNumber !== undefined && input.prNumber !== null && String(input.prNumber).trim() !== '') {
          const prNumber = String(input.prNumber).trim();
          const newSha = typeof input.recipeContent === 'string' && input.recipeContent.length > 0
            ? sha256(input.recipeContent)
            : (typeof input.recipeSha256 === 'string' && input.recipeSha256.trim()
              ? input.recipeSha256.trim()
              : (db.query('SELECT recipe_sha256 FROM pr_recipe_approvals WHERE repo_id = ? AND pr_number = ? ORDER BY rowid DESC LIMIT 1')
                .get(repoId, prNumber) as { recipe_sha256: string } | null)?.recipe_sha256);
          if (!newSha) throw new Error('PR recipe sha256 or content is required for PR approval');
          const nextStatus = action === 'approve' ? 'approved' : 'rejected';
          db.query(`INSERT INTO pr_recipe_approvals (repo_id, pr_number, recipe_sha256, status, approver, approved_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(repo_id, pr_number, recipe_sha256) DO UPDATE SET
              status = excluded.status, approver = excluded.approver, approved_at = excluded.approved_at`)
            .run(repoId, prNumber, newSha, nextStatus, approver, now);
          if (action === 'approve') {
            db.query('UPDATE repo_recipes SET status = ?, approver = ?, approved_sha256 = ?, approved_at = ?, updated_at = ? WHERE repo_id = ?')
              .run('approved', approver, newSha, now, now, repoId);
          }
          return {
            ok: true,
            repoId,
            prNumber,
            status: nextStatus,
            approved: action === 'approve',
            recipeSha256: newSha,
            approver,
            approvedAt: now,
          };
        }

        if (input.recipeSha256 && input.recipeSha256 !== row.recipe_sha256) {
          throw new Error('Recipe sha256 mismatch');
        }
        if (action === 'approve' && row.status === 'approved' && row.approved_sha256 === row.recipe_sha256) {
          return {
            ok: true,
            repoId,
            status: 'approved',
            approved: true,
            recipePath: row.recipe_path,
            recipeSha256: row.recipe_sha256,
            approver: row.approver,
            approvedAt: row.approved_at,
            replayed: true,
          };
        }
        const nextStatus = action === 'approve' ? 'approved' : 'rejected';
        db.query('UPDATE repo_recipes SET status = ?, approver = ?, approved_sha256 = ?, approved_at = ?, updated_at = ? WHERE repo_id = ?')
          .run(nextStatus, approver, action === 'approve' ? row.recipe_sha256 : null, now, now, repoId);
        return {
          ok: true,
          repoId,
          status: nextStatus,
          approved: action === 'approve',
          recipePath: row.recipe_path,
          recipeSha256: row.recipe_sha256,
          approver,
          approvedAt: now,
          replayed: false,
        };
      }).immediate();
    }

    if (action === 'check-pr') {
      const prNumber = requireNonEmptyString(input.prNumber !== undefined ? String(input.prNumber) : '', 'prNumber');
      if (!Array.isArray(input.changedFiles) || !input.changedFiles.every(f => typeof f === 'string' && f.trim().length > 0)) {
        throw new Error('changedFiles must be an array of non-empty file paths');
      }
      const changedFiles = input.changedFiles.map(f => normalizeRecipePath(f));

      return db.transaction(() => {
        const row = db.query('SELECT * FROM repo_recipes WHERE repo_id = ?').get(repoId) as RepoRecipeRow | null;
        if (!row || row.status !== 'approved' || !row.approved_sha256) {
          return {
            ok: true,
            repoId,
            prNumber,
            allowed: false,
            status: 'blocked',
            waitingForHuman: true,
            recipeChanged: false,
            reason: 'repository-recipe-not-approved',
          };
        }

        const touchesRecipeFile = changedFiles.includes(row.recipe_path);
        const contentSha = typeof input.recipeContent === 'string' && input.recipeContent.length > 0
          ? sha256(input.recipeContent)
          : undefined;
        const contentDiffers = contentSha !== undefined && contentSha !== row.approved_sha256;
        const recipeChanged = touchesRecipeFile || contentDiffers;

        if (!recipeChanged) {
          return {
            ok: true,
            repoId,
            prNumber,
            allowed: true,
            status: 'unchanged',
            waitingForHuman: false,
            recipeChanged: false,
          };
        }

        const targetSha = contentSha ?? (typeof input.recipeSha256 === 'string' && input.recipeSha256.trim()
          ? input.recipeSha256.trim()
          : 'pending-diff');
        const prRow = db.query('SELECT status, approver, approved_at FROM pr_recipe_approvals WHERE repo_id = ? AND pr_number = ? AND recipe_sha256 = ?')
          .get(repoId, prNumber, targetSha) as { status: string; approver: string | null; approved_at: string | null } | null;

        if (prRow?.status === 'approved') {
          return {
            ok: true,
            repoId,
            prNumber,
            allowed: true,
            status: 'approved',
            waitingForHuman: false,
            recipeChanged: true,
            recipeSha256: targetSha,
            approver: prRow.approver,
            approvedAt: prRow.approved_at,
          };
        }

        db.query(`INSERT OR IGNORE INTO pr_recipe_approvals (repo_id, pr_number, recipe_sha256, status, approver, approved_at)
          VALUES (?, ?, ?, 'blocked', NULL, NULL)`).run(repoId, prNumber, targetSha);

        return {
          ok: true,
          repoId,
          prNumber,
          allowed: false,
          status: 'blocked',
          waitingForHuman: true,
          recipeChanged: true,
          recipeSha256: targetSha,
          reason: 'recipe-change-requires-human-approval',
        };
      }).immediate();
    }

    if (action === 'status') {
      const row = db.query('SELECT * FROM repo_recipes WHERE repo_id = ?').get(repoId) as RepoRecipeRow | null;
      if (!row) return { ok: true, repoId, found: false, status: 'unconnected', approved: false };
      return {
        ok: true,
        repoId,
        found: true,
        status: row.status,
        approved: row.status === 'approved',
        offeredForApproval: row.status === 'pending-approval',
        recipePath: row.recipe_path,
        recipeSha256: row.recipe_sha256,
        approvedSha256: row.approved_sha256,
        approver: row.approver,
      };
    }

    throw new Error(`Unsupported action: ${action}`);
  } finally {
    db.close();
  }
}
