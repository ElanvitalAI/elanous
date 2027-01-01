// SUBAGENT-CODE-MEMBER-FINISH: a subagent that ends its turn before its CODE delivery exists is asked to finish in the same session.
// The batch, git origin, worktree and delivery check are real; only the model replies are synthetic.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { AgentRegistry } from '../../../agent/registry.js';
import { testFakeLlmProvider } from '../../fake-llm.js';
import { WorkerRegistryStore } from '../../../nexus/worker-registry/store.js';
import { getTestStateRoot, setTestStateRoot } from '../../../nexus/paths.js';
import { createWorkerFleet } from '../../../worker/fleet.js';
import { loadBatchBodyKinds, loadFleetBatchPolicy, runFleetBatch } from '../../../worker/fleet-batch.js';
import { currentElanWorkdirFacts, resolveElanWorkdirContract, loadElanWorkdirPolicy } from '../../../worker/workdir-contract.js';
import { loadShipToHqPolicy } from '../../../worker/capsule-ship-to-hq.js';
import { createSubagentCapsuleFleetDriver } from '../../../worker/fleet-subagent-capsule.js';
import { loadChildHarnessContinueSettings } from '../../../worker/child-harness-continue.js';
import { createChildHarnessFleetDriver, realChildHarnessHost, type ChildHarnessHost } from '../../../worker/fleet-child-harness.js';
import { loadWrapPolicy, WRAP_ENV } from '../../../worker/body-wrap.js';
import { childResultOf } from '../../../kit/fleet-conductor/index.js';
import { fleetPrStep } from '../../../kit/fleet-conductor/foreign-pr.js';
import { noChange } from '../../../kit/fleet-conductor/harvest-outcomes.js';
import { loadFleetConductorPolicy, nodePlace, runConductorNode, type BatchGoalRow, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';
import { ownBrain } from './GOAL-ENDLESS-BODY-STOPS-PROOF.js';

/** What the real place node of the fleet conductor hands the host for these goals of one batch. */
interface PlacedBatch { batch: string[]; kind?: 'child-harness' | 'subagent'; goals: readonly BatchGoalRow[]; env: Record<string, string> }
async function placedWrap(root: string, ids: readonly string[]): Promise<PlacedBatch> {
  const dir = join(root, 'state', 'loop-agents', 'fleet-conductor'), now = new Date('2026-12-22T00:00:00.000Z'), p = loadFleetConductorPolicy(); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ batches: {}, pregates: {}, goals: Object.fromEntries(ids.map(id => [id, { id, title: id, done: '', version: 'sim', kind: 'implement', world: 'fleet', priority: 'P0',
    route: 'goal', why: '', status: 'verified', at: now.toISOString(), attempts: 0, triedHosts: [], goal: 'Make the part in src/part.ts and check it with src/part.test.ts.', isolationTags: ['verb:make', 'kind:code'], files: [`docs/${id}.md`] }])) }));
  const sent: PlacedBatch[] = [];
  const ports: Partial<ConductorPorts> = { hosts: () => ['pad'], batchHost: hostname => ({ hostname, totalRamMb: 65536, freeRamMb: 65536, cpus: 32 }), typecheckSlot: () => true, githubLogin: () => true, accountPin: () => ({ account: null, why: 'synthetic' }), mail: () => true,
    cellBodies: () => new Map(ids.map(id => [id, `Cell ${id} body: Make docs/${id}.md. Implement ${id} in src/part.ts`])),
    launch: (_host, _batch, goals, env, kind) => { sent.push({ batch: goals.map(g => g.id), kind, goals, env: WRAP_ENV in env ? { [WRAP_ENV]: env[WRAP_ENV]! } : {} }); return { ok: true, detail: 'synthetic' }; } };
  // Every goal may go to a subagent here, and both fit in one: the body under test is the one the conductor chose.
  const d = { dir, runId: 'wrap', now, ports: ports as ConductorPorts, policy: { ...p, yield: { ...p.yield, explorationShare: 0, subagentShare: 1 } } } as ConductorDeps;
  await runConductorNode('execution', d); nodePlace(d);
  if (sent.length !== 1) throw new Error(`Expected one batch: ${JSON.stringify(sent)}`);
  return sent[0]!;
}

