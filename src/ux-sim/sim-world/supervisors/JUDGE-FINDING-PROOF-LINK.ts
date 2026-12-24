import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitAt } from '../../../git-fs/smart-run.js';
import { liveDoors, liveFindingProof, savedReviews, type FindingProofRequest } from '../../../kit/requirement-judge/finding-proof-live.js';
import { checkUndo, readFindingProofs } from '../../../kit/requirement-judge/finding-proof.js';
import { contractReviewAtLanded } from '../../../kit/requirement-judge/contract-review.js';
import { liveWriteRows } from '../../../kit/host-readiness/live.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents, resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

const EMPTY = 'An empty name is saved. Refuse it.', LONG = 'A long name is cut without a word. Report it.';
const FAILED = 'FAIL names seed 1 legacy=regression graph=regression 3ms · empty name saved';

/** A host ledger with one machine open to tests and one that is only a gate. */
function hostLedger(root: string): void {
  const now = new Date(), at = now.toISOString(), hosts = [['sim-gate', 'role:gate'], ['sim-test', 'role:test']] as const;
  recordWorldEvents(hosts.map(([host, role]) => ({ event: 'world-actor', by: 'GUARDIAN', at, actor: { id: `vm:${host}`, host, mode: 'owner', kind: 'vm', registered: true,
    meta: { paid: true, paidApproved: true, ncpu: 32, load1: 0, memAvailGb: 128, diskFreeMb: 500_000, factsAt: at, registryHealth: 'ready', health: 'healthy', registryState: 'active',
      preemptible: false, tags: ['billing:on-demand', 'capability:userns', role] } } })) as Parameters<typeof recordWorldEvents>[0], resourceLedgerPath(root));
  liveWriteRows(hosts.map(([host]) => ({ host, row: { at, verdict: 'ready', failed: [], passed: ['base', 'root_disk', 'data_disk', 'unheld', 'tailnet_name', 'eln_version', 'work_tree',
    'git_identity', 'worker_identity', 'impl_role', 'pty_spawn', 'gh', 'codex', 'gh_auth', 'userns', 'brain_login', 'gate_runtime', 'gate_role', 'gate_mirror'] } })) as Parameters<typeof liveWriteRows>[0], resourceLedgerPath(root), now);
  resetResourceFactsCache();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-FINDING-PROOF-LINK',
  title: 'A fixed core finding with an unregistered scene name is proven by a cell scene that turns red when only its fix is undone',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'finding-proof'), repo = join(root, 'repo'), state = join(root, 'state'), pr = 9_000_001;
    // Isolate the synthetic fleet from the runner's nested capsule state and temporary directory.
    const fleetRoot = mkdtempSync('/tmp/judge-proof-fleet-');
    const env: Record<string, string> = { RESOURCE_FACTS_LEDGER: resourceLedgerPath(fleetRoot), ELANOUS_STATE_DIR: fleetRoot, ELANOUS_STATE_DIR_SOURCE: 'explicit', ELANOUS_PHASE_OFF: '1' };
    const before = Object.keys(env).map((k) => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      hostLedger(fleetRoot);
      const git = gitAt(repo);
      const sh = (...args: string[]): string => { const r = git(args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
      const tree = (names: readonly string[], test = ''): string => {
        writeFileSync(join(repo, 'src/names.ts'), `${names.join('\n')}\n`);
        writeFileSync(join(repo, 'src/names.test.ts'), `${test}\n`);
        sh('add', '.');
        return sh('write-tree');
      };
      const commit = (of: string, message: string, parent?: string): string =>
        sh('-c', 'user.name=sim', '-c', 'user.email=sim@example.test', 'commit-tree', of, ...(parent ? ['-p', parent] : []), '-m', message);
      mkdirSync(join(repo, 'src'), { recursive: true });
      mkdirSync(join(state, 'review-results'), { recursive: true });
      sh('init', '-q');
      // The brace line of each fix also stands elsewhere in the file: equal words in another place are not the fix.
      const refuse = ['  if (!name) {', "    throw new Error('empty');", '  }'], tell = ['  if (name.length > 9) {', "    warn('cut');", '  }'];
      const old = ['export function keep(name) {', '  if (name) {', '    log(name);', '  }', '}'];
      const save = ['export function save(name) {', '  store(name);', '}'];
      const file = (...fixes: readonly string[][]) => [...old, save[0]!, ...fixes.flat(), save[1]!, save[2]!];
      const base = commit(tree(old), 'base');
      const from = commit(tree(file()), 'work', base);
      const landedTree = tree(file(refuse, tell), 'test');
      const head = commit(landedTree, 'fix both findings', from);
      const landed = commit(landedTree, `save names (#${pr})`, base);
      sh('update-ref', 'refs/remotes/origin/main', landed);
      const undo = (...names: string[]) => `${sh('diff', '--no-color', landed, tree(names, 'test'))}\n`;

      const review = (at: string, minute: number, row: Record<string, unknown>) => {
        const path = join(state, 'review-results', `pr-${pr}-${at.slice(0, 12)}.json`);
        writeFileSync(path, `${JSON.stringify({ reviewed: true, headCommit: at, mustFix: [], securityFindings: [], ...row })}\n`);
        utimesSync(path, minute, minute);
      };
      const raised = (security: readonly string[] = []) => review(from, 1_000, { verdict: 'FAIL', mustFix: [EMPTY, LONG], securityFindings: security });
      raised();
      review(head, 2_000, { verdict: 'WARN', findings: [{ text: `앞 지적(직전 head must #1): ${EMPTY} — 근거: src/names.ts`, class: 'core', fixed: true, scene: 'empty-name-refused' },
        { text: LONG, class: 'core', fixed: true, scene: 'long-name-told' }] });
      const clear = () => contractReviewAtLanded(state, pr, head, { repo, sceneRegistered: () => false }).reviewCoreClear;

      let runs = 0;
      const asked: string[] = [];
      // The test host checks out the commit it is given: the cell scene fails only on a tree that lost the line it watches.
      const prove = (change: Partial<FindingProofRequest>, watch = refuse[1]!, broken = FAILED, hosts = () => ({ local: 'sim-hq', test: ['sim-busy', 'sim-test'] as readonly string[] })) => liveFindingProof(state, { version: '0.9.1', cell: 'SIM-CELL', pr, landed, finding: 1, scene: 'supervisors/names',
        undo: undo(...file(tell)), ...change }, { repo, scenesOf: () => ['supervisors/names'], restricted: () => false, hosts, reviewer: async () => ({ refused: 'not asked here' }),
        dispatch: (request) => {
          asked.push(request.host);
          if (request.host === 'sim-busy') return { kind: 'unreachable', reason: 'busy' };
          runs++;
          assert.deepEqual(request.argv, ['eln', 'sim', 'run', 'supervisors/names']);
          const good = sh('show', `${request.commit}:src/names.ts`).includes(watch);
          return { kind: 'ran', rc: good ? 0 : 1, receipt: null, outputTail: good ? 'GREEN names' : broken };
        } });
      const refused = async (why: RegExp, ran: number, ...args: Parameters<typeof prove>) => {
        const before = runs, result = await prove(...args);
        assert.match('refused' in result ? result.refused : 'accepted', why);
        assert.equal(runs - before, ran, `${why} test runs`);
      };

      // Each sealed part is evaluated even when another one fails. These are the real live proof and review doors;
      // only the remote test host is replaced, as in the original cases below.
      const proofPath = join(state, 'finding-proofs', `pr-${pr}-${head}.jsonl`);
      const resetProofs = () => rmSync(proofPath, { force: true });
      const allProven = async (atLanded = false) => {
        const target = atLanded ? landed : head;
        const path = join(state, 'finding-proofs', `pr-${pr}-${target}.jsonl`);
        const landedReview = join(state, 'review-results', `pr-${pr}-${landed.slice(0, 12)}.json`);
        const reset = () => rmSync(path, { force: true });
        const readClear = () => contractReviewAtLanded(state, pr, target, { repo, sceneRegistered: () => false }).reviewCoreClear;
        if (atLanded) review(landed, 3000, { verdict: 'WARN', findings: [{ text: `앞 지적(직전 head must #1): ${EMPTY} — 근거: src/names.ts`, class: 'core', fixed: true, scene: 'empty-name-refused' }, { text: LONG, class: 'core', fixed: true, scene: 'long-name-told' }] });
        try {
          reset();
          const findings = savedReviews(state, pr, repo).find(r => r.head === target)?.findings.filter(f => f.class === 'core' && f.fixed === true) ?? [];
          const runFinding = (i: number) => prove({ finding: i + 1, undo: i === 0 ? undo(...file(tell)) : undo(...file(refuse)) }, i === 0 ? refuse[1]! : tell[1]!);
          // Omit each member in turn, but record every other member through the product door.
          const missing: number[] = [];
          for (let omitted = 0; omitted < findings.length; omitted++) {
            reset();
            for (let i = 0; i < findings.length; i++) if (i !== omitted) await runFinding(i);
            missing.push(readFindingProofs(state, pr, target).length, Number(readClear()));
          }
          reset();
          const results = [], before = readClear();
          for (let i = 0; i < findings.length; i++) {
            const result = await runFinding(i);
            const rows = readFindingProofs(state, pr, target);
            results.push({ accepted: 'row' in result, ownProofs: rows.filter(r => r.text === findings[i]!.text).length, clear: readClear() });
          }
          return [findings.length, ...missing, Number(before), ...results.flatMap(r => [Number(r.accepted), r.ownProofs, Number(r.clear)]), Number(readClear())].join('/');
        } finally { reset(); if (atLanded) rmSync(landedReview, { force: true }); }
      };
      const wholeChange = async () => {
        const otherState = join(root, 'whole-change-state');
        mkdirSync(join(otherState, 'review-results'), { recursive: true });
        const prior = commit(tree(file(), 'test'), 'whole change base');
        const fixedTree = tree(file(refuse, tell), 'test');
        const reviewed = commit(fixedTree, 'reviewed', prior);
        const merged = commit(fixedTree, `whole change (#${pr})`, prior);
        const saveReview = (at: string, minute: number, row: object) => {
          const path = join(otherState, 'review-results', `pr-${pr}-${at.slice(0, 12)}.json`);
          writeFileSync(path, JSON.stringify({ reviewed: true, headCommit: at, mustFix: [], securityFindings: [], ...row }));
          utimesSync(path, minute, minute);
        };
        saveReview(prior, 1000, { verdict: 'FAIL', mustFix: [EMPTY] });
        saveReview(reviewed, 2000, { verdict: 'WARN', findings: [{ text: EMPTY, class: 'core', fixed: true }] });
        const patch = `${sh('diff', '--no-color', merged, prior)}\n`;
        sh('update-ref', 'refs/remotes/origin/main', merged);
        try {
          const result = await liveFindingProof(otherState, { version: '0.9.1', cell: 'SIM-CELL', pr, landed: merged, finding: 1, scene: 'supervisors/names', undo: patch },
            { repo, scenesOf: () => ['supervisors/names'], restricted: () => false, hosts: () => ({ local: 'sim-hq', test: ['sim-test'] }), reviewer: async () => ({ refused: 'not asked' }),
              dispatch: (request) => { const good = sh('show', `${request.commit}:src/names.ts`).includes(refuse[1]!); return { kind: 'ran', rc: good ? 0 : 1, receipt: null, outputTail: good ? 'GREEN names' : FAILED }; } });
          return 'refused' in result;
        } finally { sh('update-ref', 'refs/remotes/origin/main', landed); }
      };
      // Vector: fixed count / (remaining proof count, clear) for each omission / initial clear /
      // (accepted, own proof count, clear) per finding / final clear.
      const expectedReview = '2/1/0/1/0/0/1/1/0/1/1/1/1';
      const cases: { part: string; event: () => Promise<unknown>; expect: unknown }[] = [
        { part: 'C1.1', event: allProven, expect: expectedReview },
        { part: 'E1.1', event: wholeChange, expect: true },
        { part: 'E1.2', event: async () => { const r = await prove({ undo: undo(...old, save[0]!, "  throw new Error('broken');", ...tell, save[1]!, save[2]!) }); return 'refused' in r; }, expect: true },
        { part: 'E1.3', event: async () => { raised(['A token is written to the log.']); try { const r = await prove({}); return 'refused' in r; } finally { raised(); } }, expect: true },
        { part: 'E1.4', event: async () => { const r = await prove({}, refuse[1]!, 'FAIL names seed 1 legacy=infra-error graph=infra-error 3ms'); return 'refused' in r; }, expect: true },
        { part: 'E1.5', event: async () => { resetProofs(); const r = await prove({}); return 'row' in r; }, expect: true },
        { part: 'U1.1', event: () => allProven(true), expect: expectedReview },
      ];
      const failures: string[] = [];
      for (const row of cases) {
        try {
          const observed = await row.event();
          if (JSON.stringify(observed) !== JSON.stringify(row.expect)) failures.push(`${row.part} outcome is wrong: expected ${JSON.stringify(row.expect)}, observed ${JSON.stringify(observed)}`);
        } catch (e) { failures.push(`${row.part} event failed: expected ${JSON.stringify(row.expect)}, observed ${String(e)}`); }
      }
      resetProofs();
      if (failures.length) return { ok: false, diff: failures.join('\u2028') };

      assert.equal(clear(), false, 'the reviewer scene is registered nowhere');
      await refused(/whole review round/, 0, { undo: undo(...file()) });
      await refused(/not part of the fix/, 0, { undo: undo(...old) });
      await refused(/not part of the fix/, 0, { undo: undo(old[0]!, old[1]!, old[2]!, old[4]!, ...file(tell).slice(5)) });
      await refused(/not part of the fix/, 0, { undo: undo(...old, save[0]!, ...tell, save[2]!) });
      await refused(/did not have there/, 0, { undo: undo(...old, save[0]!, "  throw new Error('broken');", ...tell, save[1]!, save[2]!) });
      await refused(/not product code/, 0, { undo: `${sh('diff', '--no-color', landed, tree(file(tell), 'weaker'))}\n` });
      await refused(/not a scene of/, 0, { scene: 'supervisors/other' });
      await refused(/not the one of/, 0, { landed: base });
      await refused(/does not turn red/, 2, { finding: 2, undo: undo(...file(refuse)) });
      await refused(/does not turn red/, 2, {}, refuse[1]!, 'FAIL names seed 1 legacy=infra-error graph=infra-error 3ms');
      await refused(/does not pass on main/, 1, {}, 'a line that main does not have');
      // One reviewed line became three: it may come back once, not once for each new line.
      const short = commit(tree(['one();', 'end();']), 'one line', base), long = commit(tree(['first();', 'second();', 'third();', 'end();']), 'three lines', short);
      const back = (...lines: string[]) => checkUndo(git, `${sh('diff', '--no-color', long, tree([...lines, 'end();']))}\n`, { from: short, landed: long, musts: 2 });
      const twice = back('one();', 'second();', 'one();'), once = back('one();', 'second();', 'third();');
      assert.match('refused' in twice ? twice.refused : 'accepted', /did not have there/);
      assert.deepEqual('fixLines' in once ? once.fixLines : once, [{ file: 'src/names.ts', line: 1, text: 'first();' }]);

      raised(['A token is written to the log.']);
      await refused(/formal review/, 0, {});
      raised();
      assert.equal(clear(), false, 'a refusal records nothing');

      // 12-23: the hosts came from an old list, so two closed hosts were asked while 13 open ones never were.
      asked.length = 0;
      const first = await prove({}, undefined, undefined, liveDoors().hosts);
      assert.deepEqual(asked, ['sim-test', 'sim-test'], 'a finding proof asks only the hosts that are open to tests');
      assert.ok('row' in first, JSON.stringify(first));
      assert.deepEqual(first.row.fixLines, refuse.map((text, i) => ({ file: 'src/names.ts', line: 7 + i, text })));
      assert.deepEqual([first.row.from, first.row.green.commit, first.row.red.host], [from, landed, 'sim-test']);
      assert.equal(clear(), false, 'the other finding is still unproven');
      await refused(/already prove another finding/, 0, { finding: 2 });
      const second = await prove({ finding: 2, undo: undo(...file(refuse)) }, tell[1]!);
      assert.ok('row' in second, JSON.stringify(second));
      assert.equal(clear(), true, 'every fixed core finding has its own proof');
      assert.equal(contractReviewAtLanded(state, pr, from, { repo, sceneRegistered: () => false }).reviewCoreClear, false, 'a proof stands for its own head only');
      ctx.recorder.event('finding-proof', { proven: 2 });
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: 'finding proof', diff: String(error) };
    } finally {
      for (const [k, v] of before) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      resetResourceFactsCache();
      rmSync(fleetRoot, { recursive: true, force: true });
    }
  },
}];
