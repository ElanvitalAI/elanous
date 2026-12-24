// MISSION-BLOCKED-IS-A-CLAIM. S: on 12-23 ten of nineteen ended codex missions said `blocked=` for work that was left, and the mission was
// done. C: the word of the body became the result, and a new body then read everything again. Q: what does the mission do with that line?
// A: it asks the one judge of every body kind (worker/blocked-claim.ts); an unproven claim goes back into the same session as the next step.
// Observation: the mission's worker events and one `tried` row per turn. Decision: the judge's kind and evidence, or the reviewer's own
// refusal. Recovery: the next turn; after turns that change nothing the mission fails as `blocked-unproven`, which the fleet starts again.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askBudget, BLOCKED_FILE, blockedEvidence, folderMark, judgeBlockedClaim } from '../worker/blocked-claim.js';
import { approvalRefusal } from './approval-wait.js';
import { openRows, rowContinuation } from '../worker/open-rows.js';
import { liveCheckRun } from '../worker/self-check.js';
import { askDoctorHere } from '../worker/ask-doctor.js';
import { loadChildHarnessContinueSettings } from '../worker/child-harness-continue.js';
import { policiesDir } from '../kit/ops-values/reader.js';

/** The same row measurement and movement judge used by fleet bodies. */
export function missionCheckEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  const keys = ['PATH', 'HOME', 'LOGNAME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'TMP', 'TEMP',
    'ELANOUS_MISSION_CONTEXT', 'ELANOUS_STATE_DIR', 'ELANOUS_STATE_DIR_SOURCE', 'ELANOUS_ELN_BIN_DIR', 'ELANOUS_TRACK'];
  return Object.fromEntries(keys.filter(key => env[key] !== undefined).map(key => [key, env[key]]));
}
export function missionRowsJudge(m: { readonly cwd: string; readonly prompt: string }, env: Readonly<Record<string, string | undefined>>) {
  const settings = loadChildHarnessContinueSettings(join(policiesDir(), 'worker-fleet.yaml'));
  const decide = rowContinuation(m.prompt, askDoctorHere(), settings.rowsUnmoved ?? 2);
  const signal = new AbortController().signal, run = liveCheckRun(missionCheckEnv(env));
  return async (reply: string) => decide(await openRows({ goal: m.prompt, checkout: m.cwd, reply, run, signal, runMs: settings.rowRunMs }));
}

/** Turns in a row that may end on an unproven claim with the folder unchanged. */
const IDLE_CLAIMS = 2;
/** All turns after an unproven claim, also when each one changed something: a mission is not kept alive for ever by one word. */
const ALL_CLAIMS = 6;
const LINE = /^[ \t]*RESULT:[ \t]+[\w.-]+[ \t]+(blocked=[ \t]*\S.*)$/gm;

export type MissionBlocked =
  | { readonly kind: 'accepted'; readonly evidence: string }
  | { readonly kind: 'go-on'; readonly next: string }
  | { readonly kind: 'unproven'; readonly reason: string };

export interface MissionBlockedJudge {
  /** null = this answer claims no block. `stderr` = what the body's own CLI printed in that turn. */
  judge(answer: string, stderr?: string): MissionBlocked | null;
  release(): void;
}

export function missionBlockedJudge(m: { readonly missionId: string; readonly cwd: string; readonly prompt: string }): MissionBlockedJudge {
  const dir = join(tmpdir(), `eln-mission-${m.missionId}`), git = (args: readonly string[]): string => {
    const r = spawnSync('git', [...args], { cwd: m.cwd, encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr ?? r.error}`);
    return r.stdout;
  };
  const budget = askBudget(IDLE_CLAIMS, () => folderMark(m.cwd, git), ALL_CLAIMS), check = blockedEvidence({ goal: m.prompt, artifactsDir: dir, git });
  return {
    judge(answer, stderr) {
      const claim = [...answer.matchAll(LINE)].at(-1)?.[1]?.trim();
      if (!claim) return null;
      const refusal = approvalRefusal(stderr);
      if (refusal) return { kind: 'accepted', evidence: `the approval review refused: ${refusal}` };
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const verdict = judgeBlockedClaim({ said: claim, continued: budget.asked, check });
      if (verdict.accept) return { kind: 'accepted', evidence: `${verdict.kind}: ${verdict.evidence}` };
      if (!budget.take()) return { kind: 'unproven', reason: `blocked-unproven after ${budget.asked} more turn(s)` };
      return { kind: 'go-on', next: `${verdict.next}\n\nIn this mission the artifacts folder is ${dir} (the file is ${join(dir, BLOCKED_FILE)}), and the line is `
        + '`RESULT: <goal id> blocked=<access|decision|other-pr|server>: <evidence>` in place of CHILD_HARNESS_END. When the work is delivered, end with the result line the goal asks for.' };
    },
    release() { rmSync(dir, { recursive: true, force: true }); },
  };
}
