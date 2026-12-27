// GOAL-FU-MAIN-E2B817F5F828060FF671-PROOF — verifies recovery failure BEF35CC744B646E38ECE-6350
// for `src/instance/state-dir-provenance-ratchet.test.ts`:
//   C1/U1: the recorded ratchet test runs green on clean main (repaired by PR #56362 / c6ca18fc3a).
//   E1:    removing the PR #56362 repair from `src/ux-sim/sim-world/ops/repair-lane-hands-the-head.ts`
//          in an isolated checkout copy makes the exact ratchet test fail and report that offender.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const SCENE_ID = 'GOAL-FU-MAIN-E2B817F5F828060FF671-PROOF';
const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RATCHET_TEST_REL = 'src/instance/state-dir-provenance-ratchet.test.ts';
const REPAIRED_FILE_REL = 'src/ux-sim/sim-world/ops/repair-lane-hands-the-head.ts';
const TEST_DESCRIBE = '래칫 — 자식 env 에 뿌리를 세우면 «출처»도 세운다';
const TEST_NAME = 'ELANOUS_STATE_DIR 을 쓰는 파일은 ELANOUS_STATE_DIR_SOURCE 도 쓴다';
const TEST_PATTERN = `${TEST_NAME}$`;
const REPAIR_ANCHOR = "spawnElanousSync(['--config-dir', state, ...args], { cwd: at(host), stateDir: state,";
const ENV_ANCHOR = "ELANOUS_HOME: join(home, 'app'), ELANOUS_TRACK: 'OP'";
const STATE_DIR_ENV_KEY = 'ELANOUS_STATE_DIR';

function linkEntry(srcPath: string, dstPath: string): void {
  const isDir = statSync(srcPath).isDirectory();
  symlinkSync(srcPath, dstPath, isDir ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file');
}

function mirrorWithOverlay(srcRoot: string, dstRoot: string, overlays: ReadonlyMap<string, string>): void {
  const expandedDirs = new Set<string>();
  for (const rel of overlays.keys()) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) expandedDirs.add(parts.slice(0, i).join('/'));
  }
  const walkMirror = (relDir: string) => {
    const srcDir = relDir ? join(srcRoot, relDir) : srcRoot;
    const dstDir = relDir ? join(dstRoot, relDir) : dstRoot;
    mkdirSync(dstDir, { recursive: true });
    for (const name of readdirSync(srcDir)) {
      const rel = relDir ? `${relDir}/${name}` : name;
      const srcPath = join(srcDir, name);
      const dstPath = join(dstDir, name);
      const override = overlays.get(rel);
      if (override !== undefined) writeFileSync(dstPath, override, 'utf8');
      else if (expandedDirs.has(rel)) walkMirror(rel);
      else linkEntry(srcPath, dstPath);
    }
  };
  walkMirror('');
}

function runRatchetCheck(cwd: string): { status: number | null; output: string; error?: string } {
  const run = spawnSync(process.execPath, ['test', RATCHET_TEST_REL, '-t', TEST_PATTERN], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
  });
  return {
    status: run.status,
    output: `${run.stdout ?? ''}\n${run.stderr ?? ''}`,
    error: run.error?.message,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: SCENE_ID,
  title: 'state-dir provenance ratchet passes on main and fails when PR #56362 repair is removed',
  async run(ctx) {
    // C1/U1: verify the exact recorded test passes on the real repository checkout.
    const mainRun = runRatchetCheck(REPO_ROOT);
    const passLine = `(pass) ${TEST_DESCRIBE} > ${TEST_NAME}`;
    if (
      mainRun.error
      || mainRun.status !== 0
      || !/\b1 pass\b/.test(mainRun.output)
      || !/\b0 fail\b/.test(mainRun.output)
      || !mainRun.output.includes(passLine)
    ) {
      return simWorldFailure(
        `Main ratchet check failed (status=${String(mainRun.status)}, error=${String(mainRun.error)}):\n${mainRun.output.slice(-4000)}`,
        SCENE_ID,
      );
    }

    // Verify PR #56362 repair is present in repair-lane-hands-the-head.ts.
    const repairedSource = readFileSync(join(REPO_ROOT, REPAIRED_FILE_REL), 'utf8');
    if (repairedSource.split(REPAIR_ANCHOR).length !== 2 || repairedSource.split(ENV_ANCHOR).length !== 2) {
      return simWorldFailure(
        `Expected PR #56362 repair anchors once in ${REPAIRED_FILE_REL}`,
        SCENE_ID,
      );
    }

    // E1: remove the PR #56362 repair in an isolated copy and verify the exact ratchet test fails.
    const mutantRoot = realpathSync(mkdtempSync(join(ctx.universeRoot, 'fu-main-e2b8-mutant-')));
    try {
      for (const rootEntry of ['node_modules', 'package.json', 'tsconfig.json', 'bunfig.toml', 'test']) {
        const srcEntry = join(REPO_ROOT, rootEntry);
        if (existsSync(srcEntry)) linkEntry(srcEntry, join(mutantRoot, rootEntry));
      }
      const ratchetSource = readFileSync(join(REPO_ROOT, RATCHET_TEST_REL), 'utf8');
      const unrepairedSource = repairedSource.replace(
        ENV_ANCHOR,
        `ELANOUS_HOME: join(home, 'app'), ${STATE_DIR_ENV_KEY}: state, ELANOUS_TRACK: 'OP'`,
      );
      mirrorWithOverlay(join(REPO_ROOT, 'src'), join(mutantRoot, 'src'), new Map([
        ['instance/state-dir-provenance-ratchet.test.ts', ratchetSource],
        ['ux-sim/sim-world/ops/repair-lane-hands-the-head.ts', unrepairedSource],
      ]));

      const mutantRun = runRatchetCheck(mutantRoot);
      const failLine = `(fail) ${TEST_DESCRIBE} > ${TEST_NAME}`;
      if (
        mutantRun.error
        || mutantRun.status !== 1
        || !/\b0 pass\b/.test(mutantRun.output)
        || !/\b1 fail\b/.test(mutantRun.output)
        || !mutantRun.output.includes(failLine)
        || !mutantRun.output.includes(REPAIRED_FILE_REL)
      ) {
        return simWorldFailure(
          `Expected mutant without PR #56362 repair to fail with ${REPAIRED_FILE_REL} (status=${String(mutantRun.status)}, error=${String(mutantRun.error)}):\n${mutantRun.output.slice(-4000)}`,
          SCENE_ID,
        );
      }

      ctx.recorder.event('fu-main-e2b817f5f828060ff671.provenance-ratchet-verified', {
        file: RATCHET_TEST_REL,
        test: `${TEST_DESCRIBE} > ${TEST_NAME}`,
        repairedFile: REPAIRED_FILE_REL,
        main: { status: mainRun.status, pass: 1, fail: 0 },
        mutant: { status: mutantRun.status, pass: 0, fail: 1, offenderReported: true },
      });
      return { ok: true };
    } finally {
      rmSync(mutantRoot, { recursive: true, force: true });
    }
  },
}];
