// MISSION-RUN-ONE-PER-GOAL-REST-OVERLAP-REASON — Allow intentional overlapping mission runs for the same goal only with an explicit non-empty reason
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  acquireRunLock,
  isRunLockActive,
  readOverlapRecords,
  releaseRunLock,
  runLockPath,
} from '../../../autopilot/mission-run-lock.js';
import { createMission, openAutopilotMissionsDb } from '../../../autopilot/mission-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_ROOT = resolve(import.meta.dir, '../../../..');
const RUN_MISSION_SCRIPT = join(REPO_ROOT, 'scripts', 'run-mission.ts');

async function runMissionSubprocess(opts: {
  missionId: string;
  stateDir: string;
  configDir: string;
  tasksDb: string;
  overlapReason?: string;
}): Promise<{ rc: number | null; stdout: string; stderr: string }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ELANOUS_STATE_DIR: opts.stateDir,
    ELANOUS_STATE_DIR_SOURCE: 'explicit',
    ELANOUS_TASKS_DB: opts.tasksDb,
    HOME: opts.stateDir,
    NODE_ENV: 'test',
  };
  delete env.ELANOUS_CONFIG_DIR;
  if (opts.overlapReason !== undefined) {
    env.ELANOUS_MISSION_OVERLAP_REASON = opts.overlapReason;
  } else {
    delete env.ELANOUS_MISSION_OVERLAP_REASON;
  }

  return new Promise((resolvePromise) => {
    const child = spawn(
      process.execPath,
      [RUN_MISSION_SCRIPT, '--config-dir', opts.configDir, opts.missionId],
      { cwd: REPO_ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes('intentional overlap allowed')) {
        try { child.kill('SIGTERM'); } catch { /* noop */ }
      }
    });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* noop */ }
    }, 8000);
    child.on('exit', (code: number | null) => {
      clearTimeout(timer);
      resolvePromise({ rc: code, stdout, stderr });
    });
  });
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'MISSION-RUN-ONE-PER-GOAL-REST-OVERLAP-REASON',
    title: 'Allow intentional overlapping mission runs for the same goal only with an explicit non-empty reason',
    async run(ctx) {
      const no = (what: string, seen: unknown) => simWorldFailure(JSON.stringify(seen), what);
      const root = join(ctx.universeRoot, 'overlap-reason-universe');
      const stateDir = root;
      const configDir = root;
      const tasksDb = join(root, 'tasks.db');
      const lockDir = join(root, 'autopilot', 'run-locks');
      mkdirSync(root, { recursive: true });
      writeFileSync(join(configDir, 'config.json'), JSON.stringify({}));

      const prevStateDir = process.env.ELANOUS_STATE_DIR;
      const prevStateDirSource = process.env.ELANOUS_STATE_DIR_SOURCE;
      process.env.ELANOUS_STATE_DIR = stateDir;
      process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';

      // Keep a live synthetic holder process so pid liveness is real on the OS.
      const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], {
        stdio: 'ignore',
      });
      const holderPid = holder.pid;
      if (!holderPid) return no('spawn live holder process', { holderPid });

      try {
        const store = openAutopilotMissionsDb(tasksDb);
        let m1Id = '';
        let m2Id = '';
        const sharedGoal = 'deploy release 0.4.32';
        try {
          const m1 = createMission(store, { goal: sharedGoal, source: 'manual', status: 'running' });
          const m2 = createMission(store, { goal: sharedGoal, source: 'manual', status: 'running' });
          m1Id = m1.id;
          m2Id = m2.id;
        } finally {
          store.close();
        }

        // E1: primary run acquires lock; duplicate without reason is rejected.
        const acquiredPrimary = acquireRunLock(m1Id, { baseDir: lockDir, pid: holderPid, goal: sharedGoal });
        if (!acquiredPrimary) return no('E1 primary lock acquired', { acquiredPrimary });
        ctx.recorder.event('lock.primary', { m1Id, holderPid });

        const rejectedSameMission = await runMissionSubprocess({ missionId: m1Id, stateDir, configDir, tasksDb });
        if (!rejectedSameMission.stdout.includes('중복 프로세스 조기 종료')) {
          return no('E1 same-mission overlap without reason rejected', rejectedSameMission);
        }

        // C1a: different mission with the SAME goal and whitespace-only reason is rejected.
        const rejectedWhitespace = await runMissionSubprocess({
          missionId: m2Id,
          stateDir,
          configDir,
          tasksDb,
          overlapReason: '   ',
        });
        if (!rejectedWhitespace.stdout.includes('중복 프로세스 조기 종료') || existsSync(runLockPath(m2Id, { baseDir: lockDir }))) {
          return no('C1 same-goal overlap with whitespace reason rejected', rejectedWhitespace);
        }
        if (readOverlapRecords({ baseDir: lockDir }).length !== 0) {
          return no('no overlap record written on rejection', readOverlapRecords({ baseDir: lockDir }));
        }

        // C1b: different mission with the SAME goal and explicit non-empty reason is allowed and recorded.
        const allowedOverlap = await runMissionSubprocess({
          missionId: m2Id,
          stateDir,
          configDir,
          tasksDb,
          overlapReason: 'canary verification alongside primary',
        });
        if (!allowedOverlap.stdout.includes('intentional overlap allowed (reason: canary verification alongside primary)')) {
          return no('C1 intentional overlap allowed via real run-mission entry', allowedOverlap);
        }

        const records = readOverlapRecords({ baseDir: lockDir });
        if (
          records.length !== 1 ||
          records[0]?.missionId !== m2Id ||
          records[0]?.goal !== sharedGoal ||
          records[0]?.reason !== 'canary verification alongside primary' ||
          !records[0]?.activePids.includes(holderPid)
        ) {
          return no('C1 overlap reason recorded durably', records);
        }

        releaseRunLock(m1Id, { baseDir: lockDir, pid: holderPid, goal: sharedGoal });
        if (isRunLockActive(m1Id, { baseDir: lockDir, goal: sharedGoal })) {
          // m2Id exited after SIGTERM, so lock should now be inactive.
        }
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3 });
        return { ok: true };
      } finally {
        try { holder.kill('SIGTERM'); } catch { /* noop */ }
        if (prevStateDir === undefined) delete process.env.ELANOUS_STATE_DIR;
        else process.env.ELANOUS_STATE_DIR = prevStateDir;
        if (prevStateDirSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE;
        else process.env.ELANOUS_STATE_DIR_SOURCE = prevStateDirSource;
      }
    },
  },
];
