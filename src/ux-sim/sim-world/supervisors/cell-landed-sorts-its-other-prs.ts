// Synthetic Git refs feed the real landed-cell triage path.
import { spawnSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { gitMainHasPr } from '../../../kit/elan-organ/cell-landed.js';
import { standingJobs } from '../../../kit/pr-triage/node.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { livePrTriagePolicy, prAgingPolicyPath, type TriagePr } from '../../../kit/pr-aging/index.js';
import { fleetFactsCommand, parseFleetFacts, parseFleetTriagePolicy, type FleetPr } from '../../../kit/pr-aging/fleet-triage.js';
import { runTriageShards } from '../../../kit/pr-aging/triage-run.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-LANDED-SORTS-ITS-OTHER-PRS',
  title: 'A landed cell sorts sibling pull requests without conflict repair',
  async run(ctx) {
    const policy = livePrTriagePolicy();
    if (!policy) return simWorldFailure('triage policy unreadable', 'no policy');
    const fleetPolicy = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const now = new Date('2026-12-26T00:00:00Z');
    const cell = { id: 'SIM-LANDED-CELL', status: 'green', movedHours: 0 };
    const root = join(ctx.universeRoot, 'landed-cell');
    mkdirSync(root, { recursive: true });
    const env = { ...process.env, GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' };
    const git = (cwd: string, ...args: string[]) => {
      const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`);
      return r.stdout.trim();
    };
    const work = join(root, 'work');
    const origin = join(root, 'origin.git');
    const clone = join(root, 'clone');
    git(root, 'init', '-q', '-b', 'main', work);
    mkdirSync(join(work, 'src/sim'), { recursive: true });
    const file = join(work, 'src/sim/product.ts');
    writeFileSync(file, 'export const base = 1;\n');
    git(work, 'add', '.'); git(work, 'commit', '-qm', 'base');
    const base = git(work, 'rev-parse', 'HEAD');
    writeFileSync(file, 'export const base = 1;\nexport const done = 2;\n');
    git(work, 'commit', '-qam', 'Ship (SIM-LANDED-CELL) (#101)');
    git(work, 'checkout', '-q', '-b', 'already-done', base);
    writeFileSync(file, 'export const base = 1;\nexport const done = 2;\n');
    git(work, 'commit', '-qam', 'sibling implementation');
    const sibling = git(work, 'rev-parse', 'HEAD');
    git(work, 'checkout', '-q', '-b', 'remaining', base);
    writeFileSync(file, 'export const base = 1;\nexport const remaining = 3;\n');
    git(work, 'commit', '-qam', 'remaining work');
    const remaining = git(work, 'rev-parse', 'HEAD');
    git(work, 'checkout', '-q', 'main');
    git(root, 'clone', '-q', '--bare', work, origin);
    git(root, '--git-dir', origin, 'update-ref', 'refs/pull/102/head', sibling);
    git(root, '--git-dir', origin, 'update-ref', 'refs/pull/103/head', remaining);
    git(root, '--git-dir', origin, 'update-ref', 'refs/pull/104/head', sibling);
    git(root, 'clone', '-q', origin, clone);
    const command = fleetFactsCommand(clone, [102, 103, 104], 30, new Map([[102, cell.id], [103, cell.id], [104, cell.id]]));
    const observation = spawnSync('sh', ['-c', command], { cwd: root, env, encoding: 'utf8' });
    if (observation.status !== 0) return simWorldFailure('git facts unreadable', observation.stderr);
    const facts = parseFleetFacts(observation.stdout);
    if (facts.size !== 3) return simWorldFailure('git facts incomplete', observation.stdout);
    if (!facts.get(102)?.inMain || facts.get(102)?.landed !== 'cell SIM-LANDED-CELL' ||
        !facts.get(102)?.landedBy?.some(location => location.includes('src/sim/product.ts') && location.includes('#101')) ||
        facts.get(103)?.inMain || !facts.get(103)?.conflict || !facts.get(104)?.inMain)
      return simWorldFailure('fixture git facts differ from landed siblings', observation.stdout);
    // #101 has landed and is no longer in the open PR snapshot.
    const fleet: FleetPr[] = [102, 103, 104].map(pr => ({
      pr, head: facts.get(pr)!.head, base: 'main', headRef: `${fleetPolicy.agentBranchPrefixes[0]}sim-${pr}`,
      author: fleetPolicy.agentAuthors[0]!, title: `Sibling ${pr} (SIM-LANDED-CELL)`, draft: true, labels: [],
      idleHours: 1, green: false, triageCls: pr === 104 ? 'keep' : 'wait', cell,
      queued: false, ridingTrain: false, stackParent: false,
    }));
    const inputs: TriagePr[] = fleet.map(p => ({ ...p, green: null, held: p.pr === 104,
      headAt: { at: +now - 3600000, source: 'commit' }, olderReceipt: false, redSteps: [], landRefusals: [], reviewFail: false }));
    const effectsCalled: string[] = [];
    const out = await runTriageShards({ inputs, fleet, facts, policy, fleetPolicy, now,
      home: join(ctx.universeRoot, 'triage'), jobs: {}, expired: () => false,
      effects: { ready: () => { effectsCalled.push('ready'); return { ok: true }; },
        close: () => { effectsCalled.push('close'); return { ok: true }; },
        launchPregate: () => { effectsCalled.push('pregate'); return { ok: true }; },
        alive: () => false, incidents: rows => { if (rows.length) effectsCalled.push('incident'); return null; } },
    });
    ctx.recorder.event('sup:pr-triage', { ledger: out.ledger, effectsCalled });
    const second = out.ledger.find(r => r.pr === 102);
    const third = out.ledger.find(r => r.pr === 103);
    const held = out.ledger.find(r => r.pr === 104);
    if (!second || String(second.cls) !== 'already-done' || !second.why.includes('#101') || !second.why.includes('src/sim/product.ts'))
      return simWorldFailure('already-done sibling missing landed evidence', JSON.stringify(out.ledger));
    if (!third || String(third.cls) !== 'work-left' || !third.why.includes('remaining'))
      return simWorldFailure('work-left sibling missing remaining scope', JSON.stringify(out.ledger));
    if (String(held?.cls) !== 'record-only') return simWorldFailure('held sibling was not recorded only', JSON.stringify(out.ledger));
    if (effectsCalled.length) return simWorldFailure('classified siblings entered an action door', effectsCalled.join(','));
    return { ok: true };
  },
}];

// Repository isolation is a separate scene, registered through its own module.
export const isolationScenarios: readonly SimWorldScenario[] = [{
  id: 'CELL-LANDED-REPOSITORY-ISOLATION',
  title: 'Landed evidence stays bound to its repository (partial)',
  async run(ctx) {
    const makeRepo = (name: string, subject: string) => {
      const repo = join(ctx.universeRoot, name);
      mkdirSync(repo, { recursive: true });
      const git = (...args: string[]) => {
        const result = Bun.spawnSync(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' });
        assert.equal(result.exitCode, 0, result.stderr.toString());
      };
      git('init', '-b', 'main');
      git('config', 'user.name', 'Sim');
      git('config', 'user.email', 'sim@example.invalid');
      writeFileSync(join(repo, 'file'), 'fixture\n');
      git('add', 'file');
      git('commit', '-m', subject);
      return repo;
    };
    const landed = makeRepo('landed', 'land fixture (#12345)');
    const other = makeRepo('other', 'unrelated fixture');
    assert.equal(gitMainHasPr(12345, landed), true);
    assert.equal(gitMainHasPr(12345, other), false);
    assert.equal(gitMainHasPr(12345, landed), true);
    const line = ['F', '7', 'a'.repeat(40), 'b'.repeat(40), 'unknown', 'c'.repeat(40), '0', '1', '0'].join('\t');
    assert.equal(parseFleetFacts(line).has(7), false, 'malformed remote facts must not become in-main');
    const home = join(ctx.universeRoot, 'triage');
    const policy = livePrTriagePolicy()!;
    const fleetPolicy = parseFleetTriagePolicy(readFileSync(prAgingPolicyPath(), 'utf8'));
    const now = new Date('2026-12-20T00:00:00Z');
    const head = 'd'.repeat(40);
    const p: TriagePr = { pr: 4, head, base: 'main', draft: true, title: 'Held work (TEST-CELL)', labels: [],
      headAt: { at: now.getTime() - 10 * 3_600_000, source: 'commit' }, held: true, green: null,
      olderReceipt: false, redSteps: ['merge-main'], landRefusals: [], reviewFail: false,
      cell: { id: 'TEST-CELL', status: 'yellow' } };
    const fleet = { pr: 4, head, base: 'main', headRef: fleetPolicy.agentBranchPrefixes[0] + 'held',
      author: fleetPolicy.agentAuthors[0]!, title: p.title, draft: true, labels: [], idleHours: 10, green: false,
      triageCls: 'keep', cell: { id: 'TEST-CELL', status: 'yellow', movedHours: null },
      queued: false, ridingTrain: false, stackParent: false };
    let calls = 0;
    const doors = standingJobs(home, now, { door: () => { calls++; return { ok: false, stdout: '' }; } });
    const out = await runTriageShards({ inputs: [p], fleet: [fleet], facts: new Map(), policy, fleetPolicy, now, home, doors,
      lead: new Map([[4, { verdict: { pr: 4, head, action: 'rebase-merge', reason: 'old verdict' } }]]),
      effects: { ready: () => { calls++; return { ok: true }; }, close: () => { calls++; return { ok: true }; },
        launchPregate: () => { calls++; return { ok: true }; }, alive: () => false, incidents: () => null }, jobs: {}, expired: () => false });
    assert.equal(calls, 0, 'held PR must not enter conflict resolution');
    assert.equal(out.ledger[0]?.why, 'Land hold');
    assert.equal(out.ledger[0]?.state, 'kept');
    ctx.recorder.event('repo-isolation', { checked: true });
    return { ok: true };
  },
}];
