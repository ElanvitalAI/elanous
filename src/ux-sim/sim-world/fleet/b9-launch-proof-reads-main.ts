import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import { contractDocumentBlock } from '../../../kit/goal-contract/index.js';
import { capsuleBaseSyncPolicy } from '../../../worker/fleet-child-harness-worktree.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

/** Real batch CLI against a local remote: its checkout stays at the old commit. */
export function launchProofScene(root: string): SimWorldScenarioOutcome {
  const fail = (reason: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff: reason });
  const repo = join(root, 'repo'), writer = join(root, 'writer'), remote = join(root, 'remote.git');
  mkdirSync(repo, { recursive: true });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const file = (base: string, path: string, text: string) => { mkdirSync(join(base, path, '..'), { recursive: true }); writeFileSync(join(base, path), text); };
  const pack = (id: string) => `schema: 1\nworld: fleet\nscenarios:\n  - id: ${id}\n    module: src/ux-sim/sim-world/fleet/fixture.ts\n`;
  git(repo, 'init', '-q', '-b', 'main');
  file(repo, 'src/ux-sim/worlds/packs/fleet/fixture.yaml', pack('OLD-ONLY'));
  file(repo, 'src/ux-sim/sim-world/fleet/fixture.ts', 'export {};\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'old');
  const old = git(repo, 'rev-parse', 'HEAD');
  git(root, 'init', '-q', '--bare', remote); git(repo, 'remote', 'add', 'origin', remote); git(repo, 'push', '-qu', 'origin', 'main');
  git(root, 'clone', '-q', '-b', 'main', remote, writer);
  file(writer, 'src/ux-sim/worlds/packs/fleet/fixture.yaml', pack('NEW-ONLY'));
  file(writer, 'src/ux-sim/sim-world/fleet/fixture.ts', "import '../../../worker/entry.js';\n");
  file(writer, 'src/ux-sim/worlds/packs/graph/fixture.yaml', 'schema: 1\nworld: graph\nscenarios:\n  - id: REGISTERED\n    module: src/ux-sim/sim-world/graph/fixture.ts\n');
  file(writer, 'src/ux-sim/sim-world/graph/fixture.ts', "import '../../../worker/entry.js';\n");
  file(writer, 'src/ux-sim/sim-world/graph/auto.ts', "import '../../../worker/entry.js';\n");
  file(writer, 'src/ux-sim/worlds/expect/graph/auto.json', JSON.stringify({ schema: 1, entries: { 'graph/AUTO': { expect: 'green', greenSince: '2026-12-23', reason: 'fixture' } } }));
  file(writer, 'src/worker/entry.ts', 'export {};\n');
  file(writer, 'src/new.test.ts', 'export {};\n');
  file(writer, '.gitattributes', 'src/new.test.ts export-ignore\n');
  git(writer, 'add', '.'); git(writer, 'commit', '-qm', 'new'); git(writer, 'push', '-q', 'origin', 'main');
  const newest = git(writer, 'rev-parse', 'HEAD');
  file(repo, 'src/ux-sim/sim-world/fleet/fixture.ts', 'export const staged = true;\n');
  git(repo, 'add', 'src/ux-sim/sim-world/fleet/fixture.ts');
  file(repo, 'untracked.txt', 'keep\n');
  const oldStatus = git(repo, 'status', '--porcelain');
  const goal = (ref: string, kind: 'sim' | 'test') => ({ id: ref, verb: 'verify', ...(kind === 'sim' ? { files: ['src/worker/entry.ts'] } : {}), goal: contractDocumentBlock({ contract: 'goal-contract@1', goal: 'Verify proof',
    core: [{ id: 'C1', claim: 'Proof is present', security4: 'none', proof: { kind, ref, status: 'exists' } }],
    edges: [{ id: 'E1', case: 'Old checkout', expect: 'pinned', proof: { kind, ref, status: 'exists' } }],
    sim: { device: kind === 'sim' ? ref.split('/')[0]! : 'fleet', status: 'exists' }, universe: [{ id: 'U1', universe: 'test', event: 'Synthetic batch', proof: { kind: 'synthetic', ref: 'bun test src/ux-sim/sim-world/fleet/b9-launch-proof-reads-main.test.ts', status: 'exists' } }] }) });
  const goalsFile = join(root, 'goals.json');
  writeFileSync(goalsFile, JSON.stringify([...Array.from({ length: 20 }, (_, i) => ({ ...goal('fleet/NEW-ONLY', 'sim'), id: `new-${i}` })), goal('fleet/OLD-ONLY', 'sim'), goal('src/new.test.ts', 'test'), goal('graph/REGISTERED', 'sim'), goal('graph/AUTO', 'sim')]));
  const env = { ...process.env, HOME: join(root, 'home'), ELANOUS_STATE_DIR: join(root, 'state'), ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_CONFIG_DIR: join(root, 'config'), ELANOUS_UNIVERSE_HEAD_SHA: undefined, ELANOUS_UNIVERSE_PATCH_HASH: undefined, FLEET_BATCH_WORK: root };
  mkdirSync(env.HOME, { recursive: true });
  const bin = join(root, 'bin'), calls = join(root, 'git-calls'), childEnv = join(root, 'child-env');
  mkdirSync(bin);
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'git'), '#!/bin/sh\ncase " $* " in *" ls-remote "*) echo main >> "$B9_GIT_CALLS"; printf "%s\\n%s\\n" "$ELANOUS_STATE_DIR" "$ELANOUS_STATE_DIR_SOURCE" > "$B9_ENV_FILE";; *" read-tree -u --reset "*) echo snapshot >> "$B9_GIT_CALLS";; esac\nexec "$B9_REAL_GIT" "$@"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'gh'), '#!/bin/sh\necho gh >> "$B9_GIT_CALLS"\nexit 42\n', { mode: 0o755 });
  Object.assign(env, { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`, B9_REAL_GIT: realGit, B9_GIT_CALLS: calls, B9_ENV_FILE: childEnv });
  const runBatch = () => {
    const r = spawnElanousSync(['fleet', 'batch', '--kind', 'subagent', '--dry-run', '--json', '--repo', repo, '--goals-file', goalsFile],
      { cwd: root, stateDir: env.ELANOUS_STATE_DIR, env, encoding: 'utf8', timeout: capsuleBaseSyncPolicy().timeoutMs });
    return { ...r, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
  };
  const run = runBatch();
  const output = `${run.stdout}\n${run.stderr}`;
  if (run.error || !run.stdout.trim()) return fail(`batch did not return a result: ${output}`);
  if (git(repo, 'rev-parse', 'HEAD') !== old || git(repo, 'status', '--porcelain') !== oldStatus) return fail('shared checkout or index changed');
  if (output.includes('proof unavailable: fleet/NEW-ONLY') || output.includes('proof unavailable: src/new.test.ts')) return fail(`new proofs refused: ${output}`);
  if (!output.includes('proof unavailable: fleet/OLD-ONLY')) return fail(`old proof was not refused: ${output}`);
  const parsed = JSON.parse(run.stdout) as { envelopes?: { id: string; state: string }[] };
  if (parsed.envelopes?.filter(row => row.id.startsWith('new-') && row.state === 'planned').length !== 20
    || !['src/new.test.ts', 'graph/REGISTERED', 'graph/AUTO'].every(id => parsed.envelopes?.some(row => row.id === id && row.state === 'planned'))) return fail(`new proofs did not reach the batch plan: ${output}`);
  const reads = readFileSync(calls, 'utf8').trim().split('\n');
  if (reads.includes('gh') || reads.filter(line => line === 'main').length !== 1 || reads.filter(line => line === 'snapshot').length !== 1) return fail(`batch used GitHub or repeated main/snapshot reads: ${reads.join(', ')}`);
  if (readFileSync(childEnv, 'utf8') !== `${join(root, 'state')}\nexplicit\n`) return fail('batch child received the wrong state root or provenance');
  git(repo, 'remote', 'set-url', 'origin', join(root, 'missing-remote'));
  const failed = runBatch();
  if (failed.error || !`${failed.stdout}\n${failed.stderr}`.includes('proof-main-unavailable')) return fail('unreadable main was not named');
  const failedResult = JSON.parse(failed.stdout) as { envelopes?: { state: string; refusal?: string }[] };
  if (!failedResult.envelopes?.length || !failedResult.envelopes.every(row => row.state === 'refused' && row.refusal === 'main-unavailable')) return fail('unreadable main was not classified as a retryable host refusal');
  if (git(repo, 'rev-parse', 'HEAD') !== old || git(repo, 'status', '--porcelain') !== oldStatus) return fail('shared checkout or index changed on read failure');
  writeFileSync(goalsFile, JSON.stringify([{ ...goal('fleet/NEW-ONLY', 'sim'), base: newest }]));
  const explicit = runBatch();
  if (explicit.error || !explicit.stdout.trim()) return fail('explicit base did not return a batch result');
  const explicitResult = JSON.parse(explicit.stdout) as { envelopes?: { state: string }[] };
  if (!explicitResult.envelopes?.some(row => row.state === 'planned')) return fail('the already pinned base was not used with the remote unavailable');
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'B9-LAUNCH-PROOF-READS-MAIN', title: 'Launch proof reads the body base',
  async run(ctx) { return launchProofScene(ctx.universeRoot); },
}];
