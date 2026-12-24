// CHILD-HARNESS-SALVAGE-PUSH-1 — Synthetic capsule exits cover push and handoff
// Drives the real child-harness driver + salvagePush against isolated git/bare-remote repos in ctx.universeRoot
// across the synthetic event seeds defined in src/ux-sim/worlds/packs/fleet/child-harness-salvage-push.yaml.
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { parse as parseYaml } from 'yaml';
import { loadSalvagePushPolicy } from '../../../worker/capsule-salvage-push.js';
import { createChildHarnessFleetDriver, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { createWorkerFleet, loadWorkerFleetPolicy, workerFleetPolicyPath } from '../../../worker/fleet.js';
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

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [
    '-c', 'core.hooksPath=/dev/null',
    '-c', 'commit.gpgsign=false',
    '-c', 'user.name=SimKit',
    '-c', 'user.email=simkit@example.invalid',
    ...args,
  ], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function loadSyntheticSeeds() {
  const doc = parseYaml(readFileSync(PACK_PATH, 'utf8')) as { seeds?: unknown; draftBase?: string } | null;
  const seeds = Array.isArray(doc?.seeds) ? (doc.seeds as SyntheticSalvageSeed[]) : [];
  if (seeds.length < 3) throw new Error(`child-harness-salvage-push.yaml must define at least 3 seeds, found ${seeds.length}`);
  if (!doc?.draftBase) throw new Error('Missing synthetic draft base');
  return { seeds, draftBase: doc.draftBase };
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
  draftBase: string,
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
  git(repo, ['remote', 'add', salvagePolicy.remote, remote]);
  git(repo, ['push', '-q', salvagePolicy.remote, 'main']);
  git(repo, ['remote', 'set-head', salvagePolicy.remote, 'main']);

  const sessionId = `S-${seedDef.id}-${ctx.seed}`;
  const reworkText = `salvage rework ${seedDef.id} seed=${ctx.seed}\n`;
  const prNumber = PR_BASE + index + 1;
  const prUrl = new URL(String(prNumber), draftBase).href;
  const sessions: string[][] = [];
  const pushes: string[] = [];
  const drafts: Array<{ head: string; base: string }> = [];
  let turn = 0;

  const host: ChildHarnessHost = {
    git(cwd, args) {
      if (args.includes('push')) {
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
    // This synthetic repository has its own history, not the caller's dispatched universe.
    env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined },
    afterDone: null,
    rulesGatePolicy: null,
    shipToHqPolicy: null,
  });

  const runtime = Object.keys(driverPolicy.runtimes).find(key =>
    driverPolicy.runtimes[key]?.[1] === 'agent' && !driverPolicy.modelEnvRuntimes?.includes(key));
  if (!runtime) return 'Missing agent runtime in fleet policy';
  const db = join(root, 'registry.sqlite');
  const store = new WorkerRegistryStore(db);
  const state = seedDef.expectedState === 'done' ? 'done' : 'failed';
  const run = async () => {
    const fleet = createWorkerFleet({ store, drivers: [driver], policy: fleetPolicy });
    // Subscribe before spawn so even a child that exits during registration is observed.
    const result = new Promise<string>(resolve => {
      store.subscribe(event => { if (event.type === 'result') resolve(event.workerId); });
    });
    const spawned = await fleet.spawn({
      target: driverPolicy.id, goal: `Synthetic ${seedDef.id} (seed ${ctx.seed})`, owner: 'sim', budget: JSON.stringify({ turns: seedDef.replies.length }), params: { repo, runtime },
    });
    if (!spawned.ok) throw new Error(spawned.refused);
    const workerId = await result;
    if (workerId !== spawned.workerId) throw new Error('Result belongs to a different worker');
    const collected = await fleet.collect(workerId);
    if ('refused' in collected) throw new Error(collected.refused);
    if (!collected.final || collected.state !== state || collected.result?.ok !== (state === 'done')
      || !collected.cleanup || collected.cleanup.left.length || fleet.ledgerErrors) {
      throw new Error(`${seedDef.id}: incomplete fleet handoff: ${JSON.stringify(collected)}`);
    }
    const outputPr = collected.result.outputPr;
    if (outputPr !== (seedDef.expectedPushed ? `${repo}#${prNumber}` : undefined)) {
      throw new Error(`${seedDef.id}: unexpected fleet outputPr ${outputPr}`);
    }
    return { workerId, cleaned: collected.cleanup, outputPr };
  };
  const { workerId, cleaned, outputPr } = await run().finally(() => store.close());

  // Recover the receipt key from the persisted binding, without the original driver's capsule map.
  const reopened = new WorkerRegistryStore(db);
  let id: string;
  try {
    const restarted = createWorkerFleet({ store: reopened, drivers: [createChildHarnessFleetDriver(host)] });
    const observed = restarted.observe(workerId);
    const rows = reopened.listWorkers();
    if ('refused' in observed || observed.state !== state || rows.length !== 1 || rows[0]?.id !== workerId) {
      return `${seedDef.id}: lost terminal worker on restart`;
    }
    id = JSON.parse(rows[0].capabilitiesJson ?? '{}').fleet.ref;
    if (workerId !== `capsule:${id}`) return `${seedDef.id}: mismatched capsule binding`;
    ctx.recorder.event('salvage.restart', { seedId: seedDef.id, state: observed.state, draft: Boolean(outputPr) });
  } finally {
    reopened.close();
  }
  const end = driver.end(id);
  const branch = salvagePolicy.branchPrefix + id;
  const ref = `refs/heads/${branch}`;
  const remoteTip = git(remote, ['for-each-ref', '--format=%(objectname)', ref]).trim();
  const worktreeExists = existsSync(join(repo, driverPolicy.workspaceDir!, id));
  const salvageDir = join(repo, driverPolicy.salvageDir!, id);
  const receipts = readFileSync(join(salvageDir, 'salvage.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  if (receipts.length !== 2
    || receipts.some(row => row.id !== id || row.branch !== branch || row.remote !== salvagePolicy.remote)
    || (seedDef.expectedPushed
      ? receipts[0].stage !== 'push' || receipts[0].pushed !== true
        || receipts[1].stage !== 'draft' || receipts[1].prUrl !== prUrl
        || receipts.some(row => row.head !== remoteTip)
      : receipts[0].stage !== 'autopsy' || receipts[0].pushed !== false
        || receipts[0].reason !== (seedDef.pushError ?? 'Injected salvage push failure')
        || receipts[1].stage !== 'push' || receipts[1].pushed !== false)) return `${seedDef.id}: lost salvage receipt on restart`;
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
  // Fleet collection folds blocked and budget into failed. Check the original exit and each retry.
  const resumed = sessions.slice(1).every(argv => {
    const flag = argv.indexOf('--session');
    return flag >= 0 && argv[flag + 1] === sessionId;
  });
  if (end.turns !== seedDef.replies.length || sessions.length !== end.turns || !resumed
    || end.sessionId !== sessionId || !end.reply.includes(seedDef.replies.at(-1)!)) {
    return `${seedDef.id}: expected ${seedDef.replies.length} same-session turns, got ${end.turns} (${end.reason})`;
  }
  if (seedDef.axis === 'DONE-NEEDS-ARTIFACT' && !end.reason.includes('done without artifact: no PR named')) {
    return `${seedDef.id}: missing artifact verdict (${end.reason})`;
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

export const salvagePushScene: SimWorldScenario = {
  id: 'CHILD-HARNESS-SALVAGE-PUSH',
  title: 'Synthetic capsule exits cover push and handoff',
  async run(ctx) {
    const { seeds, draftBase } = loadSyntheticSeeds();
    const coverageError = checkCoverage(seeds);
    if (coverageError) {
      return { ok: false, diff: coverageError, reason: coverageError };
    }
    const failures: string[] = [];
    for (const [index, seedDef] of seeds.entries()) {
      const failure = await runSeedTrial(ctx, seedDef, index, draftBase);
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
};

export const simWorldScenarios: readonly SimWorldScenario[] = [salvagePushScene];
