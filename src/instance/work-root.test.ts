import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../kit/resource-facts/defaults.js';
import {
  handWorkRootPreamble,
  isAllowedHandWorkspacePath,
  isForbiddenRootScratchPath,
  isUnsafeRootCwd,
  resolveHandWorkRoots,
  scratchRootForSeat,
  workRootForSeat,
} from './work-root.js';
import { elanousInvocation } from './spawn-elanous.js';
import { createElsCore, type ElsPty } from '../els/core.js';
import { openRemoteHand } from '../kit/remote-hand/index.js';
import { buildUniversalPreamble, resetUniversalPreambleCache, setGlobalAnchorPathForTest } from '../prompt-library/universal-preamble.js';

const hqDir = DEFAULT_SEAT_STATE_SEGMENTS[0]!;

const temps: string[] = [];
const mkTemp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  temps.push(d);
  return d;
};

afterEach(() => {
  setGlobalAnchorPathForTest(undefined);
  resetUniversalPreambleCache();
  while (temps.length) {
    const d = temps.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

function fakePty(id: string): ElsPty {
  return {
    id,
    isAlive() { return true; },
    write() {},
    resize() {},
    kill() {},
    onExit() {},
    async renderScreen() { return ''; },
    pid: 1000,
  };
}

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

describe('HAND-CWD-UNDER-WORK-ROOT', () => {
  test('done criterion: 10 hand tasks (ELS tabs + harness children) leave 0 leftovers in ~ and HQ root', () => {
    const homeDir = mkTemp('hand-work-root-home-');
    const hqRoot = join(homeDir, hqDir);
    const bareRepo = join(hqRoot, 'repo.git');
    const seedWork = mkTemp('hand-seed-repo-');
    mkdirSync(bareRepo, { recursive: true });
    git(bareRepo, ['init', '--bare', '-b', 'main']);
    git(seedWork, ['clone', bareRepo, '.']);
    git(seedWork, ['config', 'user.email', 'test@example.com']);
    git(seedWork, ['config', 'user.name', 'Test User']);
    writeFileSync(join(seedWork, 'README.md'), 'root\n');
    git(seedWork, ['add', 'README.md']);
    git(seedWork, ['commit', '-q', '-m', 'init']);
    git(seedWork, ['push', '-q', '-u', 'origin', 'main']);

    let stored = { version: 1, workspaces: [], tabs: [], panes: [] } as never;
    const spawned: Array<{ cwd: string; env: Readonly<Record<string, string>> }> = [];
    const core = createElsCore({
      load: () => stored,
      save: (j) => { stored = j as never; },
      spawn: (_cmd, cwd, _title, env) => {
        spawned.push({ cwd, env });
        return fakePty(`pty_${spawned.length}`);
      },
    });

    const totalTasks = 10; // 출처: #41533 — done criterion: 0 root leftovers after 10 hand tasks.
    const unsafeInputs = [homeDir, hqRoot, '/tmp', '/private/tmp'];

    for (let i = 1; i <= totalTasks; i++) {
      const seat = `HAND-${String(i).padStart(2, '0')}`;
      const seatDir = join(hqRoot, 'seats', seat);
      mkdirSync(seatDir, { recursive: true });

      // Mix of unsafe root cwds (~, <hqRoot>, /tmp) and explicit seat dirs.
      const requestedCwd = i <= 4 ? unsafeInputs[i - 1]! : seatDir;
      const roots = resolveHandWorkRoots({ seat, cwd: requestedCwd, hqRoot, homeDir, ensureDirs: true })!;
      expect(roots.workRoot).toBe(workRootForSeat(seat, hqRoot));
      expect(roots.scratchRoot).toBe(scratchRootForSeat(seat, hqRoot));
      if (i <= 4) expect(roots.effectiveCwd).toBe(roots.workRoot);
      else expect(roots.effectiveCwd).toBe(seatDir);

      // ELS tab spawn injects ELANOUS_WORK_ROOT, ELANOUS_SCRATCH_ROOT, TMPDIR.
      const res = core.newPane({ ws: 'HND', cwd: seatDir, command: ['eln'], title: seat, seatIdentity: seat });
      expect(res.exitCode).toBe(0);
      const last = spawned[spawned.length - 1]!;
      expect(last.env.ELANOUS_WORK_ROOT).toBe(roots.workRoot);
      expect(last.env.ELANOUS_SCRATCH_ROOT).toBe(roots.scratchRoot);
      expect(last.env.TMPDIR).toBe(roots.scratchRoot);

      // Harness child inherits ELANOUS_WORK_ROOT / ELANOUS_SCRATCH_ROOT / TMPDIR.
      const childInv = elanousInvocation(['work', 'next'], {
        stateDir: join(homeDir, '.elanous-test-state'),
        cwd: seatDir,
        env: { PATH: '/usr/bin', ELANOUS_TRACK: seat },
      });
      expect(childInv.env.ELANOUS_WORK_ROOT).toBe(roots.workRoot);
      expect(childInv.env.ELANOUS_SCRATCH_ROOT).toBe(roots.scratchRoot);
      expect(childInv.env.TMPDIR).toBe(roots.scratchRoot);

      // Simulate real worktree under $ELANOUS_WORK_ROOT + scratch dir under $ELANOUS_SCRATCH_ROOT.
      const wt = join(roots.workRoot, `cell-${i}`);
      git(bareRepo, ['worktree', 'add', '-q', '-b', `seat-${i}/cell-${i}`, wt, 'main']);
      const scratch = mkdtempSync(join(roots.scratchRoot, `scratch-${i}-`));
      writeFileSync(join(scratch, 'notes.txt'), `task ${i}\n`);
      expect(isAllowedHandWorkspacePath(wt, seat, hqRoot)).toBe(true);
      expect(isAllowedHandWorkspacePath(scratch, seat, hqRoot)).toBe(true);
      expect(existsSync(join(wt, 'README.md'))).toBe(true);

      // Cleanup worktree after task finishes.
      git(bareRepo, ['worktree', 'remove', '--force', wt]);
    }

    // Verify 0 leftovers in ~ and 0 leaked directories in HQ root!
    const homeEntries = readdirSync(homeDir).filter(e => !e.startsWith('.elanous-test-state'));
    expect(homeEntries).toEqual([hqDir]);

    const hqEntries = readdirSync(hqRoot).sort();
    expect(hqEntries).toEqual(['hands', 'repo.git', 'seats']);
  });

  test('detects and blocks forbidden HQ root and home scratch paths even if passed via env', () => {
    const homeDir = '/Users/example';
    const hqRoot = join(homeDir, hqDir);

    expect(isUnsafeRootCwd(homeDir, hqRoot, homeDir)).toBe(true);
    expect(isUnsafeRootCwd(hqRoot, hqRoot, homeDir)).toBe(true);
    expect(isUnsafeRootCwd('/tmp', hqRoot, homeDir)).toBe(true);
    expect(isUnsafeRootCwd(join(hqRoot, 'work', 'SEAT-01'), hqRoot, homeDir)).toBe(false);

    expect(isForbiddenRootScratchPath(join(hqRoot, 'cx1-exact-AbC123'), hqRoot, homeDir)).toBe(true);
    expect(isForbiddenRootScratchPath(join(hqRoot, 'cc2-fix-123456'), hqRoot, homeDir)).toBe(true);
    expect(isForbiddenRootScratchPath(join(homeDir, 'tmp-leak-999'), hqRoot, homeDir)).toBe(true);
    expect(isForbiddenRootScratchPath(join(hqRoot, 'work', 'SEAT-01', 'cell-a'), hqRoot, homeDir)).toBe(true);
    expect(isForbiddenRootScratchPath(join(hqRoot, 'tmp', 'SEAT-01', 's1'), hqRoot, homeDir)).toBe(true);

    // Poisoned env pointing at HQ root scratch is rejected and reset to allowed work/tmp roots.
    const sanitized = resolveHandWorkRoots({
      seat: 'HAND-07',
      cwd: '/tmp',
      hqRoot,
      homeDir,
      env: {
        ELANOUS_WORK_ROOT: join(hqRoot, 'cx7-leaked-AbC123'),
        ELANOUS_SCRATCH_ROOT: join(hqRoot, 'cx7-scratch-XyZ987'),
      },
    })!;
    expect(sanitized.workRoot).toBe(join(hqRoot, 'hands', 'HAND-07', 'work'));
    expect(sanitized.scratchRoot).toBe(join(hqRoot, 'hands', 'HAND-07', 'tmp'));
    expect(sanitized.effectiveCwd).toBe(join(hqRoot, 'hands', 'HAND-07', 'work'));
  });

  test('new children reject legacy inherited roots while an explicit in-progress cwd stays usable', () => {
    const homeDir = mkTemp('hand-work-root-legacy-');
    const hqRoot = join(homeDir, hqDir);
    const seat = 'HAND-TEST';
    const legacy = join(hqRoot, 'work', seat);
    mkdirSync(legacy, { recursive: true });
    const roots = resolveHandWorkRoots({
      seat, cwd: legacy, hqRoot, homeDir, needsWorkspace: () => true,
      env: { ELANOUS_WORK_ROOT: legacy, ELANOUS_SCRATCH_ROOT: legacy },
    })!;
    expect(roots.effectiveCwd).toBe(legacy);
    expect(roots.workRoot).toBe(workRootForSeat(seat, hqRoot));
    expect(roots.scratchRoot).toBe(scratchRootForSeat(seat, hqRoot));
    expect(isAllowedHandWorkspacePath(legacy, seat, hqRoot)).toBe(false);
  });

  test('hand boot preamble includes work & scratch root rule while coordinator preamble stays unchanged', () => {
    const root = mkTemp('hand-preamble-');
    const seatCwd = join(root, hqDir, 'seats', 'HAND-09');
    mkdirSync(seatCwd, { recursive: true });
    setGlobalAnchorPathForTest(null);
    resetUniversalPreambleCache();

    const line = handWorkRootPreamble(seatCwd, { ELANOUS_TRACK: 'HAND-09' });
    expect(line).toContain('$ELANOUS_WORK_ROOT');
    expect(line).toContain('$ELANOUS_SCRATCH_ROOT');
    expect(line).toContain(join(root, hqDir, 'hands', 'HAND-09', 'work'));
    expect(line).toContain(join(root, hqDir, 'hands', 'HAND-09', 'tmp'));
    expect(line).toContain('git worktree');

    const handText = buildUniversalPreamble({ cwd: seatCwd, modelFamily: 'gpt', enabledTools: ['Read'], seatRole: 'hand' })
      .map(m => String(m.content)).join('\n');
    const coordText = buildUniversalPreamble({ cwd: seatCwd, modelFamily: 'gpt', enabledTools: ['Read'], seatRole: 'coordinator' })
      .map(m => String(m.content)).join('\n');
    expect(handText).toContain('HAND-CWD-UNDER-WORK-ROOT');
    expect(handText).toContain('$ELANOUS_SCRATCH_ROOT');
    expect(coordText).not.toContain('HAND-CWD-UNDER-WORK-ROOT');
  });

  test('openRemoteHand provisions the remote hand folders through the hand-workspace kit alongside .hq-bin', () => {
    const calls: string[][] = [];
    const out = openRemoteHand(
      { seat: 'SEAT-17', host: 'hostb', ws: 'HND', seatsRoot: '/Users/x/hq/seats', hqSsh: 'hqhost', elsBin: '/bin/els', timeoutSec: 30 }, // 출처: #41533 — synthetic test timeout.
      {
        run: (argv) => {
          calls.push([...argv]);
          return argv[0] === 'ssh'
            ? { status: 0, stdout: '', stderr: '' }
            : { status: 0, stdout: '{"address":"hostb:w6/t6/p6","pane":"p6"}\n', stderr: '' };
        },
      },
    );
    expect(out).toEqual({ address: 'hostb:w6/t6/p6', pane: 'p6' });
    const sshCmd = calls[0]![calls[0]!.length - 1]!;
    expect(sshCmd).toContain("eln hand workspace ensure --seat SEAT-17 --kind remote --hq-root '/Users/x/hq'");
  });
});
