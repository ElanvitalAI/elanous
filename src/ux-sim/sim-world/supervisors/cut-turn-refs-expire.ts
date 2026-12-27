// CUT-TURN-REFS-EXPIRE — Expired cut-turn refs are listed with unmerged status and never deleted where no forge keeps their commit
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { convergeGitHost } from '../../../kit/git-ref-hygiene/host.js';
import { loadGitHygienePolicy } from '../../../kit/git-ref-hygiene/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID_ARGS = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com'];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', [...ID_ARGS, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CUT-TURN-REFS-EXPIRE',
    title: 'Expired cut-turn refs are listed with unmerged status and never deleted where no forge keeps their commit',
    async run(ctx) {
      const home = join(ctx.universeRoot, 'cut-turn-refs-expire');
      const offHome = join(ctx.universeRoot, 'cut-turn-refs-expire-delete-off');
      try {
        const policy = loadGitHygienePolicy();
        const spec = policy.repos.pregate_mirror;
        if (!spec) return simWorldFailure('missing pregate_mirror in policy', 'missing pregate_mirror');

        const repo = join(home, spec.paths[0]!);
        mkdirSync(repo, { recursive: true });
        git(repo, 'init', '-q', '--object-format=sha1', '--initial-branch=main');
        git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
        const baseSha = git(repo, 'rev-parse', 'HEAD');

        // Create an unmerged commit (detached, not on any branch).
        git(repo, 'checkout', '-q', '--detach', baseSha);
        git(repo, 'commit', '-q', '--allow-empty', '-m', 'cut-turn-unmerged');
        const unmergedSha = git(repo, 'rev-parse', 'HEAD');
        git(repo, 'checkout', '-q', 'main');

        const now = 1_800_000_000_000;
        const expiredTime = new Date(now - 8 * 86_400_000);
        const freshTime = new Date(now - 1 * 86_400_000);

        const refMerged = 'refs/elanous/cut-turn/expired-merged';
        const refUnmerged = 'refs/elanous/cut-turn/expired-unmerged';
        const refFresh = 'refs/elanous/cut-turn/fresh-unmerged';
        const refBroken = 'refs/elanous/cut-turn/aaa-broken-read';

        git(repo, 'update-ref', refMerged, baseSha);
        git(repo, 'update-ref', refUnmerged, unmergedSha);
        git(repo, 'update-ref', refFresh, unmergedSha);
        // Write a broken loose ref whose object does not exist (sorts first as aaa-broken-read).
        mkdirSync(join(repo, '.git', 'refs', 'elanous', 'cut-turn'), { recursive: true });
        writeFileSync(join(repo, '.git', refBroken), '000000000000000000000000000000000000dead\n');

        utimesSync(join(repo, '.git', refMerged), expiredTime, expiredTime);
        utimesSync(join(repo, '.git', refUnmerged), expiredTime, expiredTime);
        utimesSync(join(repo, '.git', refFresh), freshTime, freshTime);
        utimesSync(join(repo, '.git', refBroken), expiredTime, expiredTime);

        const [row1] = convergeGitHost(policy, now, home);
        const [row2] = convergeGitHost(policy, now + 60_000, home);
        const afterRefs = git(repo, 'for-each-ref', '--format=%(refname)', 'refs/elanous/cut-turn/').split('\n').filter(Boolean);

        const expired = row1?.expired_cut_turn ?? [];
        const brokenEntry = expired.find(e => e.name === refBroken);
        const mergedEntry = expired.find(e => e.name === refMerged);
        const unmergedEntry = expired.find(e => e.name === refUnmerged);
        const freshEntry = expired.find(e => e.name === refFresh);

        const C1 =
          policy.cut_turn_refs.prefix === 'refs/elanous/cut-turn/' &&
          policy.cut_turn_refs.ttl_days === 5 &&
          policy.cut_turn_refs.delete === true && // no forge remote here: nothing is confirmed, so nothing goes
          row1?.unconfirmed === 2 &&
          row1.status === 'ok' &&
          (row1.deleted?.length ?? -1) === 0 &&
          expired.length === 3 &&
          mergedEntry?.unmerged === false &&
          unmergedEntry?.unmerged === true &&
          afterRefs.length === 4;

        const E1 =
          freshEntry === undefined &&
          brokenEntry?.unmerged === 'unknown' &&
          typeof brokenEntry?.error === 'string' &&
          brokenEntry.error.startsWith('could not read:');

        const U1 =
          row2?.status === 'ok' &&
          (row2.deleted?.length ?? -1) === 0 &&
          (row2.expired_cut_turn?.length ?? 0) === 3;

        // Verify the full CUT-TURN-REFS-EXPIRE promise with policy deletion explicitly disabled.
        const offPolicy = { ...policy, cut_turn_refs: { ...policy.cut_turn_refs, delete: false } };
        const offRepo = join(offHome, spec.paths[0]!);
        mkdirSync(offRepo, { recursive: true });
        git(offRepo, 'init', '-q', '--object-format=sha1', '--initial-branch=main');
        git(offRepo, 'commit', '-q', '--allow-empty', '-m', 'base');
        const offBaseSha = git(offRepo, 'rev-parse', 'HEAD');
        git(offRepo, 'checkout', '-q', '--detach', offBaseSha);
        git(offRepo, 'commit', '-q', '--allow-empty', '-m', 'cut-turn-unmerged');
        const offUnmergedSha = git(offRepo, 'rev-parse', 'HEAD');
        git(offRepo, 'checkout', '-q', 'main');

        const offMergedRef = 'refs/elanous/cut-turn/expired-merged';
        const offUnmergedRef = 'refs/elanous/cut-turn/expired-unmerged';
        const offFreshRef = 'refs/elanous/cut-turn/fresh-unmerged';
        git(offRepo, 'update-ref', offMergedRef, offBaseSha);
        git(offRepo, 'update-ref', offUnmergedRef, offUnmergedSha);
        git(offRepo, 'update-ref', offFreshRef, offUnmergedSha);
        utimesSync(join(offRepo, '.git', offMergedRef), expiredTime, expiredTime);
        utimesSync(join(offRepo, '.git', offUnmergedRef), expiredTime, expiredTime);
        utimesSync(join(offRepo, '.git', offFreshRef), freshTime, freshTime);

        const [offRow] = convergeGitHost(offPolicy, now, offHome);
        const offExpired = offRow?.expired_cut_turn ?? [];
        const offRefs = git(offRepo, 'for-each-ref', '--format=%(refname)', 'refs/elanous/cut-turn/').split('\n').filter(Boolean);

        const deleteOff =
          offPolicy.cut_turn_refs.prefix === 'refs/elanous/cut-turn/' &&
          offPolicy.cut_turn_refs.ttl_days === 5 &&
          offPolicy.cut_turn_refs.delete === false &&
          offRow?.status === 'ok' &&
          (offRow.deleted?.length ?? -1) === 0 &&
          offRow?.unconfirmed === undefined &&
          offExpired.length === 2 &&
          offExpired.find(entry => entry.name === offMergedRef)?.unmerged === false &&
          offExpired.find(entry => entry.name === offUnmergedRef)?.unmerged === true &&
          !offExpired.some(entry => entry.name === offFreshRef) &&
          offRefs.length === 3 &&
          offRefs.includes(offMergedRef) &&
          offRefs.includes(offUnmergedRef) &&
          offRefs.includes(offFreshRef);

        ctx.recorder.event('cut-turn-refs-expire', {
          C1,
          E1,
          U1,
          deleteOff,
          expired,
          deleted1: row1?.deleted,
          deleted2: row2?.deleted,
          afterRefs,
          offExpired,
          offDeleted: offRow?.deleted,
          offRefs,
        });

        if (C1 && E1 && U1 && deleteOff) return { ok: true };
        return simWorldFailure(
          `C1=${C1} E1=${E1} U1=${U1} deleteOff=${deleteOff}`,
          JSON.stringify({ C1, E1, U1, deleteOff, expired, deleted1: row1?.deleted, deleted2: row2?.deleted, afterRefs, offExpired, offDeleted: offRow?.deleted, offRefs }),
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(offHome, { recursive: true, force: true });
      }
    },
  },
];
