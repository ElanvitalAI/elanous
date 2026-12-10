// CHILD-HARNESS-SALVAGE-PUSH-1 — Synthetic capsule exits cover push and handoff
// Drives the real child-harness driver + salvagePush against isolated git/bare-remote repos in ctx.universeRoot
// across the synthetic event seeds defined in src/ux-sim/worlds/packs/fleet/child-harness-salvage-push.yaml.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

interface SyntheticSalvageSeed {
  readonly id: string;
  readonly axis: 'DONE-NEEDS-ARTIFACT' | 'TOOLCAP';
  readonly outcome: 'push-success' | 'failed-push-handoff';
  readonly handoff: string;
  readonly replies: readonly string[];
  readonly dirty: boolean;
  readonly pushFails: boolean;
  readonly pushError?: string;
  readonly expectedState: 'done' | 'blocked' | 'budget';
  readonly expectedPushed: boolean;
  readonly expectedWorktree: 'kept' | 'removed';
}

const PACK_PATH = new URL('../../worlds/packs/fleet/child-harness-salvage-push.yaml', import.meta.url);
const PR_BASE = 51000;

function agentRuntime(): string { return 'eln'; }

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgsign=false',
    '-c', 'user.name=SimKit',
    '-c', 'user.email=simkit@example.invalid',
    ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function loadSyntheticSeeds(): readonly SyntheticSalvageSeed[] {
  const doc = parseYaml(readFileSync(PACK_PATH, 'utf8')) as { seeds?: unknown } | null;
  const seeds = Array.isArray(doc?.seeds) ? (doc.seeds as SyntheticSalvageSeed[]) : [];
  if (seeds.length < 3) throw new Error(`child-harness-salvage-push.yaml must define at least 3 seeds, found ${seeds.length}`);
  return seeds;
}

function checkCoverage(seeds: readonly SyntheticSalvageSeed[]): string | null {
  const has = (axis: SyntheticSalvageSeed['axis'], outcome: SyntheticSalvageSeed['outcome']) =>
    seeds.some((seed) => seed.axis === axis && seed.outcome === outcome);
  for (const axis of ['DONE-NEEDS-ARTIFACT', 'TOOLCAP'] as const) {
    for (const outcome of ['push-success', 'failed-push-handoff'] as const) {
      if (!has(axis, outcome)) return `missing synthetic seed covering ${axis} + ${outcome}`;
    }
  }
  return null;
}

