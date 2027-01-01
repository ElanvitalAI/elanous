// FOLDER-REMOVAL-WRITES-THE-COMMIT — Record commit and retention location before deleting completed task folders.
// Real: git, origin.git bare repo, runHandWtAge/reapFleetCapsules/reapMissionWorktrees/reclaimWorktrees/scanAndCleanGitWorktreesPaged,
// and removed-folders.jsonl. Stand-ins: clock, freeMb, busyPaths, remote URL for origin.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { liveHandWtAgeDeps, loadHandWtAgePolicy, runHandWtAge, type HandWtAgeDeps } from '../../../kit/reap/hand-wt-age.js';
import { loadMacrophageHygienePolicy, scanAndCleanGitWorktreesPaged } from '../../../kit/reap/hygiene.js';
import { openDeletionList } from '../../../kit/reap/listed-first.js';
import { readRemovedFoldersLedger, removedFoldersLedgerPath } from '../../../kit/reap/removed-commit-ledger.js';
import { reclaimWorktrees } from '../../../kit/reap/worktree-reclaim.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'FOLDER-REMOVAL-WRITES-THE-COMMIT',
    title: 'Record commit and retention location before deleting completed task folders',
    async run(ctx) {
      try {
        const base = ctx.universeRoot;
        const home = join(base, 'home');
        const hands = join(home, 'hands');
        const fleet = join(home, 'fleet-work');
        const state = join(home, '.elanous');
        const repo = join(base, 'repo');
        const origin = join(base, 'origin.git');
        const policy = loadHandWtAgePolicy();
        mkdirSync(hands, { recursive: true });
        mkdirSync(fleet, { recursive: true });
        mkdirSync(state, { recursive: true });
        mkdirSync(repo, { recursive: true });

        const git = (cwd: string, ...args: string[]) =>
          execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@elanous.local', ...args], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }).trim();

        git(repo, 'init', '-q', '-b', 'main');
        writeFileSync(join(repo, '.gitignore'), '.elanous/\n');
        writeFileSync(join(repo, 'base.txt'), 'base\n');
        git(repo, 'add', '.');
        git(repo, 'commit', '-qm', 'base');
        git(repo, 'clone', '-q', '--bare', repo, origin);
        git(repo, 'remote', 'add', 'origin', origin);
        git(repo, 'update-ref', 'refs/remotes/origin/main', 'HEAD');

        const makeCapsule = (name: string) => {
          const batch = join(fleet, `fc-${name}`);
          const tree = join(batch, 'tree');
          mkdirSync(batch, { recursive: true });
          git(repo, 'worktree', 'add', '-q', '-b', `scene-${name}`, tree);
          writeFileSync(join(batch, 'launch.pid'), '99999999');
          writeFileSync(join(batch, 'receipt.json'), '{"status":"done"}');
          mkdirSync(join(tree, '.elanous'), { recursive: true });
          writeFileSync(join(tree, '.elanous', 'record.json'), '{"ok":true}');
          return tree;
        };

        // C1 + U1: pushed capsule tree
        const saved = makeCapsule('saved');
        writeFileSync(join(saved, 'work.txt'), 'saved work\n');
        git(saved, 'add', 'work.txt');
        git(saved, 'commit', '-qm', 'saved commit');
        git(saved, 'push', '-q', 'origin', 'HEAD:refs/heads/scene-saved');
        const savedHead = git(saved, 'rev-parse', 'HEAD');

        // E1: unpushed capsule tree (not on GitHub, not at HQ)
        const onlyHere = makeCapsule('only-here');
        writeFileSync(join(onlyHere, 'local.txt'), 'only here\n');
        git(onlyHere, 'add', 'local.txt');
        git(onlyHere, 'commit', '-qm', 'only here');

        // E2: mission worktree whose removal fails across two passes
        const missionBatch = join(fleet, 'batch-e2');
        const missionCell = join(missionBatch, 'cell-1');
        mkdirSync(missionBatch, { recursive: true });
        git(repo, 'worktree', 'add', '-q', '-b', 'mission-e2', missionCell);
        writeFileSync(join(missionCell, 'm.txt'), 'mission\n');
        git(missionCell, 'add', 'm.txt');
        git(missionCell, 'commit', '-qm', 'mission work');
        git(missionCell, 'push', '-q', 'origin', 'HEAD:refs/heads/mission-e2');
        const missionHead = git(missionCell, 'rev-parse', 'HEAD');
        mkdirSync(join(state, 'agent-missions'), { recursive: true });
        writeFileSync(
          join(state, 'agent-missions', 'mission-e2.json'),
          JSON.stringify({ cwd: missionCell, status: 'completed', updatedAt: new Date(Date.now() + 10_000).toISOString() }),
        );
        const oldTime = new Date(Date.now() - (policy.missionIdleHours + 2) * 3_600_000);
        utimesSync(missionCell, oldTime, oldTime);

        const nowMs = Date.now() + (policy.missionIdleHours + 1) * 3_600_000;
        let clock = nowMs, diskIsLow = false;
        const ledgerPath = removedFoldersLedgerPath(state);
        let sawLedgerBeforeSavedRemove = false;
        let failMissionRemove = true;
        let headChangedInjected = false;
        const headChangedRef = { tree: '' };
        const removedWorktreeCalls: string[] = [];

        const deps: HandWtAgeDeps = {
          ...liveHandWtAgeDeps,
          now: () => new Date(clock),
          freeMb: () => policy.pressure.freeMbBelow + (diskIsLow ? -100 : 100),
          busyPaths: () => [],
          // HQ said that it holds every commit here except the one that is only on this server.
          heldAtHq: (_, commit) => commit !== git(onlyHere, 'rev-parse', 'HEAD'),
          hqHost: () => null,
          git: (args, cwd, timeoutMs, env) => {
            if (args[0] === 'remote' && args[1] === 'get-url') {
              return { status: 0, stdout: 'https://github.com/scene/repo.git' };
            }
            if (args[0] === 'worktree' && args[1] === 'remove') {
              removedWorktreeCalls.push(args[2] ?? cwd);
              if (args[2] === saved || cwd === saved) {
                const rows = readRemovedFoldersLedger(ledgerPath);
                sawLedgerBeforeSavedRemove = rows.some(
                  r => r.folder === saved && r.commit === savedHead && r.where === `hq:${savedHead}`,
                );
              }
              if ((args[2] === missionCell || cwd === missionCell) && failMissionRemove) {
                return { status: 1, stdout: '' };
              }
            }
            if (
              headChangedRef.tree
              && cwd === headChangedRef.tree
              && args[0] === 'rev-parse'
              && args[1] === '--verify'
              && args[2] === 'HEAD'
              && !headChangedInjected
              && readRemovedFoldersLedger(ledgerPath).some(r => r.folder === headChangedRef.tree)
            ) {
              headChangedInjected = true;
              writeFileSync(join(headChangedRef.tree, 'late.txt'), 'late commit\n');
              git(headChangedRef.tree, 'add', 'late.txt');
              git(headChangedRef.tree, 'commit', '-qm', 'late commit');
            }
            return liveHandWtAgeDeps.git(args, cwd, timeoutMs, env);
          },
        };

        const runPass = () => {
          const list = openDeletionList(join(state, 'listed.json'), new Date(clock), policy.listedForMin);
          const receipt = runHandWtAge(
            { root: hands, homeDir: home, stateRoot: state, apply: true, policy, list },
            deps,
          );
          list.save();
          return receipt;
        };

        // Pass 1: list eligible folders
        const listed = runPass();
        assert.equal(listed.removed.length, 0);

        // Pass 2: after wait, remove saved (C1), keep only-here (E1), fail missionCell (E2)
        clock += (policy.listedForMin + 1) * 60_000;
        const pass2 = runPass();
        assert.equal(existsSync(saved), false, 'C1: saved capsule tree must be removed');
        assert.equal(sawLedgerBeforeSavedRemove, true, 'C1: ledger line must exist BEFORE git worktree remove runs');
        assert.equal(existsSync(onlyHere), true, 'E1: unpushed capsule tree must stay');
        assert.ok((pass2.kept['hq-unavailable'] ?? 0) >= 1, 'E1: unpushed reason recorded');
        assert.equal(existsSync(missionCell), true, 'E2: failed removal leaves folder intact');
        assert.ok((pass2.kept['remove-failed'] ?? 0) >= 1, 'E2: remove-failed recorded');

        let ledger = readRemovedFoldersLedger(ledgerPath);
        const savedRows = ledger.filter(r => r.folder === saved);
        assert.equal(savedRows.length, 1);
        assert.equal(savedRows[0]!.commit, savedHead);
        assert.equal(savedRows[0]!.commit.length, 40);
        assert.equal(savedRows[0]!.where, `hq:${savedHead}`);

        const missionRowsPass2 = ledger.filter(r => r.folder === missionCell);
        assert.equal(missionRowsPass2.length, 1);
        assert.equal(missionRowsPass2[0]!.status, 'remove-failed');
        assert.equal(missionRowsPass2[0]!.commit, missionHead);

        // Pass 3 (E2 second pass): still fails, must NOT add a second line
        const pass3 = runPass();
        assert.ok((pass3.kept['remove-failed'] ?? 0) >= 1);
        ledger = readRemovedFoldersLedger(ledgerPath);
        assert.equal(ledger.filter(r => r.folder === missionCell).length, 1, 'E2: second pass must not duplicate line');
        failMissionRemove = false;
        rmSync(missionBatch, { recursive: true, force: true });

        // C2: unwritable ledger -> folder stays and reason is recorded
        const unwritable = makeCapsule('unwritable-ledger');
        writeFileSync(join(unwritable, 'u.txt'), 'u\n');
        git(unwritable, 'add', 'u.txt');
        git(unwritable, 'commit', '-qm', 'unwritable test');
        git(unwritable, 'push', '-q', 'origin', 'HEAD:refs/heads/scene-unwritable-ledger');
        runPass(); // list it
        clock += (policy.listedForMin + 1) * 60_000;
        const reaperDir = dirname(ledgerPath);
        chmodSync(reaperDir, 0o500);
        try {
          const passC2 = runPass();
          assert.equal(existsSync(unwritable), true, 'C2: folder must stay when ledger cannot be written');
          assert.equal(passC2.kept['commit-ledger-unwritable'], 1, 'C2: commit-ledger-unwritable reason recorded');
        } finally {
          chmodSync(reaperDir, 0o700);
        }

        // E3: HEAD changes right before removal -> folder stays, worktree remove not called
        const headChanged = makeCapsule('head-changed');
        writeFileSync(join(headChanged, 'hc.txt'), 'hc\n');
        git(headChanged, 'add', 'hc.txt');
        git(headChanged, 'commit', '-qm', 'hc');
        git(headChanged, 'push', '-q', 'origin', 'HEAD:refs/heads/scene-head-changed');
        headChangedRef.tree = headChanged;
        runPass(); // list it
        clock += (policy.listedForMin + 1) * 60_000;
        const passE3 = runPass();
        assert.equal(existsSync(headChanged), true, 'E3: folder must stay when HEAD changed before removal');
        assert.equal(passE3.kept['head-changed'], 1, 'E3: head-changed reason recorded');
        assert.equal(removedWorktreeCalls.includes(headChanged), false, 'E3: worktree remove must not run after HEAD change');

        // A batch that holds no checkout has no commit: its line names the copy that was kept, and without the line it stays
        const plain = join(fleet, 'fc-plain');
        mkdirSync(plain);
        writeFileSync(join(plain, 'goals.json'), '{"goals":[]}');
        writeFileSync(join(plain, 'batch.rc'), '0\n');
        for (const f of ['goals.json', 'batch.rc', '.']) utimesSync(join(plain, f), oldTime, oldTime);
        clock += 30 * 24 * 3_600_000;
        diskIsLow = true;   // such a batch is looked at only then
        runPass(); // list it
        clock += (policy.listedForMin + 1) * 60_000;
        chmodSync(reaperDir, 0o500);
        try {
          runPass();
          assert.equal(existsSync(plain), true, 'a batch without a checkout stays when its line cannot be written');
        } finally { chmodSync(reaperDir, 0o700); }
        runPass();
        assert.equal(existsSync(plain), false);
        const plainRow = readRemovedFoldersLedger(ledgerPath).filter(r => r.folder === plain);
        assert.deepEqual(plainRow.map(r => [r.commit, r.status]), [['unknown', 'removed']]);
        assert.equal(existsSync(plainRow[0]!.where.replace(/^copy:/, '')), true, 'the copy it names is there');
        assert.equal(readRemovedFoldersLedger(ledgerPath).find(r => r.folder === saved)!.status, 'removed');
        diskIsLow = false;

        // Other paths: reclaimWorktrees & scanAndCleanGitWorktreesPaged
        const repo2 = join(base, 'repo2');
        const origin2 = join(base, 'origin2.git');
        mkdirSync(repo2, { recursive: true });
        git(repo2, 'init', '-q', '-b', 'main');
        writeFileSync(join(repo2, 'base.txt'), 'base\n');
        git(repo2, 'add', '.');
        git(repo2, 'commit', '-qm', 'base');
        git(repo2, 'clone', '-q', '--bare', repo2, origin2);
        git(repo2, 'remote', 'add', 'origin', origin2);
        git(repo2, 'fetch', '-q', 'origin');

        const oldWt = new Date(Date.now() - 10 * 24 * 3_600_000);
        const reclaimTree = join(base, 'reclaim-wt');
        git(repo2, 'worktree', 'add', '-q', '-b', 'reclaim-b', reclaimTree);
        const reclaimHead = git(reclaimTree, 'rev-parse', 'HEAD');
        utimesSync(join(reclaimTree, 'base.txt'), oldWt, oldWt);
        utimesSync(reclaimTree, oldWt, oldWt);
        const reclaimRes = reclaimWorktrees({
          repoGit: join(repo2, '.git'),
          originMain: git(repo2, 'rev-parse', 'HEAD'),
          stateRoot: state,
          apply: true,
          nowMs: Date.now() + 2 * 3_600_000,
          cwds: () => [],
          policy: { minAgeH: 1, maxPerRun: 5, keepPrefixes: [], countMax: 10 },
        });
        assert.deepEqual(reclaimRes.removed, [reclaimTree], `reclaimWorktrees kept=${JSON.stringify(reclaimRes.kept)}`);
        assert.equal(
          readRemovedFoldersLedger(ledgerPath).some(r => r.folder === reclaimTree && r.commit === reclaimHead),
          true,
          'worktree-reclaim writes commit ledger line before removal',
        );

        const hygieneTree = join(base, 'hygiene-wt');
        git(repo2, 'worktree', 'add', '-q', '-b', 'hygiene-b', hygieneTree);
        const hygieneHead = git(hygieneTree, 'rev-parse', 'HEAD');
        utimesSync(join(hygieneTree, 'base.txt'), oldWt, oldWt);
        utimesSync(hygieneTree, oldWt, oldWt);
        utimesSync(join(repo2, '.git', 'worktrees', 'hygiene-wt', 'HEAD'), oldWt, oldWt);
        utimesSync(join(repo2, '.git', 'worktrees', 'hygiene-wt', 'index'), oldWt, oldWt);
        const hygienePolicy = loadMacrophageHygienePolicy();
        const hygieneRes = scanAndCleanGitWorktreesPaged({
          repoPath: repo2,
          stateRoot: state,
          policy: { ...hygienePolicy, wtHygiene: { ...hygienePolicy.wtHygiene, staleDays: 1 } },
          apply: true,
          openHeads: new Set<string>(),
          busyPaths: [],
        });
        assert.deepEqual(hygieneRes.removed, [hygieneTree], `hygiene skipped=${JSON.stringify(hygieneRes.skipped)}`);
        assert.equal(
          readRemovedFoldersLedger(ledgerPath).some(r => r.folder === hygieneTree && r.commit === hygieneHead),
          true,
          'wt-hygiene writes commit ledger line before removal',
        );

        ctx.recorder.event('folder-removal-writes-the-commit', {
          savedHead,
          missionHead,
          reclaimHead,
          hygieneHead,
          ledgerCount: readRemovedFoldersLedger(ledgerPath).length,
        });
        return { ok: true };
      } catch (error) {
        return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
      }
    },
  },
];
