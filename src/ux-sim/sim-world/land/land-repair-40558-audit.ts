import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SimWorldScenario } from '../types.js';

export const CELL = 'LAND-REPAIR-40558-1';

const AUDIT_DOC_PATH = 'graphs/loop-agents/land-steward/repair-40558-audit.md';
const CLI_PATH = 'src/loop-agent/cli.ts';
const CONFLICT_PATH = 'src/loop-agent/v3/agent-yaml.ts';
const MISSING_MAIN_PATHS = [
  'src/loop-agent/v3/evolve.ts',
  'src/loop-agent/v3/agent-overlay.ts',
  'src/loop-agent/chat-intents.ts',
] as const;

const WORKTREE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REPAIR-40558-AUDIT',
  title: 'Main supersession and merge conflicts are established without changing the PR branch',
  async run(ctx) {
    const auditAbs = join(WORKTREE_ROOT, AUDIT_DOC_PATH);
    if (!existsSync(auditAbs)) {
      return { ok: false, reason: `Missing ${AUDIT_DOC_PATH}`, diff: auditAbs };
    }
    const audit = readFileSync(auditAbs, 'utf8');
    const cli = readFileSync(join(WORKTREE_ROOT, CLI_PATH), 'utf8');

    const mainSha = audit.match(/Fetched main:\s*`([0-9a-f]{40})`/u)?.[1];
    const prHeadSha = audit.match(/Fetched PR head:\s*`([0-9a-f]{40})`/u)?.[1];
    const mergeBaseSha = audit.match(/Merge base:\s*`([0-9a-f]{40})`/u)?.[1];
    const missingOnMain = MISSING_MAIN_PATHS.filter((rel) => !existsSync(join(WORKTREE_ROOT, rel)));
    const proposalBlock = cli.split("case 'proposal':")[1]?.split('default:')[0] ?? '';
    const cliProposalShowMissing =
      proposalBlock.includes('proposal ls | measure | approve|edit|reply|ignore') &&
      !proposalBlock.includes("sub === 'show'") &&
      !proposalBlock.includes("sub === 'apply'") &&
      !proposalBlock.includes("sub === 'reject'");

    ctx.recorder.event('audit.main-check', {
      cell: CELL,
      mainSha: mainSha ?? null,
      prHeadSha: prHeadSha ?? null,
      mergeBaseSha: mergeBaseSha ?? null,
      missingOnMainCount: missingOnMain.length,
      cliProposalShowMissing,
      mentionsConflictPath: audit.includes(CONFLICT_PATH),
    });

    if (!mainSha || !prHeadSha || !mergeBaseSha || prHeadSha !== '2bf1b2745c7f76c7b555648d99bd55ef10dd174c') {
      return {
        ok: false,
        reason: 'Audit document does not record pinned 40-hex main, PR head, and merge-base SHAs',
        diff: JSON.stringify({ mainSha, prHeadSha, mergeBaseSha }),
      };
    }
    if (missingOnMain.length !== MISSING_MAIN_PATHS.length || !cliProposalShowMissing) {
      return {
        ok: false,
        reason: 'Main state does not match non-superseded audit findings',
        diff: JSON.stringify({ missingOnMain, cliProposalShowMissing }),
      };
    }
    if (!audit.includes(CONFLICT_PATH)) {
      return { ok: false, reason: `Audit document omits conflict path ${CONFLICT_PATH}`, diff: CONFLICT_PATH };
    }

    // Verify read-only `git merge-tree --write-tree` leaves the PR branch ref unmodified while surfacing content conflict.
    const simRepo = mkdtempSync(join(ctx.universeRoot, 'audit-40558-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: simRepo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const write = (rel: string, body: string) => {
      const target = join(simRepo, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, body);
      git('add', rel);
      git('commit', '-qm', `update ${rel}`);
      return git('rev-parse', 'HEAD');
    };

    try {
      git('init', '-qb', 'main');
      git('config', 'user.name', 'SimKit');
      git('config', 'user.email', 'simkit@example.invalid');
      const base = write(CONFLICT_PATH, 'export const schemaVersion = 1;\nexport const policies = [];\n');

      git('checkout', '-qb', 'pr-40558');
      const prHeadBefore = write(CONFLICT_PATH, 'export const schemaVersion = 1;\nexport const evolve = { tunable: [] };\n');

      git('checkout', '-q', 'main');
      const mainHead = write(CONFLICT_PATH, 'export const schemaVersion = 1;\nexport const triggers = [];\n');

      const mergeTree = spawnSync('git', ['merge-tree', '--write-tree', mainHead, prHeadBefore], {
        cwd: simRepo,
        encoding: 'utf8',
      });
      const prHeadAfter = git('rev-parse', 'pr-40558');
      const conflicted = mergeTree.status === 1 && mergeTree.stdout.includes(CONFLICT_PATH);

      ctx.recorder.event('audit.merge-tree', {
        cell: CELL,
        base,
        mainHead,
        prHeadBefore,
        prHeadAfter,
        exitCode: mergeTree.status,
        conflicted,
      });

      if (!conflicted || prHeadBefore !== prHeadAfter) {
        return {
          ok: false,
          reason: 'Read-only merge-tree failed to report conflict without modifying PR ref',
          diff: JSON.stringify({ conflicted, prHeadBefore, prHeadAfter, status: mergeTree.status }),
        };
      }
      return { ok: true };
    } finally {
      rmSync(simRepo, { recursive: true, force: true });
    }
  },
}];
