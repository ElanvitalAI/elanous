import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runTick, planTick, type ButlerPorts, type ButlerView } from '../../../judge-butler/body.js';
import { fileMemory } from '../../../judge-butler/memory.js';
import { judgeCell, type CellIn, type PrFacts } from '../../../judge-butler/done-when.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, loadJobKinds, runJobOnce } from '../../../kit/gate-desk/live.js';
import { acceptPullReceipt, makePullReceiptUpload, readPullEnvelope } from '../../../kit/gate-desk/pull.js';
import { requiredSceneFixture } from '../../../kit/gate-desk/main-trip-fixture.js';
import { readPregateReceipt } from '../../../kit/receipt/index.js';
import { readMainReceiptProof } from '../../../land-graph/main-receipt-proof.js';
import { judgeReceipt } from '../../../land-graph/judge-receipt.js';
import { preferReadableRed } from '../../../cli/land-graph-cli.js';
import type { GitRun } from '../../../git-fs/smart-run.js';
import type { GateRemoteRunner } from '../../../self-implement/gate-remote.js';
import type { Hold } from '../../../hold-ledger/hold-ledger.js';
import { withPolicies } from '../../../loop-agent/policy-context.js';
import { lintAgentDir, lintAgentYaml } from '../../../loop-agent/v3/agent-yaml.js';
import { signingCache } from '../../../kit/pr-facts/sign-cache.js';
import { collectPrFacts, type CollectorDeps } from '../../../judge-butler/collector.js';
import { policiesDir } from '../../../kit/ops-values/reader.js';
import type { GoalContract } from '../../../kit/goal-contract/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ID = 'MAIN-RECEIPT-ASKED-BY-THE-JUDGE';
const T0 = Date.parse('2026-12-24T05:00:00Z');
const MAIN = 'a'.repeat(40); // source: #55185
const headOf = (pr: number) => pr.toString(16).padStart(40, 'b'); // source: #55185
const proof = (ref: string) => ({ kind: 'sim' as const, ref, status: 'new' as const });
const contract: GoalContract = { contract: 'goal-contract@1',
  core: [{ id: 'C1', claim: 'the feature works', security4: 'none', proof: proof('judge/Z') }],
  edges: [{ id: 'E1', case: 'a refusal', expect: 'pinned', proof: proof('judge/A') }],
  universe: [{ id: 'U1', universe: 'test', event: 'restart', proof: proof('judge/Z') }], sim: { device: 'judge', status: 'new' } };