export async function codeMemberScene(root: string, kind: 'to-hq' | 'child-to-hq' | 'child-goes-on' | 'early-end' | 'on-main' | 'on-main-wrong-line' | 'child-on-main-changed' | 'child-on-main' | 'ship-cut' | 'unpushed-mirror' | 'unpushed' | 'child-unpushed' | 'child-blocked' | 'child-wrong-receipt' | 'child-push-red' | 'child-graph' | 'push-wrap-child-graph-repair-check' | 'child-own-folder' | 'never' | 'wrong-base' | 'hidden-base' | 'child-early-end' | 'pr-early-end' | 'pr-no-change' | 'pr-tools-out' | 'pr-tools-never' | 'ship-early-end' | 'push-red' | 'push-red-gone' | 'push-wrap-late' | 'push-wrap-clean' | 'push-wrap-never' | 'push-wrap-undo' | 'push-wrap-mixed' | 'push-wrap-pr-fails' | 'push-wrap-child' | 'push-wrap-child-lost' | 'push-wrap-child-lost-broken' | 'push-wrap-empty' | 'push-wrap-empty-never' | 'push-wrap-empty-blocked' | 'push-wrap-empty-slow' | 'push-wrap-broken' | 'push-wrap-broken-file' | 'push-wrap-tools-out' | 'push-wrap-conflict' | 'push-wrap-brain-limit' | 'push-wrap-child-dies' | 'push-wrap-lines-check' | 'push-wrap-check' | 'push-wrap-check-never' | 'push-wrap-child-check' | 'push-wrap-moved-check' | 'push-wrap-broken-check' | 'push-wrap-child-graph-check' | 'push-bypass-red' | 'push-bypass-green' | 'push-bypass-switch' | 'push-bypass-multiple' | 'push-bypass-previous',
  /** Folder work on threads: their host opens the pull requests, so the scene reads the heads from it. */
  threads?: { readonly hands: Parameters<typeof createSubagentCapsuleFleetDriver>[5]; opened(): string[] },
  /** The first turn ends blocked: the goals that asked RUN-DOCTOR, whose answer is the next prompt. */ askedDoctor?: { goals: string[]; prompts: string[] }) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const unpushed = ['unpushed', 'unpushed-mirror', 'child-unpushed', 'child-blocked', 'child-wrong-receipt', 'child-push-red', 'child-graph', 'child-own-folder', 'to-hq', 'child-to-hq', 'child-goes-on'].includes(kind);
  const origin = join(root, 'origin.git'), repo = join(root, 'repo'); mkdirSync(origin, { recursive: true });
  git(origin, ['init', '-q', '--bare', '-b', 'main']); git(root, ['clone', '-q', origin, repo]); mkdirSync(join(repo, 'test'));
  // Match the real checkout: runtime retention markers are not body changes.
  writeFileSync(join(repo, '.gitignore'), 'log/\n');
  if (kind.startsWith('push-') || kind === 'child-push-red' || kind === 'child-own-folder') {
    // The push hook leaves a subagent's types to a check host (BODY-TYPES-ELSEWHERE) and still runs this checkout's gates; here one of them refuses one word.
    mkdirSync(join(repo, 'scripts/ratchets'), { recursive: true }); mkdirSync(join(repo, 'test'), { recursive: true });
    for (const file of ['scripts/ratchets/always-ratchets.test.ts', 'test/rules-contract.test.ts']) writeFileSync(join(repo, file), "import { test } from 'bun:test';\ntest('holds', () => {});\n");
    for (const file of ['scripts/ci-typecheck-changed.ts', 'scripts/ci-isolation-hardcode-gate.ts']) writeFileSync(join(repo, file),
      "if (require('node:fs').readFileSync('test/part.ts', 'utf8').includes('bad')) { console.error('test/part.ts(1,7): error TS2322: bad part'); process.exit(1); }\n");
  }
  if (kind === 'push-red') {
    // Subagent types are checked elsewhere; exercise the still-local isolation gate instead (#65104). // Subagent types are checked elsewhere; exercise the local fallback gate instead.
    writeFileSync(join(repo, 'scripts/ci-isolation-hardcode-gate.ts'), "if (require('node:fs').existsSync('test/part.ts') && require('node:fs').readFileSync('test/part.ts', 'utf8').includes('bad')) { console.error('TS2322 bad part'); process.exit(1); }\n"); writeFileSync(join(repo, 'test/rules-contract.test.ts'), "import { test, expect } from 'bun:test'; import { existsSync, readFileSync } from 'node:fs'; test('TS2322 bad part', () => expect(existsSync('test/part.ts') && readFileSync('test/part.ts', 'utf8').includes('bad')).toBe(false));\n");
    // Fleet pushes ship ratchet reds for later repair; isolation refusals still exercise same-session push repair.
    writeFileSync(join(repo, 'scripts/ci-isolation-hardcode-gate.ts'), "const fs = require('node:fs'); if (fs.existsSync('test/part.ts') && fs.readFileSync('test/part.ts', 'utf8').includes('bad')) { console.error('test/part.ts(1,7): error TS2322: bad part'); process.exit(1); }\n");
  }
  const check = kind.endsWith('-check') || kind === 'push-wrap-check-never';
  if (check) { // A small product with its scene runner: one scene calls the product, the other only itself.
    mkdirSync(join(repo, 'src')); mkdirSync(join(repo, 'bin')); writeFileSync(join(repo, 'test/part.ts'), 'const part = 1;\n'); writeFileSync(join(repo, 'src/part.ts'), 'export const part = (): string[] => [];\n');
    writeFileSync(join(repo, 'bin/elanous.mjs'), "if (process.argv[4] === 'sim/FAKE') process.exit(0);\nif (process.env.ONLY_THE_PARENT_HAS_THIS) process.exit(3);\nconst { part } = await import(`${process.cwd()}/src/part.ts`);\nconst got = part(['a', 'bad', 'c'], i => { if (i === 'bad') throw new Error('x'); return i; });\nprocess.exit(got.join() === 'a,could not read,c' ? 0 : 1);\n");
  }
  /** The change of the body, and the evidence it hands in: nothing first, then a scene that only calls itself, then the real one. */
  const proveIt = (cwd: string, dir: string, turn: number) => {
    writeFileSync(join(cwd, 'src/part.ts'), "export const part = (items: string[], read: (item: string) => string): string[] => items.map(item => {\n  try { return read(item); }\n  catch { return 'could not read'; }\n});\n");
    if (kind === 'push-wrap-moved-check') { // The push refuses other words; the repair of them also breaks a line that was checked, and the next one puts it back.
      writeFileSync(join(cwd, 'test/part.ts'), turn === 1 ? 'const part = "bad";\n' : 'const part = 1;\n');
      if (turn === 2) writeFileSync(join(cwd, 'src/part.ts'), readFileSync(join(cwd, 'src/part.ts'), 'utf8').replace("return 'could not read'", "return ''"));
    }
    // The lines of the goal: one proven first, then all but the one the body calls wrong, then that one as another brain agreed to it.
    if (kind === 'push-wrap-lines-check') writeFileSync(join(cwd, 'src/part.test.ts'), "check('each item has an answer');\ncheck('the item says could not read');\ncheck('c still comes after the bad item');\n");
    const proof = (text: string) => ({ file: 'src/part.test.ts', assert: text }), conditions = { D1: proof("check('each item has an answer')"), ...(turn > 1 ? { D2: proof("check('the item says could not read')"),
      D3: turn > 2 ? proof("check('c still comes after the bad item')") : { wrong: 'src/part.ts:1 maps the items in their order', instead: 'The items after a bad one still come back in their order' } } : {}) };
    const early = kind === 'push-wrap-check' || kind === 'push-wrap-check-never';
    if (turn === 1 && early) return;
    const file = 'src/part.ts', caught = "catch { return 'could not read'; }";
    writeFileSync(join(dir, 'self-check.json'), JSON.stringify({ ...(kind === 'push-wrap-lines-check' ? { conditions } : {}), run: turn === 2 && early || kind === 'push-wrap-check-never' ? 'sim/FAKE' : 'sim/PART', cuts: [
      { proves: 'fix', file, was: 'return read(item);', now: "return '';" }, { proves: 'unread', file, was: "'could not read'", now: "''" }, { proves: 'stuck', file, was: caught, now: 'catch (error) { throw error; }' }],
      none: { race: 'one caller, and it runs to its end before the next', stale: 'the part keeps nothing between two calls' }, callers: { 'bin/elanous.mjs#got': 'same: the runner prints what the part gives back' } }));
  };
  writeFileSync(join(repo, 'test/part'), 'base\n'); if (kind === 'on-main-wrong-line') writeFileSync(join(repo, 'test/part2'), 'base\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(repo, 'test/other'), 'landed\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'main moved']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  const moved = git(repo, ['rev-parse', 'HEAD']).trim();
  const priorLog = join(root, 'previous-hook-input');
  if (kind === 'push-bypass-previous') {
    const hook = join(repo, '.git/hooks/pre-push');
    writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' "$@" > '${priorLog}'\ncat >> '${priorLog}'\nexit 1\n`);
    chmodSync(hook, 0o755);
  }
  // An earlier body left its part on top of the base; only the remote has it.
  let first = '';
  if (kind === 'child-goes-on') { git(repo, ['checkout', '-q', '--detach', base]); writeFileSync(join(repo, 'test/first'), 'first part\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'first part']); first = git(repo, ['rev-parse', 'HEAD']).trim();
    git(repo, ['push', '-q', 'origin', `${first}:refs/heads/earlier`]); git(repo, ['checkout', '-q', moved]); git(repo, ['reflog', 'expire', '--expire=now', '--all']); git(repo, ['update-ref', '-d', 'refs/remotes/origin/earlier']); git(repo, ['prune', '--expire=now']); }
  // A spot fetches from the copy it was built with, and pushes to the remote itself: what it pushed is not in the copy.
  if (kind === 'unpushed-mirror') { const copy = join(root, 'copy.git'); git(root, ['clone', '-q', '--mirror', origin, copy]); git(repo, ['remote', 'set-url', 'origin', copy]); git(repo, ['remote', 'set-url', '--push', 'origin', origin]); }
  const deliver = (body: { cwd: string; workdir: { body?: { artifactsDir: string } | null } }, from: string, branch: string, said = from) => {
    git(body.cwd, ['checkout', '-q', '--detach', from]);
    // The body commits in a checkout it made below its own folder. The push check reads the checkout it is run from.
    if (kind === 'child-own-folder') { const own = `${body.cwd}.worktrees/own`; git(body.cwd, ['worktree', 'add', '-q', '--detach', own, from]); body = { ...body, cwd: own }; }
    const part = kind === 'child-push-red' || kind === 'child-own-folder' ? 'test/part.ts' : 'test/part';
    writeFileSync(join(body.cwd, part), part === 'test/part.ts' ? `const part = ${kind === 'child-push-red' && prompts.length === 1 ? '"bad"' : 1};\n` : 'base\ndone\n'); git(body.cwd, ['add', part]); git(body.cwd, ['commit', '-qm', 'test/part']);
    // This body pushes by itself, and once more to be sure: git then asks the push check about nothing at all.
    if (kind === 'unpushed-mirror') for (const _ of [1, 2]) git(body.cwd, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    if (!unpushed) git(body.cwd, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    const head = git(body.cwd, ['rev-parse', 'HEAD']).trim();
    writeFileSync(join(body.workdir.body!.artifactsDir, 'code-deliverable.json'), JSON.stringify({ kind: 'CODE', branch, base: said, head, files: kind === 'child-wrong-receipt' && prompts.length === 1 ? ['test/part', 'test/other'] : first ? ['test/first', part] : [part],
      tests: { head, command: 'bun test ./part.test.ts', exitCode: 0, receipt: '1 pass' } }));
  };
  const store = new WorkerRegistryStore(':memory:'); const prompts: string[] = []; let early = '', childCwd = '';
  const folder = (cwd: string) => ({ head: git(cwd, ['rev-parse', 'HEAD']).trim(), status: git(cwd, ['status', '--porcelain']), files: Object.fromEntries(['test/part.ts', 'test/part', 'test/other', 'test/extra'].map(f => [f, existsSync(join(cwd, f)) ? readFileSync(join(cwd, f), 'utf8') : null])) });
  const empty = kind.startsWith('push-wrap-empty'), broken = kind.startsWith('push-wrap-broken') || kind === 'push-wrap-child-lost-broken' || kind === 'push-wrap-broken-check', branches: string[] = [];
  const seen: ReturnType<typeof folder>[] = [], mixed = kind === 'push-wrap-mixed', turnsIn = new Map<string, number>();
  let kept = '', placed: PlacedBatch | undefined;
  const bodies: string[] = [];
  if (check) process.env.ONLY_THE_PARENT_HAS_THIS = '1';
  const code = !/^(?:pr|ship|push)-/.test(kind), saidBefore = process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE, modeBefore = process.env.ELANOUS_LLM_MODE;
  // `--test` makes this «fake», and that puts a brain that only says «OK» in the place of the one below: the body wrote nothing and every scene here was red (12-23).
  if (modeBefore === 'fake') delete process.env.ELANOUS_LLM_MODE;
  // A sim process keeps every brain but its own out: this one is told what to say. The first place of «wrong-line» is not there, the second is.
  const asked = join(root, 'asked.jsonl'), askedBefore = process.env.ELANOUS_TEST_FAKE_LLM_CAPTURE;
  const wrapBefore = process.env[WRAP_ENV];
  if (kind.startsWith('on-main')) Object.assign(process.env, { ELANOUS_TEST_FAKE_LLM_CAPTURE: asked, ELANOUS_TEST_FAKE_LLM_RESPONSE: `It is there.\nalready-on-main: test/part${kind === 'on-main' ? '' : '{step}'}:1` });
  try {
    if (mixed) {
      for (const [key, value] of [['body-wrap.yaml#live', '1'], ['body-wrap.yaml#only_goal', 'member:subagent'], ['capsule-isolation.yaml#capsule.isolation.max_subagent_level', '3']] as const) { const r = await setOpsValue({ key, value, by: 'OP', why: 'sim', untilMs: Date.now() + 60_000 }, { stateRoot: join(root, 'state') }); if (!r.ok) throw new Error(r.error); }
      placed = await placedWrap(root, ['member', 'next']);
      if (placed.env[WRAP_ENV]) process.env[WRAP_ENV] = placed.env[WRAP_ENV];
    }
    const others: string[] = [];
    const options = { askBrain: async (prompt: string, _ms: number, other: boolean) => { if (other) others.push(prompt); return other ? 'AGREE: the code keeps the order' : null; }, rulesGatePolicy: null, afterDone: null, shipToHqPolicy: kind.startsWith('ship-') || kind.endsWith('to-hq') ? loadShipToHqPolicy(join(policiesDir(), 'worker-fleet.yaml')) : null,
      env: kind.startsWith('ship-') || kind.endsWith('to-hq') ? { ELANOUS_CAPSULE_SHIP: 'hq' } : placed?.env ?? {}, ...(kind === 'ship-cut' ? {} : { spotCheckpointPolicy: null }), ...(mixed ? {} : { bodyWrap: kind.startsWith('push-wrap-'), ...(broken ? { wrapPolicy: () => { if (kind === 'push-wrap-broken-file' || kind === 'push-wrap-broken-check' || kind === 'push-wrap-child-lost-broken') throw new Error('body-wrap.yaml cannot be read'); return { ...loadWrapPolicy(), reasons: null as never }; } } : {}) }), ...(kind.startsWith('push-wrap-') && !mixed && !broken ? { continueSettings: { ...loadChildHarnessContinueSettings(join(policiesDir(), 'worker-fleet.yaml')), maxContinues: 1 } } : {}), ...(kind.startsWith('push-') ? {} : { salvagePushPolicy: null }) };
    const registry = new AgentRegistry(), opened: string[] = [];
    const subagent = () => createSubagentCapsuleFleetDriver(registry, body => ({
      definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [],
      provider: { ...testFakeLlmProvider, async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
        prompts.push(JSON.stringify(args[0].filter(m => m.role === 'user').at(-1)));
        if (kind.endsWith('base') && prompts.length === 1) deliver(body, moved, 'member-1', kind === 'hidden-base' ? base : moved);
        if (code && kind !== 'never' && !kind.startsWith('on-main') && prompts.length === (unpushed ? 1 : 2)) deliver(body, base, 'member');
        if ((kind === 'ship-early-end' || empty) && prompts.length === 1) { // main moves on, and the body only starts again from it: that is no work yet
          writeFileSync(join(repo, 'test/later'), 'landed later\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'main moved again']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
          git(body.cwd, ['fetch', '-q', 'origin', 'main']); git(body.cwd, ['checkout', '-q', '--detach', 'origin/main']);
        }
        if (kind === 'ship-early-end' && prompts.length === 2) writeFileSync(join(body.cwd, 'test/part'), 'base\ndone\n');
        // Outside the check scenes the first turn of a walked body only reads: with a file written the fleet has all it needs, and there is no second turn.
        const reads = kind.startsWith('push-wrap-') && !empty && !turnsIn.has(body.cwd);
        if (kind.startsWith('push-wrap-') && !mixed) turnsIn.set(body.cwd, (turnsIn.get(body.cwd) ?? 0) + 1);
        if (check) proveIt(body.cwd, body.workdir.body!.artifactsDir, prompts.length);
        else if (reads) { if (mixed) turnsIn.set(body.cwd, 1); }
        else if (kind.startsWith('push-bypass-')) {
          childCwd = body.cwd;
          writeFileSync(join(body.cwd, 'test/part.ts'), kind !== 'push-bypass-green' && kind !== 'push-bypass-previous' ? 'const part = "bad";\n' : 'const part = 1;\n');
          git(body.cwd, ['checkout', '-qb', 'own']); git(body.cwd, ['add', '.']); git(body.cwd, ['commit', '-qm', 'test/part']);
          git(body.cwd, ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'own']);
          if (kind === 'push-bypass-switch' || kind === 'push-bypass-multiple') git(body.cwd, ['checkout', '-q', '--detach', base]);
          if (kind === 'push-bypass-multiple') {
            git(body.cwd, ['checkout', '-qb', 'zzz']);
            writeFileSync(join(body.cwd, 'test/part.ts'), 'const part = 1;\n');
            git(body.cwd, ['add', '.']); git(body.cwd, ['commit', '-qm', 'clean part']);
            git(body.cwd, ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'zzz']);
          }
        } else if (empty) { // The body reads and writes nothing; only the turn the walk asks for writes.
          branches.push(git(origin, ['branch', '--format=%(refname:short)']).trim());
          if (['push-wrap-empty', 'push-wrap-empty-slow'].includes(kind) && prompts.length === 3) writeFileSync(join(body.cwd, 'test/part.ts'), 'const part = 1;\n');
        } else if (mixed) {
          turnsIn.set(body.cwd, (turnsIn.get(body.cwd) ?? 0) + 1);
          writeFileSync(join(body.cwd, 'test/part.ts'), prompts.at(-1)!.includes('TS2322') ? 'const part = 1;\n' : 'const part = "bad";\n');
        } else if (kind === 'push-wrap-undo') {
          if (prompts.length > 2) seen.push(folder(body.cwd));
          if (prompts.length === 4) kept = git(body.cwd, ['for-each-ref', '--format=%(refname)', 'refs/body-wrap']).trim();
          if (kept) kept = git(body.cwd, ['show', `${kept}:test/extra`]);
          writeFileSync(join(body.cwd, 'test/part.ts'), prompts.length < 4 ? `const part = "bad"; // ${prompts.length}\n` : 'const part = 1;\n');
          if (prompts.length === 3) { // The first repair commits, then goes on editing: none of it removes the error.
            git(body.cwd, ['commit', '-qam', 'a repair that changes nothing']);
            writeFileSync(join(body.cwd, 'test/part'), 'broken\n'); writeFileSync(join(body.cwd, 'test/extra'), 'left behind\n'); rmSync(join(body.cwd, 'test/other'), { force: true });
          }
        } else if (kind.startsWith('push-')) {
          writeFileSync(join(body.cwd, 'test/part.ts'), (prompts.length < 3 && kind !== 'push-wrap-clean' && kind !== 'push-wrap-pr-fails') || kind === 'push-wrap-never' ? `const part = "bad"; // ${prompts.length}\n` : 'const part = 1;\n');
          if (kind === 'push-red-gone') registry.canResume = () => prompts.length < 2;
        }
        if (kind === 'push-wrap-conflict' && prompts.length === 1) { // main gets the same file with other words while the body works
          writeFileSync(join(repo, 'test/part.ts'), 'const theirs = 2;\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'main took the same file']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
        }
        if (kind === 'push-wrap-brain-limit' && prompts.length === 3) throw new Error('429 usage limit reached for this account');
        if (!code) process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = check ? `${kind === 'push-wrap-check' ? `CHILD_RESULT member pr=none head=${'a'.repeat(40)} expect=green evidence=eln sim run sim/PART\n` : ''}CHILD_HARNESS_END done the part and its scene` : kind === 'pr-no-change' ? 'CHILD_RESULT member pr=none already true'
          : empty ? (kind === 'push-wrap-empty-blocked' ? 'CHILD_HARNESS_END blocked decision: «A person decides the name of the part.»' : kind === 'push-wrap-empty-slow' && prompts.length < 3 ? 'CHILD_HARNESS_END blocked the check takes longer than 150 seconds' : 'I read the code.')
          : kind === 'pr-tools-never' || (['pr-tools-out', 'push-wrap-tools-out'].includes(kind) && prompts.length === 1) ? 'Tool budget exhausted before any change.\nCHILD_RESULT member pr=none interim: cause found, but the tool budget ran out'
          : (['pr-early-end', 'pr-tools-out'].includes(kind) && prompts.length === 2) || kind.startsWith('push-bypass-') ? 'Opened https://github.com/sim/repo/pull/77' : kind.startsWith('push-') && (mixed ? turnsIn.get(body.cwd) : prompts.length) === 2 ? 'I wrote part.ts.\nCHILD_HARNESS_END blocked I cannot open a pull request' : 'I read the code.';
        if (askedDoctor) { askedDoctor.prompts.push(prompts.at(-1)!); if (prompts.length === 1) process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = 'CHILD_HARNESS_END blocked access: the folder of the parts'; }
        yield* testFakeLlmProvider.streamChat!(...args);
      } },
    }), { ...realChildHarnessHost, git, prExists: ref => ref.includes('77'),
      openDraftPr: (_cwd, pr) => { if (kind === 'push-wrap-pr-fails') throw new Error('draft PR refused by the server'); opened.push(pr.head); bodies.push(pr.body); return 'https://github.com/sim/repo/pull/77'; } }, options, { read: () => undefined, askDoctor: async q => { askedDoctor?.goals.push(q.goal); return askedDoctor ? 'Read the note of the doctor.' : null; } }, threads?.hands);
    // The child process is synthetic: it says it is done twice, and has delivered only the second time.
    const child = () => createChildHarnessFleetDriver({ ...realChildHarnessHost, git, prExists: ref => ref.includes('77'),
      openDraftPr: (_cwd, pr) => { opened.push(pr.head); bodies.push(pr.body); return 'https://github.com/sim/repo/pull/77'; }, start(argv, cwd, env) {
      const goalFile = argv.find(a => a.startsWith(join(root, 'state')) && existsSync(a));
      prompts.push(kind === 'push-wrap-child-graph-check' && goalFile ? readFileSync(goalFile, 'utf8') : argv.join(' '));
      childCwd = cwd;
      if (prompts.length === 2) early = git(origin, ['branch', '--list', 'member']).trim();
      if (kind === 'ship-cut') { // its process ends in the middle of the work
        writeFileSync(join(cwd, 'test/part'), 'base\nhalf\n');
        const cut = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
        setTimeout(() => { cut.stderr.emit('data', Buffer.from('Error: LLM API 429: usage limit\n')); cut.emit('close', 1); }, 1);
        return cut as unknown as ChildProcess;
      }
      if (kind === 'child-on-main-changed' && prompts.length === 1) writeFileSync(join(cwd, 'test/part'), 'base\nhalf\n');
      if (kind === 'push-wrap-child-graph-repair-check') { // the graph writes the change and no evidence; what goes on after it is an agent, which knows no such conversation
        const graph = argv.includes('implement'), lost = argv.includes('r-sim'), opens = argv.includes('--open-pr');
        if (graph || !lost) proveIt(cwd, env!.ELANOUS_ELAN_ARTIFACTS!, prompts.length);
        if (graph) rmSync(join(env!.ELANOUS_ELAN_ARTIFACTS!, 'self-check.json'), { force: true });
        const said = graph ? { runId: 'r-sim', stage: opens ? 'error' : 'committed', ok: !opens, engine: 'graph', ...(opens ? { detail: `base ${base} is not on origin` } : {}) }
          : lost ? { error: 'no session matching "r-sim"' } : { sessionId: 'S2', reply: 'CHILD_HARNESS_END done the part and its scene' };
        const q = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
        setTimeout(() => { q.stdout.emit('data', Buffer.from(`${JSON.stringify(said)}\n`)); q.emit('close', lost || (graph && opens) ? 1 : 0); }, 1);
        return q as unknown as ChildProcess;
      }
      if (check) proveIt(cwd, env!.ELANOUS_ELAN_ARTIFACTS!, prompts.length);
      else if (!code) writeFileSync(join(cwd, 'test/part.ts'), argv.join(' ').includes('TS2322') || kind === 'push-wrap-child-dies' ? 'const part = 1;\n' : `const part = "bad"; // ${prompts.length}\n`);
      else if ((prompts.length === (unpushed ? 1 : 2) && kind !== 'child-on-main') || kind === 'child-wrong-receipt' || kind === 'child-push-red') deliver({ cwd, workdir: { body: { artifactsDir: env!.ELANOUS_ELAN_ARTIFACTS! } } }, first ? git(cwd, ['rev-parse', 'HEAD']).trim() : base, 'member', base);
      const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      setTimeout(() => { if (kind !== 'push-wrap-child-dies') p.stdout.emit('data', Buffer.from(`${JSON.stringify({ ...(kind === 'child-graph' || kind === 'push-wrap-child-graph-check' ? { runId: 'r-sim', stage: 'no-changes', ok: true, engine: 'graph' } : {}), ...(kind.startsWith('push-wrap-child-lost') ? {} : { sessionId: 'S1' }), provider: 'asked', model: 'asked', ...(kind === 'child-own-folder' ? { answeredBy: { provider: 'acp:hq', model: 'answered' } } : {}), reply: kind.startsWith('child-on-main') ? 'already-on-main: test/part:1\nCHILD_HARNESS_END done part' : kind === 'child-blocked' ? 'CHILD_HARNESS_END blocked The check needs a tool this host lacks' : kind === 'push-wrap-child-check' ? 'I am still working on it.' : 'CHILD_HARNESS_END done part' })}\n`)); p.emit('close', kind === 'push-wrap-child-dies' ? 137 : 0); }, 1);
      return p as unknown as ChildProcess;
    } }, options);
    const byChild = kind === 'ship-cut' || kind.startsWith('child-') || kind.startsWith('push-wrap-child'), driver = byChild ? child() : subagent();
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'member', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const bodyKinds = await loadBatchBodyKinds();
    const result = await ownBrain(() => runFleetBatch({ goals: placed ? placed.goals : [{ id: 'member', goal: kind === 'push-wrap-lines-check' ? 'Make the part.\nDone when:\n- each item of the list gets its own answer\n- an item that cannot be read says so in its place\n- the items come back in the reverse order' : kind === 'push-wrap-empty-blocked' ? 'Make the part. A person decides the name of the part.' : 'Make the part.', ...(code ? { verb: 'make', deliverable: 'code', base, ...(first ? { start: first } : {}) } : {}), isolationTags: ['verb:make'] }],
      kind: placed ? placed.kind! : byChild ? 'child-harness' : 'subagent', params: { repo, workdir, ...(kind === 'child-graph' || kind.startsWith('push-wrap-child-graph') ? { runtime: 'graph' } : kind.startsWith('push-wrap-child') ? { runtime: 'eln' } : {}) }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      ...(placed ? { cellDoor: { claim: () => ({ ok: true }), bind: () => {}, renew: () => true, release: () => {} } } : {}), // these goals are cells of the board: their owner is taken first
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, bodyKinds, sleep: () => Bun.sleep(1) }));
    if (threads) opened.push(...threads.opened());
    const envelope = result.envelopes[0]!, cap = loadChildHarnessContinueSettings(join(policiesDir(), 'worker-fleet.yaml')).maxContinues;
    const facts = { state: envelope.state, turns: prompts.length, summary: envelope.summary, left: envelope.left, reply: envelope.reply };
    const told = (prompts[0] ?? '').includes(`Base commit: ${base}`);
    const again = prompts[1] ?? '';
    // The code is on main already: one turn that names the line is a finished answer. A line that is not there, or a changed file, is not.
    if (kind.includes('on-main')) {
      const turns = kind.startsWith('child') ? prompts.length : readFileSync(asked, 'utf8').trim().split('\n').length, summary = envelope.summary ?? '';
      const answered = envelope.state === 'done' && summary.includes(`Nothing to change, already there: test/part${kind === 'on-main-wrong-line' ? 2 : ''}:1`) && !envelope.left.length;
      const nothing = noChange({ id: 'member', state: envelope.state, summary } as Parameters<typeof noChange>[0]);
      if (kind === 'child-on-main-changed') return { ok: envelope.state === 'done' && !nothing && prompts.length === 2 && /CODE member [0-9a-f]{40}\.\./u.test(summary), nothing, ...facts };
      return { ok: answered && nothing && turns === (kind === 'on-main-wrong-line' ? 2 : 1), nothing, asked: turns, ...facts };
    }
    // The server is signed in and could push. The work still ends as a commit on its own local branch, and the remote hears nothing.
    if (kind.endsWith('to-hq')) {
      const d = envelope.code, refs = git(origin, ['for-each-ref', '--format=%(refname)']).trim();
      return { ok: envelope.state === 'done' && refs === 'refs/heads/main' && !!d && git(repo, ['rev-parse', `refs/heads/${d.branch}`]).trim() === d.head && !envelope.left.length, refs, code: d, ...facts };
    }
    if (kind === 'pr-early-end' || kind === 'pr-tools-out') return { ok: envelope.state === 'done' && prompts.length === 2 && again.includes('no pull request is named') && !envelope.left.length, ...facts };
    if (kind === 'push-red') return { ok: prompts.length === 3 && prompts[2]!.includes('TS2322') && opened.length === 1
      && git(origin, ['show', `${opened[0]}:test/part.ts`]).includes('= 1'), third: prompts[2], opened, ...facts };
    if (kind === 'push-wrap-late') return { ok: !!/pick before \(.+commit before \([0-9a-f]{12}\) → push refused type-error → decide repair type-error → repair ok type-error → push ok → pr ok \(.+#77\)/u.test(envelope.reply ?? '') && prompts.length === 3 && prompts[2]!.includes('TS2322') && opened.length === 1, opened, ...facts };
    // Nothing was refused: the walk still ran and says so, up to the PR.
    if (kind === 'push-wrap-clean') return { ok: /^body-wrap: pick before .+ → commit before \([0-9a-f]{12}\) → push ok → pr ok \(.+#77\)/u.test(envelope.reply ?? '') && prompts.length === 2 && opened.length === 1, opened, ...facts };
    // Nothing was written, and main moved on under the body: that is a failure of the work, not a push. The same session is asked to do it.
    // The body or its graph is cut in the middle: whatever was written is in one pull request, whole, and nothing is left behind.
    if (CUT.includes(kind)) {
      const reply = (envelope.reply ?? '').split('\n')[0]!, whole = opened.length === 1 && git(origin, ['show', `${opened[0]}:test/part.ts`]) === 'const part = 1;\n' && !envelope.left.length;
      const repaired = prompts.length === 3 && prompts[2]!.includes('TS2322'), facts2 = { whole, prompts, opened, ...facts };
      // A graph that breaks decides nothing: the loop of today repairs the refused push.
      if (kind === 'push-wrap-broken') return { ok: whole && repaired && /commit before .+→ graph broke \(push: .+\), the loop goes on$/u.test(reply), ...facts2 };
      if (kind === 'push-wrap-broken-file') return { ok: whole && repaired && reply === 'body-wrap: graph broke (Error: body-wrap.yaml cannot be read), the loop goes on', ...facts2 };
      if (kind === 'push-wrap-tools-out') return { ok: whole && repaired && prompts[1]!.includes('not delivered yet') && /push ok → pr ok/u.test(reply), ...facts2 };
      if (kind === 'push-wrap-conflict') return { ok: whole && /push ok → pr ok/u.test(reply) && git(origin, ['show', 'main:test/part.ts']) === 'const theirs = 2;\n', ...facts2 };
      if (kind === 'push-wrap-brain-limit') return { ok: whole && repaired && /repair failed .+→ push ok → pr ok/u.test(reply) && !!envelope.reply?.includes('429 usage limit reached'), ...facts2 };
      return { ok: whole && prompts.length === 1 && /start before \(session none\) .+→ push ok → pr ok/u.test(reply), ...facts2 };
    }
    // The check node runs the scene without each named line. Words and a scene that only calls itself do not pass it.
    if (check) {
      const reply = (envelope.reply ?? '').split('\n')[0]!, copies = git(repo, ['worktree', 'list']).split('\n').filter(l => l.includes('/check-')).length, facts2 = { opened, bodies, copies, prompts, ...facts };
      const reported = bodies[0]?.includes('Self-check: `sim/PART` is green') && bodies[0].includes("- unread: src/part.ts");
      const delivered = opened.length === 1 && git(origin, ['show', `${opened[0]}:src/part.ts`]).includes('could not read') && !copies;
      // Finished work says so on its pull request and names it; unfinished work does neither.
      const step = fleetPrStep({ number: 77, state: 'OPEN', isDraft: true, head: base, body: bodies[0] ?? '' }, null), named = childResultOf(envelope.summary ?? '');
      const finished = 'ready' in step && step.ready && named?.pr === 77 && named.head === git(origin, ['rev-parse', opened[0]!]).trim(), left = 'skip' in step && step.skip === 'unfinished: the body ended blocked' && !named?.pr;
      Object.assign(facts, { step, named });
      const refused = 'check refused self-check → rejudge open → triage again (self-check) → decide repair self-check → repair ok self-check → ';
      if (kind === 'push-wrap-check') return { ok: delivered && finished && named?.world === 'sim' && envelope.state === 'done' && prompts.length === 3 && prompts[0]!.includes('self-check.json') && prompts[1]!.includes('self-check.json is missing')
        && prompts[2]!.includes('stays green without «fix»') && prompts[2]!.includes('and «stuck»') && reply.includes(`${refused}${refused}check ok (red without each cut) → rejudge ok → commit ok`) && reply.includes('push ok → pr ok'), ...facts2 };
      if (kind === 'push-wrap-lines-check') return { ok: delivered && !!reported && envelope.state === 'done' && prompts.length === 3 && prompts[0]!.includes('D3: the items come back in the reverse order') && prompts[1]!.includes('2 of 3 lines have no proof') && !prompts[1]!.includes('- D1: each item of the list gets its own answer (')
        && prompts[2]!.includes('The condition D3 is now: The items after a bad one') && others.length === 2 && others[1]!.includes('Assertion in src/part.test.ts')
        && /author before \(3 conditions kept, 0 calls.+check refused line-open → rejudge open \(D1 named, D2 open, D3 open\) → triage again \(line-open\) → decide repair line-open → repair ok line-open → check refused condition-wrong → rejudge open \(D1 named, D2 named, D3 open\) → triage criteria \(condition-wrong: D3 .+?\) → decide repair condition-wrong → repair ok condition-wrong → author ok .+→ check ok \(red without each cut\) → rejudge ok \(D1 unseen, D2 unseen, D3 unseen, no other brain looked at 3 of 3.*?\) .+→ push ok → pr ok/u.test(reply), others, ...facts2 };
      if (kind === 'push-wrap-check-never') return { ok: delivered && left && envelope.state === 'failed' && prompts.length === 3 && /check refused self-check → rejudge open → triage again \(.+?\) → decide limit self-check$/u.test(reply) && !!envelope.summary?.includes('the self-check did not pass'), ...facts2 };
      // The change that was checked is not the one that would be pushed: it is checked again.
      if (kind === 'push-wrap-moved-check') return { ok: delivered && !!reported && envelope.state === 'done' && prompts.length === 3 && prompts[1]!.includes('TS2322') && prompts[2]!.includes('self-check: ')
        && /check ok .+→ push refused type-error → decide repair type-error → repair ok type-error → check refused self-check → rejudge open → triage again \(self-check\) → decide repair self-check → repair ok self-check → check ok .+→ push ok → pr ok/u.test(reply), ...facts2 };
      // Nothing checked the change: it is kept in a draft and is not called done.
      if (kind === 'push-wrap-broken-check') return { ok: delivered && left && !reported && envelope.state === 'failed' && reply.includes('graph broke') && !!envelope.summary?.includes('the self-check could not run'), ...facts2 };
      // A graph reads its goal from a file: what the check wants stands there too.
      if (kind === 'push-wrap-child-graph-repair-check') return { ok: delivered && !!reported && envelope.state === 'done' && opened.length === 1 && prompts.length === 2 && !prompts[0]!.includes('--open-pr') && !prompts[1]!.includes('--session')
        && prompts[1]!.includes('Make the part.') && prompts[1]!.includes('self-check') && /repair ok self-check → check ok .+→ pr ok/u.test(envelope.reply ?? ''), ...facts2 };
      if (kind === 'push-wrap-child-graph-check') return { ok: delivered && finished && !!reported && envelope.state === 'done' && prompts.length === 1 && prompts[0]!.includes('self-check.json, which you write before you end'), ...facts2 };
      // This body never says it is done. Its files and the runs say it.
      return { ok: delivered && finished && !!reported && envelope.state === 'done' && !prompts.some(p => p.includes('self-check: ')) && /work ok .+→ check ok \(red without each cut\) .+→ push ok → pr ok/u.test(reply), ...facts2 };
    }
    if (empty) {
      const reply = envelope.reply ?? '', pushed = [...branches, git(origin, ['branch', '--format=%(refname:short)']).trim()], facts2 = { pushed, prompts, opened, ...facts };
      if (kind === 'push-wrap-empty') return { ok: /start before .+ → work refused no-change → triage again \(no-change\) → decide repair no-change → repair ok no-change → work ok \(.+ → commit ok \(files not committed yet\) → push ok → pr ok \(.+#77\)/u.test(reply) && prompts.length === 3 && prompts[2]!.includes('changed no file')
        && branches.every(b => b === 'main') && opened.length === 1 && git(origin, ['show', `${opened[0]}:test/part.ts`]).includes('= 1'), ...facts2 };
      // A body that calls slow work a blocker is not believed: the walk asks it to go on, and the work gets its pull request.
      if (kind === 'push-wrap-empty-slow') return { ok: /work refused work-left → triage again \(work-left\) → decide repair work-left → repair ok work-left → work ok .+→ push ok → pr ok/u.test(reply) && prompts.length === 3 && prompts[2]!.includes('Go on with the goal') && opened.length === 1, ...facts2 };
      return { ok: envelope.state === 'failed' && !/push|pr ok/u.test(reply.split('\n')[0]!) && pushed.every(b => b === 'main') && !opened.length
        && (kind === 'push-wrap-empty-never' ? prompts.length === 4 && reply.includes('decide limit no-change') : prompts.length === 1 && /work refused blocked-proven → decide up blocked-proven/u.test(reply) && !!envelope.summary?.includes('A person decides the name')), ...facts2 };
    }
    // Nothing refused the push, and still no PR came of it: that is not «done».
    if (kind === 'push-wrap-pr-fails') return { ok: envelope.state === 'failed' && /push ok .+→ pr refused unknown → decide up unknown/u.test(envelope.reply ?? '') && prompts.length === 2 && !opened.length, opened, ...facts };
    // A body in a process of its own repairs in the session it worked in; without one nobody else is started under its name.
    if (kind === 'push-wrap-child') return { ok: /push refused type-error → decide repair type-error → repair ok type-error → push ok → pr ok/u.test(envelope.reply ?? '') && prompts.at(-1)!.includes('--session S1') && prompts.at(-1)!.includes('TS2322') && opened.length === 1, last: prompts.at(-1), opened, ...facts };
    if (kind === 'push-wrap-child-lost') return { ok: envelope.state === 'failed' && /push refused type-error → decide up type-error/u.test(envelope.reply ?? '') && !prompts.some(p => p.includes('TS2322')) && !opened.length, opened, ...facts };
    if (kind === 'push-wrap-child-lost-broken') return { ok: envelope.state === 'failed' && prompts.length === 1 && !prompts.some(p => p.includes('TS2322')) && !opened.length && !!envelope.summary?.includes('TS2322') && /body-wrap: graph broke \(Error: body-wrap\.yaml cannot be read\), the loop goes on/u.test(envelope.reply ?? '') && existsSync(join(childCwd, 'test/part.ts')) && readFileSync(join(childCwd, 'test/part.ts'), 'utf8') === 'const part = "bad"; // 1\n', opened, childCwd, ...facts };
    // The driver's own undo: the second repair starts from the folder the first one was given, and what that one wrote is under a ref.
    if (kind === 'push-wrap-undo') return { ok: / → push ok → pr ok /u.test(envelope.reply ?? '') && prompts.length === 4 && prompts[3]!.includes('type-error: body, no error gone, undone') && JSON.stringify(seen[0]) === JSON.stringify(seen[1]) && seen[0]!.files['test/part'] === 'base\n'
      && kept === 'left behind\n' && opened.length === 1 && git(origin, ['ls-tree', '-r', '--name-only', opened[0]!]).trim().split('\n').sort().join() === git(origin, ['ls-tree', '-r', '--name-only', 'main']).trim().split('\n').concat('test/part.ts').sort().join(), seen, kept, opened, ...facts };
    // Both goals share one batch and one refused push each; only the goal HQ named walks the graph, the other repairs as before.
    if (mixed) {
      const by = Object.fromEntries(result.envelopes.map(e => [e.id, { walked: (e.reply ?? '').startsWith('body-wrap: '), repaired: /repair ok type-error → push ok → pr ok/u.test(e.reply ?? '') }]));
      return { ok: JSON.stringify([placed!.kind, [...placed!.batch].sort(), by.member, by.next]) === JSON.stringify(['subagent', ['member', 'next'], { walked: true, repaired: true }, { walked: false, repaired: false }])
        && [...turnsIn.values()].join() === '3,3' && opened.length === 2, placed: { batch: placed!.batch, kind: placed!.kind, env: placed!.env }, by, opened, ...facts };
    }
    if (kind === 'push-wrap-never') return { ok: envelope.state === 'failed' && prompts.length === 4 && prompts[3]!.includes('Tried before: type-error: body, no error gone, undone') && !opened.length
      && !!envelope.summary?.includes('TS2322'), fourth: prompts[3], opened, ...facts };
    if (kind === 'push-red-gone') return { ok: envelope.state === 'failed' && prompts.length === 2 && !opened.length && !!envelope.summary?.includes('TS2322') && !!envelope.reply?.includes('I wrote part.ts.'), opened, ...facts };
    if (kind === 'push-bypass-switch' || kind === 'push-bypass-multiple') return { ok: envelope.state === 'failed' && !!envelope.summary?.includes('push check skipped by the body on own') && envelope.summary.includes('TS2322') && existsSync(childCwd) && git(repo, ['show', 'refs/heads/own:test/part.ts']).includes('bad') && (kind !== 'push-bypass-multiple' || git(origin, ['show', 'refs/heads/zzz:test/part.ts']).includes('= 1')), childCwd, kept: existsSync(childCwd), ...facts };
    if (kind === 'push-bypass-previous') {
      const head = git(origin, ['rev-parse', 'refs/heads/own']).trim();
      const expected = `origin\n${origin}\nrefs/heads/own ${head} refs/heads/own ${'0'.repeat(40)}\n`;
      const input = existsSync(priorLog) ? readFileSync(priorLog, 'utf8') : '';
      return { ok: envelope.state === 'failed' && existsSync(childCwd) && input === expected, expected, input, ...facts };
    }
    if (kind === 'push-bypass-red') return { ok: envelope.state === 'failed' && !!envelope.summary?.includes('push check skipped by the body on own') && envelope.summary.includes('TS2322'), ...facts };
    if (kind === 'push-bypass-green') return { ok: envelope.state === 'done' && prompts.length === 1 && !envelope.left.length, ...facts };
    if (kind === 'pr-tools-never') return { ok: envelope.state === 'failed' && prompts.length === cap + 1, cap, ...facts };
    if (kind === 'pr-no-change') return { ok: prompts.length === 1, ...facts };
    if (kind === 'ship-cut') {
      const saved = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/elanous-checkpoint/']).trim();
      const checkpoint = 'refs/elanous-checkpoint/member';
      return { ok: envelope.state !== 'done' && saved.split('\n').includes(checkpoint) && git(repo, ['show', `${checkpoint}:test/part`]) === 'base\nhalf\n', saved, ...facts };
    }
    if (kind === 'ship-early-end') return { ok: prompts.length === 2 && again.includes('no commit and no changed file to ship') && !!envelope.summary?.includes('CAPSULE_SHIP'), ...facts };
    // A body that says it is blocked is not done, and its commit does not leave the host.
    if (kind === 'child-blocked') return { ok: envelope.state === 'failed' && !envelope.code && !git(origin, ['branch', '--list', 'member']).trim(), ...facts };
    // A wrong receipt, or a commit the type check refuses, sent nothing out, and the same session put it right.
    if (kind === 'child-wrong-receipt' || kind === 'child-push-red') return { ok: envelope.state === 'done' && prompts.length === 2 && early === '' && again.includes('--session S1')
      && again.includes(kind === 'child-push-red' ? 'TS2322' : 'listed but unchanged (test/other)')
      && git(origin, ['rev-parse', 'refs/heads/member']).trim() === envelope.code?.head, early, again, ...facts };
    // The asked brain in the child's reply is no proof: only the one it says answered becomes the receipt's.
    if (byChild && JSON.stringify(envelope.answeredBy) !== (kind === 'child-own-folder' ? '[{"provider":"acp:hq","model":"answered"}]' : undefined)) return { ok: false, answeredBy: envelope.answeredBy, ...facts };
    if (first) return { ok: envelope.state === 'done' && prompts.length === 1 && envelope.code?.base === base && prompts[0]!.includes(`starts at ${first}`)
      && git(origin, ['log', '--format=%s', `${base}..member`]).trim() === 'test/part\nfirst part', said: envelope.code, ...facts };
    if (unpushed) return { ok: envelope.state === 'done' && prompts.length === 1 && envelope.code?.branch === 'member' && !envelope.left.length
      && git(origin, ['rev-parse', 'refs/heads/member']).trim() === envelope.code.head, ...facts };
    if (kind.endsWith('base')) return { ok: envelope.state === 'done' && prompts.length === 2 && envelope.code?.base === base && envelope.code.branch === 'member'
      && prompts[1]!.includes(kind === 'wrong-base' ? `wrong base: delivered ${moved}` : '1 not listed (test/other)'), told, ...facts };
    if (kind === 'child-early-end') return { ok: envelope.state === 'done' && told && prompts.length === 2 && prompts[1]!.includes('the delivery is not complete') && prompts[1]!.includes('--session S1') && envelope.code?.branch === 'member', told, second: prompts[1], ...facts };
    if (kind === 'early-end') return { ok: envelope.state === 'done' && told && prompts.length === 2 && prompts[1]!.includes('not delivered yet') && envelope.code?.branch === 'member' && !envelope.left.length, told, ...facts };
    return { ok: envelope.state === 'failed' && prompts.length > 1 && prompts.length <= cap + 2 && !!envelope.summary?.includes("the body's last line"), told, cap, ...facts };
  } finally { delete process.env.ONLY_THE_PARENT_HAS_THIS; if (modeBefore !== undefined) process.env.ELANOUS_LLM_MODE = modeBefore; if (askedBefore === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_CAPTURE; else process.env.ELANOUS_TEST_FAKE_LLM_CAPTURE = askedBefore; if (saidBefore === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE; else process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = saidBefore; if (wrapBefore === undefined) delete process.env[WRAP_ENV]; else process.env[WRAP_ENV] = wrapBefore; store.close(); setTestStateRoot(previous ?? null); }
}
/** Cut in the middle. The rest of the list stands in the sibling kinds: a refused push, the same cause twice, no result, a false and a true «blocked». */
const CUT: readonly string[] = ['push-wrap-broken', 'push-wrap-broken-file', 'push-wrap-tools-out', 'push-wrap-conflict', 'push-wrap-brain-limit', 'push-wrap-child-dies'];
export const simWorldScenarios: readonly SimWorldScenario[] = (['to-hq', 'child-to-hq', 'child-goes-on', 'early-end', 'on-main', 'on-main-wrong-line', 'child-on-main-changed', 'child-on-main', 'unpushed-mirror', 'unpushed', 'child-unpushed', 'child-blocked', 'child-wrong-receipt', 'child-push-red', 'child-graph', 'child-own-folder', 'never', 'wrong-base', 'hidden-base', 'child-early-end', 'pr-early-end', 'pr-no-change', 'pr-tools-out', 'pr-tools-never', 'ship-early-end', 'push-red', 'push-red-gone', 'push-wrap-late', 'push-wrap-clean', 'push-wrap-never', 'push-wrap-undo', 'push-wrap-mixed', 'push-wrap-pr-fails', 'push-wrap-child', 'push-wrap-child-lost', 'push-wrap-child-lost-broken', 'push-wrap-empty', 'push-wrap-empty-never', 'push-wrap-empty-blocked', 'push-wrap-empty-slow', 'push-wrap-broken', 'push-wrap-broken-file', 'push-wrap-tools-out', 'push-wrap-conflict', 'push-wrap-brain-limit', 'push-wrap-child-dies', 'push-wrap-lines-check', 'push-wrap-check', 'push-wrap-check-never', 'push-wrap-child-check', 'push-wrap-moved-check', 'push-wrap-broken-check', 'push-wrap-child-graph-check', 'push-wrap-child-graph-repair-check', 'push-bypass-red', 'push-bypass-green'] as const).map(kind => ({
  id: ({ 'to-hq': 'SUBAGENT-CODE-MEMBER-LEAVES-IT-TO-HQ', 'child-to-hq': 'CHILD-HARNESS-CODE-MEMBER-LEAVES-IT-TO-HQ', 'child-goes-on': 'CHILD-HARNESS-CODE-MEMBER-GOES-ON', 'early-end': 'GOAL-SUBAGENT-CODE-MEMBER-FINISH-PROOF', unpushed: 'SUBAGENT-CODE-MEMBER-FLEET-PUSHES', 'unpushed-mirror': 'SUBAGENT-CODE-MEMBER-PUSHES-PAST-AN-OLD-COPY', 'child-unpushed': 'CHILD-HARNESS-CODE-MEMBER-FLEET-PUSHES', 'child-blocked': 'CHILD-HARNESS-CODE-MEMBER-BLOCKED-STAYS', 'child-wrong-receipt': 'CHILD-HARNESS-CODE-MEMBER-RECEIPT-FIRST', 'child-push-red': 'CHILD-HARNESS-CODE-MEMBER-PUSH-RED', 'child-graph': 'CHILD-HARNESS-CODE-MEMBER-GRAPH', 'child-own-folder': 'CHILD-HARNESS-CODE-MEMBER-OWN-FOLDER', never: 'SUBAGENT-CODE-MEMBER-NEVER-FINISHES',
    'wrong-base': 'SUBAGENT-CODE-MEMBER-WRONG-BASE', 'hidden-base': 'SUBAGENT-CODE-MEMBER-HIDDEN-BASE', 'child-early-end': 'CHILD-HARNESS-CODE-MEMBER-FINISH',
    'pr-early-end': 'SUBAGENT-PR-GOAL-FINISH', 'pr-no-change': 'SUBAGENT-PR-GOAL-NO-CHANGE', 'pr-tools-out': 'SUBAGENT-PR-GOAL-TOOLS-OUT', 'pr-tools-never': 'SUBAGENT-PR-GOAL-TOOLS-NEVER', 'ship-early-end': 'SUBAGENT-SHIP-GOAL-FINISH',
    'push-red': 'SUBAGENT-PUSH-REPAIR', 'push-red-gone': 'SUBAGENT-PUSH-REPAIR-SESSION-GONE',
    'push-wrap-late': 'BODY-WRAP-PUSH-REPAIR', 'push-wrap-clean': 'BODY-WRAP-PUSH-CLEAN', 'push-wrap-never': 'BODY-WRAP-PUSH-NO-EFFECT', 'push-wrap-undo': 'BODY-WRAP-DRIVER-UNDO', 'push-wrap-mixed': 'BODY-WRAP-DRIVER-MIXED-BATCH',
    'push-wrap-pr-fails': 'BODY-WRAP-PR-FAILS', 'push-wrap-child': 'BODY-WRAP-CHILD-SAME-SESSION', 'push-wrap-child-lost': 'BODY-WRAP-CHILD-NO-SESSION', 'push-wrap-child-lost-broken': 'BODY-WRAP-CHILD-NO-SESSION-GRAPH-BREAKS',
    'push-wrap-empty': 'BODY-WRAP-EMPTY-WORK', 'push-wrap-empty-never': 'BODY-WRAP-EMPTY-WORK-TWICE', 'push-wrap-empty-blocked': 'BODY-WRAP-EMPTY-WORK-SAID', 'push-wrap-empty-slow': 'BODY-WRAP-FALSE-BLOCK', 'push-wrap-broken': 'BODY-WRAP-GRAPH-BREAKS', 'push-wrap-broken-file': 'BODY-WRAP-POLICY-UNREADABLE',
    'push-wrap-tools-out': 'BODY-WRAP-TOOLS-OUT', 'push-wrap-conflict': 'BODY-WRAP-MAIN-CONFLICT', 'push-wrap-brain-limit': 'BODY-WRAP-BRAIN-LIMIT', 'push-wrap-child-dies': 'BODY-WRAP-CHILD-DIES',
    'push-wrap-lines-check': 'BODY-WRAP-CONDITIONS-LINE-BY-LINE', 'push-wrap-check': 'BODY-WRAP-SELF-CHECK', 'push-wrap-check-never': 'BODY-WRAP-SELF-CHECK-NEVER', 'push-wrap-child-check': 'BODY-WRAP-SELF-CHECK-NO-END-LINE', 'push-wrap-moved-check': 'BODY-WRAP-SELF-CHECK-AFTER-REPAIR', 'push-wrap-broken-check': 'BODY-WRAP-SELF-CHECK-GRAPH-BREAKS', 'push-wrap-child-graph-check': 'BODY-WRAP-SELF-CHECK-GRAPH-ENGINE', 'push-wrap-child-graph-repair-check': 'BODY-WRAP-GOES-ON-AFTER-A-GRAPH',
    'on-main': 'SUBAGENT-CODE-NOTHING-TO-CHANGE', 'on-main-wrong-line': 'SUBAGENT-CODE-NOTHING-TO-CHANGE-UNPROVEN', 'child-on-main-changed': 'CHILD-HARNESS-CODE-NOTHING-TO-CHANGE-BUT-CHANGED', 'child-on-main': 'CHILD-HARNESS-CODE-NOTHING-TO-CHANGE',
    'push-bypass-red': 'CAPSULE-PUSH-CHECK-PROOF', 'push-bypass-green': 'CAPSULE-PUSH-CHECK-PROOF-CLEAN' })[kind],
  title: `Subagent CODE member: ${kind}`,
  async run(ctx) {
    const r = await codeMemberScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('code-member', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'code member mismatch', diff: JSON.stringify(r) };
  },
}));
