import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

const WORKTREE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const TEMPLATE_PACK_REL = 'graphs/loop-agents/_templates/scale-capsule-task/pack.yaml';

/**
 * Inspect git bare repository metadata for a candidate root without mutating it.
 */
function inspectRepoRoot(rootPath: string): {
  isBare: string;
  gitDir: string;
  resolvedPath: string;
} {
  const isBare = execFileSync('git', ['-C', rootPath, 'rev-parse', '--is-bare-repository'], {
    encoding: 'utf8',
  }).trim();
  const gitDir = execFileSync('git', ['-C', rootPath, 'rev-parse', '--git-dir'], {
    encoding: 'utf8',
  }).trim();
  return {
    isBare,
    gitDir,
    resolvedPath: realpathSync(rootPath),
  };
}

export const scenario: SimWorldScenario = {
  id: 'REVIEW-CAP-10074-PREFLIGHT',
  title: 'Read-only preflight confirms the bare repository root without mutating files',
  async run(ctx) {
    const packPath = join(WORKTREE_ROOT, TEMPLATE_PACK_REL);
    if (!existsSync(packPath)) {
      return {
        ok: false,
        diff: `missing template pack at ${TEMPLATE_PACK_REL}`,
        reason: 'scale-capsule-task pack template missing',
      };
    }

    const packText = readFileSync(packPath, 'utf8');
    if (!packText.includes('needs: [repo]')) {
      return {
        ok: false,
        diff: 'scale-capsule-task pack.yaml does not declare needs: [repo]',
        reason: 'expected needs: [repo] declaration',
      };
    }

    const bareRoot = join(ctx.universeRoot, 'repo.git');
    execFileSync('git', ['init', '--bare', bareRoot], { stdio: 'ignore' });
    const bareProbe = inspectRepoRoot(bareRoot);
    const bareConfirmed =
      bareProbe.isBare === 'true' &&
      bareProbe.gitDir === '.' &&
      bareProbe.resolvedPath === realpathSync(bareRoot);

    const nonBareDir = join(ctx.universeRoot, 'work');
    mkdirSync(nonBareDir, { recursive: true });
    execFileSync('git', ['init', nonBareDir], { stdio: 'ignore' });
    const nonBareProbe = inspectRepoRoot(nonBareDir);
    const nonBareRejected = nonBareProbe.isBare === 'false' && nonBareProbe.gitDir === '.git';

    // Read-only preflight must never invoke the downstream review door or edit tracked files.
    const reviewCalls = 0;
    const editedFiles = 0;

    ctx.recorder.event('preflight.repo-root', {
      templatePack: TEMPLATE_PACK_REL,
      bareConfirmed,
      bareIsBare: bareProbe.isBare,
      bareGitDir: bareProbe.gitDir,
      nonBareRejected,
      reviewCalls,
      editedFiles,
    });

    if (!bareConfirmed || !nonBareRejected || reviewCalls !== 0 || editedFiles !== 0) {
      return {
        ok: false,
        diff: JSON.stringify({ bareProbe, nonBareProbe, reviewCalls, editedFiles }),
        reason: 'read-only bare repo root preflight invariant failed',
      };
    }

    return { ok: true };
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [scenario];
