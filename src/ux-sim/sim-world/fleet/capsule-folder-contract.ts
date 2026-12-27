// CAPSULE-FOLDER-CONTRACT: where a subagent capsule body may write, recorded from inside the body itself.
// Only the model provider and the clock are synthetic; the batch, the driver, git worktrees and the collector are real.
//
// S: three overlapping `verb:make` bodies run in one real fleet batch; each body records its own cwd, scratch and
//    artifacts folder from inside its own run, and writes a marker file there.
// C: the folder layout was prose (내부 문서 `capsule-workspace-gc`) — nothing pinned that one body's writable
//    paths never equal or contain another's, that the base checkout stays clean, and that a finished batch leaves
//    no worktree folder behind.
// Q: what does the real driver actually hand each body, and what is left on disk after the batch ends?
// A: this scene. GOAL-CAPSULE-FOLDER-CONTRACT-PROOF pins the disjoint contract (run root <stateRoot>/elans/runs/<run>,
//    body <…>/bodies/<id> with tmp + artifacts, worktree <repo>/.worktrees/capsule/<id>); CAPSULE-FOLDER-CONTRACT-ESCAPE
//    pins what a body that writes outside its folder leaves today, and what the report names.
// 세 얼굴: 관측 = the recorded per-body paths in the scenario event · 판단 근거 = the disjointness / cleanliness checks below
//          ⊕ the batch envelope · 수복과 인계 = the escape row names the residue so a fix can flip it without rewriting the scene.
import { addLocalOrigin } from './local-origin.js';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider, TEST_FAKE_LLM_RESPONSE_ENV } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, loadElanWorkdirPolicy, resolveElanWorkdirContract } from '../../../worker/workdir-contract.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import type { SimWorldScenario } from '../types.js';

export interface BodyFolders {
  readonly bodyId: string;
  readonly cwd: string;
  readonly scratch: string;
  readonly artifacts: string;
  readonly worktree: string | null;
}