async function runSeedTrial(
  ctx: SimWorldScenarioContext,
  seedDef: SyntheticSalvageSeed,
  index: number,
): Promise<string | null> {
  ctx.recorder.step(seedDef.id);
  const root = join(ctx.universeRoot, `${seedDef.id}-s${ctx.seed}`);
  const repo = join(root, 'source');
  const remote = join(root, 'remote.git');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'Base']);
  git(root, ['init', '-q', '--bare', '-b', 'main', remote]);

  const fleetPolicy = loadWorkerFleetPolicy();
  const driverPolicy = fleetPolicy.drivers['child-harness']!;
  const salvagePolicy = loadSalvagePushPolicy(workerFleetPolicyPath());
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-q', 'origin', 'main']);
  git(repo, ['remote', 'set-head', 'origin', 'main']);

  const sessionId = `S-${seedDef.id}-${ctx.seed}`;
  const reworkText = `salvage rework ${seedDef.id} seed=${ctx.seed}\n`;
  const prNumber = PR_BASE + index + 1;
  const prUrl = `https://github.com/simkit/capsule/pull/${prNumber}`;
  const sessions: string[][] = [];
  const pushes: string[] = [];
  const drafts: Array<{ head: string; base: string }> = [];
  let turn = 0;

  const host: ChildHarnessHost = {
    git(cwd, args) {
      if (args[0] === 'push') {
        const refspec = args.at(-1) ?? '';
        pushes.push(refspec);
        ctx.recorder.event('salvage.push-attempt', { seedId: seedDef.id, refspec, pushFails: seedDef.pushFails });
        if (seedDef.pushFails) throw new Error(seedDef.pushError ?? 'Injected salvage push failure');
      }
      return git(cwd, args);
    },
    start(argv, cwd) {
      sessions.push([...argv]);
      const reply = seedDef.replies[turn] ?? 'CHILD_HARNESS_END blocked unexpected extra turn';
      if (turn === 0 && seedDef.dirty) writeFileSync(join(cwd, 'rework.txt'), reworkText);
      turn += 1;
      const child = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => true;
      setTimeout(() => {
        child.stdout.emit('data', Buffer.from(`${JSON.stringify({ sessionId, reply })}\n`));
        child.emit('close', 0);
      }, 1);
      return child as unknown as ChildProcess;
    },
    rssBytes: () => null,
    prExists: () => false,
    openDraftPr(_cwd, { head, base }) {
      drafts.push({ head, base });
      ctx.recorder.event('salvage.draft-pr', { seedId: seedDef.id, head, base, prUrl });
      return prUrl;
    },
  };

  const driver = createChildHarnessFleetDriver(host, {
    continueSettings: { maxContinues: 1, perTurnWallMs: 900_000 },
    afterDone: null,
    rulesGatePolicy: null,
    salvagePushPolicy: salvagePolicy,
  });

  const spawned = await driver.spawn(
    { goal: `Synthetic ${seedDef.id} (seed ${ctx.seed})`, owner: 'sim', params: { repo, runtime: agentRuntime() } },
    driverPolicy,
    () => {},
  );
  const cleaned = await driver.cleanup!(spawned.ref, driverPolicy);
  const end = driver.end(spawned.ref);
  const branch = `capsule/${spawned.ref}`;
  const ref = `refs/heads/${branch}`;
  const remoteTip = git(remote, ['for-each-ref', '--format=%(objectname)', ref]).trim();
  const worktreeExists = existsSync(join(repo, '.worktrees/capsule', spawned.ref));
  const salvageDir = join(repo, '.worktrees/capsule-salvage', spawned.ref);
  const salvageFiles = existsSync(salvageDir) ? readdirSync(salvageDir).sort() : [];

  ctx.recorder.event('salvage.seed-result', {
    seedId: seedDef.id,
    axis: seedDef.axis,
    outcome: seedDef.outcome,
    handoff: seedDef.handoff,
    endState: end?.state ?? null,
    endReason: end?.reason ?? null,
    turns: end?.turns ?? null,
    pushes,
    drafts,
    remoteTip: Boolean(remoteTip),
    worktreeExists,
    salvageFiles,
    keptCount: (cleaned.kept ?? []).length,
    removedCount: cleaned.removed.length,
  });

  if (end?.state !== seedDef.expectedState) {
    return `${seedDef.id}: expected state ${seedDef.expectedState}, got ${end?.state ?? 'null'} (${end?.reason ?? ''})`;
  }
  if (seedDef.axis === 'TOOLCAP') {
    const resumedSameSession = sessions.length === 2 && Boolean(sessions[1]?.includes('--session')) && Boolean(sessions[1]?.includes(sessionId));
    if (end?.turns !== 2 || !resumedSameSession) {
      return `${seedDef.id}: expected TOOLCAP to resume same session in 2 turns, got turns=${end?.turns}, sessions=${sessions.length}`;
    }
  }
  if (seedDef.expectedPushed) {
    const remoteRework = remoteTip ? git(remote, ['show', `${ref}:rework.txt`]) : '';
    const expectedLine = `salvaged to ${prUrl} (draft · ${branch})`;
    if (!remoteTip || remoteRework !== reworkText || pushes.length !== 1 || drafts.length !== 1 || drafts[0]?.head !== branch || !end?.reason.includes(expectedLine)) {
      return `${seedDef.id}: push-success did not publish salvage branch/draft PR (${JSON.stringify({ remoteTip, pushes, drafts, reason: end?.reason })})`;
    }
    if (seedDef.expectedState === 'budget' && !end?.reason.includes('continue there')) {
      return `${seedDef.id}: budget salvage handoff missing continue-there notice (${end?.reason})`;
    }
  } else {
    const expectedFail = `salvage push failed: ${seedDef.pushError}`;
    if (remoteTip !== '' || drafts.length !== 0 || !end?.reason.includes(expectedFail)) {
      return `${seedDef.id}: failed-push handoff mismatch (${JSON.stringify({ remoteTip, drafts, reason: end?.reason })})`;
    }
    const hasPatch = salvageFiles.some((file) => file.endsWith('.patch') || file === 'commits.bundle');
    if (cleaned.salvaged.length === 0 || !salvageFiles.includes('autopsy.json') || !hasPatch) {
      return `${seedDef.id}: failed-push handoff missing salvage/autopsy files (${JSON.stringify({ salvaged: cleaned.salvaged, salvageFiles })})`;
    }
  }
  const wantKept = seedDef.expectedWorktree === 'kept';
  if (wantKept !== worktreeExists || (wantKept && (cleaned.kept ?? []).length !== 1) || (!wantKept && cleaned.removed.length !== 1)) {
    return `${seedDef.id}: expected worktree ${seedDef.expectedWorktree}, got exists=${worktreeExists} kept=${(cleaned.kept ?? []).length} removed=${cleaned.removed.length}`;
  }
  return null;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CHILD-HARNESS-SALVAGE-PUSH',
    title: 'Synthetic capsule exits cover push and handoff',
    async run(ctx) {
      const seeds = loadSyntheticSeeds();
      const coverageError = checkCoverage(seeds);
      if (coverageError) {
        return { ok: false, diff: coverageError, reason: coverageError };
      }
      const failures: string[] = [];
      for (const [index, seedDef] of seeds.entries()) {
        const failure = await runSeedTrial(ctx, seedDef, index);
        if (failure) failures.push(failure);
      }
      ctx.recorder.event('simkit.metric', {
        tasks: seeds.length,
        completed: seeds.length - failures.length,
        hints: 0,
      });
      return failures.length === 0
        ? { ok: true }
        : { ok: false, diff: failures.join(' | '), reason: failures[0]! };
    },
  },
];