const cellOf = (pr: number): CellIn => ({ id: `C-${pr}`, title: `C-${pr}`, status: 'yellow', evidence: `PR #${pr}`, updatedBy: 'OP', contract });
const factOf = (pr: number): PrFacts => ({ pr, merged: true, landedHead: headOf(pr),
  receipt: { head: headOf(pr), dir: `/red/${pr}-red`, focusedFiles: 1, focused: { pass: 0, fail: 1 } },
  files: ['src/example.ts'], securityFindings: [], binding: { declared: [`C-${pr}`], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] } });

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: ID, title: 'The judge asks the desk for a bounded main receipt',
  async run(ctx) {
    const failures: string[] = [];
    const equal = (name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${name}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    };
    const repo = resolve(import.meta.dir, '../../../..');
    const policies = lintAgentDir(join(repo, 'graphs/loop-agents/judge-butler'), { triggersDir: join(repo, 'graphs/triggers') }).compiled?.policies ?? {};
    equal('main ask policy', policies.main_receipt_ask_max, 3); // source: #55185
    const agentDir = join(repo, 'graphs/loop-agents/judge-butler');
    const malformed = readFileSync(join(agentDir, 'agent.yaml'), 'utf8').replace('main_receipt_ask_max: 3', 'main_receipt_ask_max: unknown');
    equal('unknown policy value fails lint', lintAgentYaml(malformed, agentDir, { triggersDir: join(repo, 'graphs/triggers') }).errors.some(e => e.includes('policies.main_receipt_ask_max')), true);
    const kinds = loadJobKinds();
    const make = (name: string, prs = [101]) => {
      const root = join(ctx.universeRoot, `judge-main-${ctx.seed}-${name}`); mkdirSync(root, { recursive: true });
      const store = liveDeskStore(root), memory = fileMemory(root), cells = prs.map(cellOf);
      const holds: Hold[] = [];
      const facts = new Map(prs.map(pr => [pr, factOf(pr)]));
      const state = memory.readState(); state.version = '0.4.24';
      for (const pr of prs) for (let n = 0; n < 3; n++) state.sent[`remeasure:${pr}:${headOf(pr).slice(0, 12)}:old-${n}`] = new Date(T0 - 7_200_000).toISOString(); // source: #55185
      memory.writeState(state);
      const view = (at = T0, main: string | null = MAIN): ButlerView => ({ now: new Date(at), version: '0.4.24', main, mainAskJobs: store.list(), cells, prFacts: facts, holds, blocks: [], hands: [] });
      const ports = (): ButlerPorts => ({ memory: fileMemory(root), merged: new Set(prs), clockMs: () => T0, readCell: id => cells.find(c => c.id === id) ?? null,
        freshFacts: () => facts, sign: () => {}, expireHolds: () => [], post: () => null, answerHand: () => null, escalateHand: () => null,
        desk: { submit: (kind, params) => { const r = submit(store, kinds, { kind, by: 'JUDGE-BUTLER', params }, T0); return { key: r.job.key, status: r.job.status, reused: r.reused, requeued: r.requeued, attempt: r.job.attempt }; }, collect: () => [] } });
      const tick = (at = T0, main: string | null = MAIN) => withPolicies(policies, () => runTick(view(at, main), ports()));
      return { root, store, memory, cells, facts, holds, view, tick };
    };
    const pair = make('pair', [101, 102]);
    for (const pr of [101, 102]) {
      const legacy = submit(pair.store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: String(pr), head: headOf(pr), merged: 'true' } }, T0 - 7_200_000).job;
      pair.store.write({ ...legacy, status: 'done', result: { rc: 1 }, updatedAt: new Date(T0 - 7_200_000).toISOString() });
    }
    await pair.tick();
    const asks = pair.store.list().filter(j => j.kind === 'pregate-light' && !!j.params.on_main);
    equal('two requests', asks.length, 2);
    equal('same main and scope', asks.map(j => [j.status, j.params.main, j.params.on_main, j.params.merged, j.params.scenes]).sort(),
      [['queued', MAIN, MAIN, 'true', 'judge/A,judge/Z'], ['queued', MAIN, MAIN, 'true', 'judge/A,judge/Z']]);
    await pair.tick(T0 + 60_000);
    await pair.tick(T0 + 120_000);
    if (asks[0]) pair.store.write({ ...asks[0], status: 'running', startedAt: new Date(T0).toISOString() });
    await pair.tick(T0 + 7_200_000, 'c'.repeat(40)); // source: #55185
    equal('repeat and restart', pair.store.list().filter(j => j.kind === 'pregate-light' && !!j.params.on_main).length, 2);
    equal('case explains main', pair.memory.cases().some(c => c.kind === 'pregate-light' && c.why.includes(`measured on main ${MAIN.slice(0, 12)}`)), true); // source: #55185
    const union = make('union');
    const extra = { ...cellOf(101), id: 'C-EXTRA', contract: { ...contract, core: [{ id: 'C1', claim: 'another cell', security4: 'none' as const, proof: proof('judge/M') }],
      edges: [{ id: 'E1', case: 'a scene named by command', expect: 'pinned' as const, proof: proof('elanous sim run judge/COMMAND') }] } };
    union.cells.push(extra);
    const unionFact = union.facts.get(101)!;
    union.facts.set(101, { ...unionFact, binding: { ...unionFact.binding!, declared: ['C-101', 'C-EXTRA'] } });
    await union.tick(); equal('all bound proof rows, plain scenes only', union.store.list().filter(j => j.kind === 'pregate-light').map(j => j.params.scenes), ['judge/A,judge/COMMAND,judge/M,judge/Z']);

    const first = make('first'); first.facts.set(101, { ...factOf(101), receipt: null }); await first.tick();
    equal('first measurement', first.store.list().filter(j => j.kind === 'pregate-light').map(j => j.params.on_main), [undefined]);
    const unbound = make('unbound'), unboundFact = unbound.facts.get(101)!;
    unbound.facts.set(101, { ...unboundFact, binding: { ...unboundFact.binding!, declared: ['ANOTHER-CELL'] } });
    await unbound.tick(); equal('a cited but unbound pull request is not asked', unbound.store.list().length, 0);
    const unread = make('unreadable'); await unread.tick(T0, null); equal('unreadable main', unread.store.list().length, 0);
    const noAnswer = make('no-answer'), noAnswerFact = noAnswer.facts.get(101)!;
    noAnswer.facts.set(101, { ...noAnswerFact, receipt: { ...noAnswerFact.receipt!, focused: null } });
    await noAnswer.tick(); equal('unreadable receipt asks main', noAnswer.store.list().filter(j => j.kind === 'pregate-light').map(j => j.params.on_main), [MAIN]);
    const noRuns = make('no-runs'), noRunsFact = noRuns.facts.get(101)!;
    noRuns.facts.set(101, { ...noRunsFact, receipt: { ...noRunsFact.receipt!, focused: { pass: 0, fail: 0 } } });
    await noRuns.tick(); equal('receipt without measured tests asks main', noRuns.store.list().filter(j => j.kind === 'pregate-light').map(j => j.params.on_main), [MAIN]);
    const abbreviated = make('abbreviated');
    submit(abbreviated.store, kinds, { kind: 'pregate-light', by: 'OTHER', params: { pr: '101', head: headOf(101).slice(0, 12), merged: 'true', main: 'c'.repeat(40), on_main: 'c'.repeat(40) } }, T0 - 7_200_000); // source: #55185
    await abbreviated.tick(); equal('open abbreviated head blocks another ask', abbreviated.store.list().filter(j => j.params.head === headOf(101)).length, 0);
    const merge = make('merge');
    const mergeReceipt = readPregateReceipt(merge.root, { red: true }, JSON.stringify({ pr: 101, head: headOf(101), host: 'new', status: 'RED', failure: 'merge-main', steps: [{ name: 'merge-main', exit: 1 }], focused: ['src/example.test.ts'] }));
    const stranded = readPregateReceipt(merge.root, {}, JSON.stringify({ pr: 101, head: headOf(101), host: 'old', status: 'LIGHT_PASS_NOT_FULL_GATE', steps: [], focused: ['src/example.test.ts'] }));
    if (!mergeReceipt || !stranded) throw new Error('merge failure or stranded receipt could not be read');
    const picked = preferReadableRed(stranded, [mergeReceipt], { readable: () => false, at: r => r.host === 'new' ? 2 : 1 });
    merge.facts.set(101, { ...factOf(101), receipt: judgeReceipt(101, picked, 'unreadable') });
    const mergeState = merge.memory.readState(); mergeState.sent = {}; merge.memory.writeState(mergeState); await merge.tick();
    equal('merge conflict skips head retries', merge.store.list().filter(j => j.kind === 'pregate-light').map(j => j.params.on_main), [MAIN]);
    const otherRed = make('other-red');
    const otherReceipt = readPregateReceipt(otherRed.root, { red: true }, JSON.stringify({ pr: 101, head: headOf(101), status: 'RED', failure: 'changed-tsc', steps: [{ name: 'focused', exit: 0 }, { name: 'changed-tsc', exit: 1 }], focused: ['src/example.test.ts'] }));
    if (!otherReceipt) throw new Error('non-focused red receipt could not be read');
    otherRed.facts.set(101, { ...factOf(101), receipt: judgeReceipt(101, otherReceipt, { pass: 1, fail: 0 }) });
    await otherRed.tick(); equal('a red of another stage beside good tests asks nothing', otherRed.store.list().filter(j => j.kind === 'pregate-light').length, 0);
    const cacheRoot = join(ctx.universeRoot, `old-cache-${ctx.seed}`); mkdirSync(cacheRoot, { recursive: true });
    const cache = signingCache(cacheRoot, () => 'land-generation', () => {}, { epoch: () => 'rules', inactiveRefreshTicks: 10 }); // source: #55185
    const cachedReceipt = { head: headOf(101), dir: 'PREGATE-RED/101-old', focusedFiles: 1, focused: { exit: 0 }, focusedExit: 0 };
    const cachedFact = { ...factOf(101), ledgerHead: headOf(101), receipt: cachedReceipt };
    const deps: CollectorDeps = { merged: new Map([[101, headOf(101)]]), landedHead: () => headOf(101), prMeta: () => null,
      receipt: () => cachedReceipt, security: () => [] };
    cache.beginPass(); cache.begin(101)(cachedFact, true); cache.beginPass();
    equal('unchanged cached receipt stays reusable', cache.tier(101, deps), 'reuse');
    equal('old cached red is refreshed', cache.tier(101, { ...deps, receipt: () => ({ ...cachedReceipt, mergeMainError: true }) }), 'active');
    cache.begin(101)({ ...cachedFact, receipt: { ...cachedReceipt, mergeMainError: true } }, true);
    equal('new green replaces a cached red', cache.tier(101, { ...deps, receipt: () => ({ ...cachedReceipt, dir: 'PREGATE-GREEN/101-new' }) }), 'active');
    const goodTests = { ...cachedReceipt, focused: { pass: 1, fail: 0 } }; let goodReads = 0;
    cache.begin(101)({ ...cachedFact, receipt: goodTests }, true);
    equal('a red of another stage beside good tests stays reusable', cache.tier(101, { ...deps, receipt: () => { goodReads++; return goodTests; } }), 'reuse');
    equal('counted good tests cost no read', goodReads, 0);
    const greenReceipt = { ...cachedReceipt, dir: 'PREGATE-GREEN/101-good' }; let greenReads = 0;
    cache.begin(101)({ ...cachedFact, receipt: greenReceipt }, true);
    equal('unchanged green remains reusable', cache.tier(101, { ...deps, receipt: () => { greenReads++; return greenReceipt; } }), 'reuse');
    equal('unchanged green does not trigger a receipt read', greenReads, 0);
    const capped = make('capped'); const cappedState = capped.memory.readState();
    for (const digit of ['1', '2', '3']) cappedState.sent[`main-receipt:101:${headOf(101)}:${digit.repeat(40)}`] = new Date(T0 - 7_200_000).toISOString(); // source: #55185
    capped.memory.writeState(cappedState); await capped.tick(); equal('fourth ask', capped.store.list().length, 0);
    const mixed = make('mixed-history'), mixedState = mixed.memory.readState();
    for (const digit of ['c', 'd']) mixedState.sent[`main-receipt:101:${headOf(101)}:${digit.repeat(40)}`] = new Date(T0 - 7_200_000).toISOString(); // source: #55185
    mixed.memory.writeState(mixedState);
    const old = submit(mixed.store, kinds, { kind: 'pregate-light', by: 'JUDGE-BUTLER', params: { pr: '101', head: headOf(101), merged: 'true', main: 'e'.repeat(40), on_main: 'e'.repeat(40) } }, T0 - 7_200_000).job; // source: #55185
    mixed.store.write({ ...old, status: 'done', result: { rc: 1 }, updatedAt: new Date(T0 - 7_200_000).toISOString() });
    await mixed.tick(); equal('desk and memory history combine for the cap', mixed.store.list().filter(j => j.status === 'queued').length, 0);
    const premature = make('premature'), prematureState = premature.memory.readState(); prematureState.sent = {};
    prematureState.sent[`remeasure:101:${headOf(101).slice(0, 12)}:101-red`] = new Date(T0 - 7_200_000).toISOString(); // source: #55185
    premature.memory.writeState(prematureState); await premature.tick(); equal('old head still has retries', premature.store.list().length, 0);
    for (const mode of ['money', 'money-claim', 'security', 'security-cell', 'customer', 'deletion', 'device', 'device-text', 'lost', 'lost-test', 'lost-assertion', 'budget', 'too-long', 'accepted', 'setback', 'lesson', 'hold'] as const) {
      const w = make(mode), f = w.facts.get(101)!;
      if (mode === 'money' || mode === 'customer' || mode === 'deletion' || mode === 'security-cell') w.cells[0] = { ...w.cells[0]!, title: mode };
      if (mode === 'security') w.facts.set(101, { ...f, files: ['src/auth/login.ts'], securityPostLand: true });
      if (mode === 'device') w.cells[0] = { ...w.cells[0]!, contract: { ...contract, live_proof: [{ kind: 'mac', what: 'native run' }] } };
      if (mode === 'device-text' || mode === 'money-claim') w.cells[0] = { ...w.cells[0]!, contract: { ...contract, core: [{ ...contract.core[0]!, claim: mode === 'device-text' ? 'verified on a real phone' : 'process payment safely' }] } };
      if (mode === 'setback') { const state = w.memory.readState(); state.reversed['C-101'] = 'earlier'; w.memory.writeState(state); }
      if (mode === 'lesson') { const state = w.memory.readState(); state.signed['C-101'] = 'earlier'; w.memory.writeState(state); }
      if (mode === 'hold') w.holds.push({ id: 'H', owner: 'OP', cells: ['C-101'], reason: 'held', unlock: 'review', createdAt: new Date(T0 - 1).toISOString(), createdBy: 'OP', expiresAt: new Date(T0 + 3_600_000).toISOString(), state: 'active', narrowed: 0 });
      if (['lost', 'lost-test', 'lost-assertion', 'budget', 'too-long', 'accepted'].includes(mode)) w.facts.set(101, { ...f,
        receipt: { ...f.receipt!, pr: 101, measuredOn: MAIN, servers: ['one', 'two'] },
        mainReceiptCheck: mode === 'accepted' ? { accepted: true, reason: 'accepted' } : { accepted: false, reason: ({ lost: 'main-receipt-part-lost', 'lost-test': 'main-receipt-test-deleted', 'lost-assertion': 'main-receipt-assertion-lost', budget: 'main-receipt-budget', 'too-long': 'main-receipt-read-too-long' } as Record<string, string>)[mode]! } });
      await w.tick(); equal(`${mode} excluded`, w.store.list().filter(j => j.kind === 'pregate-light').length, 0);
    }
    const server = make('server'); server.cells[0] = { ...server.cells[0]!, contract: { ...contract, live_proof: [{ kind: 'server', what: 'check the server' }] } };
    await server.tick(); equal('a server proof is not a real device exclusion', server.store.list().filter(j => j.kind === 'pregate-light').length, 1);
    const priority = make('priority', [101, 102]); priority.facts.set(102, { ...priority.facts.get(102)!, receipt: null });
    const limitedPlan = await withPolicies({ ...policies, desk_submit_per_tick: 1 }, async () => planTick(priority.view(), priority.memory.readState(), null, { desk: true })); // source: #55185
    equal('first measurement has priority', limitedPlan.actions.filter(a => a.kind === 'pregate-light').map(a => a.kind === 'pregate-light' ? [a.pr, a.onMain] : []), [[102, undefined]]);
    const cooldown = make('cooldown'); const cooldownState = cooldown.memory.readState();
    cooldownState.sent[`main-receipt:101:${headOf(101)}:${'c'.repeat(40)}`] = new Date(T0 - 1000).toISOString(); cooldown.memory.writeState(cooldownState); // source: #55185
    await cooldown.tick(); equal('recent ask waits', cooldown.store.list().length, 0);
    await cooldown.tick(T0 + 7_200_000); equal('new main after retry window', cooldown.store.list().filter(j => j.kind === 'pregate-light').length, 1);
    const same = make('same-main'); const sameState = same.memory.readState();
    sameState.sent[`main-receipt:101:${headOf(101)}:${MAIN}`] = new Date(T0 - 7_200_000).toISOString(); same.memory.writeState(sameState);
    await same.tick(); equal('same main is not asked twice', same.store.list().length, 0);
    const checkpoint = make('checkpoint'); await checkpoint.tick();
    for (const job of checkpoint.store.list()) checkpoint.store.remove(job.key);
    await checkpoint.tick(T0 + 7_200_000); equal('persisted ask survives desk pruning', checkpoint.store.list().length, 0);
    if (failures.length) return simWorldFailure(failures.join('\u2028'));
    // A real desk pull trip runs the emitted workload on two servers and writes the receipt the judge reads.
    const done = make('real-trip'), gitRepo = join(done.root, 'repo'), bin = join(done.root, 'bin');
    mkdirSync(gitRepo); mkdirSync(bin);
    const gitBin = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const git: GitRun = (args, opts) => { const r = spawnSync(gitBin, args, { cwd: gitRepo, encoding: 'utf8', timeout: opts?.timeoutMs ?? 60_000 }); return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') }; };
    const g = (...args: string[]) => { const r = git(args); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };
    const put = (path: string, text: string) => { const p = join(gitRepo, path); mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); };
    g('init', '-qb', 'main'); g('config', 'user.name', 'Judge scene'); g('config', 'user.email', 'judge@invalid');
    requiredSceneFixture(gitRepo, put);
    put('package.json', '{"name":"judge-main-scene"}'); put('base', 'base'); g('add', '.'); g('commit', '-qm', 'base');
    put('src/example.ts', 'export const example = true;\n'); g('add', '.'); g('commit', '-qm', 'C-101'); const head = g('rev-parse', 'HEAD');
    put('later', 'main'); g('add', '.'); g('commit', '-qm', 'later'); const measuredOn = g('rev-parse', 'HEAD'); g('update-ref', 'refs/remotes/origin/main', measuredOn);
    // The same shipped collector sees a slow reading under the shipped and a shorter policy.
    const policyText = readFileSync(join(policiesDir(), 'judging.yaml'), 'utf8');
    const slowPolicyRoot = join(done.root, 'short-policy');
    mkdirSync(join(slowPolicyRoot, 'graphs', 'policies'), { recursive: true });
    writeFileSync(join(slowPolicyRoot, 'graphs', 'policies', 'judging.yaml'), policyText.replace(/read_sec: 90/u, 'read_sec: 20'));
    const oldRoot = process.env.ELANOUS_RUNTIME_ROOT;
    try {
      const slowCase = (name: string) => {
        let now = 0, reads = 0;
        const deps: CollectorDeps = { cacheDir: join(done.root, name), merged: new Map([[101, head]]), landedHead: () => head,
          prMeta: () => ({ head, files: ['src/example.ts'], title: 'C-101', body: 'cell: C-101' }), cells: [{ id: 'C-101' }],
          receipt: () => ({ pr: 101, head, measuredOn, servers: ['a', 'b'], tests: [], scenes: [], dir: done.root, focusedFiles: 1, focused: { exit: 0 } }),
          security: () => [], mainReceiptBudget: { clock: () => now, deadlineMs: 1_000_000 },
          mainReceiptGit: (args, opts) => { reads++; now += 9_000; return git(args, opts); } };
        return { round: () => collectPrFacts([101], deps).get(101), elapsed: () => now, reads: () => reads };
      };
      const normal = slowCase('slow-default');
      const finished = normal.round();
      equal('default policy: reading over 20 seconds has a proof in the first round', !!finished?.mainReceiptProof, true);
      equal('default policy: git reads took over 20 seconds', normal.elapsed() > 20_000, true);
      process.env.ELANOUS_RUNTIME_ROOT = slowPolicyRoot;
      const short = slowCase('slow-short');
      const refused = short.round();
      equal('20-second policy: first round reports a long reading', refused?.mainReceiptCheck?.reason, 'main-receipt-read-too-long');
      const firstReads = short.reads();
      let retried = short.round();
      equal('20-second policy: next round reads more', short.reads() > firstReads, true);
      for (let round = 0; round < 5 && !retried?.mainReceiptProof; round++) retried = short.round();
      equal('20-second policy: later rounds have a proof', !!retried?.mainReceiptProof, true);
    } finally {
      if (oldRoot === undefined) delete process.env.ELANOUS_RUNTIME_ROOT; else process.env.ELANOUS_RUNTIME_ROOT = oldRoot;
    }
    writeFileSync(join(bin, 'bun'), `#!/usr/bin/env python3
import os,sys
args=sys.argv[1:]
if args[0] in ['-e','scripts/ratchets/path-required-scenes.ts']: os.execv(${JSON.stringify(process.execPath)}, [${JSON.stringify(process.execPath)}]+args)
if args[0]!='install' and args[0]!='test': print('{"schema":"simkit-receipt@1","verdict":"green","totals":{"pass":1,"failures":0}}')
sys.exit(0)
`, { mode: 0o755 });
    const f = done.facts.get(101)!; done.facts.set(101, { ...f, landedHead: head, receipt: { ...f.receipt!, head } });
    const doneState = done.memory.readState(); doneState.sent = {};
    for (let n = 0; n < 3; n++) doneState.sent[`remeasure:101:${head.slice(0, 12)}:old-${n}`] = new Date(T0 - 7_200_000).toISOString(); // source: #55185
    done.memory.writeState(doneState); await done.tick(T0, measuredOn);
    const asked = done.store.list().find(j => j.kind === 'pregate-light');
    if (!asked) failures.push('real trip: judge did not queue a request');
    else {
      const runner: GateRemoteRunner = {
        local(_cmd, args) { if (args[0] === 'push') return { rc: 0, stdout: '', stderr: '' }; const r = git(args); return { rc: r.status, stdout: r.stdout, stderr: r.stderr }; },
        ssh() { throw new Error('pull trip must not use ssh'); },
      };
      const step = () => runJobOnce(done.root, asked.key, Date.now, { pregateBoundary: { runner, seatState: done.root, pull: true }, onPregateLightDone() {} });
      for (const host of ['server-a', 'server-b']) {
        const current = done.store.read(asked.key)!; done.store.write({ ...current, status: 'running', host, startedAt: new Date().toISOString() });
        step(); const launched = done.store.read(asked.key)!;
        const envelope = launched.remoteRun && readPullEnvelope(done.root, launched.remoteRun.id);
        if (!envelope) { failures.push(`${host}: no pull envelope`); break; }
        const command = /ELANOUS_STATE_DIR="\$W\/state" ELANOUS_GATE_REMOTE_CHILD=1 [\s\S]*? <\/dev\/null/u.exec(envelope.script)?.[0];
        if (!command) { failures.push(`${host}: no emitted workload`); break; }
        const work = spawnSync('sh', ['-c', command], { cwd: gitRepo, encoding: 'utf8', timeout: 60_000,
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, W: done.root, ELANOUS_STATE_DIR_SOURCE: 'explicit' } });
        const upload = acceptPullReceipt(done.root, makePullReceiptUpload(envelope, { rc: 0, stdout: work.stdout, stderr: work.stderr + `\n__GATE_REMOTE_RC=${work.status ?? 125}\n`, ms: 1 }));
        equal(`${host} upload`, upload.ok, true); step();
      }
      const path = done.store.read(asked.key)?.result?.receiptPath;
      const receipt = path ? readPregateReceipt(dirname(path), { expectedPr: 101 }) : null;
      equal('desk wrote two-server receipt', receipt?.servers, ['server-a', 'server-b']);
      if (receipt) {
        const mainProof = readMainReceiptProof(git, 101, head, head, measuredOn, () => undefined);
        done.facts.set(101, { ...f, landedHead: head, receipt: judgeReceipt(101, receipt, 'unreadable'), mainReceiptProof: mainProof });
        equal('accepted receipt condition', judgeCell(done.cells[0]!, done.facts).kind, 'sign');
        equal('accepted receipt not asked', planTick(done.view(T0, measuredOn), done.memory.readState(), null, { desk: true }).actions.filter(a => a.kind === 'pregate-light').length, 0);
      }
    }
    ctx.recorder.event('judge.main-receipt-asked', { failures });
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