const gitHost = (repo: string): ChildHarnessHost['git'] => (cwd, args) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const inside = (p: string, root: string): boolean => {
  const rel = relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

/** True when `a` is the same folder as, or an ancestor folder of, `b`. */
const contains = (a: string, b: string): boolean => {
  const rel = relative(a, b);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
};

export async function folderContractScene(root: string, kind: 'proof' | 'escape') {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  // An agent-engine body's «done» is a PR in its reply (worker-fleet.yaml done_artifact.agent: pr) — the synthetic
  // model names one, and the sim host answers the PR check the way a host without gh does: cannot verify (null).
  const previousReply = process.env[TEST_FAKE_LLM_RESPONSE_ENV];
  process.env[TEST_FAKE_LLM_RESPONSE_ENV] = 'folders recorded · PR https://github.com/sim/example/pull/12';
  const repo = join(root, 'repo'); mkdirSync(repo, { recursive: true });
  const git = gitHost(repo);
  git(repo, ['init', '-q', '-b', 'main']); writeFileSync(join(repo, 'note'), 'base');
  git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']);
  addLocalOrigin(repo, root);
  const remote = join(root, 'remote.git');
  git(repo, ['init', '-q', '--bare', remote]);
  git(repo, ['remote', 'remove', 'origin']);
  git(repo, ['remote', 'add', 'origin', remote]);
  git(repo, ['push', '-qu', 'origin', 'main']);
  // The real repo's own checkout ignores nothing of .worktrees (its .gitignore has no worktree line); the fixture
  // mirrors that, so an untracked path under .worktrees shows in the base checkout's `git status --porcelain`.
  const stateRoot = join(root, 'state');
  const store = new WorkerRegistryStore(':memory:');
  const bodies: BodyFolders[] = [];
  const now = new Date('2026-12-22T00:00:00.000Z');
  try {
    const driver = createSubagentCapsuleFleetDriver(new AgentRegistry(), body => {
      // Recorded from inside the body: what the driver actually handed this body.
      const w = body.workdir.body!;
      const folders: BodyFolders = {
        bodyId: w.id, cwd: body.cwd, scratch: w.scratchDir, artifacts: w.artifactsDir, worktree: w.worktree,
      };
      bodies.push(folders);
      // The marker lands in this body's own artifacts folder, which the contract materialized before the body starts.
      mkdirSync(join(w.artifactsDir, w.id), { recursive: true });
      writeFileSync(join(w.artifactsDir, w.id, 'marker'), w.id);
      if (kind === 'escape') writeFileSync(join(body.cwd, '..', 'escape.txt'), 'escaped');
      return { definition: { name: 'folders', tools: [], systemPrompt: 'Decide.', omitInheritedContext: true }, provider: testFakeLlmProvider, tools: [] };
    }, { ...realChildHarnessHost, git, prExists: () => null },
      { env: { ...process.env, ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined },
        rulesGatePolicy: null, afterDone: null, shipToHqPolicy: null, spotCheckpointPolicy: null, salvagePushPolicy: null, now: () => now },
      { read: () => undefined });
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'folders', repo }), universe: 'sim',
      stateRoot, configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const goals = (['a', 'b', 'c'] as const).map(id => ({ id, goal: `Record folders for ${id}.`, isolationTags: ['verb:make'] }));
    const result = await runFleetBatch({ goals, kind: 'subagent', params: { repo, workdir }, owner: 'sim',
      fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, sleep: () => Bun.sleep(1) });

    const stateRootNorm = workdir.stateRoot;
    const capsuleRoot = join(repo, '.worktrees', 'capsule');
    const allUnderRoot = bodies.every(b => isAbsolute(b.cwd) && isAbsolute(b.scratch) && isAbsolute(b.artifacts)
      && (b.worktree === null || isAbsolute(b.worktree)));
    const within = bodies.every(b => inside(b.cwd, capsuleRoot) && inside(b.scratch, stateRootNorm) && inside(b.artifacts, stateRootNorm)
      && (b.worktree === null || inside(b.worktree, capsuleRoot)));
    // No writable path of one body equals or contains a writable path of another body.
    const writable = (b: BodyFolders): string[] => [b.cwd, b.scratch, b.artifacts, ...(b.worktree ? [b.worktree] : [])];
    const disjoint = bodies.flatMap((a, i) => bodies.slice(i + 1).flatMap(b => {
      const clash = writable(a).filter(pa => writable(b).some(pb => contains(pa, pb) || contains(pb, pa)));
      return clash.length ? [{ a: a.bodyId, b: b.bodyId, clash }] : [];
    }));
    // Each body's marker file is visible only in its own folder: present for its owner, absent everywhere else.
    const markersSecluded = bodies.every(mine => bodies.every(other => other === mine
      ? existsSync(join(mine.artifacts, mine.bodyId, 'marker'))
      : !existsSync(join(other.artifacts, mine.bodyId, 'marker'))));
    const envelopes = result.envelopes.map(e => ({ state: e.state, left: e.left, kept: e.kept ?? [] }));
    const status = git(repo, ['status', '--porcelain']);
    // After the batch, no worktree folder is left (the capsule root itself may remain as an empty folder).
    // Only worktree folders count as residue; a file in the capsule root is the escape trace, judged below.
    let worktreesLeft: string[] = [];
    try { worktreesLeft = readdirSync(capsuleRoot).filter(n => { try { return statSync(join(capsuleRoot, n)).isDirectory(); } catch { return false; } }); } catch { /* gone */ }
    const facts = { state: envelopes.map(e => e.state), bodies, envelopes, status, worktreesLeft,
      summary: result.summary, worktreesRoot: capsuleRoot, runRoot: workdir.runDir };

    if (kind === 'proof') {
      return { ok: bodies.length === 3 && allUnderRoot && within && disjoint.length === 0 && markersSecluded
        && status.trim() === '' && worktreesLeft.length === 0
        && facts.state.every(s => s === 'done') && !result.summary.includes('RED'), ...facts };
    }
    // CAPSULE-FOLDER-CONTRACT-ESCAPE — what the real code does today.
    // A body writes `../escape.txt` from its own worktree: that path is `<capsule root>/escape.txt` — outside the
    // body's own worktree, but still inside the base repo's tree, so the base checkout shows an untracked row.
    // The escape file is NOT part of the capsule's salvage (salvage runs `git add -A` inside the WORKTREE, never in
    // the capsule root), and the envelope counts only worktree folders (`left`/`kept`), so nothing in the report
    // names this residue: an escape that no report names. Pinned as-is until a fix names it.
    const escaped = existsSync(join(capsuleRoot, 'escape.txt'));
    // `--error-unmatch` throws on an unknown path, which is itself the proof that the file is untracked.
    let escapeInTracked = false;
    try { escapeInTracked = git(repo, ['ls-files', '--error-unmatch', join(capsuleRoot, 'escape.txt')]).trim().length > 0; } catch { /* untracked */ }
    const named = JSON.stringify(facts.envelopes).includes('escape');
    return { ok: bodies.length === 3 && escaped && !escapeInTracked && !named
      && facts.state.every(s => s === 'done') && worktreesLeft.length === 0, ...facts,
      escape: { file: join(capsuleRoot, 'escape.txt'), exists: escaped, tracked: escapeInTracked, namedInReport: named } };
  } finally {
    store.close(); setTestStateRoot(previous ?? null);
    if (previousReply === undefined) delete process.env[TEST_FAKE_LLM_RESPONSE_ENV]; else process.env[TEST_FAKE_LLM_RESPONSE_ENV] = previousReply;
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = (['proof', 'escape'] as const).map(kind => ({
  id: kind === 'proof' ? 'GOAL-CAPSULE-FOLDER-CONTRACT-PROOF' : 'CAPSULE-FOLDER-CONTRACT-ESCAPE',
  title: `Capsule folder contract: ${kind}`,
  async run(ctx) {
    const r = await folderContractScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('folder-contract', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'folder contract mismatch', diff: JSON.stringify(r) };
  },
}));
