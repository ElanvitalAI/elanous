// SUBAGENT-CODE-MEMBER-FINISH: a subagent that ends its turn before its CODE delivery exists is asked to finish in the same session.
// The batch, git origin, worktree and delivery check are real; only the model replies are synthetic.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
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
import { policiesDir } from '../../../kit/ops-values/reader.js';
import type { SimWorldScenario } from '../types.js';

export async function codeMemberScene(root: string, kind: 'early-end' | 'unpushed' | 'child-unpushed' | 'child-blocked' | 'child-wrong-receipt' | 'child-push-red' | 'child-graph' | 'child-own-folder' | 'never' | 'wrong-base' | 'hidden-base' | 'child-early-end' | 'pr-early-end' | 'pr-no-change' | 'pr-tools-out' | 'pr-tools-never' | 'ship-early-end' | 'push-red' | 'push-red-gone' | 'push-wrap-late' | 'push-wrap-clean' | 'push-wrap-never' | 'push-wrap-pr-fails' | 'push-wrap-child' | 'push-wrap-child-lost' | 'push-bypass-red' | 'push-bypass-green',
  /** Folder work on threads: their host opens the pull requests, so the scene reads the heads from it. */
  threads?: { readonly hands: Parameters<typeof createSubagentCapsuleFleetDriver>[5]; opened(): string[] }) {
  const previous = getTestStateRoot(); setTestStateRoot(join(root, 'state'));
  const git: ChildHarnessHost['git'] = (cwd, args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=sim', '-c', 'user.email=sim@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const unpushed = ['unpushed', 'child-unpushed', 'child-blocked', 'child-wrong-receipt', 'child-push-red', 'child-graph', 'child-own-folder'].includes(kind);
  const origin = join(root, 'origin.git'), repo = join(root, 'repo'); mkdirSync(origin, { recursive: true });
  git(origin, ['init', '-q', '--bare', '-b', 'main']); git(root, ['clone', '-q', origin, repo]);
  if (kind.startsWith('push-') || kind === 'child-push-red' || kind === 'child-own-folder') {
    // The capsule's real push hook runs this checkout's type check; here it refuses one word.
    mkdirSync(join(repo, 'scripts')); writeFileSync(join(repo, 'scripts/ci-typecheck-changed.ts'),
      "if (require('node:fs').readFileSync('part.ts', 'utf8').includes('bad')) { console.error('part.ts(1,7): error TS2322: bad part'); process.exit(1); }\n");
  }
  writeFileSync(join(repo, 'part'), 'base\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'base']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  const base = git(repo, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(repo, 'other'), 'landed\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'main moved']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
  const moved = git(repo, ['rev-parse', 'HEAD']).trim();
  const deliver = (body: { cwd: string; workdir: { body?: { artifactsDir: string } | null } }, from: string, branch: string, said = from) => {
    git(body.cwd, ['checkout', '-q', '--detach', from]);
    // The body commits in a checkout it made below its own folder. The push check reads the checkout it is run from.
    if (kind === 'child-own-folder') { const own = `${body.cwd}.worktrees/own`; git(body.cwd, ['worktree', 'add', '-q', '--detach', own, from]); body = { ...body, cwd: own }; }
    const part = kind === 'child-push-red' || kind === 'child-own-folder' ? 'part.ts' : 'part';
    writeFileSync(join(body.cwd, part), part === 'part.ts' ? `const part = ${kind === 'child-push-red' && prompts.length === 1 ? '"bad"' : 1};\n` : 'base\ndone\n'); git(body.cwd, ['add', part]); git(body.cwd, ['commit', '-qm', 'part']);
    if (!unpushed) git(body.cwd, ['push', '-q', 'origin', `HEAD:refs/heads/${branch}`]);
    const head = git(body.cwd, ['rev-parse', 'HEAD']).trim();
    writeFileSync(join(body.workdir.body!.artifactsDir, 'code-deliverable.json'), JSON.stringify({ kind: 'CODE', branch, base: said, head, files: kind === 'child-wrong-receipt' && prompts.length === 1 ? ['part', 'other'] : [part],
      tests: { head, command: 'bun test ./part.test.ts', exitCode: 0, receipt: '1 pass' } }));
  };
  const store = new WorkerRegistryStore(':memory:'); const prompts: string[] = []; let early = '';
  const code = !/^(?:pr|ship|push)-/.test(kind), saidBefore = process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE;
  try {
    const options = { rulesGatePolicy: null, afterDone: null, shipToHqPolicy: kind === 'ship-early-end' ? loadShipToHqPolicy(join(policiesDir(), 'worker-fleet.yaml')) : null,
      env: kind === 'ship-early-end' ? { ELANOUS_CAPSULE_SHIP: 'hq' } : {}, spotCheckpointPolicy: null, bodyWrap: kind.startsWith('push-wrap-'), ...(kind.startsWith('push-wrap-') ? { continueSettings: { ...loadChildHarnessContinueSettings(join(policiesDir(), 'worker-fleet.yaml')), maxContinues: 1 } } : {}), ...(kind.startsWith('push-') ? {} : { salvagePushPolicy: null }) };
    const registry = new AgentRegistry(), opened: string[] = [];
    const subagent = () => createSubagentCapsuleFleetDriver(registry, body => ({
      definition: { name: 'member', tools: [], systemPrompt: 'Make.', omitInheritedContext: true }, tools: [],
      provider: { ...testFakeLlmProvider, async *streamChat(...args: Parameters<NonNullable<typeof testFakeLlmProvider.streamChat>>) {
        prompts.push(JSON.stringify(args[0].filter(m => m.role === 'user').at(-1)));
        if (kind.endsWith('base') && prompts.length === 1) deliver(body, moved, 'member-1', kind === 'hidden-base' ? base : moved);
        if (code && kind !== 'never' && prompts.length === (unpushed ? 1 : 2)) deliver(body, base, 'member');
        if (kind === 'ship-early-end' && prompts.length === 1) { // main moves on, and the body only starts again from it: that is no work yet
          writeFileSync(join(repo, 'later'), 'landed later\n'); git(repo, ['add', '.']); git(repo, ['commit', '-qm', 'main moved again']); git(repo, ['push', '-q', 'origin', 'HEAD:main']);
          git(body.cwd, ['fetch', '-q', 'origin', 'main']); git(body.cwd, ['checkout', '-q', '--detach', 'origin/main']);
        }
        if (kind === 'ship-early-end' && prompts.length === 2) writeFileSync(join(body.cwd, 'part'), 'base\ndone\n');
        if (kind.startsWith('push-bypass-')) {
          writeFileSync(join(body.cwd, 'part.ts'), kind === 'push-bypass-red' ? 'const part = "bad";\n' : 'const part = 1;\n');
          git(body.cwd, ['checkout', '-qb', 'own']); git(body.cwd, ['add', '.']); git(body.cwd, ['commit', '-qm', 'part']);
          git(body.cwd, ['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'own']);
        } else if (kind.startsWith('push-')) {
          writeFileSync(join(body.cwd, 'part.ts'), (prompts.length < 3 && kind !== 'push-wrap-clean' && kind !== 'push-wrap-pr-fails') || kind === 'push-wrap-never' ? `const part = "bad"; // ${prompts.length}\n` : 'const part = 1;\n');
          if (kind === 'push-red-gone') registry.canResume = () => prompts.length < 2;
        }
        if (!code) process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = kind === 'pr-no-change' ? 'CHILD_RESULT member pr=none already true'
          : kind === 'pr-tools-never' || (kind === 'pr-tools-out' && prompts.length === 1) ? 'Tool budget exhausted before any change.\nCHILD_RESULT member pr=none interim: cause found, but the tool budget ran out'
          : (['pr-early-end', 'pr-tools-out'].includes(kind) && prompts.length === 2) || kind.startsWith('push-bypass-') ? 'Opened https://github.com/sim/repo/pull/77' : kind.startsWith('push-') && prompts.length === 2 ? 'I wrote part.ts.\nCHILD_HARNESS_END blocked I cannot open a pull request' : 'I read the code.';
        yield* testFakeLlmProvider.streamChat!(...args);
      } },
    }), { ...realChildHarnessHost, git, prExists: ref => ref.includes('77'),
      openDraftPr: (_cwd, pr) => { if (kind === 'push-wrap-pr-fails') throw new Error('draft PR refused by the server'); opened.push(pr.head); return 'https://github.com/sim/repo/pull/77'; } }, options, { read: () => undefined }, threads?.hands);
    // The child process is synthetic: it says it is done twice, and has delivered only the second time.
    const child = () => createChildHarnessFleetDriver({ ...realChildHarnessHost, git, prExists: ref => ref.includes('77'),
      openDraftPr: (_cwd, pr) => { opened.push(pr.head); return 'https://github.com/sim/repo/pull/77'; }, start(argv, cwd, env) {
      prompts.push(argv.join(' '));
      if (prompts.length === 2) early = git(origin, ['branch', '--list', 'member']).trim();
      if (!code) writeFileSync(join(cwd, 'part.ts'), argv.join(' ').includes('TS2322') ? 'const part = 1;\n' : `const part = "bad"; // ${prompts.length}\n`);
      else if (prompts.length === (unpushed ? 1 : 2) || kind === 'child-wrong-receipt' || kind === 'child-push-red') deliver({ cwd, workdir: { body: { artifactsDir: env!.ELANOUS_ELAN_ARTIFACTS! } } }, base, 'member');
      const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
      setTimeout(() => { p.stdout.emit('data', Buffer.from(`${JSON.stringify({ ...(kind === 'child-graph' ? { runId: 'r-sim', stage: 'no-changes', ok: true, engine: 'graph' } : {}), ...(kind === 'push-wrap-child-lost' ? {} : { sessionId: 'S1' }), provider: 'asked', model: 'asked', ...(kind === 'child-own-folder' ? { answeredBy: { provider: 'acp:hq', model: 'answered' } } : {}), reply: kind === 'child-blocked' ? 'CHILD_HARNESS_END blocked The check needs a tool this host lacks' : 'CHILD_HARNESS_END done part' })}\n`)); p.emit('close', 0); }, 1);
      return p as unknown as ChildProcess;
    } }, options);
    const byChild = kind.startsWith('child-') || kind.startsWith('push-wrap-child'), driver = byChild ? child() : subagent();
    const workdir = resolveElanWorkdirContract({ ...currentElanWorkdirFacts({ run: 'member', repo }), universe: 'sim',
      stateRoot: join(root, 'state'), configDir: join(root, 'config'), prodRoot: join(root, 'prod'), stateDirSource: 'sim' }, loadElanWorkdirPolicy());
    const result = await runFleetBatch({ goals: [{ id: 'member', goal: 'Make the part.', ...(code ? { verb: 'make', deliverable: 'code', base } : {}), isolationTags: ['verb:make'] }],
      kind: byChild ? 'child-harness' : 'subagent', params: { repo, workdir, ...(kind === 'child-graph' ? { runtime: 'graph' } : kind.startsWith('push-wrap-child') ? { runtime: 'eln' } : {}) }, owner: 'sim', fleet: createWorkerFleet({ store, drivers: [driver] }),
      host: { hostname: 'synthetic', totalRamMb: 16384, freeRamMb: 16384, cpus: 8 },
      policy: { ...loadFleetBatchPolicy(), refuseLocalOnHq: false }, bodyKinds: await loadBatchBodyKinds(), sleep: () => Bun.sleep(1) });
    if (threads) opened.push(...threads.opened());
    const envelope = result.envelopes[0]!, cap = loadChildHarnessContinueSettings(join(policiesDir(), 'worker-fleet.yaml')).maxContinues;
    const facts = { state: envelope.state, turns: prompts.length, summary: envelope.summary, left: envelope.left, reply: envelope.reply };
    const told = (prompts[0] ?? '').includes(`Base commit: ${base}`);
    const again = prompts[1] ?? '';
    if (kind === 'pr-early-end' || kind === 'pr-tools-out') return { ok: envelope.state === 'done' && prompts.length === 2 && again.includes('no pull request is named') && !envelope.left.length, ...facts };
    if (kind === 'push-red') return { ok: prompts.length === 3 && prompts[2]!.includes('TS2322') && opened.length === 1
      && git(origin, ['show', `${opened[0]}:part.ts`]).includes('= 1'), third: prompts[2], opened, ...facts };
    if (kind === 'push-wrap-late') return { ok: !!/pick before \(.+commit before \([0-9a-f]{12}\) → push refused type-error → decide repair type-error → repair ok type-error → push ok → pr ok \(.+#77\)/u.test(envelope.reply ?? '') && prompts.length === 3 && prompts[2]!.includes('TS2322') && opened.length === 1, opened, ...facts };
    // Nothing was refused: the walk still ran and says so, up to the PR.
    if (kind === 'push-wrap-clean') return { ok: /^body-wrap: pick before .+ → commit before \([0-9a-f]{12}\) → push ok → pr ok \(.+#77\)/u.test(envelope.reply ?? '') && prompts.length === 2 && opened.length === 1, opened, ...facts };
    // Nothing refused the push, and still no PR came of it: that is not «done».
    if (kind === 'push-wrap-pr-fails') return { ok: envelope.state === 'failed' && /push ok .+→ pr refused unknown → decide up unknown/u.test(envelope.reply ?? '') && prompts.length === 2 && !opened.length, opened, ...facts };
    // A body in a process of its own repairs in the session it worked in; without one nobody else is started under its name.
    if (kind === 'push-wrap-child') return { ok: /push refused type-error → decide repair type-error → repair ok type-error → push ok → pr ok/u.test(envelope.reply ?? '') && prompts.at(-1)!.includes('--session S1') && prompts.at(-1)!.includes('TS2322') && opened.length === 1, last: prompts.at(-1), opened, ...facts };
    if (kind === 'push-wrap-child-lost') return { ok: envelope.state === 'failed' && /push refused type-error → decide up type-error/u.test(envelope.reply ?? '') && !prompts.some(p => p.includes('TS2322')) && !opened.length, opened, ...facts };
    if (kind === 'push-wrap-never') return { ok: envelope.state === 'failed' && prompts.length === 4 && prompts[3]!.includes('Tried before: type-error: body, no error gone, undone') && !opened.length
      && !!envelope.summary?.includes('TS2322'), fourth: prompts[3], opened, ...facts };
    if (kind === 'push-red-gone') return { ok: envelope.state === 'failed' && prompts.length === 2 && !opened.length && !!envelope.summary?.includes('TS2322') && !!envelope.reply?.includes('I wrote part.ts.'), opened, ...facts };
    if (kind === 'push-bypass-red') return { ok: envelope.state === 'failed' && !!envelope.summary?.includes('push check skipped by the body on own') && envelope.summary.includes('TS2322'), ...facts };
    if (kind === 'push-bypass-green') return { ok: envelope.state === 'done' && prompts.length === 1 && !envelope.left.length, ...facts };
    if (kind === 'pr-tools-never') return { ok: envelope.state === 'failed' && prompts.length === cap + 1, cap, ...facts };
    if (kind === 'pr-no-change') return { ok: prompts.length === 1, ...facts };
    if (kind === 'ship-early-end') return { ok: prompts.length === 2 && again.includes('no commit and no changed file to ship') && !!envelope.summary?.includes('CAPSULE_SHIP'), ...facts };
    // A body that says it is blocked is not done, and its commit does not leave the host.
    if (kind === 'child-blocked') return { ok: envelope.state === 'failed' && !envelope.code && !git(origin, ['branch', '--list', 'member']).trim(), ...facts };
    // A wrong receipt, or a commit the type check refuses, sent nothing out, and the same session put it right.
    if (kind === 'child-wrong-receipt' || kind === 'child-push-red') return { ok: envelope.state === 'done' && prompts.length === 2 && early === '' && again.includes('--session S1')
      && again.includes(kind === 'child-push-red' ? 'TS2322' : 'listed but unchanged (other)')
      && git(origin, ['rev-parse', 'refs/heads/member']).trim() === envelope.code?.head, early, again, ...facts };
    // The asked brain in the child's reply is no proof: only the one it says answered becomes the receipt's.
    if (byChild && JSON.stringify(envelope.answeredBy) !== (kind === 'child-own-folder' ? '[{"provider":"acp:hq","model":"answered"}]' : undefined)) return { ok: false, answeredBy: envelope.answeredBy, ...facts };
    if (unpushed) return { ok: envelope.state === 'done' && prompts.length === 1 && envelope.code?.branch === 'member' && !envelope.left.length
      && git(origin, ['rev-parse', 'refs/heads/member']).trim() === envelope.code.head, ...facts };
    if (kind.endsWith('base')) return { ok: envelope.state === 'done' && prompts.length === 2 && envelope.code?.base === base && envelope.code.branch === 'member'
      && prompts[1]!.includes(kind === 'wrong-base' ? `wrong base: delivered ${moved}` : '1 not listed (other)'), told, ...facts };
    if (kind === 'child-early-end') return { ok: envelope.state === 'done' && told && prompts.length === 2 && prompts[1]!.includes('the delivery is not complete') && prompts[1]!.includes('--session S1') && envelope.code?.branch === 'member', told, second: prompts[1], ...facts };
    if (kind === 'early-end') return { ok: envelope.state === 'done' && told && prompts.length === 2 && prompts[1]!.includes('not delivered yet') && envelope.code?.branch === 'member' && !envelope.left.length, told, ...facts };
    return { ok: envelope.state === 'failed' && prompts.length > 1 && prompts.length <= cap + 2 && !!envelope.summary?.includes("the body's last line"), told, cap, ...facts };
  } finally { if (saidBefore === undefined) delete process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE; else process.env.ELANOUS_TEST_FAKE_LLM_RESPONSE = saidBefore; store.close(); setTestStateRoot(previous ?? null); }
}
export const simWorldScenarios: readonly SimWorldScenario[] = (['early-end', 'unpushed', 'child-unpushed', 'child-blocked', 'child-wrong-receipt', 'child-push-red', 'child-graph', 'child-own-folder', 'never', 'wrong-base', 'hidden-base', 'child-early-end', 'pr-early-end', 'pr-no-change', 'pr-tools-out', 'pr-tools-never', 'ship-early-end', 'push-red', 'push-red-gone', 'push-wrap-late', 'push-wrap-clean', 'push-wrap-never', 'push-wrap-pr-fails', 'push-wrap-child', 'push-wrap-child-lost', 'push-bypass-red', 'push-bypass-green'] as const).map(kind => ({
  id: ({ 'early-end': 'GOAL-SUBAGENT-CODE-MEMBER-FINISH-PROOF', unpushed: 'SUBAGENT-CODE-MEMBER-FLEET-PUSHES', 'child-unpushed': 'CHILD-HARNESS-CODE-MEMBER-FLEET-PUSHES', 'child-blocked': 'CHILD-HARNESS-CODE-MEMBER-BLOCKED-STAYS', 'child-wrong-receipt': 'CHILD-HARNESS-CODE-MEMBER-RECEIPT-FIRST', 'child-push-red': 'CHILD-HARNESS-CODE-MEMBER-PUSH-RED', 'child-graph': 'CHILD-HARNESS-CODE-MEMBER-GRAPH', 'child-own-folder': 'CHILD-HARNESS-CODE-MEMBER-OWN-FOLDER', never: 'SUBAGENT-CODE-MEMBER-NEVER-FINISHES',
    'wrong-base': 'SUBAGENT-CODE-MEMBER-WRONG-BASE', 'hidden-base': 'SUBAGENT-CODE-MEMBER-HIDDEN-BASE', 'child-early-end': 'CHILD-HARNESS-CODE-MEMBER-FINISH',
    'pr-early-end': 'SUBAGENT-PR-GOAL-FINISH', 'pr-no-change': 'SUBAGENT-PR-GOAL-NO-CHANGE', 'pr-tools-out': 'SUBAGENT-PR-GOAL-TOOLS-OUT', 'pr-tools-never': 'SUBAGENT-PR-GOAL-TOOLS-NEVER', 'ship-early-end': 'SUBAGENT-SHIP-GOAL-FINISH',
    'push-red': 'SUBAGENT-PUSH-REPAIR', 'push-red-gone': 'SUBAGENT-PUSH-REPAIR-SESSION-GONE',
    'push-wrap-late': 'BODY-WRAP-PUSH-REPAIR', 'push-wrap-clean': 'BODY-WRAP-PUSH-CLEAN', 'push-wrap-never': 'BODY-WRAP-PUSH-NO-EFFECT',
    'push-wrap-pr-fails': 'BODY-WRAP-PR-FAILS', 'push-wrap-child': 'BODY-WRAP-CHILD-SAME-SESSION', 'push-wrap-child-lost': 'BODY-WRAP-CHILD-NO-SESSION',
    'push-bypass-red': 'CAPSULE-PUSH-CHECK-PROOF', 'push-bypass-green': 'CAPSULE-PUSH-CHECK-PROOF-CLEAN' })[kind],
  title: `Subagent CODE member: ${kind}`,
  async run(ctx) {
    const r = await codeMemberScene(join(ctx.universeRoot, kind), kind); ctx.recorder.event('code-member', r);
    return r.ok ? { ok: true as const } : { ok: false as const, reason: 'code member mismatch', diff: JSON.stringify(r) };
  },
}));
